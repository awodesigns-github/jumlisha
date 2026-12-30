import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    baseUrl: string;
  }
}

const root = fileURLToPath(new URL('../../', import.meta.url));

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => (typeof address === 'object' && address ? resolve(address.port) : reject(new Error('No port'))));
    });
  });
}

/**
 * Builds the shared package and the server, starts the server with the SMS outbox on a free
 * port, and gives the tests its address. PEOPLE_NO_BUILD=1 uses the build that is already there.
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  if (!process.env.DATABASE_URL || !process.env.ADMIN_DATABASE_URL) {
    throw new Error('Set DATABASE_URL and ADMIN_DATABASE_URL, for example in .env. See .env.example.');
  }
  if (process.env.PEOPLE_NO_BUILD !== '1') {
    const tsc = `${root}node_modules/.bin/tsc`;
    execFileSync(tsc, ['-p', 'packages/shared'], { cwd: root, stdio: 'inherit' });
    execFileSync(tsc, ['-p', 'apps/api'], { cwd: root, stdio: 'inherit' });
  }
  const port = await freePort();
  const log: string[] = [];
  const server: ChildProcess = spawn(process.execPath, ['apps/api/dist/main.js'], {
    cwd: root,
    env: {
      ...process.env,
      SMS_OUTBOX: '1',
      NODE_ENV: 'test',
      PORT: String(port),
      HOST: '127.0.0.1',
      // Each test client sends its own made-up network address, so the limits per address
      // are tested on purpose and never hit by accident.
      TRUST_PROXY: '1',
      OFFLINE_TRIAL: '',
      // No real email from a test, not even to TEST_EMAIL: every message stays in the outbox.
      SMTP_URL: '',
      MAIL_FROM: '',
      TEST_EMAIL: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const keep = (chunk: Buffer) => {
    log.push(chunk.toString());
    if (log.length > 200) log.shift();
  };
  server.stdout?.on('data', keep);
  server.stderr?.on('data', keep);
  if (process.env.PEOPLE_SERVER_LOG === '1') server.stderr?.pipe(process.stderr);

  const baseUrl = `http://127.0.0.1:${port}`;
  const started = Date.now();
  for (;;) {
    if (server.exitCode !== null) throw new Error(`The server stopped while starting:\n${log.join('')}`);
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) break;
    } catch {
      // Not listening yet.
    }
    if (Date.now() - started > 30_000) {
      server.kill();
      throw new Error(`The server did not answer /api/health within 30 seconds:\n${log.join('')}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  project.provide('baseUrl', baseUrl);

  return async () => {
    if (server.exitCode === null) {
      server.kill('SIGTERM');
      await new Promise((resolve) => server.once('exit', resolve));
    }
  };
}
