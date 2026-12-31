import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, expect, test } from 'vitest';

// Phase 5 security review: backups take the database password from a password file, never the
// command line. backup.sh runs here with stand-ins for pg_dump and pg_restore that write down what
// they were given; no database is touched. The address and password are made up.

const script = fileURLToPath(new URL('../../apps/api/scripts/backup.sh', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'jumlisha-backup-test-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

function standIn(name: string, body: string): void {
  const file = join(work, 'bin', name);
  writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(file, 0o755);
}

test('backup.sh gives pg_dump the password only in a private password file, removed afterwards', () => {
  execFileSync('mkdir', ['-p', join(work, 'bin'), join(work, 'seen')]);
  const seen = join(work, 'seen');
  standIn('pg_dump', `
printf '%s\\n' "$@" > "${seen}/pg_dump.args"
printf '%s' "\${PGPASSWORD:-}" > "${seen}/pg_dump.env"
printf '%s' "\${PGPASSFILE:-}" > "${seen}/pg_dump.passfile"
cp "$PGPASSFILE" "${seen}/passfile.copy"
stat -c '%a' "$PGPASSFILE" > "${seen}/passfile.mode"
ps -eo args > "${seen}/ps.txt"
for a in "$@"; do case "$a" in --file=*) printf 'dump' > "\${a#--file=}";; esac; done`);
  standIn('pg_restore', `printf '%s\\n' "$@" > "${seen}/pg_restore.args"`);

  const password = 'Test-s3cr:et@x%';
  const encoded = encodeURIComponent(password);
  const url = `postgres://backup_user:${encoded}@db.example.invalid:5432/jumlisha?sslmode=require`;
  const folder = join(work, 'backups');
  const out = execFileSync('bash', [script, folder], {
    env: { PATH: `${join(work, 'bin')}:${process.env.PATH}`, BACKUP_DATABASE_URL: url, HOME: work },
    encoding: 'utf8',
  });
  expect(out).toMatch(/^Wrote .*jumlisha-.*\.dump/);

  const args = readFileSync(join(seen, 'pg_dump.args'), 'utf8');
  expect(args).not.toContain(password);
  expect(args).not.toContain(encoded);
  expect(args).toContain('--no-password');
  expect(args).toContain('postgres://backup_user@db.example.invalid:5432/jumlisha?sslmode=require');
  expect(readFileSync(join(seen, 'pg_restore.args'), 'utf8')).not.toContain(encoded);
  expect(readFileSync(join(seen, 'ps.txt'), 'utf8')).not.toContain(encoded);
  expect(readFileSync(join(seen, 'pg_dump.env'), 'utf8')).toBe('');
  // The password file: only this user may read it, the password with : and \ escaped.
  expect(readFileSync(join(seen, 'passfile.mode'), 'utf8').trim()).toBe('600');
  expect(readFileSync(join(seen, 'passfile.copy'), 'utf8')).toBe('*:*:*:backup_user:Test-s3cr\\:et@x%\n');
  // Removed when the script ends.
  expect(existsSync(readFileSync(join(seen, 'pg_dump.passfile'), 'utf8'))).toBe(false);
  // The backup is in place, and private.
  const files = readdirSync(folder);
  expect(files).toHaveLength(1);
  expect(files[0]).toMatch(/^jumlisha-\d{4}-\d{2}-\d{2}T\d{6}Z\.dump$/);
});

test('backup.sh refuses to run without an address', () => {
  let status = 0;
  try {
    execFileSync('bash', [script, join(work, 'none')], { env: { PATH: process.env.PATH, HOME: work }, stdio: 'pipe' });
  } catch (error) {
    status = (error as { status: number }).status;
  }
  expect(status).toBe(2);
});
