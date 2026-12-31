import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { type ImportBatch, type ImportProblem, type ImportResult, type ImportRow, readBarcode } from '@jumlisha/shared';
import type pg from 'pg';
import { Database } from '../database.js';
import { fail } from '../common/errors.js';
import * as check from '../common/validate.js';
import { Address, type Auth, Session, needRight } from '../auth/session.js';
import { audit } from '../people/me.js';
import { list, whole } from '../products/products.js';
import { refuse } from '../selling/sale-check.js';
import { MAX_STOCK, MAX_WHOLE, branchOf } from './common.js';

/** stock.ts: at most 10,000 rows and 5 MB. main.ts lets this one address take 5 MB. */
export const IMPORT_ROWS_MAX = 10_000;
export const IMPORT_BYTES_MAX = '5mb';
const NAME_MAX = 120;
const CATEGORY_MAX = 60;
/** A cell longer than this is never a name, a price or a code. */
const CELL_MAX = 1000;
const FIELDS = ['name', 'price', 'cost', 'barcode', 'category', 'stock'] as const;

type Cells = Omit<ImportRow, 'row'>;

/** A row ready to come in. */
interface Good {
  row: number;
  name: string;
  price: number;
  cost: number | null;
  barcode: string | null;
  category: string | null;
  stock: number;
}

// ---- Reading the cells, as data only ----

/** Every control character and run of spaces becomes one space. */
// eslint-disable-next-line no-control-regex -- control characters are what it looks for.
const plain = (value: string | undefined): string => (value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\s]+/g, ' ').trim();

/** Whole shillings as people write them: "2,500", "2 500", "TSh 2500" or "2500.00". */
function wholeNumber(value: string): number | 'not_whole' {
  const text = value.replace(/[\s,]/g, '').replace(/^tsh/i, '');
  const match = /^(\d+)(?:\.0*)?$/.exec(text);
  if (!match) return 'not_whole';
  const number = Number(match[1]);
  return Number.isSafeInteger(number) && number <= MAX_WHOLE ? number : 'not_whole';
}

/** One problem for each row, the first one found. */
function readRow(row: number, cells: Cells): Good | ImportProblem {
  if (FIELDS.some((field) => (cells[field] ?? '').length > CELL_MAX)) return 'too_long';
  const name = plain(cells.name);
  if (name === '') return 'name_missing';
  const category = plain(cells.category);
  if (name.length > NAME_MAX || category.length > CATEGORY_MAX) return 'too_long';
  const priceText = plain(cells.price);
  if (priceText === '') return 'price_missing';
  const price = wholeNumber(priceText);
  if (price === 'not_whole') return 'price_not_whole';
  const costText = plain(cells.cost);
  const cost = costText === '' ? null : wholeNumber(costText);
  if (cost === 'not_whole') return 'price_not_whole';
  const stockText = plain(cells.stock);
  const stock = stockText === '' ? 0 : wholeNumber(stockText);
  // More than ten million is a typing mistake, so it waits like a number that is not whole.
  if (stock === 'not_whole' || stock > MAX_STOCK) return 'stock_not_whole';
  const code = plain(cells.barcode);
  const barcode = code === '' ? null : readBarcode(code);
  if (code !== '' && !barcode) return 'barcode_invalid';
  return { row, name, price, cost, barcode, category: category || null, stock };
}

function readCells(value: unknown): Cells {
  const input = check.object(value);
  const cells: Cells = { name: '', price: '' };
  for (const field of FIELDS) {
    const one = input[field];
    if (one === undefined || one === null) continue;
    // Text only: a barcode sent as a number has already lost its leading 0.
    if (typeof one !== 'string') throw fail('invalid');
    cells[field] = one;
  }
  return cells;
}

/** A cell of a download: a text that starts with = + - @, a tab or a return cannot run as a formula. */
export function csvText(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

@Controller()
export class ImportsController {
  constructor(@Inject(Database) private readonly database: Database) {}

  // ---- A2 Bring the old product list ----

  /**
   * Good rows come in as products, in the default category or the one named (made when missing),
   * with an import movement when stock is given. Rows with a problem wait. The same import again
   * answers the same.
   */
  @Post('imports')
  @HttpCode(200)
  async add(@Body() body: unknown, @Session() session: Auth, @Address() address: string | null): Promise<ImportResult> {
    const business = needRight(session, 'import_list');
    const input = check.object(body);
    const id = check.uuid(input.id);
    const fileName = check.text(input.fileName, 200);
    const rawMapping = check.object(input.mapping);
    if (Object.keys(rawMapping).length > 100) throw fail('invalid');
    const mapping = Object.fromEntries(Object.entries(rawMapping).map(([key, value]) => [check.text(key, 200), check.text(value, 50)]));
    const rows = list(input.rows, IMPORT_ROWS_MAX).map((item) => {
      const one = check.object(item);
      return { row: whole(one.row, 1), cells: readCells(one) };
    });
    if (new Set(rows.map((one) => one.row)).size !== rows.length) throw fail('invalid');

    return this.database.inBusiness(business.id, async (db) => {
      const added = await db.query(
        `insert into import_batch (id, business_id, file_name, mapping, created_by, device_id)
         values ($1, current_business(), $2, $3, $4, $5) on conflict do nothing`,
        [id, fileName, JSON.stringify(mapping), session.personId, session.deviceId],
      );
      if (!added.rowCount) {
        const mine = await db.query('select from import_batch where id = $1 and created_by = $2', [id, session.personId]);
        if (!mine.rowCount) throw fail('invalid', 409);
        return this.result(db, id);
      }
      // One import at a time in a business, so two cannot both take the same new barcode.
      await db.query('select pg_advisory_xact_lock(72170, hashtext(current_business()::text))');
      const read = rows.map((one) => ({ ...one, read: readRow(one.row, one.cells) }));
      const codes = read.flatMap((one) => (typeof one.read === 'object' && one.read.barcode ? [one.read.barcode] : []));
      const inUse = new Set(
        (await db.query<{ code: string }>('select code from barcode where code = any($1)', [codes])).rows.map((one) => one.code),
      );
      const seen = new Map<string, number>();
      for (const code of codes) seen.set(code, (seen.get(code) ?? 0) + 1);
      const decided = read.map((one) => {
        let outcome = one.read;
        // Two rows with one code: which is right is not known, so both wait.
        if (typeof outcome === 'object' && outcome.barcode && (seen.get(outcome.barcode) ?? 0) > 1) outcome = 'barcode_twice_in_file';
        else if (typeof outcome === 'object' && outcome.barcode && inUse.has(outcome.barcode)) outcome = 'barcode_in_use';
        return { row: one.row, cells: one.cells, outcome };
      });
      const good = decided.flatMap((one) => (typeof one.outcome === 'object' ? [one.outcome] : []));
      const productIds = await this.bringIn(db, session, id, good);
      await db.query(
        `insert into import_row (business_id, batch_id, file_row, cells, problem, product_id)
         select current_business(), $1, r, c::jsonb, p, i from unnest($2::integer[], $3::text[], $4::text[], $5::uuid[]) as s(r, c, p, i)`,
        [
          id,
          decided.map((one) => one.row),
          decided.map((one) => JSON.stringify(one.cells)),
          decided.map((one) => (typeof one.outcome === 'string' ? one.outcome : null)),
          decided.map((one) => (typeof one.outcome === 'object' ? productIds.get(one.row)! : null)),
        ],
      );
      await audit(db, {
        action: 'import', personId: session.personId, deviceId: session.deviceId, address, targetId: id,
        after: { fileName, rows: rows.length, added: good.length },
      });
      return this.result(db, id);
    });
  }

  /** Adds the products of good rows, with their category, barcode and stock. Answers row → product. */
  private async bringIn(db: pg.PoolClient, session: Auth, batchId: string, good: Good[]): Promise<Map<number, string>> {
    const out = new Map<number, string>();
    if (good.length === 0) return out;
    const { rows: known } = await db.query<{ id: string; name: string; is_default: boolean }>('select id, name, is_default from category');
    const categories = new Map(known.map((one) => [one.name.toLowerCase(), one.id]));
    const fallback = known.find((one) => one.is_default)!.id;
    for (const name of new Set(good.flatMap((one) => (one.category ? [one.category] : [])))) {
      if (categories.has(name.toLowerCase())) continue;
      const categoryId = crypto.randomUUID();
      await db.query(
        `insert into category (id, business_id, name, position, created_by, device_id, import_id)
         values ($1, current_business(), $2, (select coalesce(max(position) + 1, 0) from category), $3, $4, $5)`,
        [categoryId, name, session.personId, session.deviceId, batchId],
      );
      categories.set(name.toLowerCase(), categoryId);
    }
    const products = good.map((one) => ({
      ...one,
      productId: crypto.randomUUID(),
      variantId: crypto.randomUUID(),
      categoryId: one.category ? categories.get(one.category.toLowerCase())! : fallback,
    }));
    await db.query(
      `insert into product (id, business_id, name, category_id, status, created_by, device_id, import_id)
       select i, current_business(), n, c, 'ready', $4, $5, $6 from unnest($1::uuid[], $2::text[], $3::uuid[]) as s(i, n, c)`,
      [products.map((one) => one.productId), products.map((one) => one.name), products.map((one) => one.categoryId), session.personId, session.deviceId, batchId],
    );
    await db.query(
      `insert into variant (id, business_id, product_id, price, cost, created_by, device_id)
       select i, current_business(), p, pr, co, $5, $6 from unnest($1::uuid[], $2::uuid[], $3::integer[], $4::integer[]) as s(i, p, pr, co)`,
      [products.map((one) => one.variantId), products.map((one) => one.productId), products.map((one) => one.price), products.map((one) => one.cost), session.personId, session.deviceId],
    );
    const coded = products.filter((one) => one.barcode);
    await db.query(
      `insert into barcode (id, business_id, code, variant_id, created_by, device_id)
       select gen_random_uuid(), current_business(), c, v, $3, $4 from unnest($1::text[], $2::uuid[]) as s(c, v)`,
      [coded.map((one) => one.barcode), coded.map((one) => one.variantId), session.personId, session.deviceId],
    );
    const stocked = products.filter((one) => one.stock !== 0);
    if (stocked.length) {
      const branchId = await branchOf(db, session.deviceId);
      await db.query(
        `insert into stock_movement (id, business_id, branch_id, variant_id, quantity, reason, source_id, created_by, device_id, device_time)
         select gen_random_uuid(), current_business(), $3, v, q, 'import', $4, $5, $6, now()
         from unnest($1::uuid[], $2::integer[]) as s(v, q)`,
        [stocked.map((one) => one.variantId), stocked.map((one) => one.stock), branchId, batchId, session.personId, session.deviceId],
      );
    }
    for (const one of products) out.set(one.row, one.productId);
    return out;
  }

  private async result(db: pg.PoolClient, batchId: string): Promise<ImportResult> {
    const { rows } = await db.query<{ file_row: number; cells: Cells; problem: ImportProblem | null }>(
      'select file_row, cells, problem from import_row where batch_id = $1 order by file_row',
      [batchId],
    );
    return {
      id: batchId,
      added: rows.filter((one) => one.problem === null).length,
      waiting: rows.flatMap((one) => (one.problem ? [{ row: one.file_row, problem: one.problem, values: { row: one.file_row, ...one.cells } }] : [])),
    };
  }

  @Get('imports')
  async batches(@Session() session: Auth): Promise<ImportBatch[]> {
    const business = needRight(session, 'import_list');
    return this.database.inBusiness(business.id, async (db) => {
      const { rows } = await db.query<{ id: string; file_name: string; added: number; waiting: number; created_at: Date; undone_at: Date | null; sold: boolean }>(
        `select b.id, b.file_name, b.created_at, b.undone_at,
           (select count(*) from import_row r where r.batch_id = b.id and r.problem is null)::integer as added,
           (select count(*) from import_row r where r.batch_id = b.id and r.problem is not null)::integer as waiting,
           exists (select from sale s where not s.is_practice) as sold
         from import_batch b order by b.created_at desc, b.id`,
      );
      return rows.map((row) => ({
        id: row.id, fileName: row.file_name, added: row.added, waiting: row.waiting, createdAt: row.created_at.toISOString(),
        undoneAt: row.undone_at?.toISOString() ?? null, canUndo: row.undone_at === null && !row.sold,
      }));
    });
  }

  /** The rows of an import that still wait in "Needs a look". */
  @Get('imports/:id/waiting')
  async waiting(@Param('id') param: string, @Session() session: Auth): Promise<ImportResult['waiting']> {
    const business = needRight(session, 'import_list');
    const batchId = check.uuid(param);
    return this.database.inBusiness(business.id, async (db) => {
      const known = await db.query('select from import_batch where id = $1', [batchId]);
      if (!known.rowCount) throw fail('not_found');
      return (await this.result(db, batchId)).waiting;
    });
  }

  /** Fix one waiting row and bring it in. A row already in answers the same. */
  @Post('imports/:id/rows/:row')
  @HttpCode(200)
  async fixRow(@Param('id') param: string, @Param('row') rowParam: string, @Body() body: unknown, @Session() session: Auth): Promise<ImportResult> {
    const business = needRight(session, 'import_list');
    const batchId = check.uuid(param);
    if (!/^[1-9]\d{0,5}$/.test(rowParam)) throw fail('invalid');
    const row = Number(rowParam);
    const input = check.object(body);
    if (input.row !== undefined && input.row !== row) throw fail('invalid');
    const cells = readCells(input);
    return this.database.inBusiness(business.id, async (db) => {
      // One change to an import at a time; undo locks the same row in import_undo.
      await db.query('select pg_advisory_xact_lock(72170, hashtext(current_business()::text))');
      const { rows: batches } = await db.query<{ undone_at: Date | null }>('select undone_at from import_batch where id = $1', [batchId]);
      if (!batches[0]) throw fail('not_found');
      if (batches[0].undone_at) throw refuse('invalid', 'import_undone', 409);
      const { rows } = await db.query<{ problem: ImportProblem | null }>(
        'select problem from import_row where batch_id = $1 and file_row = $2 for update',
        [batchId, row],
      );
      if (!rows[0]) throw fail('not_found');
      if (rows[0].problem === null) return this.result(db, batchId);
      let outcome = readRow(row, cells);
      if (typeof outcome === 'object' && outcome.barcode) {
        const used = await db.query('select from barcode where code = $1', [outcome.barcode]);
        if (used.rowCount) outcome = 'barcode_in_use';
      }
      if (typeof outcome === 'string') {
        await db.query('update import_row set cells = $3, problem = $4 where batch_id = $1 and file_row = $2', [batchId, row, JSON.stringify(cells), outcome]);
      } else {
        const ids = await this.bringIn(db, session, batchId, [outcome]);
        await db.query(
          'update import_row set cells = $3, problem = null, product_id = $4, fixed_at = now() where batch_id = $1 and file_row = $2',
          [batchId, row, JSON.stringify(cells), ids.get(row)],
        );
      }
      return this.result(db, batchId);
    });
  }

  /**
   * Removes everything the import added and adds nothing to the stock history. Refused after the
   * first real sale, and when something was recorded against its products since. Undone already
   * answers the same.
   */
  @Post('imports/:id/undo')
  @HttpCode(204)
  async undo(@Param('id') param: string, @Session() session: Auth, @Address() address: string | null): Promise<void> {
    const business = needRight(session, 'import_list');
    const batchId = check.uuid(param);
    await this.database.inBusiness(business.id, async (db) => {
      await db.query('select pg_advisory_xact_lock(72170, hashtext(current_business()::text))');
      const { rows } = await db.query<{ outcome: string }>('select import_undo($1, $2) as outcome', [batchId, session.personId]);
      const outcome = rows[0]!.outcome;
      if (outcome === 'not_found') throw fail('not_found');
      if (outcome === 'real_sale') throw refuse('not_allowed', 'real_sale', 409);
      if (outcome === 'in_use') throw refuse('not_allowed', 'in_use', 409);
      if (outcome === 'done') {
        await audit(db, { action: 'import_undone', personId: session.personId, deviceId: session.deviceId, address, targetId: batchId });
      }
    });
  }

  // ---- The download: owner only ----

  /** The product list, one line for each variant. Barcodes are quoted text, so a leading 0 stays. */
  @Get('products/export.csv')
  @Header('content-type', 'text/csv; charset=utf-8')
  @Header('content-disposition', 'attachment; filename="products.csv"')
  @Header('cache-control', 'no-store')
  async download(@Session() session: Auth, @Address() address: string | null): Promise<string> {
    const business = needRight(session, 'run_business');
    return this.database.inBusiness(business.id, async (db) => {
      const { rows } = await db.query<{
        name: string; options: Record<string, string>; category: string; price: number; cost: number | null; codes: string[]; stock: string; status: string;
      }>(
        `select p.name, v.option_values as options, c.name as category, v.price, v.cost, p.status,
           coalesce(array(select b.code from barcode b where b.variant_id = v.id and b.unit_id is null order by b.created_at, b.code), '{}') as codes,
           coalesce((select sum(m.quantity) from stock_movement m where m.variant_id = v.id), 0)::text as stock
         from product p join variant v on v.product_id = p.id join category c on c.id = p.category_id
         where v.retired_at is null order by c.position, c.name, p.name, p.id, v.position, v.id`,
      );
      const lines = [['Name', 'Options', 'Category', 'Price', 'Cost', 'Barcode', 'Stock', 'Status'].map(csvText).join(',')];
      for (const row of rows) {
        const options = Object.entries(row.options).map(([key, value]) => `${key}: ${value}`).join('; ');
        lines.push([
          csvText(row.name), csvText(options), csvText(row.category), String(row.price), row.cost === null ? '' : String(row.cost),
          csvText(row.codes.join(' ')), row.stock, csvText(row.status),
        ].join(','));
      }
      await audit(db, { action: 'data_downloaded', personId: session.personId, deviceId: session.deviceId, address, after: { what: 'products', rows: rows.length } });
      return `${lines.join('\r\n')}\r\n`;
    });
  }
}
