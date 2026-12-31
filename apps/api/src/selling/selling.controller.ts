import { Body, Controller, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import {
  type ApprovalAction, type ApprovalToken, type DeviceKey, type ReferenceUse, type Right, type Role, type SaleSaved, type Till,
  can, lineTotal, percentOf, pricedPer,
} from '@jumlisha/shared';
import type pg from 'pg';
import { Database } from '../database.js';
import { fail } from '../common/errors.js';
import * as check from '../common/validate.js';
import { AuthService } from '../auth/auth.service.js';
import { Address, type Auth, Session, needRight } from '../auth/session.js';
import { addDevice, audit } from '../people/me.js';
import { money, optional } from '../products/products.js';
import { newDeviceKey, offlineApprovalMatches } from './device-keys.js';
import {
  APPROVAL_ACTIONS, type SaleIn, approvalToken, checkSums, deviceTime, readLines, readSale, reference, refuse, tokenMatches,
} from './sale-check.js';

const SELLING_ROLES: readonly Role[] = ['cashier', 'manager', 'owner'];
const MAX_WHOLE = 2_147_483_647;

/** Who sends a sale or a shift, and what the owner should look at because of who it is. */
interface Seller {
  businessId: string;
  roles: readonly Role[];
  flags: string[];
}

/**
 * The person may do `right` in the session's business. Rules, Working without internet 7: a sale
 * made offline by someone whose role was removed since is kept and marked for the owner. Their
 * session no longer reaches the business, so this is the only place that reads the business the
 * session had: it lets such a person send what they made, flagged, only when the business's own
 * record shows they lost a role that could sell, on a device the business has not removed, and only
 * for what the device made before that change. Later ones are refused with role_removed, so the
 * device keeps them aside. Everyone else without the right is refused.
 */
async function seller(database: Database, auth: Auth | undefined, right: Right, madeAt: Date): Promise<Seller> {
  if (!auth) throw fail('not_signed_in');
  if (auth.business && can(auth.business.roles, right)) return { businessId: auth.business.id, roles: auth.business.roles, flags: [] };
  const businessId = auth.business?.id ?? auth.formerBusinessId;
  if (!businessId) throw fail('not_allowed');
  // The session's own business, set by the server when the person was active there.
  const lostAt = await database.inBusiness(businessId, async (db) => {
    const { rows } = await db.query<{ lost_at: Date | null }>(
      `select (select max(e.created_at) from audit_event e join membership m on m.id = e.target_id
               where e.action = 'roles_changed' and m.person_id = $1
                 and (e.before -> 'roles') ?| $3 and not coalesce((e.after -> 'roles') ?| $3, false)) as lost_at
       where not exists (select from device d where d.id = $2 and d.removed_at is not null)`,
      [auth.personId, auth.deviceId, SELLING_ROLES],
    );
    return rows[0]?.lost_at ?? null;
  });
  if (!lostAt) throw fail('not_allowed');
  if (madeAt.getTime() >= lostAt.getTime()) throw refuse('not_allowed', 'role_removed');
  return { businessId, roles: [], flags: ['seller_lost_role'] };
}

/** An id the device made that another row has, perhaps in another business. */
function clashRefusal(error: unknown): never {
  const code = (error as { code?: string }).code;
  if (code === '23505') throw refuse('invalid', 'id_used', 409);
  if (code === '23503' || code === '23514') throw refuse('invalid', 'rule');
  throw error;
}

/** The till this device is, in the transaction's business, or a refusal. */
async function deviceTill(db: pg.PoolClient, deviceId: string, tillId: string): Promise<{ branchId: string }> {
  const { rows } = await db.query<{ branch_id: string }>(
    `select t.branch_id from device d join till t on t.id = d.till_id
     where d.id = $1 and d.till_id = $2 and d.removed_at is null`,
    [deviceId, tillId],
  );
  if (!rows[0]) throw refuse('not_allowed', 'not_this_till');
  return { branchId: rows[0].branch_id };
}

interface VariantFacts {
  id: string;
  base_unit: 'piece' | 'gram' | 'millilitre';
  is_counted: boolean;
  product_id: string;
  price: number;
  cost: number | null;
  tax_category: string | null;
  retired_at: Date | null;
  status: string;
  needs_price: boolean;
}

interface UnitFacts {
  id: string;
  variant_id: string;
  contains: number;
  price: number;
  retired_at: Date | null;
}

@Controller()
export class SellingController {
  constructor(
    @Inject(Database) private readonly database: Database,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  // ---- Tills ----

  @Get('tills')
  async tills(@Session() session: Auth): Promise<Till[]> {
    const business = needRight(session, 'sell');
    const { rows } = await this.database.inBusiness(business.id, (db) =>
      db.query<{ id: string; number: number; name: string | null }>('select id, number, name from till order by number'),
    );
    return rows.map((row) => ({ id: row.id, number: row.number, name: row.name ?? '' }));
  }

  /**
   * Makes this device a till, or answers the till it already is. Manager or owner, once, with
   * internet. The first device takes a till no device has, such as till 1 made at registering.
   */
  @Post('tills/this-device')
  @HttpCode(200)
  async thisDevice(@Body() body: unknown, @Session() session: Auth, @Address() address: string | null): Promise<Till> {
    const business = needRight(session, 'sell');
    if (!business.roles.includes('manager') && !business.roles.includes('owner')) throw fail('not_allowed');
    const input = check.object(body);
    if (check.uuid(input.deviceId) !== session.deviceId) throw fail('not_allowed');
    const name = optional(input.name, (value) => check.text(value, 60)) ?? null;
    return this.database.inBusiness(business.id, async (db) => {
      // Tills of one business are handed out one at a time.
      await db.query('select pg_advisory_xact_lock(72160, hashtext(current_business()::text))');
      await addDevice(db, session.deviceId);
      const { rows: devices } = await db.query<{ till_id: string | null }>('select till_id from device where id = $1 for update', [session.deviceId]);
      let tillId = devices[0]!.till_id;
      if (!tillId) {
        const free = await db.query<{ id: string }>(
          `select t.id from till t where not exists (select from device d where d.till_id = t.id) order by t.number limit 1`,
        );
        tillId = free.rows[0]?.id ?? crypto.randomUUID();
        if (!free.rows[0]) {
          await db.query(
            `insert into till (id, business_id, branch_id, number, name)
             values ($1, current_business(), (select id from branch order by created_at, id limit 1),
                     (select coalesce(max(number), 0) + 1 from till), $2)`,
            [tillId, name],
          );
        } else if (name) {
          await db.query('update till set name = coalesce(name, $2) where id = $1', [tillId, name]);
        }
        await db.query('update device set till_id = $2, name = coalesce($3, name) where id = $1', [session.deviceId, tillId, name]);
        await audit(db, { action: 'till_added', personId: session.personId, deviceId: session.deviceId, address, targetId: tillId });
      }
      const { rows } = await db.query<{ id: string; number: number; name: string | null }>(
        'select id, number, name from till where id = $1',
        [tillId],
      );
      return { id: rows[0]!.id, number: rows[0]!.number, name: rows[0]!.name ?? '' };
    });
  }

  // ---- Shifts ----

  /** Made on the device and sent like a sale. The same shift again answers the same. */
  @Post('shifts')
  @HttpCode(204)
  async openShift(@Body() body: unknown, @Session() session: Auth): Promise<void> {
    const input = check.object(body);
    const id = check.uuid(input.id);
    const tillId = check.uuid(input.tillId);
    const openingCash = money(input.openingCash);
    const time = deviceTime(input.deviceTime);
    const who = await seller(this.database, session, 'run_own_shift', time);
    await this.database.inBusiness(who.businessId, async (db) => {
      const known = await db.query('select from shift where id = $1 and till_id = $2 and opened_by = $3', [id, tillId, session.personId]);
      if (known.rowCount) return;
      await deviceTill(db, session.deviceId, tillId);
      const added = await db.query(
        `insert into shift (id, business_id, till_id, opened_by, opening_cash, flags, device_id, device_time)
         values ($1, current_business(), $2, $3, $4, $5, $6, $7) on conflict do nothing`,
        [id, tillId, session.personId, openingCash, who.flags, session.deviceId, time],
      );
      if (added.rowCount) return;
      // Sent at this same moment: the same answer. An id of another shift or business is refused.
      const same = await db.query('select from shift where id = $1 and till_id = $2 and opened_by = $3', [id, tillId, session.personId]);
      if (!same.rowCount) throw fail('invalid', 409);
    });
  }

  // ---- Approvals ----

  /**
   * A manager or owner signs on this till for one action on one sale, with the same limits on
   * tries as signing in. It never changes who is signed in. A manager may not approve their own
   * sale; an owner may, and it is recorded.
   */
  @Post('approvals')
  @HttpCode(200)
  async approve(@Body() body: unknown, @Session() session: Auth, @Address() address: string | null): Promise<ApprovalToken> {
    const business = needRight(session, 'sell');
    const input = check.object(body);
    if (!APPROVAL_ACTIONS.includes(input.action as ApprovalAction)) throw fail('invalid');
    const action = input.action as ApprovalAction;
    const saleId = check.uuid(input.saleId);
    const login = check.login(input.login);
    const password = check.password(input.password);
    const { rows } = await this.database.outside((db) =>
      db.query<{ id: string; password_hash: string | null }>('select id, password_hash from sign_in_person($1)', [login]),
    );
    const person = rows[0];
    const ok = await this.auth.tryPassword(person ? `p:${person.id}` : `l:${login}`, session.deviceId, address, person?.password_hash ?? null, password);
    if (!ok || !person) throw fail('wrong_sign_in');
    return this.database.inBusiness(business.id, async (db) => {
      const { rows: members } = await db.query<{ roles: Role[] }>(
        `select roles from membership where person_id = $1 and status = 'active' and (ends_at is null or ends_at > now())`,
        [person.id],
      );
      const roles = members[0]?.roles ?? [];
      const isOwner = roles.includes('owner');
      if (!isOwner && !roles.includes('manager')) throw fail('not_allowed');
      if (person.id === session.personId && !isOwner) throw fail('not_allowed');
      const approvalId = crypto.randomUUID();
      await db.query(
        `insert into approval (id, business_id, action, target_id, asked_by, approved_by, method, device_id)
         values ($1, current_business(), $2, $3, $4, $5, 'online', $6)`,
        [approvalId, action, saleId, session.personId, person.id, session.deviceId],
      );
      await audit(db, {
        action: 'approval', personId: person.id, deviceId: session.deviceId, address, targetId: saleId,
        after: { action, approvalId, askedBy: session.personId, method: 'online' },
      });
      // A fresh key, so the approver can also approve on this device offline later.
      const deviceKey = await newDeviceKey(db, person.id, session.deviceId);
      return { approvalId, approvedBy: person.id, token: approvalToken(approvalId, business.id, action, saleId, person.id), deviceKey };
    });
  }

  /**
   * The key a manager or owner signed in on this device uses to sign offline approvals here. A new
   * one replaces the old one. The server keeps it encrypted, and only its functions read it.
   */
  @Post('device-key')
  @HttpCode(200)
  async deviceKey(@Session() session: Auth, @Address() address: string | null): Promise<DeviceKey> {
    const business = needRight(session, 'sell');
    if (!business.roles.includes('manager') && !business.roles.includes('owner')) throw fail('not_allowed');
    return this.database.inBusiness(business.id, async (db) => {
      const key = await newDeviceKey(db, session.personId, session.deviceId);
      await audit(db, { action: 'device_key', personId: session.personId, deviceId: session.deviceId, address });
      return key;
    });
  }

  // ---- Sales ----

  /**
   * Checks the sale and keeps it, with its lines, payments, approvals and stock movements. A sale
   * it already has answers the same. A refused sale answers 409 or 422, and the device keeps it aside.
   */
  @Post('sales')
  @HttpCode(200)
  async sale(@Body() body: unknown, @Session() session: Auth, @Address() address: string | null): Promise<SaleSaved> {
    const sale = readSale(body);
    const sums = checkSums(sale);
    const who = await seller(this.database, session, 'sell', sale.deviceTime);
    return this.database.inBusiness(who.businessId, async (db) => {
      const known = await this.known(db, sale);
      if (known) return known;
      if (sale.isPractice) {
        // Practice is for setting up. Once the business is live every sale is real.
        const { rows: live } = await db.query<{ is_live: boolean }>('select is_live from business');
        if (live[0]?.is_live) throw refuse('not_allowed', 'practice_after_live');
      }
      const { branchId } = await deviceTill(db, session.deviceId, sale.tillId);
      const shift = await db.query('select from shift where id = $1 and till_id = $2', [sale.shiftId, sale.tillId]);
      if (!shift.rowCount) throw refuse('invalid', 'no_shift');

      const flags = [...who.flags];
      const { lines, shortfall } = await this.checkLines(db, sale, flags);
      const needed = new Set<ApprovalAction>();
      const discount = sums.discount + shortfall;
      if (discount > (await this.discountLimit(db, who.roles, sums.subtotal + shortfall))) needed.add('discount_above_limit');
      if (await this.referenceUsed(db, sale)) needed.add('reference_used_before');
      await this.checkApprovals(db, sale, who.businessId, session.personId, session.deviceId, needed, flags);
      if (sale.isPractice) flags.push('practice');

      const added = await db.query(
        `insert into sale (id, business_id, till_id, shift_id, number, person_id, is_practice, subtotal, sale_discount, total,
                           change, parked_sale_id, flags, device_id, device_time)
         values ($1, current_business(), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) on conflict do nothing`,
        [
          sale.id, sale.tillId, sale.shiftId, sale.number, session.personId, sale.isPractice, sums.subtotal, sale.saleDiscount,
          sale.total, sale.change, sale.parkedSaleId, flags.filter((flag) => flag !== 'practice'), session.deviceId, sale.deviceTime,
        ],
      );
      if (!added.rowCount) {
        // The same sale arrived at this same moment and is kept; or the number belongs to another sale.
        const again = await this.known(db, sale);
        if (again) return again;
        // Practice sales count on their own (P1, P2 …) and never use up the till's real numbers.
        const taken = await db.query('select from sale where till_id = $1 and number = $2 and is_practice = $3', [sale.tillId, sale.number, sale.isPractice]);
        // Otherwise the id is another business's, which is never named.
        throw refuse('invalid', taken.rowCount ? 'number_used' : 'id_used', 409);
      }

      for (const [position, line] of sale.lines.entries()) {
        const facts = lines[position]!;
        await db.query(
          `insert into sale_line (id, business_id, sale_id, position, variant_id, unit_id, quantity, base_quantity, unit_price,
                                  priced_per, discount, total, tax_category, tax_amount, name_at_sale, cost_at_sale)
           values ($1, current_business(), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
          [
            line.id, sale.id, position, line.variantId, line.unitId, line.quantity, facts.baseQuantity, line.unitPrice,
            line.pricedPer, line.discount, line.total, line.taxCategory, line.taxAmount, line.nameAtSale, facts.cost,
          ],
        );
      }
      for (const payment of sale.payments) {
        await db.query(
          `insert into payment (id, business_id, sale_id, method, amount, reference) values ($1, current_business(), $2, $3, $4, $5)`,
          [payment.id, sale.id, payment.method, payment.amount, payment.reference],
        );
      }
      for (const approval of sale.approvals.filter((one) => one.method === 'offline')) {
        await db.query(
          `insert into approval (id, business_id, action, target_id, asked_by, approved_by, method, device_id, device_time)
           values ($1, current_business(), $2, $3, $4, $5, 'offline', $6, $7)`,
          [approval.id, approval.action, sale.id, session.personId, approval.approvedBy, session.deviceId, sale.deviceTime],
        );
      }
      // A practice sale never touches stock. Otherwise one movement for each line, in base units.
      if (!sale.isPractice) {
        for (const [position, line] of sale.lines.entries()) {
          await db.query(
            `insert into stock_movement (id, business_id, branch_id, variant_id, quantity, reason, source_id, created_by, device_id, device_time)
             values ($1, current_business(), $2, $3, $4, 'sale', $5, $6, $7, $8)`,
            [crypto.randomUUID(), branchId, line.variantId, -lines[position]!.baseQuantity, line.id, session.personId, session.deviceId, sale.deviceTime],
          );
        }
        // Device copies fetch the products again, with the stock left.
        await db.query('update product set updated_at = now() where id = any($1)', [[...new Set(lines.map((one) => one.productId))]]);
      }
      const kept = flags.filter((flag) => flag !== 'practice');
      if (kept.length) {
        await audit(db, {
          action: 'sale_flagged', personId: session.personId, deviceId: session.deviceId, address, targetId: sale.id, after: { flags: kept },
        });
      }
      return { saved: sale.id, flagged: kept.length > 0 };
    }).catch(clashRefusal);
  }

  /** A sale already kept with this id, on this till with this number. */
  private async known(db: pg.PoolClient, sale: SaleIn): Promise<SaleSaved | null> {
    const { rows } = await db.query<{ till_id: string; number: number; is_practice: boolean; flags: string[] }>(
      'select till_id, number, is_practice, flags from sale where id = $1',
      [sale.id],
    );
    const row = rows[0];
    if (!row) return null;
    if (row.till_id !== sale.tillId || row.number !== sale.number || row.is_practice !== sale.isPractice) throw refuse('invalid', 'id_used', 409);
    return { saved: sale.id, flagged: row.flags.length > 0 };
  }

  /** What each line sells, in this business. The price may differ when it changed while offline. */
  private async checkLines(db: pg.PoolClient, sale: SaleIn, flags: string[]) {
    const { rows: variants } = await db.query<VariantFacts>(
      `select v.id, p.base_unit, p.is_counted, p.id as product_id, v.price, v.cost, p.tax_category, v.retired_at, p.status, v.needs_price
       from variant v join product p on p.id = v.product_id where v.id = any($1)`,
      [sale.lines.map((line) => line.variantId)],
    );
    const unitIds = sale.lines.flatMap((line) => (line.unitId ? [line.unitId] : []));
    const { rows: units } = await db.query<UnitFacts>('select id, variant_id, contains, price, retired_at from unit where id = any($1)', [unitIds]);
    const madeAt = sale.deviceTime.getTime();
    let priceDiffers = false;
    let shortfall = 0;
    const out = [];
    for (const line of sale.lines) {
      const variant = variants.find((one) => one.id === line.variantId);
      if (!variant) throw refuse('invalid', 'unknown_item');
      // Phase 4: a product waiting for the owner to accept its price is never sold.
      if (variant.status === 'needs_price' || variant.needs_price) throw refuse('invalid', 'needs_price');
      const unit = line.unitId ? units.find((one) => one.id === line.unitId && one.variant_id === line.variantId) : undefined;
      if (line.unitId && !unit) throw refuse('invalid', 'unknown_item');
      // Something taken away is sold only by a sale made before it was.
      const retiredAt = Math.min(variant.retired_at?.getTime() ?? Infinity, unit?.retired_at?.getTime() ?? Infinity);
      if (madeAt >= retiredAt) throw refuse('invalid', 'retired_item');
      if (line.taxCategory !== variant.tax_category) throw refuse('invalid', 'tax');
      if (line.taxAmount > line.total) throw refuse('invalid', 'tax');
      // A unit is priced for one of it; the base unit for one piece, or for a kilogram or litre.
      if (line.pricedPer !== (unit ? 1 : pricedPer(variant.base_unit))) throw refuse('invalid', 'priced_per');
      const contains = unit ? await this.containsAt(db, unit, sale.deviceTime) : 1;
      const baseQuantity = line.quantity * contains;
      if (baseQuantity > MAX_WHOLE) throw refuse('invalid', 'quantity');
      const price = unit ? unit.price : variant.price;
      if (line.unitPrice !== price && !(await this.wasPrice(db, line.variantId, line.unitId, line.unitPrice, sale.deviceTime))) {
        priceDiffers = true;
        // A price below the server's counts as a discount, so it cannot pass the limit unseen.
        if (line.unitPrice < price) shortfall += lineTotal({ ...line, unitPrice: price, discount: 0 }) - lineTotal({ ...line, discount: 0 });
      }
      out.push({ baseQuantity, cost: variant.cost, productId: variant.product_id });
    }
    if (priceDiffers) flags.push('price_differs');
    return { lines: out, shortfall };
  }

  /** The unit's size when the sale was made: before a later change, the size that change replaced. */
  private async containsAt(db: pg.PoolClient, unit: UnitFacts, madeAt: Date): Promise<number> {
    const { rows } = await db.query<{ old_contains: number }>(
      `select old_contains from price_change where unit_id = $1 and old_contains is not null and created_at > $2
       order by created_at, id limit 1`,
      [unit.id, madeAt],
    );
    return rows[0]?.old_contains ?? unit.contains;
  }

  /** The price was this one until a change made after the sale, so the device had not heard of it yet. */
  private async wasPrice(db: pg.PoolClient, variantId: string, unitId: string | null, price: number, madeAt: Date): Promise<boolean> {
    const { rows } = await db.query<{ old_price: number | null }>(
      `select old_price from price_change where variant_id = $1 and unit_id is not distinct from $2 and created_at > $3
       order by created_at, id limit 1`,
      [variantId, unitId, madeAt],
    );
    return rows[0]?.old_price === price;
  }

  /** Manager and owner give any discount. Anyone else has the cashier's limit. Null is no limit. */
  private async discountLimit(db: pg.PoolClient, roles: readonly Role[], subtotal: number): Promise<number> {
    if (roles.includes('owner') || roles.includes('manager')) return subtotal;
    const { rows } = await db.query<{ discount_limit_percent: number | null }>(
      `select discount_limit_percent from role_setting where role = 'cashier'`,
    );
    const percent = rows[0]?.discount_limit_percent;
    return percent === null || percent === undefined ? subtotal : percentOf(subtotal, percent);
  }

  /** A mobile money, card or bank reference used by another real sale of the business, or twice in this one. */
  private async referenceUsed(db: pg.PoolClient, sale: SaleIn): Promise<boolean> {
    const references = sale.payments.flatMap((one) => (one.reference ? [one.reference] : []));
    if (references.length === 0) return false;
    if (new Set(references).size !== references.length) return true;
    // Two tills sending the same reference at the same moment check one after the other.
    for (const one of [...references].sort()) {
      await db.query('select pg_advisory_xact_lock(72161, hashtext(current_business()::text || $1))', [one]);
    }
    const { rowCount } = await db.query(
      `select from payment p join sale s on s.id = p.sale_id
       where p.reference = any($1) and p.sale_id <> $2 and not s.is_practice limit 1`,
      [references, sale.id],
    );
    return Boolean(rowCount);
  }

  /**
   * Every needed approval must be there. An online one carries the server's token for this sale
   * and approver. An offline one was checked by the device: it is kept and the sale is flagged.
   */
  /**
   * Every needed approval must be there. An online one carries the server's token for this sale
   * and approver. An offline one carries the device's signature with the approver's key for this
   * device; it is kept and the sale is flagged. Either way the approver must be a manager or owner
   * now, and a manager never approves their own sale.
   */
  private async checkApprovals(
    db: pg.PoolClient, sale: SaleIn, businessId: string, sellerId: string, deviceId: string, needed: Set<ApprovalAction>, flags: string[],
  ): Promise<void> {
    for (const approval of sale.approvals) {
      const { rows } = await db.query<{ roles: Role[] }>(
        `select roles from membership where person_id = $1 and status = 'active' and (ends_at is null or ends_at > now())`,
        [approval.approvedBy],
      );
      const roles = rows[0]?.roles ?? [];
      const isOwner = roles.includes('owner');
      const mayApprove = (isOwner || roles.includes('manager')) && (isOwner || approval.approvedBy !== sellerId);
      if (approval.method === 'online') {
        const signed = tokenMatches(approval.token, approval.id, businessId, approval.action, sale.id, approval.approvedBy);
        const { rowCount } = await db.query(
          `select from approval where id = $1 and target_id = $2 and action = $3 and approved_by = $4 and method = 'online'`,
          [approval.id, sale.id, approval.action, approval.approvedBy],
        );
        if (!signed || !rowCount) throw refuse('not_allowed', 'approval_token');
        if (!mayApprove) throw refuse('not_allowed', 'approval_invalid');
      } else {
        const device = await db.query('select from device where id = $1 and removed_at is null', [deviceId]);
        const signed = await offlineApprovalMatches(db, approval.token, approval.id, sale.id, approval.action, approval.approvedBy, deviceId);
        if (!signed || !mayApprove || !device.rowCount) throw refuse('not_allowed', 'approval_invalid');
        flags.push('offline_approval');
      }
      needed.delete(approval.action);
    }
    const missing = [...needed];
    if (missing.length) throw refuse('not_allowed', `approval_needed:${missing.join(',')}`);
  }

  /** Has a mobile money, card or bank reference been used by a real sale before? */
  @Get('payments/reference/:reference')
  async referenceUse(@Param('reference') param: string, @Session() session: Auth): Promise<ReferenceUse> {
    const business = needRight(session, 'sell');
    const ref = reference(param);
    const { rows } = await this.database.inBusiness(business.id, (db) =>
      db.query<{ till_number: number; sale_number: number }>(
        `select t.number as till_number, s.number as sale_number
         from payment p join sale s on s.id = p.sale_id join till t on t.id = s.till_id
         where p.reference = $1 and not s.is_practice order by p.created_at, p.id limit 1`,
        [ref],
      ),
    );
    const row = rows[0];
    return { usedBy: row ? { tillNumber: row.till_number, saleNumber: row.sale_number } : null };
  }

  // ---- Parked sales ----

  /** Kept on the device and sent for the record. The same one again answers the same. */
  @Post('parked-sales')
  @HttpCode(204)
  async park(@Body() body: unknown, @Session() session: Auth): Promise<void> {
    const input = check.object(body);
    const id = check.uuid(input.id);
    const tillId = check.uuid(input.tillId);
    const name = check.text(input.name, 60);
    const lines = readLines(input.lines);
    const time = deviceTime(input.deviceTime);
    const who = await seller(this.database, session, 'sell', time);
    await this.database.inBusiness(who.businessId, async (db) => {
      const known = await db.query('select from parked_sale where id = $1 and parked_by = $2', [id, session.personId]);
      if (known.rowCount) return;
      await deviceTill(db, session.deviceId, tillId);
      const added = await db.query(
        `insert into parked_sale (id, business_id, till_id, name, lines, parked_by, device_id, device_time)
         values ($1, current_business(), $2, $3, $4, $5, $6, $7) on conflict do nothing`,
        [id, tillId, name, JSON.stringify(lines), session.personId, session.deviceId, time],
      );
      if (added.rowCount) return;
      const same = await db.query('select from parked_sale where id = $1 and parked_by = $2', [id, session.personId]);
      if (!same.rowCount) throw fail('invalid', 409);
    });
  }
}
