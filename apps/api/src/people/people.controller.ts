import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put } from '@nestjs/common';
import { type Member, type MemberStatus, ROLES, type Role, type RoleSetting, canAttach } from '@jumlisha/shared';
import type pg from 'pg';
import { Database } from '../database.js';
import { fail } from '../common/errors.js';
import * as check from '../common/validate.js';
import { AuthService } from '../auth/auth.service.js';
import { Address, type Auth, Session, needRight } from '../auth/session.js';
import { audit } from './me.js';

interface MemberRow {
  id: string;
  full_name: string | null;
  contact: string;
  roles: Role[];
  status: MemberStatus;
  ends_at: Date | null;
  is_you: boolean;
}

const MEMBERS = `
  select m.id, p.full_name, coalesce(p.email, p.phone) as contact, m.roles, m.status, m.ends_at, m.person_id = $1 as is_you
  from membership m join person p on p.id = m.person_id`;
const INVITED = `
  select i.id, null as full_name, i.contact, i.roles, 'invited' as status, i.ends_at, false as is_you
  from invitation i where i.used_at is null and i.cancelled_at is null and i.expires_at > now()`;

const toMember = (row: MemberRow): Member => ({
  id: row.id,
  fullName: row.full_name,
  contact: row.contact,
  roles: row.roles,
  status: row.status,
  endsAt: row.ends_at?.toISOString() ?? null,
  isYou: row.is_you,
});

@Controller()
export class PeopleController {
  constructor(
    @Inject(Database) private readonly database: Database,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  @Get('people')
  async list(@Session() session: Auth): Promise<Member[]> {
    const business = needRight(session, 'invite_cashier_or_stock_keeper');
    const { rows } = await this.database.inBusiness(business.id, (db) =>
      db.query<MemberRow>(`${MEMBERS} union all ${INVITED} order by status, full_name nulls last, contact`, [session.personId]),
    );
    return rows.map(toMember);
  }

  /** Attach or detach roles. An empty list removes the person, or cancels the invitation. */
  @Put('people/:id/roles')
  async changeRoles(@Param('id') id: string, @Body() body: unknown, @Session() session: Auth, @Address() address: string | null): Promise<Member> {
    const business = needRight(session, 'invite_cashier_or_stock_keeper');
    const memberId = check.uuid(id);
    const input = check.object(body);
    const after = check.roles(input.roles, { allowEmpty: true });
    // A helper always has an end time. Any other set of roles has none.
    const givenEnd = input.endsAt !== undefined && input.endsAt !== null;
    const isHelper = after.includes('onboarding_helper');
    if (after.length > 0 && isHelper !== givenEnd) throw fail('invalid');
    if (after.length === 0 && givenEnd) throw fail('invalid');
    const endsAt = isHelper ? check.futureTime(input.endsAt) : null;
    return this.database.inBusiness(business.id, async (db) => {
      // Every owner row first, always in the same order, so two owners removing each other at the
      // same moment wait for each other, and the second one sees the first one's change.
      await db.query(`select id from membership where 'owner' = any(roles) and status <> 'removed' order by id for update`);
      const membership = await db.query<{ roles: Role[]; status: MemberStatus; ends_at: Date | null }>(
        'select roles, status, ends_at from membership where id = $1 for update',
        [memberId],
      );
      const invitation = membership.rowCount
        ? undefined
        : await db.query<{ roles: Role[]; ends_at: Date | null }>(
            'select roles, ends_at from invitation where id = $1 and used_at is null and cancelled_at is null and expires_at > now() for update',
            [memberId],
          );
      const target = membership.rows[0] ?? invitation?.rows[0];
      if (!target) throw fail('invalid', 404);
      const before: Role[] = membership.rows[0]?.status === 'removed' ? [] : target.roles;

      // A manager changes only cashier and stock keeper, and never someone holding another role.
      const changed = ROLES.filter((role) => before.includes(role) !== after.includes(role));
      if (!before.every((role) => canAttach(business.roles, role)) || !changed.every((role) => canAttach(business.roles, role))) {
        throw fail('not_allowed');
      }
      const endChanged = after.length > 0 && (target.ends_at?.getTime() ?? null) !== (endsAt?.getTime() ?? null);
      if (changed.length === 0 && !endChanged) return this.read(db, session.personId, memberId);

      if (membership.rows[0]) {
        if (before.includes('owner') && !after.includes('owner')) await this.keepAnOwner(db, memberId);
        // Removed means no roles at all, not only a status (the audit below keeps what they had).
        if (after.length === 0) await db.query(`update membership set status = 'removed', roles = '{}', ends_at = null where id = $1`, [memberId]);
        else
          await db.query(
            `update membership set roles = $2, ends_at = $3,
               status = case when status = 'removed' then 'active' else status end
             where id = $1`,
            [memberId, after, endsAt],
          );
      } else if (after.length === 0) {
        await db.query('update invitation set cancelled_at = now() where id = $1', [memberId]);
      } else {
        await db.query('update invitation set roles = $2, ends_at = $3 where id = $1', [memberId, after, endsAt]);
      }
      await audit(db, {
        action: 'roles_changed', personId: session.personId, deviceId: session.deviceId, address, targetId: memberId,
        before: { roles: before, endsAt: target.ends_at }, after: { roles: after, endsAt: after.length ? endsAt : target.ends_at },
      });
      return this.read(db, session.personId, memberId);
    });
  }

  /** An owner confirms a waiting manager or owner with their own password. */
  @Post('people/:id/confirm')
  @HttpCode(200)
  async confirm(@Param('id') id: string, @Body() body: unknown, @Session() session: Auth, @Address() address: string | null): Promise<Member> {
    const business = needRight(session, 'invite_anyone');
    const memberId = check.uuid(id);
    const password = check.password(check.object(body).password);
    const { rows } = await this.database.outside((db) =>
      db.query<{ hash: string | null }>('select person_password_hash($1) as hash', [session.personId]),
    );
    const ok = await this.auth.tryPassword(`p:${session.personId}`, session.deviceId, address, rows[0]?.hash ?? null, password);
    if (!ok) throw fail('wrong_sign_in');
    return this.database.inBusiness(business.id, async (db) => {
      const done = await db.query(`update membership set status = 'active' where id = $1 and status = 'waiting'`, [memberId]);
      if (!done.rowCount) throw fail('invalid', 409);
      await audit(db, { action: 'confirmed', personId: session.personId, deviceId: session.deviceId, address, targetId: memberId });
      return this.read(db, session.personId, memberId);
    });
  }

  @Get('roles')
  async roles(@Session() session: Auth): Promise<RoleSetting[]> {
    const business = needRight(session, 'invite_cashier_or_stock_keeper');
    const { rows } = await this.database.inBusiness(business.id, (db) =>
      db.query<{ role: Role; discount_limit_percent: number | null }>('select role, discount_limit_percent from role_setting'),
    );
    return ROLES.flatMap((role) => {
      const row = rows.find((one) => one.role === role);
      return row ? [{ role, discountLimitPercent: row.discount_limit_percent }] : [];
    });
  }

  /** Only the cashier has a discount limit in the MVP. Owner only. */
  @Put('roles/:role')
  async changeRole(@Param('role') param: string, @Body() body: unknown, @Session() session: Auth, @Address() address: string | null): Promise<RoleSetting> {
    const business = needRight(session, 'run_business');
    const role = check.role(param);
    const value = check.object(body).discountLimitPercent;
    if (value !== null && !(role === 'cashier' && Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 100)) {
      throw fail('invalid');
    }
    const limit = value as number | null;
    return this.database.inBusiness(business.id, async (db) => {
      const { rows } = await db.query<{ discount_limit_percent: number | null }>(
        'select discount_limit_percent from role_setting where role = $1 for update',
        [role],
      );
      if (!rows[0]) throw fail('invalid', 404);
      await db.query('update role_setting set discount_limit_percent = $2 where role = $1', [role, limit]);
      await audit(db, {
        action: 'role_setting_changed', personId: session.personId, deviceId: session.deviceId, address,
        before: { role, discountLimitPercent: rows[0].discount_limit_percent }, after: { role, discountLimitPercent: limit },
      });
      return { role, discountLimitPercent: limit };
    });
  }

  private async read(db: pg.PoolClient, personId: string, id: string): Promise<Member> {
    const member = await db.query<MemberRow>(`${MEMBERS} where m.id = $2`, [personId, id]);
    if (member.rows[0]) return toMember(member.rows[0]);
    const { rows } = await db.query<MemberRow>(
      `select i.id, null as full_name, i.contact, i.roles, i.ends_at, false as is_you,
         case when i.used_at is null and i.cancelled_at is null and i.expires_at > now() then 'invited' else 'removed' end as status
       from invitation i where i.id = $1`,
      [id],
    );
    return toMember(rows[0]!);
  }

  /** A business always keeps at least one active owner. */
  private async keepAnOwner(db: pg.PoolClient, leaving: string): Promise<void> {
    const { rows } = await db.query<{ count: number }>(
      `select count(*)::integer as count from membership
       where id <> $1 and status = 'active' and 'owner' = any(roles) and (ends_at is null or ends_at > now())`,
      [leaving],
    );
    if (rows[0]!.count === 0) throw fail('invalid', 409);
  }
}
