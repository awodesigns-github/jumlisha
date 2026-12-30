// Runs each new file in apps/api/migrations once, in order.
import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';

const { ADMIN_DATABASE_URL, DATABASE_URL } = process.env;
if (!ADMIN_DATABASE_URL || !DATABASE_URL) throw new Error('Set ADMIN_DATABASE_URL and DATABASE_URL. See .env.example.');

const folder = new URL('../apps/api/migrations/', import.meta.url);
const db = new pg.Client({ connectionString: ADMIN_DATABASE_URL });
await db.connect();
try {
  // Two migrations at the same moment wait for each other.
  await db.query('select pg_advisory_lock(72150)');
  await db.query('create table if not exists schema_migration (name text primary key, run_at timestamptz not null default now())');
  const done = new Set((await db.query('select name from schema_migration')).rows.map((row) => row.name));

  for (const name of (await readdir(folder)).filter((file) => file.endsWith('.sql')).sort()) {
    if (done.has(name)) continue;
    await db.query('begin');
    try {
      await db.query(await readFile(new URL(name, folder), 'utf8'));
      await db.query('insert into schema_migration (name) values ($1)', [name]);
      await db.query('commit');
    } catch (error) {
      await db.query('rollback');
      throw error;
    }
    console.log(`Ran ${name}`);
  }

  // The password comes from the settings, never from a migration file.
  const app = new URL(DATABASE_URL);
  if (app.username !== 'jumlisha_app') throw new Error('DATABASE_URL must use jumlisha_app');
  await db.query(`alter role jumlisha_app login password ${db.escapeLiteral(decodeURIComponent(app.password))}`);
} finally {
  await db.end();
}
