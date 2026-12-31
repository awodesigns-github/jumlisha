import { Body, Controller, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { type ApprovalAction, DENOMINATIONS, type ShiftCounted, type ShiftState, can } from '@jumlisha/shared';
import type pg from 'pg';
import { Database } from '../database.js';
import { fail } from '../common/errors.js';
import * as check from '../common/validate.js';
import { Address, type Auth, Session, inBusiness } from '../auth/session.js';
import { audit } from '../people/me.js';
import { list, nullable, optional, whole } from '../products/products.js';
import { checkApprovals, keepOfflineApprovals } from '../selling/approvals.js';
import { type Seller, clashRefusal, deviceTill, seller } from '../selling/selling.controller.js';
import { readApproval, refuse } from '../selling/sale-check.js';
import { COUNT_SKEW_MS, recentTime, signedWhole } from '../stock/common.js';
import { expectedCash, lockShift, otherPayments, shiftTakes } from './cash.js';

type Note = (typeof DENOMINATIONS)[number];
/** A count or close may be dated at most this far after the server's clock. */
const COUNT_AHEAD_MS = 5 * 60 * 1000;

function notAhead(time: Date): Date {
  if (time.getTime() > Date.now() + COUNT_AHEAD_MS) throw refuse('invalid', 'device_time');
  return time;
}
const MAX_NOTES = 1_000_000;

interface ShiftRow {
  till_id: string;
  opened_by: string;
  device_time: Date | null;
  created_at: Date;
}

interface CountRow {
  id: string;
  by_note: { note: Note; count: number }[];
  counted: number;
  expected: number;
  device_time: Date;
}

/** Notes and coins largest first, without the ones not counted, so the same count reads the same. */
function readByNote(value: unknown): { note: Note; count: number }[] {
  const given = list(value, DENOMINATIONS.length).map((item) => {
    const one = check.object(item);
    if (!DENOMINATIONS.includes(one.note as Note)) throw fail('invalid');
    return { note: one.note as Note, count: whole(one.count, 0) };
  });
  if (new Set(given.map((one) => one.note)).size !== given.length || given.some((one) => one.count > MAX_NOTES)) throw fail('invalid');
  return given.filter((one) => one.count > 0).sort((a, b) => b.note - a.note);
}

/** The person counts or closes the shift: the one who opened it, or a manager or owner. */
function mayHandle(who: Seller, shift: ShiftRow, personId: string): boolean {
  return shift.opened_by === personId || can(who.roles, 'approve_closing_the_day');
}

@Controller()
export class ShiftsController {
  constructor(@Inject(Database) private readonly database: Database) {}

  /**
   * D4: a shift's state, for the person who opened it, managers and the owner. The count, with the
   * expected amount, only once it is saved.
   */
  @Get('shifts/:id')
  async shiftState(@Param('id') param: string, @Session() session: Auth): Promise<ShiftState> {
    const business = inBusiness(session);
    const shiftId = check.uuid(param);
    return this.database.inBusiness(business.id, async (db) => {
      const { rows } = await db.query<{ till_number: number; opened_by: string; by_name: string | null; opened_at: Date; closed: boolean }>(
        `select t.number as till_number, s.opened_by, p.full_name as by_name, coalesce(s.device_time, s.created_at) as opened_at,
           exists (select from shift_close z where z.shift_id = s.id) as closed
         from shift s join till t on t.id = s.till_id left join person p on p.id = s.opened_by where s.id = $1`,
        [shiftId],
      );
      const shift = rows[0];
      if (!shift) throw fail('not_found');
      if (shift.opened_by !== session.personId && !can(business.roles, 'approve_closing_the_day')) throw fail('not_allowed');
      const count = await this.counted(db, shiftId);
      return {
        id: shiftId,
        tillNumber: shift.till_number,
        openedBy: shift.by_name ?? '',
        openedAt: shift.opened_at.toISOString(),
        state: shift.closed ? 'closed' : count ? 'counted' : 'open',
        // Never an expected amount before the count is saved.
        count: count ? await this.answer(db, shiftId, count.expected, count.counted) : null,
      };
    });
  }

  /** D4: cash in or out of the till, recorded when it happens. The same one again answers the same. */
  @Post('cash-movements')
  @HttpCode(204)
  async cashMovement(@Body() body: unknown, @Session() session: Auth, @Address() address: string | null): Promise<void> {
    const input = check.object(body);
    const id = check.uuid(input.id);
    const shiftId = check.uuid(input.shiftId);
    if (input.direction !== 'in' && input.direction !== 'out') throw fail('invalid');
    const direction = input.direction;
    const amount = whole(input.amount, 1);
    const reason = check.text(input.reason, 200);
    const time = recentTime(input.deviceTime);
    const who = await seller(this.database, session, 'run_own_shift', time);
    await this.database.inBusiness(who.businessId, async (db) => {
      const known = await this.knownMovement(db, id, shiftId, session.personId);
      if (known) return;
      const shift = await this.shift(db, shiftId);
      await deviceTill(db, session.deviceId, shift.till_id);
      const flags = [...who.flags];
      await shiftTakes(db, shiftId, shift.till_id, time, flags);
      const added = await db.query(
        `insert into cash_movement (id, business_id, shift_id, direction, amount, reason, person_id, flags, device_id, device_time)
         values ($1, current_business(), $2, $3, $4, $5, $6, $7, $8, $9) on conflict do nothing`,
        [id, shiftId, direction, amount, reason, session.personId, flags, session.deviceId, time],
      );
      if (!added.rowCount) {
        if (await this.knownMovement(db, id, shiftId, session.personId)) return;
        throw refuse('invalid', 'id_used', 409);
      }
      if (flags.length) {
        await audit(db, { action: 'cash_movement_flagged', personId: session.personId, deviceId: session.deviceId, address, targetId: id, after: { flags } });
      }
    }).catch(clashRefusal);
  }

  /**
   * D4: the count by note is saved first, and only this answer carries the expected cash. A shift
   * is counted once: the same count again answers the same, and another one is refused, so a count
   * can never be made again to fit what was expected.
   */
  @Post('shifts/:id/count')
  @HttpCode(200)
  async count(@Param('id') param: string, @Body() body: unknown, @Session() session: Auth, @Address() address: string | null): Promise<ShiftCounted> {
    const shiftId = check.uuid(param);
    const input = check.object(body);
    const byNote = readByNote(input.byNote);
    const counted = whole(input.counted, 0);
    if (byNote.reduce((a, b) => a + b.note * b.count, 0) !== counted) throw refuse('invalid', 'counted');
    const time = notAhead(recentTime(input.deviceTime));
    // What the device expected from its own records. When it differs, the owner is told.
    const deviceExpected = optional(input.expected, nullable(signedWhole)) ?? null;
    const who = await seller(this.database, session, 'run_own_shift', time);
    return this.database.inBusiness(who.businessId, async (db) => {
      await lockShift(db, shiftId);
      const shift = await this.shift(db, shiftId);
      if (!mayHandle(who, shift, session.personId)) throw fail('not_allowed');
      const stranded = await this.tillAccess(db, who, session.deviceId, shift.till_id);
      this.notBefore(time, shift.device_time ?? shift.created_at);
      const before = await this.counted(db, shiftId);
      if (before) {
        const same = before.counted === counted && before.by_note.length === byNote.length
          && before.by_note.every((one, i) => one.note === byNote[i]!.note && one.count === byNote[i]!.count);
        if (!same) throw refuse('invalid', 'counted_already', 409);
        return this.answer(db, shiftId, before.expected, before.counted);
      }
      const expected = await expectedCash(db, shiftId);
      await db.query(
        `insert into shift_count (id, business_id, shift_id, by_note, counted, expected, device_expected, counted_by, device_id, device_time)
         values ($1, current_business(), $2, $3, $4, $5, $6, $7, $8, $9)`,
        [crypto.randomUUID(), shiftId, JSON.stringify(byNote), counted, expected, deviceExpected, session.personId, session.deviceId, time],
      );
      if (stranded) {
        await audit(db, {
          action: 'stranded_shift_counted', personId: session.personId, deviceId: session.deviceId, address, targetId: shiftId,
          after: { counted, expected },
        });
      }
      return this.answer(db, shiftId, expected, counted);
    });
  }

  /**
   * D4: closes a counted shift. A manager or owner approves (close_shift); a manager not their own
   * shift. A difference needs an explanation. The server works the expected cash out again, and
   * its answer wins. The same close again answers the same.
   */
  @Post('shifts/:id/close')
  @HttpCode(204)
  async close(@Param('id') param: string, @Body() body: unknown, @Session() session: Auth, @Address() address: string | null): Promise<void> {
    const shiftId = check.uuid(param);
    const input = check.object(body);
    const explanation = optional(input.explanation, nullable((value) => (value === '' ? null : check.text(value, 500)))) ?? null;
    const time = notAhead(recentTime(input.deviceTime));
    const approvals = list(input.approvals ?? [], 4).map((one) => readApproval(one, ['close_shift']));
    if (new Set(approvals.map((one) => one.id)).size !== approvals.length) throw fail('invalid');
    const who = await seller(this.database, session, 'run_own_shift', time);
    await this.database.inBusiness(who.businessId, async (db) => {
      await lockShift(db, shiftId);
      const shift = await this.shift(db, shiftId);
      const { rows: closes } = await db.query<{ closed_by: string }>('select closed_by from shift_close where shift_id = $1', [shiftId]);
      if (closes[0]) {
        if (closes[0].closed_by !== session.personId) throw refuse('invalid', 'closed_already', 409);
        return;
      }
      if (!mayHandle(who, shift, session.personId)) throw fail('not_allowed');
      const stranded = await this.tillAccess(db, who, session.deviceId, shift.till_id);
      const count = await this.counted(db, shiftId);
      if (!count) throw refuse('invalid', 'not_counted', 409);
      this.notBefore(time, count.device_time);
      const expected = await expectedCash(db, shiftId);
      if (count.counted !== expected && !explanation) throw refuse('invalid', 'explanation_needed');
      const flags = [...who.flags];
      // Something made before the count arrived after it, so the count's expected changed.
      if (expected !== count.expected) flags.push('count_changed');
      if (stranded) flags.push('stranded');
      const needed = new Set<ApprovalAction>(['close_shift']);
      await checkApprovals(db, {
        targetId: shiftId, approvals, businessId: who.businessId, askedBy: session.personId, deviceId: session.deviceId, needed, flags,
        // The difference the close records, worked out again now.
        amounts: { close_shift: count.counted - expected },
      });
      const closeId = crypto.randomUUID();
      await db.query(
        `insert into shift_close (id, business_id, shift_id, expected, counted, explanation, closed_by, flags, device_id, device_time)
         values ($1, current_business(), $2, $3, $4, $5, $6, $7, $8, $9)`,
        [closeId, shiftId, expected, count.counted, explanation, session.personId, flags, session.deviceId, time],
      );
      await keepOfflineApprovals(db, approvals, shiftId, session.personId, session.deviceId, time);
      await audit(db, {
        action: 'shift_closed', personId: session.personId, deviceId: session.deviceId, address, targetId: shiftId,
        after: { expected, counted: count.counted, difference: count.counted - expected, flags },
      });
    }).catch(clashRefusal);
  }

  /**
   * Counting and closing happen on the till's own device. The one exception: an owner may count and
   * close a shift stranded on a till whose device the business removed (answers true, and it is
   * audited and flagged).
   */
  private async tillAccess(db: pg.PoolClient, who: Seller, deviceId: string, tillId: string): Promise<boolean> {
    try {
      await deviceTill(db, deviceId, tillId);
      return false;
    } catch (error) {
      if (!can(who.roles, 'run_business')) throw error;
      const { rowCount } = await db.query('select from device where till_id = $1 and removed_at is null', [tillId]);
      if (rowCount) throw error;
      return true;
    }
  }

  private async knownMovement(db: pg.PoolClient, id: string, shiftId: string, personId: string): Promise<boolean> {
    const { rows } = await db.query<{ shift_id: string; person_id: string }>('select shift_id, person_id from cash_movement where id = $1', [id]);
    if (!rows[0]) return false;
    if (rows[0].shift_id !== shiftId || rows[0].person_id !== personId) throw refuse('invalid', 'id_used', 409);
    return true;
  }

  private async shift(db: pg.PoolClient, shiftId: string): Promise<ShiftRow> {
    const { rows } = await db.query<ShiftRow>('select till_id, opened_by, device_time, created_at from shift where id = $1', [shiftId]);
    if (!rows[0]) throw fail('not_found');
    return rows[0];
  }

  private async counted(db: pg.PoolClient, shiftId: string): Promise<CountRow | null> {
    const { rows } = await db.query<CountRow>('select id, by_note, counted, expected, device_time from shift_count where shift_id = $1', [shiftId]);
    return rows[0] ?? null;
  }

  /** Two devices' clocks may differ a little, but a count or close is never long before what it ends. */
  private notBefore(time: Date, start: Date): void {
    if (time.getTime() < start.getTime() - COUNT_SKEW_MS) throw refuse('invalid', 'device_time');
  }

  private async answer(db: pg.PoolClient, shiftId: string, expected: number, counted: number): Promise<ShiftCounted> {
    return { expected, counted, difference: counted - expected, byMethod: await otherPayments(db, shiftId) };
  }
}
