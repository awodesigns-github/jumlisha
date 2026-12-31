import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { Database } from '../../apps/api/dist/database.js';

// Business A must never read or change anything of business B.
const a = { business: randomUUID(), person: randomUUID(), membership: randomUUID(), product: randomUUID() };
const b = { business: randomUUID(), person: randomUUID(), membership: randomUUID(), product: randomUUID() };
const TABLES = ['business', 'person', 'membership', 'product'] as const;

const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
const database = new Database();

const asA = <T extends pg.QueryResultRow>(sql: string, values: unknown[] = []) =>
  database.inBusiness(a.business, (db) => db.query<T>(sql, values));

beforeAll(async () => {
  for (const [name, one] of Object.entries({ a, b })) {
    await admin.query('insert into business (id, name, kind) values ($1, $2, $3)', [one.business, `Shop ${name}`, 'supermarket']);
    // An email is required since phase 2; the phone is optional and left out.
    await admin.query('insert into person (id, full_name, email) values ($1, $2, $3)', [one.person, `Person ${name}`, `test-${one.person}@example.test`]);
    await admin.query('insert into membership (id, business_id, person_id, roles) values ($1, $2, $3, $4)', [one.membership, one.business, one.person, ['owner']]);
    await admin.query('insert into product (id, business_id, name) values ($1, $2, $3)', [one.product, one.business, `Product ${name}`]);
  }
});

afterAll(async () => {
  for (const table of ['product', 'membership', 'person', 'business'] as const) {
    await admin.query(`delete from ${table} where id = any($1)`, [[a[table], b[table]]]);
  }
  await admin.end();
  await database.onApplicationShutdown();
});

test.each(TABLES)('reads only its own %s', async (table) => {
  const { rows } = await asA<{ id: string }>(`select id from ${table}`);
  expect(rows.map((row) => row.id)).toEqual([a[table]]);
  expect((await asA(`select id from ${table} where id = $1`, [b[table]])).rowCount).toBe(0);
});

test('cannot change, move or take over a product of the other business', async () => {
  expect((await asA(`update product set name = 'Taken' where id = $1`, [b.product])).rowCount).toBe(0);
  // Since migration 017 the app may not update business_id at all; before, row-level security stopped it.
  await expect(asA('update product set business_id = $1 where id = $2', [b.business, a.product])).rejects.toThrow(/permission denied|row-level security/);
  await expect(asA('insert into product (id, business_id, name) values ($1, $2, $3)', [randomUUID(), b.business, 'Planted'])).rejects.toThrow(/row-level security/);
  await expect(asA('delete from product where id = $1', [b.product])).rejects.toThrow(/permission denied/);
  const { rows } = await admin.query('select id, name, business_id from product where business_id = $1', [b.business]);
  expect(rows).toEqual([{ id: b.product, name: 'Product b', business_id: b.business }]);
});

test('can change its own product, so the refusals above mean something', async () => {
  expect((await asA(`update product set name = 'Product a' where id = $1`, [a.product])).rowCount).toBe(1);
});

test('cannot add itself to the other business, or read password hashes', async () => {
  await expect(asA('insert into membership (id, business_id, person_id, roles) values ($1, $2, $3, $4)', [randomUUID(), b.business, a.person, ['owner']])).rejects.toThrow(/permission denied/);
  await expect(asA('select password_hash from person')).rejects.toThrow(/permission denied/);
});

test('the business is forgotten after each transaction, also after a failure', async () => {
  const app = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  try {
    for (const end of ['commit', 'rollback']) {
      await app.query('begin');
      await app.query(`select set_config('app.business_id', $1, true)`, [a.business]);
      expect((await app.query('select id from product')).rowCount).toBe(1);
      await app.query(end);
      expect((await app.query('select id from product')).rowCount).toBe(0);
    }
  } finally {
    await app.end();
  }
});

test('many requests at once never see each other', async () => {
  await Promise.all(
    Array.from({ length: 100 }, async (_, i) => {
      const one = i % 2 ? a : b;
      const { rows } = await database.inBusiness(one.business, (db) => db.query('select id from product'));
      expect(rows).toEqual([{ id: one.product }]);
    }),
  );
});

test('every table has the wall, and the server cannot step around it', async () => {
  const { rows: open } = await admin.query(`
    select relname from pg_class
    where relnamespace = 'public'::regnamespace and relkind in ('r', 'p')
      and relname <> 'schema_migration' and not (relrowsecurity and relforcerowsecurity)`);
  expect(open).toEqual([]);
  const { rows: role } = await admin.query(`
    select rolsuper, rolbypassrls,
      exists (select from pg_class where relowner = pg_roles.oid) as owns_something
    from pg_roles where rolname = 'jumlisha_app'`);
  expect(role).toEqual([{ rolsuper: false, rolbypassrls: false, owns_something: false }]);
});
