import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Put, Query, StreamableFile } from '@nestjs/common';
import { type ApiError, type BusinessDetails, type DeviceRow, EXPORT_FILES, type ExportFile } from '@jumlisha/shared';
import type pg from 'pg';
import { Database } from '../database.js';
import { ApiException, fail } from '../common/errors.js';
import * as check from '../common/validate.js';
import { Address, type Auth, Session, inBusiness, needRight } from '../auth/session.js';
import { audit } from '../people/me.js';
import { nullable } from '../products/products.js';
import { csvText } from '../stock/imports.controller.js';
import { shopDay } from './time.js';
import { storedZip } from './zip.js';

/** Absent, null or empty is nothing; otherwise one line of at most `max`. */
const optionalText = (value: unknown, max: number): string | null =>
  value === undefined || value === null || value === '' ? null : check.text(value, max);

/** A TIN as printed: digits with dashes, such as 123-456-789. */
function taxNumber(value: unknown): string | null {
  const tin = optionalText(value, 20);
  if (tin !== null && !/^[0-9][0-9-]*[0-9]$/.test(tin)) throw fail('invalid');
  return tin;
}

interface BusinessRow {
  name: string;
  phone: string | null;
  address: string | null;
  tin: string | null;
  slip_footer: string | null;
}

const details = (row: BusinessRow): BusinessDetails => ({
  name: row.name, phone: row.phone, address: row.address, taxNumber: row.tin, slipFooter: row.slip_footer,
});

/**
 * Everything the business has, one CSV file each. Only what the database role may read, so no
 * password hashes, session tokens, codes or keys can ever be in it. Numbers stay numbers; every
 * text is quoted and made safe, as in the products download.
 */
/** `dated` files take a period, $1 to $2, or everything when both are null. */
const EXPORT: { name: string; sql: string; dated?: boolean }[] = [
  { name: 'categories.csv', sql: 'select id, name, position, is_default, created_at from category order by position, name, id' },
  {
    name: 'products.csv',
    sql: `select p.id, p.name, c.name as category, p.base_unit, p.is_counted, p.low_at, p.tax_category, p.status, p.created_at, p.updated_at
          from product p left join category c on c.id = p.category_id order by p.created_at, p.id`,
  },
  { name: 'variants.csv', sql: 'select id, product_id, option_values, price, cost, needs_price, retired_at, created_at from variant order by created_at, id' },
  { name: 'units.csv', sql: 'select id, variant_id, name, contains, price, retired_at, created_at from unit order by created_at, id' },
  { name: 'barcodes.csv', sql: 'select code, variant_id, unit_id, created_at from barcode order by created_at, code' },
  {
    name: 'stock.csv',
    sql: `select v.id as variant_id, p.name, v.option_values, coalesce((select sum(m.quantity) from stock_movement m where m.variant_id = v.id), 0)::int as on_hand
          from variant v join product p on p.id = v.product_id order by p.name, v.position, v.id`,
  },
  {
    name: 'stock_movements.csv',
    sql: `select id, variant_id, branch_id, quantity, reason, source_id, note, created_by, device_time, created_at
          from stock_movement order by created_at, id`,
  },
  {
    name: 'sales.csv',
    sql: `select s.id, t.number as till, s.number, s.device_time, s.created_at, p.full_name as by_name, s.is_practice, s.status, s.subtotal,
            s.sale_discount, s.total, s.change, s.credit_return_id, s.credit_amount, s.flags, s.shift_id
          from sale s join till t on t.id = s.till_id left join person p on p.id = s.person_id
          where ($1::timestamptz is null or (s.device_time >= $1 and s.device_time < $2)) order by s.device_time, s.id`,
    dated: true,
  },
  {
    name: 'sale_lines.csv',
    sql: `select id, sale_id, position, variant_id, unit_id, name_at_sale, quantity, base_quantity, unit_price, priced_per, discount, total,
            tax_category, tax_amount, cost_at_sale from sale_line l
          where $1::timestamptz is null or exists (select from sale s where s.id = l.sale_id and s.device_time >= $1 and s.device_time < $2)
          order by sale_id, position`,
    dated: true,
  },
  {
    name: 'payments.csv',
    sql: `select id, sale_id, method, provider, amount, reference, created_at from payment p
          where $1::timestamptz is null or exists (select from sale s where s.id = p.sale_id and s.device_time >= $1 and s.device_time < $2)
          order by created_at, id`,
    dated: true,
  },
  {
    name: 'returns.csv',
    sql: `select r.id, r.original_sale_id, r.shift_id, r.device_time, p.full_name as by_name, r.reason, r.value, r.swap_credit, r.swap_sale_id, r.flags
          from sale_return r left join person p on p.id = r.person_id
          where ($1::timestamptz is null or (r.device_time >= $1 and r.device_time < $2)) order by r.device_time, r.id`,
    dated: true,
  },
  { name: 'return_lines.csv', sql: 'select id, return_id, sale_line_id, quantity, base_quantity, goes_to, value from return_line order by return_id, id' },
  { name: 'refunds.csv', sql: 'select id, return_id, method, amount, reference from return_refund order by created_at, id' },
  {
    name: 'shifts.csv',
    sql: `select s.id, t.number as till, p.full_name as opened_by, s.opening_cash, s.device_time as opened_at,
            c.counted, c.expected as expected_at_count, c.device_time as counted_at,
            z.expected as expected_at_close, z.explanation, z.device_time as closed_at, q.full_name as closed_by
          from shift s join till t on t.id = s.till_id left join person p on p.id = s.opened_by
            left join shift_count c on c.shift_id = s.id left join shift_close z on z.shift_id = s.id
            left join person q on q.id = z.closed_by
          where ($1::timestamptz is null or (coalesce(s.device_time, s.created_at) >= $1 and coalesce(s.device_time, s.created_at) < $2))
          order by s.created_at, s.id`,
    dated: true,
  },
  {
    name: 'cash_movements.csv',
    sql: `select m.id, m.shift_id, m.direction, m.amount, m.reason, p.full_name as by_name, m.device_time
          from cash_movement m left join person p on p.id = m.person_id
          where ($1::timestamptz is null or (m.device_time >= $1 and m.device_time < $2)) order by m.device_time, m.id`,
    dated: true,
  },
  {
    name: 'people.csv',
    sql: `select p.full_name, p.phone, p.email, m.roles, m.status, m.ends_at, m.created_at as joined_at
          from membership m join person p on p.id = m.person_id order by m.created_at, p.id`,
  },
];

/**
 * Figma 9.8: `from` and `to` are shop dates (YYYY-MM-DD, Dar es Salaam), both days included, at most
 * 366 days. Neither is everything; one alone, or a bad date, is refused.
 */
function exportPeriod(from: unknown, to: unknown): { from: Date; to: Date } | null {
  const none = (value: unknown) => value === undefined || value === '';
  if (none(from) && none(to)) return null;
  if (none(from) || none(to)) throw fail('invalid');
  const start = shopDay(from).from;
  const end = shopDay(to).to;
  if (end.getTime() <= start.getTime() || end.getTime() - start.getTime() > 366 * 24 * 3600 * 1000) throw fail('invalid');
  return { from: start, to: end };
}

function cell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return csvText(value.join(' '));
  if (typeof value === 'object') return csvText(JSON.stringify(value));
  return csvText(String(value));
}

async function csvFile(db: pg.PoolClient, entry: { sql: string; dated?: boolean }, period: { from: Date; to: Date } | null = null): Promise<{ data: Buffer; rows: number }> {
  const result = await db.query(entry.sql, entry.dated ? [period?.from ?? null, period?.to ?? null] : []);
  const lines = [result.fields.map((field) => csvText(field.name)).join(',')];
  for (const row of result.rows as Record<string, unknown>[]) lines.push(result.fields.map((field) => cell(row[field.name])).join(','));
  return { data: Buffer.from(`${lines.join('\r\n')}\r\n`, 'utf8'), rows: result.rows.length };
}

@Controller()
export class BusinessController {
  constructor(@Inject(Database) private readonly database: Database) {}

  /** The details printed on the slip. Everyone in the business reads them, so every till prints them. */
  @Get('business')
  async business(@Session() session: Auth): Promise<BusinessDetails> {
    const business = inBusiness(session);
    const { rows } = await this.database.inBusiness(business.id, (db) =>
      db.query<BusinessRow>('select name, phone, address, tin, slip_footer from business'),
    );
    return details(rows[0]!);
  }

  /** A6: the owner changes them. Audited with what they were and what they became. */
  @Put('business')
  @HttpCode(204)
  async changeBusiness(@Body() body: unknown, @Session() session: Auth, @Address() address: string | null): Promise<void> {
    const business = needRight(session, 'run_business');
    const input = check.object(body);
    const after: BusinessRow = {
      name: check.text(input.name, 120),
      phone: nullable(check.optionalPhone)(input.phone ?? null),
      address: optionalText(input.address, 200),
      tin: taxNumber(input.taxNumber),
      slip_footer: optionalText(input.slipFooter, 200),
    };
    await this.database.inBusiness(business.id, async (db) => {
      const { rows } = await db.query<BusinessRow>('select name, phone, address, tin, slip_footer from business');
      const before = rows[0]!;
      await db.query('update business set name = $1, phone = $2, address = $3, tin = $4, slip_footer = $5', [
        after.name, after.phone, after.address, after.tin, after.slip_footer,
      ]);
      await audit(db, {
        action: 'business_changed', personId: session.personId, deviceId: session.deviceId, address, targetId: business.id,
        before: details(before), after: details(after),
      });
    });
  }

  /** A6: the devices that reach the business, and not removed. Owner and managers (they make tills); only the owner removes one. */
  @Get('devices')
  async devices(@Session() session: Auth): Promise<DeviceRow[]> {
    const business = needRight(session, 'set_up_till');
    return this.database.inBusiness(business.id, async (db) => {
      const { rows } = await db.query<{ id: string; name: string | null; system: string | null; till_at: Date | null; last_seen: Date; till_number: number | null; last_sale_at: Date | null }>(
        `select d.id, d.name, d.system, d.till_at, t.number as till_number, greatest(d.created_at, seen.last_seen) as last_seen,
           (select max(s.device_time) from sale s where s.device_id = d.id) as last_sale_at
         from device d left join till t on t.id = d.till_id left join device_last_seen() seen on seen.device_id = d.id
         where d.removed_at is null order by t.number nulls last, d.created_at, d.id`,
      );
      return rows.map((row) => ({
        id: row.id, name: row.name ?? '', system: row.system, tillSince: row.till_number !== null ? (row.till_at?.toISOString() ?? null) : null, lastSeen: row.last_seen.toISOString(), tillNumber: row.till_number,
        lastSaleAt: row.last_sale_at?.toISOString() ?? null, isThisDevice: row.id === session.deviceId,
      }));
    });
  }

  /**
   * A6: removes a device from the business. Its sessions here end at once and its people's keys
   * for offline approvals on it are gone; on its next request it reaches nothing. Sales it still
   * has are refused and kept aside on it. Its till keeps its number, so a new device gets a new
   * till and slip numbers never clash. The owner's own device cannot be removed from itself.
   */
  @Delete('devices/:id')
  @HttpCode(204)
  async removeDevice(@Param('id') param: string, @Body() body: unknown, @Session() session: Auth, @Address() address: string | null): Promise<void> {
    const business = needRight(session, 'run_business');
    const deviceId = check.uuid(param);
    // A body is optional; { confirm: true } removes it even with an open shift.
    const confirm = body !== undefined && body !== null && typeof body === 'object' && Object.keys(body).length > 0
      ? check.object(body).confirm === true : false;
    if (deviceId === session.deviceId) throw fail('not_allowed');
    await this.database.inBusiness(business.id, async (db) => {
      const { rows } = await db.query<{ removed_at: Date | null; name: string | null; till_id: string | null }>(
        'select removed_at, name, till_id from device where id = $1',
        [deviceId],
      );
      if (!rows[0]) throw fail('not_found');
      if (rows[0].removed_at) return;
      // Its till has a shift opened and not closed: its cash is not counted yet. The owner confirms,
      // then counts and closes it from their own device (POST /api/shifts/:id/count and close).
      // Items still waiting on the device cannot be known here; the answer says when it was last seen.
      const { rows: open } = await db.query<{ id: string }>(
        `select s.id from shift s where s.till_id = $1 and not exists (select from shift_close z where z.shift_id = s.id)
         order by s.created_at limit 20`,
        [rows[0].till_id],
      );
      if (open.length && !confirm) {
        throw new ApiException({ code: 'invalid', reason: 'open_shift', shiftIds: open.map((one) => one.id) } as ApiError & { reason: string }, 409);
      }
      await db.query('update device set removed_at = now() where id = $1', [deviceId]);
      await db.query('select device_remove_access($1)', [deviceId]);
      await audit(db, {
        action: 'device_removed', personId: session.personId, deviceId: session.deviceId, address, targetId: deviceId,
        before: { name: rows[0].name, tillId: rows[0].till_id }, after: { confirmed: confirm, openShifts: open.map((one) => one.id) },
      });
    });
  }

  /**
   * Figma 9.8: one file of the download on its own, GET /api/export/:file.csv for EXPORT_FILES. The
   * same rows and the same safe text as in the zip. Owner only, audited.
   */
  @Get('export/:file')
  @Header('cache-control', 'no-store')
  async downloadOne(
    @Param('file') param: string, @Query('from') from: unknown, @Query('to') to: unknown, @Session() session: Auth, @Address() address: string | null,
  ): Promise<StreamableFile> {
    const business = needRight(session, 'run_business');
    const period = exportPeriod(from, to);
    const match = /^([a-z-]+)\.csv$/.exec(param);
    const file = match?.[1] as ExportFile | undefined;
    if (!file || !EXPORT_FILES.includes(file)) throw fail('not_found');
    const entry = EXPORT.find((one) => one.name === `${file.replaceAll('-', '_')}.csv`)!;
    const data = await this.database.inBusiness(business.id, async (db) => {
      // Products, stock and people are always whole.
      const csv = await csvFile(db, entry, entry.dated ? period : null);
      await audit(db, {
        action: 'data_downloaded', personId: session.personId, deviceId: session.deviceId, address,
        after: { what: file, rows: csv.rows, from: period && entry.dated ? from : null, to: period && entry.dated ? to : null },
      });
      return csv.data;
    });
    return new StreamableFile(data, { type: 'text/csv; charset=utf-8', disposition: `attachment; filename="${file}.csv"`, length: data.length });
  }

  /** A6: everything, as CSV files in one zip. Owner only, audited, never kept by a browser cache. */
  @Get('export.zip')
  @Header('cache-control', 'no-store')
  async download(@Session() session: Auth, @Address() address: string | null): Promise<StreamableFile> {
    const business = needRight(session, 'run_business');
    const zip = await this.database.inBusiness(business.id, async (db) => {
      const files = [];
      const counts: Record<string, number> = {};
      for (const one of EXPORT) {
        const file = await csvFile(db, one);
        files.push({ name: one.name, data: file.data });
        counts[one.name] = file.rows;
      }
      await audit(db, { action: 'data_downloaded', personId: session.personId, deviceId: session.deviceId, address, after: { what: 'everything', rows: counts } });
      return storedZip(files);
    });
    return new StreamableFile(zip, { type: 'application/zip', disposition: 'attachment; filename="jumlisha.zip"', length: zip.length });
  }
}
