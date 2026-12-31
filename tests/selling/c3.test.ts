import { randomUUID } from 'node:crypto';
import { CODE_AGAIN_SECONDS, type CodeSent, type Me, type PasswordResetStarted } from '@jumlisha/shared';
import { afterAll, describe, expect, test } from 'vitest';
import {
  Client, admin, baseUrl, cleanUp, expectRefused, invite, lastCode, randomEmail, randomPhone, registerByInvitation, registerOwner, signIn,
  signInOn, strongPassword, wrongCode,
} from './helpers.js';

// Journey C3: a forgotten password, a new code after 60 seconds, declining an invitation and
// signing out everywhere. Added by Joseph on 31 December 2026.

afterAll(cleanUp);

const forgot = (client: Client, login: string) => client.post<PasswordResetStarted>('/password/forgot', { login, language: 'en' });

async function outboxStatus(to: string): Promise<number> {
  return (await fetch(`${baseUrl()}/api/test/outbox?to=${encodeURIComponent(to)}`)).status;
}

/** The code stored for a challenge was sent this long ago, as if time passed. */
async function age(challengeId: string, seconds: number): Promise<void> {
  await admin.query(`update sign_in_code set sent_at = now() - make_interval(secs => $2) where id = $1`, [challengeId, seconds]);
}

const median = (values: number[]) => [...values].sort((x, y) => x - y)[Math.floor(values.length / 2)]!;

describe('forgotten password', () => {
  test('answers the same with and without an account, in the body and roughly the time', async () => {
    const owner = await registerOwner();
    const withAccount: number[] = [];
    const without: number[] = [];
    const bodies: unknown[] = [];
    // Four of each, mixed, from different addresses. Five is the limit for one contact.
    for (let i = 0; i < 4; i++) {
      for (const [login, times] of [[owner.email, withAccount], [randomEmail(), without]] as const) {
        const started = performance.now();
        const answer = await forgot(new Client(), login);
        times.push(performance.now() - started);
        expect(answer.status).toBe(200);
        expect(Object.keys(answer.body)).toEqual(['challengeId']);
        expect(answer.body.challengeId).toMatch(/^[0-9a-f-]{36}$/);
        bodies.push(answer.cookie);
      }
    }
    expect(bodies.every((cookie) => cookie === undefined)).toBe(true);
    console.log(`forgot: with an account ${withAccount.map(Math.round)} ms, without ${without.map(Math.round)} ms`);
    expect(Math.abs(median(withAccount) - median(without))).toBeLessThan(Math.max(50, median(without)));

    // A phone with an account and one without answer the same too.
    for (const login of [owner.phone!, randomPhone()]) {
      const answer = await forgot(new Client(), login);
      expect([answer.status, Object.keys(answer.body)]).toEqual([200, ['challengeId']]);
    }
  });

  test('a code goes only to a real account, and a reset without one never works', async () => {
    const nobody = randomEmail();
    const started = await forgot(new Client(), nobody);
    expect(started.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await outboxStatus(nobody)).toBe(404);
    for (const code of ['000000', '123456']) {
      const answer = await new Client().post('/password/reset', { challengeId: started.body.challengeId, code, password: strongPassword(), deviceId: randomUUID() });
      expect(answer.status).toBeGreaterThanOrEqual(400);
      expect(answer.cookie ?? undefined).toBeUndefined();
    }
  });

  test('a new password ends every other session, signs this device in, and the old password stops working', async () => {
    const owner = await registerOwner();
    const second = await signInOn(randomUUID(), owner);
    expect((await second.get('/me')).status).toBe(200);
    const phone = new Client();
    const started = await forgot(phone, owner.email);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const code = await lastCode(owner.email);

    expectRefused(await phone.post('/password/reset', { challengeId: started.body.challengeId, code: wrongCode(code), password: strongPassword(), deviceId: phone.deviceId }), 400, 'wrong_code');
    expectRefused(await phone.post('/password/reset', { challengeId: started.body.challengeId, code, password: 'short', deviceId: phone.deviceId }), 400, 'weak_password');
    // Nothing changed yet.
    expect((await owner.client.get('/me')).status).toBe(200);

    const password = strongPassword();
    const reset = await phone.post<Me>('/password/reset', { challengeId: started.body.challengeId, code, password, deviceId: phone.deviceId });
    expect(reset.status, JSON.stringify(reset.body)).toBe(200);
    expect(reset.body.person.id).toBe(owner.me.person.id);
    expect((await phone.get('/me')).status).toBe(200);
    for (const old of [owner.client, second]) expectRefused(await old.get('/me'), 401, 'not_signed_in');

    expectRefused(await signIn(owner.client.sameDevice(), owner.email, owner.password), 401, 'wrong_sign_in');
    const fresh = await signIn(phone.sameDevice(), owner.email, password);
    expect([fresh.status, fresh.body.status]).toEqual([200, 'signed_in']);
    // The code works once.
    const again = await new Client().post('/password/reset', { challengeId: started.body.challengeId, code, password: strongPassword(), deviceId: randomUUID() });
    expect(again.status).toBeGreaterThanOrEqual(400);
  });
});

describe('a new code', () => {
  test('only after 60 seconds, and the old code stops working', async () => {
    const email = randomEmail();
    const client = new Client();
    const start = await client.post<CodeSent>('/register/start', { fullName: 'Test Owner', email, language: 'en' });
    expect(start.status).toBe(200);
    const first = await lastCode(email);

    const early = await client.post<{ code: string; retryAt: string }>('/codes/again', { challengeId: start.body.challengeId });
    expect(early.status).toBe(429);
    expect(early.body.code).toBe('too_many_codes');
    const wait = (new Date(early.body.retryAt).getTime() - Date.now()) / 1000;
    expect(wait).toBeGreaterThan(CODE_AGAIN_SECONDS - 5);
    expect(wait).toBeLessThanOrEqual(CODE_AGAIN_SECONDS + 1);

    await age(start.body.challengeId, CODE_AGAIN_SECONDS - 2);
    expect((await client.post('/codes/again', { challengeId: start.body.challengeId })).status).toBe(429);

    await age(start.body.challengeId, CODE_AGAIN_SECONDS + 1);
    const again = await client.post<CodeSent>('/codes/again', { challengeId: start.body.challengeId });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.challengeId).toBe(start.body.challengeId);
    const second = await lastCode(email);
    expect(second).not.toBe(first);
    expectRefused(await client.post('/codes/check', { challengeId: start.body.challengeId, code: first }), 400, 'wrong_code');
    expect((await client.post('/codes/check', { challengeId: start.body.challengeId, code: second })).status).toBe(204);
  });

  test('within the limits for one email: the sixth code in an hour is refused, even after the wait', async () => {
    const email = randomEmail();
    const start = await new Client().post<CodeSent>('/register/start', { fullName: 'Test Owner', email, language: 'en' });
    expect(start.status).toBe(200);
    for (let i = 2; i <= 5; i++) {
      await age(start.body.challengeId, CODE_AGAIN_SECONDS + 1);
      expect((await new Client().post('/codes/again', { challengeId: start.body.challengeId })).status).toBe(200);
    }
    await age(start.body.challengeId, CODE_AGAIN_SECONDS + 1);
    const sixth = await new Client().post('/codes/again', { challengeId: start.body.challengeId });
    expectRefused(sixth, 429, 'too_many_codes');
  });

  test('for a reset without an account: the same answer, and nothing sent', async () => {
    const nobody = randomEmail();
    const started = await forgot(new Client(), nobody);
    await age(started.body.challengeId, CODE_AGAIN_SECONDS + 1);
    const again = await new Client().post<CodeSent>('/codes/again', { challengeId: started.body.challengeId });
    expect(again.status).toBe(200);
    expect(Object.keys(again.body).sort()).toEqual(['challengeId', 'sentTo']);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await outboxStatus(nobody)).toBe(404);
  });

  test('an unknown challenge is refused', async () => {
    expect((await new Client().post('/codes/again', { challengeId: randomUUID() })).status).toBeGreaterThanOrEqual(400);
  });
});

describe('declining an invitation', () => {
  test('the link stops working, and declining again answers the same', async () => {
    const owner = await registerOwner();
    const sent = await invite(owner.client, ['cashier']);
    expect((await new Client().get(`/invitations/${sent.token}`)).status).toBe(200);
    const declined = await new Client().post(`/invitations/${sent.token}/decline`);
    expect(declined.status).toBe(204);
    expect((await new Client().post(`/invitations/${sent.token}/decline`)).status).toBe(204);
    expectRefused(await new Client().get(`/invitations/${sent.token}`), 410, 'invitation_used');
    const register = await new Client().post(`/invitations/${sent.token}/register`, { fullName: 'Test Staff', language: 'en' });
    expect(register.status).toBeGreaterThanOrEqual(400);
    const someone = await registerOwner();
    expect((await someone.client.post(`/invitations/${sent.token}/accept`)).status).toBeGreaterThanOrEqual(400);
    const { rows } = await admin.query('select declined_at is not null as declined, used_at from invitation where id = $1', [sent.id]);
    expect(rows).toEqual([{ declined: true, used_at: null }]);
  });

  test('a used invitation cannot be declined', async () => {
    const owner = await registerOwner();
    const sent = await invite(owner.client, ['cashier']);
    await registerByInvitation(sent.token, sent.contact);
    expectRefused(await new Client().post(`/invitations/${sent.token}/decline`), 410, 'invitation_used');
  });
});

test('signing out everywhere ends the other sessions but not this one', async () => {
  const owner = await registerOwner();
  const second = await signInOn(randomUUID(), owner);
  const third = await signInOn(randomUUID(), owner);
  for (const client of [owner.client, second, third]) expect((await client.get('/me')).status).toBe(200);
  expect((await second.post('/sessions/end-others')).status).toBe(204);
  expect((await second.get('/me')).status).toBe(200);
  for (const client of [owner.client, third]) expectRefused(await client.get('/me'), 401, 'not_signed_in');
  expectRefused(await new Client().post('/sessions/end-others'), 401, 'not_signed_in');
});
