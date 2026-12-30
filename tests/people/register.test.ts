import { CODE_MINUTES, type CodeSent, type Me } from '@jumlisha/shared';
import { afterAll, describe, expect, test } from 'vitest';
import { Client, admin, cleanUp, expectRefused, lastCode, lastMessage, randomEmail, randomPhone, registerOwner, remember, strongPassword, wrongCode } from './helpers.js';

// A1 Register: weak and common passwords are refused, codes expire after 10 minutes, and an
// email or a phone with an account cannot register again. Codes go to the email.

afterAll(cleanUp);

async function start(email = randomEmail(), phone = randomPhone()) {
  const client = new Client();
  const answer = await client.post<CodeSent>('/register/start', { fullName: 'Test Mama Lishe', email, phone, language: 'sw' });
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return { client, email, phone, challengeId: answer.body.challengeId, code: await lastCode(email) };
}

const finishBody = (challengeId: string, code: string, password: string, deviceId: string) => ({
  challengeId, code, password, businessName: 'Test Genge', businessKind: 'supermarket', deviceId,
});

describe('passwords', () => {
  test('weak and common passwords are refused, and the refusals do not spend the code', async () => {
    const { client, phone, challengeId, code } = await start();
    const local = phone.slice(4);
    const weak = [
      'Short1!',
      'password123',
      'Password123',
      'qwertyuiop',
      '1234567890',
      'aaaaaaaaaaaa',
      'abababababab',
      `0${local}`,
      ' password123 ',
    ];
    for (const password of weak) {
      const answer = await client.post('/register/finish', finishBody(challengeId, code, password, client.deviceId));
      expect({ password, status: answer.status, body: answer.body }).toEqual({ password, status: 400, body: { code: 'weak_password' } });
      expect(answer.cookie).toBeUndefined();
    }
    const { rows } = await admin.query('select from person where phone = $1', [phone]);
    expect(rows).toHaveLength(0);

    const strong = await client.post<Me>('/register/finish', finishBody(challengeId, code, strongPassword(), client.deviceId));
    expect(strong.status).toBe(200);
    remember(strong.body);
    expect(strong.body.current?.roles).toEqual(['owner']);
    expect(strong.cookie).toBeTruthy();
  });

  test('the password is never stored as typed', async () => {
    const { client, email, challengeId, code } = await start();
    const password = strongPassword();
    remember((await client.post<Me>('/register/finish', finishBody(challengeId, code, password, client.deviceId))).body);
    const { rows } = await admin.query<{ password_hash: string }>('select password_hash from person where email = $1', [email]);
    expect(rows[0]!.password_hash).toMatch(/^\$argon2id\$/);
    expect(rows[0]!.password_hash).not.toContain(password);
  });
});

describe('codes', () => {
  test(`a code is stored to expire after ${CODE_MINUTES} minutes, and the code itself is not stored`, async () => {
    const { challengeId, code } = await start();
    const { rows } = await admin.query<{ minutes: number; payload: unknown; code_hash: Buffer }>(
      `select extract(epoch from expires_at - created_at) / 60 as minutes, payload, code_hash from sign_in_code where id = $1`,
      [challengeId],
    );
    expect(Number(rows[0]!.minutes)).toBeCloseTo(CODE_MINUTES, 3);
    expect(JSON.stringify(rows[0]!.payload)).not.toContain(code);
    expect(rows[0]!.code_hash.toString('utf8')).not.toContain(code);
  });

  test('an expired code is refused by the check and by finishing, and makes no account', async () => {
    const { client, email, challengeId, code } = await start();
    // Time cannot be moved on the server, so the stored expiry is moved into the past.
    await admin.query(`update sign_in_code set expires_at = now() - interval '1 second' where id = $1`, [challengeId]);
    expectRefused(await client.post('/codes/check', { challengeId, code }), 410, 'code_expired');
    expectRefused(await client.post('/register/finish', finishBody(challengeId, code, strongPassword(), client.deviceId)), 410, 'code_expired');
    expect((await admin.query('select from person where email = $1', [email])).rowCount).toBe(0);
  });

  test('the check does not spend the code, but finishing does, once', async () => {
    const { client, challengeId, code } = await start();
    expectRefused(await client.post('/codes/check', { challengeId, code: wrongCode(code) }), 400, 'wrong_code');
    expect((await client.post('/codes/check', { challengeId, code })).status).toBe(204);
    const first = await client.post<Me>('/register/finish', finishBody(challengeId, code, strongPassword(), client.deviceId));
    expect(first.status).toBe(200);
    remember(first.body);
    const other = new Client();
    const second = await other.post('/register/finish', finishBody(challengeId, code, strongPassword(), other.deviceId));
    expect(second.status).toBeGreaterThanOrEqual(400);
    expect(second.cookie).toBeUndefined();
    const { rows } = await admin.query('select from membership where person_id = $1', [first.body.person.id]);
    expect(rows).toHaveLength(1);
  });

  test('five wrong codes spend it', async () => {
    const { client, challengeId, code } = await start();
    for (let i = 1; i <= 5; i += 1) await client.post('/codes/check', { challengeId, code: wrongCode(code) });
    const answer = await client.post('/register/finish', finishBody(challengeId, code, strongPassword(), client.deviceId));
    expect(answer.status).toBeGreaterThanOrEqual(400);
  });
});

describe('limits on codes', () => {
  test('a sixth code to one email within an hour is refused', async () => {
    const email = randomEmail();
    for (let i = 1; i <= 5; i += 1) await start(email);
    expectRefused(
      await new Client().post('/register/start', { fullName: 'Test Mara Nyingi', email, language: 'en' }),
      429,
      'too_many_codes',
    );
  });
});

describe('what registering needs', () => {
  test('an email is required, a phone is optional', async () => {
    expectRefused(await new Client().post('/register/start', { fullName: 'Test Bila', phone: randomPhone(), language: 'en' }), 400, 'invalid');
    expectRefused(await new Client().post('/register/start', { fullName: 'Test Bila', email: 'not-an-email', language: 'en' }), 400, 'invalid');
    const email = randomEmail();
    const answer = await new Client().post<CodeSent>('/register/start', { fullName: 'Test Bila Simu', email, language: 'en' });
    expect(answer.status).toBe(200);
    // The code went to the email, and the answer shows it only partly.
    expect((await lastMessage(email)).to).toBe(email);
    expect(answer.body.sentTo).not.toBe(email);
    expect(answer.body.sentTo).toContain('@example.test');
  });

  test('only a supermarket can be registered', async () => {
    const { client, challengeId, code } = await start();
    for (const kind of ['mini_market', 'shop', 'cafe']) {
      const answer = await client.post('/register/finish', { ...finishBody(challengeId, code, strongPassword(), client.deviceId), businessKind: kind });
      expectRefused(answer, 400, 'invalid');
    }
    const done = await client.post<Me>('/register/finish', finishBody(challengeId, code, strongPassword(), client.deviceId));
    expect(done.status).toBe(200);
    remember(done.body);
  });
});

describe('an email', () => {
  const NOT_PLAIN = [
    '"x"<a@b.test>', 'x <a@b.test>', '<a@b.test>', 'a@b.test,', 'a@b.test, c@d.test', 'x;a@b.test', 'a@b.test;c@d.test',
    'a @b.test', 'a@b .test', 'a@b.test c@d.test', 'a\n@b.test', 'a@b.test\r\nBcc: c@d.test', '"a"@b.test', 'a@@b.test',
    'a@b', '@b.test', 'a@', `${'a'.repeat(65)}@b.test`,
  ];

  test.each(NOT_PLAIN)('%j is refused when registering', async (email) => {
    expectRefused(await new Client().post('/register/start', { fullName: 'Test Barua', email, language: 'en' }), 400, 'invalid');
  });

  test.each(NOT_PLAIN)('%j is refused as an invitation contact', async (contact) => {
    const owner = await registerOwner();
    expectRefused(await owner.client.post('/invitations', { contact, roles: ['cashier'] }), 400, 'invalid');
  });

  test('a plain address with spaces around it, or in capitals, is the same address', async () => {
    const owner = await registerOwner();
    for (const email of [` ${owner.email} `, owner.email.toUpperCase()]) {
      expectRefused(await new Client().post('/register/start', { fullName: 'Test Again', email, language: 'en' }), 409, 'email_in_use');
    }
  });
});

describe('an email or a phone with an account', () => {
  test('the email cannot register again, in any case', async () => {
    const owner = await registerOwner();
    for (const email of [owner.email, owner.email.toUpperCase()]) {
      expectRefused(await new Client().post('/register/start', { fullName: 'Test Again', email, language: 'en' }), 409, 'email_in_use');
    }
  });

  test('the phone cannot register again with another email', async () => {
    const owner = await registerOwner();
    expectRefused(
      await new Client().post('/register/start', { fullName: 'Test Again', email: randomEmail(), phone: owner.phone, language: 'en' }),
      409,
      'phone_in_use',
    );
  });

  test('two registrations racing for one email make one account', async () => {
    const email = randomEmail();
    const first = await start(email);
    const second = await start(email, randomPhone());
    const codeSecond = await lastCode(email);
    const codeFirst = first.code;
    const answers = await Promise.all([
      first.client.post<Me>('/register/finish', finishBody(first.challengeId, codeFirst, strongPassword(), first.client.deviceId)),
      second.client.post<Me>('/register/finish', finishBody(second.challengeId, codeSecond, strongPassword(), second.client.deviceId)),
    ]);
    for (const answer of answers) if (answer.status === 200) remember(answer.body);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
    expect(answers.find((answer) => answer.status === 409)!.body).toEqual({ code: 'email_in_use' });
    expect((await admin.query('select from person where email = $1', [email])).rowCount).toBe(1);
  });
});
