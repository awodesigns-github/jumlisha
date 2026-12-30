import { spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { type Member } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  Client, type Person, addStaff, admin, cleanUp, expectRefused, lastCode, membershipStatus, randomEmail, registerOwner,
  rememberAddress, strongPassword,
} from './helpers.js';

// Behaviour the security review of phase 1 asked for.

let owner: Person;

beforeAll(async () => {
  owner = await registerOwner();
});
afterAll(cleanUp);

const startRegister = (client: Client, email: string) =>
  client.post('/register/start', { fullName: 'Test Mpya', email, language: 'en' });

describe('two owners removing each other at the same moment', () => {
  test('always leave one active owner, and one of the two is refused', async () => {
    // A business of its own, so a failure here cannot leave the other tests without an owner.
    const owner = await registerOwner();
    const second = await addStaff(owner, ['owner']);
    expect((await owner.client.post(`/people/${second.membershipId}/confirm`, { password: owner.password })).status).toBe(200);
    expect((await second.client.post('/business', { businessId: owner.me.current!.id })).status).toBe(200);
    const first = (await owner.client.get<Member[]>('/people')).body.find((one) => one.isYou)!.id;
    const owners = [
      { client: owner.client, membershipId: first },
      { client: second.client, membershipId: second.membershipId },
    ];

    for (let round = 1; round <= 10; round += 1) {
      const answers = await Promise.all([
        owners[0]!.client.put(`/people/${owners[1]!.membershipId}/roles`, { roles: [] }),
        owners[1]!.client.put(`/people/${owners[0]!.membershipId}/roles`, { roles: [] }),
      ]);
      const states = await Promise.all(owners.map((one) => membershipStatus(one.membershipId)));
      const active = states.filter((state) => state.status === 'active' && state.roles.includes('owner')).length;
      expect({ round, active: active >= 1, refused: answers.some((answer) => answer.status !== 200) }).toEqual({
        round, active: true, refused: true,
      });
      // The one still active gives the owner role back to the other, for the next round.
      const keeper = owners[states.findIndex((state) => state.status === 'active')]!;
      const other = owners.find((one) => one !== keeper)!;
      if (states.every((state) => state.status === 'active')) continue;
      expect((await keeper.client.put(`/people/${other.membershipId}/roles`, { roles: ['owner'] })).status).toBe(200);
    }
  });
});

describe('the code limit per network address', () => {
  test('counts register/start answered email_in_use, so the answer is hidden after the limit', async () => {
    const client = new Client();
    // 30 an hour from one address, half of them for an email that has an account.
    for (let i = 1; i <= 30; i += 1) {
      const answer = await startRegister(client, i % 2 === 0 ? owner.email : randomEmail());
      expect([200, 409]).toContain(answer.status);
    }
    expectRefused(await startRegister(client, owner.email), 429, 'too_many_codes');
    expectRefused(await startRegister(client, randomEmail()), 429, 'too_many_codes');
  });

  test('IPv6 addresses in one /64 share one limit', async () => {
    const hex = () => randomInt(0, 0x10000).toString(16);
    const prefix = `2001:db8:${hex()}:${hex()}`;
    rememberAddress(`${prefix}::/64`);
    for (let i = 1; i <= 30; i += 1) {
      const answer = await startRegister(new Client(undefined, `${prefix}::${i.toString(16)}`), randomEmail());
      expect({ i, status: answer.status }).toEqual({ i, status: 200 });
    }
    expectRefused(await startRegister(new Client(undefined, `${prefix}::ffff`), randomEmail()), 429, 'too_many_codes');
    expectRefused(await startRegister(new Client(undefined, `${prefix}:1:2:3:4`), randomEmail()), 429, 'too_many_codes');
    // Another /64 is not affected.
    const elsewhere = `2001:db8:${hex()}:${hex()}`;
    rememberAddress(`${elsewhere}::/64`);
    expect((await startRegister(new Client(undefined, `${elsewhere}::1`), randomEmail())).status).toBe(200);
  });

  test.each(['not-an-address', '999.1.1.1', '1.2.3.4, ::zz', '', ',,,', '[::1]:80', 'x'.repeat(300)])(
    'a malformed X-Forwarded-For %j gives no server fault',
    async (header) => {
      const client = new Client(undefined, header);
      const register = await startRegister(client, randomEmail());
      expect(register.status).toBeLessThan(500);
      const signIn = await client.post('/sign-in', { login: owner.email, password: strongPassword(), deviceId: client.deviceId });
      expect(signIn.status).toBeLessThan(500);
    },
  );
});

describe('an onboarding helper attached later', () => {
  test('needs an end time, keeps it, and loses it when the role is taken away', async () => {
    const person = await addStaff(owner, ['cashier']);
    const path = `/people/${person.membershipId}/roles`;
    expectRefused(await owner.client.put(path, { roles: ['cashier', 'onboarding_helper'] }), 400, 'invalid');
    expectRefused(
      await owner.client.put(path, { roles: ['cashier', 'onboarding_helper'], endsAt: new Date(Date.now() - 60_000).toISOString() }),
      400,
      'invalid',
    );
    expect(await membershipStatus(person.membershipId)).toEqual({ status: 'active', roles: ['cashier'] });

    const endsAt = new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString();
    const attached = await owner.client.put<Member>(path, { roles: ['cashier', 'onboarding_helper'], endsAt });
    expect(attached.status).toBe(200);
    expect(attached.body).toMatchObject({ roles: ['cashier', 'onboarding_helper'], endsAt });
    const stored = await admin.query<{ ends_at: Date | null }>('select ends_at from membership where id = $1', [person.membershipId]);
    expect(stored.rows[0]!.ends_at?.toISOString()).toBe(endsAt);

    const detached = await owner.client.put<Member>(path, { roles: ['cashier'] });
    expect(detached.status).toBe(200);
    expect(detached.body.endsAt).toBeNull();
    const cleared = await admin.query<{ ends_at: Date | null }>('select ends_at from membership where id = $1', [person.membershipId]);
    expect(cleared.rows[0]!.ends_at).toBeNull();
  });
});

describe('a form-encoded body', () => {
  const form = 'application/x-www-form-urlencoded';

  test('is refused by register/finish, and the code still works afterwards', async () => {
    const client = new Client();
    const email = randomEmail();
    const start = await client.post<{ challengeId: string }>('/register/start', { fullName: 'Test Fomu', email, language: 'en' });
    const code = await lastCode(email);
    const fields = new URLSearchParams({
      challengeId: start.body.challengeId, code, password: strongPassword(), businessName: 'Test Fomu', businessKind: 'supermarket', deviceId: client.deviceId,
    });
    expect(await client.raw('POST', '/register/finish', fields.toString(), form)).toEqual({ status: 415, body: { code: 'invalid' } });
    expect((await admin.query('select from person where email = $1', [email])).rowCount).toBe(0);
    expect((await client.post('/codes/check', { challengeId: start.body.challengeId, code })).status).toBe(204);
  });

  test('is refused by POST /invitations, and no invitation is made', async () => {
    const contact = randomEmail();
    const fields = new URLSearchParams({ contact, roles: 'cashier' });
    expect(await owner.client.raw('POST', '/invitations', fields.toString(), form)).toEqual({ status: 415, body: { code: 'invalid' } });
    expect((await admin.query('select from invitation where contact = $1', [contact])).rowCount).toBe(0);
  });
});

describe('the SMS outbox', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));

  async function exitCode(env: Record<string, string | undefined>): Promise<number | null> {
    const server = spawn(process.execPath, ['apps/api/dist/main.js'], { cwd: root, env: env as NodeJS.ProcessEnv, stdio: 'ignore' });
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        server.kill();
        resolve(null);
      }, 15_000);
      server.once('exit', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
  }

  test('is refused when NODE_ENV is not set', async () => {
    const env: Record<string, string | undefined> = { ...process.env, SMS_OUTBOX: '1', PORT: '0' };
    delete env.NODE_ENV;
    const code = await exitCode(env);
    expect(code).not.toBeNull();
    expect(code).not.toBe(0);
  });

  test.each(['staging', 'Production', ''])('is refused when NODE_ENV is %j', async (value) => {
    const code = await exitCode({ ...process.env, SMS_OUTBOX: '1', PORT: '0', NODE_ENV: value });
    expect(code).not.toBeNull();
    expect(code).not.toBe(0);
  });
});
