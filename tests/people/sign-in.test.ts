import { randomUUID } from 'node:crypto';
import { SIGN_IN_PAUSE_MINUTES, type ApiError, type Me, type SignInResult } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  Client, type Person, cleanUp, expectRefused, lastCode, randomPhone, registerOwner, remember, signIn, strongPassword, wrongCode,
} from './helpers.js';

// docs/tests.md, Stage 1, Sign-in: a wrong phone number and a wrong password give the same
// message. The sixth try is refused for 15 minutes.

let owner: Person;

beforeAll(async () => {
  owner = await registerOwner();
});
afterAll(cleanUp);

describe('wrong sign-in', () => {
  test('a wrong phone and a wrong password give the same status and body, and no session', async () => {
    const wrongPhone = await signIn(new Client(), randomPhone(), strongPassword());
    const wrongPassword = await signIn(owner.client.sameDevice(), owner.phone, strongPassword());
    const wrongEmail = await signIn(new Client(), `nobody-${randomUUID()}@example.test`, strongPassword());
    for (const answer of [wrongPhone, wrongPassword, wrongEmail]) {
      expectRefused(answer, 401, 'wrong_sign_in');
      expect(answer.cookie).toBeUndefined();
    }
    expect(wrongPhone.body).toEqual(wrongPassword.body);
  });

  test('the phone may be typed in local form and still meets the same rule', async () => {
    const local = `0${owner.phone.slice(4)}`;
    expectRefused(await signIn(owner.client.sameDevice(), local, strongPassword()), 401, 'wrong_sign_in');
  });

  test('the sixth try is refused for 15 minutes, even with the right password', async () => {
    const person = await registerOwner();
    const device = person.client.sameDevice();
    for (let i = 1; i <= 5; i += 1) {
      expectRefused(await signIn(device, person.phone, strongPassword()), 401, 'wrong_sign_in');
    }
    const before = Date.now();
    const sixth = await signIn(device, person.phone, person.password);
    expect(sixth.status).toBe(429);
    const body = sixth.body as unknown as ApiError;
    expect(body.code).toBe('paused');
    expect(sixth.cookie).toBeUndefined();
    const retryAt = Date.parse(body.retryAt!);
    const minutes = (retryAt - before) / 60_000;
    expect(minutes).toBeGreaterThan(SIGN_IN_PAUSE_MINUTES - 1);
    expect(minutes).toBeLessThanOrEqual(SIGN_IN_PAUSE_MINUTES + 0.1);
    // Still paused on the next try, with the same end.
    const seventh = await signIn(device, person.phone, person.password);
    expect(seventh.status).toBe(429);
    expect((seventh.body as unknown as ApiError).retryAt).toBe(body.retryAt);
  });

  test('tries sent at the same moment are limited too: at most five are checked', async () => {
    const person = await registerOwner();
    const device = person.client.sameDevice();
    // An attacker does not wait for each answer. Twenty guesses at once must not all be checked.
    const answers = await Promise.all(Array.from({ length: 20 }, () => signIn(device, person.phone, strongPassword())));
    const checked = answers.filter((answer) => answer.status === 401).length;
    const paused = answers.filter((answer) => answer.status === 429).length;
    expect({ checked, paused }).toEqual({ checked: 5, paused: 15 });
  });

  test('the right password inside a burst of wrong ones is still refused after the fifth', async () => {
    const person = await registerOwner();
    const device = person.client.sameDevice();
    const wrong = Array.from({ length: 10 }, () => signIn(device, person.phone, strongPassword()));
    await new Promise((resolve) => setTimeout(resolve, 5));
    const right = signIn(device, person.phone, person.password);
    const [answers, last] = await Promise.all([Promise.all(wrong), right]);
    const checked = answers.filter((answer) => answer.status === 401).length;
    expect({ atMostFiveChecked: checked <= 5, right: last.status, session: last.cookie }).toEqual({
      atMostFiveChecked: true, right: 429, session: undefined,
    });
  });

  test('a wrong phone is paused after five tries as well, so the answer gives nothing away', async () => {
    const device = new Client();
    const phone = randomPhone();
    for (let i = 1; i <= 5; i += 1) expectRefused(await signIn(device, phone, strongPassword()), 401, 'wrong_sign_in');
    expect((await signIn(device, phone, strongPassword())).status).toBe(429);
  });

  test('changing the device id does not give endless tries on one account', async () => {
    const person = await registerOwner();
    // The account limit is 20 wrong tries in 15 minutes, on all devices together.
    for (let i = 1; i <= 20; i += 1) {
      expectRefused(await signIn(new Client(), person.phone, strongPassword()), 401, 'wrong_sign_in');
    }
    const next = await signIn(new Client(), person.phone, person.password);
    expect(next.status).toBe(429);
    expect((next.body as unknown as ApiError).code).toBe('paused');
  });
});

describe('a new device', () => {
  test('needs a code by SMS, and gives no session until the code is right', async () => {
    const device = new Client();
    const first = await signIn(device, owner.phone, owner.password);
    expect(first.status).toBe(200);
    expect(first.cookie).toBeUndefined();
    const result = first.body as Extract<SignInResult, { status: 'needs_code' }>;
    expect(result.status).toBe('needs_code');
    expect(result.phoneEnd).toBe(owner.phone.slice(-3));
    expect(JSON.stringify(first.body)).not.toContain(owner.fullName);
    expectRefused(await device.get('/me'), 401, 'not_signed_in');

    const code = await lastCode(owner.phone);
    const done = await device.post<Me>('/sign-in/code', { challengeId: result.challengeId, code });
    expect(done.status).toBe(200);
    expect(done.cookie).toBeTruthy();
    expect(done.body.person.id).toBe(owner.me.person.id);
    expect(done.body.current?.id).toBe(owner.me.current!.id);
    expect((await device.get('/me')).status).toBe(200);

    // The code works once.
    const again = await new Client().post('/sign-in/code', { challengeId: result.challengeId, code });
    expect(again.status).not.toBe(200);
    expect(again.cookie).toBeUndefined();

    // The device is known now: the next sign-in needs no code.
    const later = await signIn(device.sameDevice(), owner.phone, owner.password);
    expect(later.status).toBe(200);
    expect((later.body as SignInResult).status).toBe('signed_in');
    expect(later.cookie).toBeTruthy();
  });

  test('a wrong code five times is refused, and then the right code is refused too', async () => {
    const device = new Client();
    const first = await signIn(device, owner.phone, owner.password);
    const { challengeId } = first.body as Extract<SignInResult, { status: 'needs_code' }>;
    const code = await lastCode(owner.phone);
    for (let i = 1; i <= 4; i += 1) {
      expectRefused(await device.post('/sign-in/code', { challengeId, code: wrongCode(code) }), 400, 'wrong_code');
    }
    const fifth = await device.post('/sign-in/code', { challengeId, code: wrongCode(code) });
    expect(fifth.status).toBeGreaterThanOrEqual(400);
    const right = await device.post('/sign-in/code', { challengeId, code });
    expect(right.status).toBeGreaterThanOrEqual(400);
    expect(right.cookie).toBeUndefined();
    expectRefused(await device.get('/me'), 401, 'not_signed_in');
  });

  test('wrong tries through /codes/check count against the same code', async () => {
    const device = new Client();
    const first = await signIn(device, owner.phone, owner.password);
    const { challengeId } = first.body as Extract<SignInResult, { status: 'needs_code' }>;
    const code = await lastCode(owner.phone);
    for (let i = 1; i <= 5; i += 1) {
      expect((await device.post('/codes/check', { challengeId, code: wrongCode(code) })).status).toBeGreaterThanOrEqual(400);
    }
    expect((await device.post('/sign-in/code', { challengeId, code })).status).toBeGreaterThanOrEqual(400);
  });

  test('a registration code cannot finish a sign-in', async () => {
    const client = new Client();
    const phone = randomPhone();
    const start = await client.post<{ challengeId: string }>('/register/start', { fullName: 'Test Mtu', phone, language: 'en' });
    const code = await lastCode(phone);
    const wrongUse = await client.post('/sign-in/code', { challengeId: start.body.challengeId, code });
    expect(wrongUse.status).toBeGreaterThanOrEqual(400);
    expect(wrongUse.cookie).toBeUndefined();
    // The refusal did not spend the code: registering still works.
    const finish = await client.post<Me>('/register/finish', {
      challengeId: start.body.challengeId, code, password: strongPassword(), businessName: 'Test Kibanda', businessKind: 'shop', deviceId: client.deviceId,
    });
    expect(finish.status).toBe(200);
    remember(finish.body);
  });
});

describe('unlock', () => {
  test('a wrong password is refused, the right one unlocks, and it needs a session', async () => {
    expectRefused(await owner.client.post('/unlock', { password: strongPassword() }), 401, 'wrong_sign_in');
    expect((await owner.client.post('/unlock', { password: owner.password })).status).toBe(204);
    expectRefused(await new Client().post('/unlock', { password: owner.password }), 401, 'not_signed_in');
  });
});
