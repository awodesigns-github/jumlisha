import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

// Decision 3 of phase 1: the outbox lets anyone read sign-in codes, so production refuses it.
const root = fileURLToPath(new URL('../../', import.meta.url));

test('the server will not start with SMS_OUTBOX=1 and NODE_ENV=production', async () => {
  const server = spawn(process.execPath, ['apps/api/dist/main.js'], {
    cwd: root,
    env: { ...process.env, NODE_ENV: 'production', SMS_OUTBOX: '1', PORT: '0' },
    stdio: 'ignore',
  });
  const code = await new Promise<number | null>((resolve) => {
    const timer = setTimeout(() => {
      server.kill();
      resolve(null);
    }, 15_000);
    server.once('exit', (exit) => {
      clearTimeout(timer);
      resolve(exit);
    });
  });
  expect(code).not.toBeNull();
  expect(code).not.toBe(0);
});
