import { INVITATION_HOURS, type InvitationView, type Me, type Member } from '@jumlisha/shared';
import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import {
  Client, type Person, addManager, addStaff, admin, cleanUp, expectRefused, invite, lastCode, lastMessage, membershipStatus, randomEmail, randomPhone,
  registerByInvitation, registerOwner, remember, signIn, strongPassword,
} from './helpers.js';

// docs/tests.md, Stage 1, Invitation: works once, and not after 24 hours. A person with an
// account never sees registration. The invitation is seen before sign-in, so it never names staff.

let owner: Person;
let cashier: Person;

// A business of its own for each test: one person may send only 10 invitations an hour.
beforeEach(async () => {
  owner = await registerOwner();
  cashier = await addStaff(owner, ['cashier']);
});
afterAll(cleanUp);

describe('an invitation', () => {
  test(`expires ${INVITATION_HOURS} hours after it is sent`, async () => {
    const before = Date.now();
    const sent = await invite(owner.client, ['stock_keeper']);
    const hours = (Date.parse(sent.expiresAt) - before) / 3_600_000;
    expect(hours).toBeGreaterThan(INVITATION_HOURS - 0.02);
    expect(hours).toBeLessThan(INVITATION_HOURS + 0.02);
    const { rows } = await admin.query<{ expires_at: Date }>('select expires_at from invitation where id = $1', [sent.id]);
    expect(rows[0]!.expires_at.toISOString()).toBe(sent.expiresAt);
  });

  test('works once', async () => {
    const sent = await invite(owner.client, ['cashier']);
    const view = await new Client().get<InvitationView>(`/invitations/${sent.token}`);
    expect(view.status).toBe(200);
    expect(view.body).toEqual({ businessName: owner.me.current!.name, roles: ['cashier'], hasAccount: false });

    const joined = await registerByInvitation(sent.token, sent.contact);
    expect(joined.me.current?.id).toBe(owner.me.current!.id);
    expect(joined.me.current?.roles).toEqual(['cashier']);

    expectRefused(await new Client().get(`/invitations/${sent.token}`), 410, 'invitation_used');
    expectRefused(await new Client().post(`/invitations/${sent.token}/register`, { fullName: 'Test Pili', language: 'en' }), 410, 'invitation_used');
    expectRefused(await joined.client.post(`/invitations/${sent.token}/accept`), 410, 'invitation_used');
  });

  test('a code got before the link was used cannot make a second account', async () => {
    const sent = await invite(owner.client, ['cashier']);
    const first = new Client();
    const second = new Client();
    const a = await first.post<{ challengeId: string }>(`/invitations/${sent.token}/register`, { fullName: 'Test Moja', language: 'en' });
    const codeA = await lastCode(sent.contact);
    const b = await second.post<{ challengeId: string }>(`/invitations/${sent.token}/register`, { fullName: 'Test Mbili', language: 'en' });
    const codeB = await lastCode(sent.contact);
    const done = await first.post<Me>(`/invitations/${sent.token}/register/finish`, {
      challengeId: a.body.challengeId, code: codeA, password: strongPassword(), deviceId: first.deviceId,
    });
    expect(done.status).toBe(200);
    remember(done.body);
    const again = await second.post(`/invitations/${sent.token}/register/finish`, {
      challengeId: b.body.challengeId, code: codeB, password: strongPassword(), deviceId: second.deviceId,
    });
    expect(again.status).toBeGreaterThanOrEqual(400);
    expect(again.cookie).toBeUndefined();
    const { rows } = await admin.query('select from person where email = $1', [sent.contact]);
    expect(rows).toHaveLength(1);
  });

  test('is refused after 24 hours, also with a code got before it expired', async () => {
    const sent = await invite(owner.client, ['cashier']);
    const client = new Client();
    const start = await client.post<{ challengeId: string }>(`/invitations/${sent.token}/register`, { fullName: 'Test Chelewa', language: 'en' });
    expect(start.status).toBe(200);
    const code = await lastCode(sent.contact);
    // Time cannot be moved on the server, so the stored expiry is moved into the past.
    await admin.query(`update invitation set expires_at = now() - interval '1 second' where id = $1`, [sent.id]);

    expectRefused(await new Client().get(`/invitations/${sent.token}`), 410, 'invitation_expired');
    expectRefused(await new Client().post(`/invitations/${sent.token}/register`, { fullName: 'Test Chelewa', language: 'en' }), 410, 'invitation_expired');
    const finish = await client.post(`/invitations/${sent.token}/register/finish`, {
      challengeId: start.body.challengeId, code, password: strongPassword(), deviceId: client.deviceId,
    });
    expectRefused(finish, 410, 'invitation_expired');
    expect((await admin.query('select from person where email = $1', [sent.contact])).rowCount).toBe(0);
  });

  test('a new link to the same contact replaces the earlier one', async () => {
    const contact = randomEmail();
    const first = await invite(owner.client, ['cashier'], contact);
    const second = await invite(owner.client, ['stock_keeper'], contact);
    expectRefused(await new Client().get(`/invitations/${first.token}`), 410, 'invitation_used');
    expect((await new Client().get<InvitationView>(`/invitations/${second.token}`)).body.roles).toEqual(['stock_keeper']);
  });

  test('an unknown or malformed token gives nothing away', async () => {
    expectRefused(await new Client().get(`/invitations/${'x'.repeat(43)}`), 404, 'invalid');
    expectRefused(await new Client().get('/invitations/short'), 404, 'invalid');
  });

  test('cannot be accepted by a signed-in person it was not sent to', async () => {
    const sent = await invite(owner.client, ['cashier']);
    const stranger = await registerOwner();
    expectRefused(await stranger.client.post(`/invitations/${sent.token}/accept`), 403, 'not_allowed');
    expect((await new Client().get(`/invitations/${sent.token}`)).status).toBe(200);
    expect(stranger.client.cookie).toBeTruthy();
    expect((await stranger.client.get<Me>('/me')).body.businesses.map((one) => one.id)).not.toContain(owner.me.current!.id);
  });

  test('a code from one invitation cannot finish another', async () => {
    const one = await invite(owner.client, ['cashier']);
    const two = await invite(owner.client, ['cashier']);
    const client = new Client();
    const start = await client.post<{ challengeId: string }>(`/invitations/${one.token}/register`, { fullName: 'Test Tatu', language: 'en' });
    const code = await lastCode(one.contact);
    const wrong = await client.post(`/invitations/${two.token}/register/finish`, {
      challengeId: start.body.challengeId, code, password: strongPassword(), deviceId: client.deviceId,
    });
    expect(wrong.status).toBeGreaterThanOrEqual(400);
    expect((await new Client().get(`/invitations/${two.token}`)).status).toBe(200);
  });
});

describe('invitations go by email', () => {
  test('a phone contact is refused, and nothing is sent', async () => {
    const phone = randomPhone();
    for (const contact of [phone, `0${phone.slice(4)}`]) {
      expectRefused(await owner.client.post('/invitations', { contact, roles: ['cashier'] }), 400, 'invalid');
    }
    expect((await admin.query('select from invitation where contact = $1', [phone])).rowCount).toBe(0);
    await expect(lastMessage(phone)).rejects.toThrow(/No message/);
  });

  test('the email is kept in lower case, and the link and the code go to it', async () => {
    const email = randomEmail();
    const sent = await invite(owner.client, ['cashier'], email.toUpperCase());
    expect((await admin.query<{ contact: string }>('select contact from invitation where id = $1', [sent.id])).rows[0]!.contact).toBe(email);
    const message = await lastMessage(email);
    expect(message.to).toBe(email);
    expect(message.text).toContain(`/invite/${sent.token}`);
    const joined = await registerByInvitation(sent.token, email, { phone: false });
    expect(joined.me.person).toMatchObject({ email, phone: null });
  });

  test('the outbox is read by email, and holds nothing for an unknown address', async () => {
    const sent = await invite(owner.client, ['stock_keeper']);
    expect((await lastMessage(sent.contact)).to).toBe(sent.contact);
    expect((await lastMessage(sent.contact.toUpperCase())).to).toBe(sent.contact);
    await expect(lastMessage(randomEmail())).rejects.toThrow(/No message/);
  });
});

describe('the limits on invitations', () => {
  /** Old invitations of a business, put straight into the database to fill a limit quickly. */
  async function sentBefore(person: Person, count: number, ago: string) {
    await admin.query(
      `insert into invitation (id, business_id, contact, roles, token_hash, expires_at, sent_by, created_at)
       select gen_random_uuid(), $1, 'test-old-' || n || '-' || gen_random_uuid() || '@example.test', array['cashier'],
              decode(md5(random()::text) || md5(random()::text), 'hex'), now() + interval '1 hour', $2, now() - $3::interval
       from generate_series(1, $4) n`,
      [person.me.current!.id, person.me.person.id, ago, count],
    );
  }

  test('one person sends at most 10 an hour, and another person in the business still may', async () => {
    const boss = await registerOwner();
    const manager = await addManager(boss);
    // addManager sent one already.
    for (let i = 2; i <= 10; i += 1) await invite(boss.client, ['cashier']);
    const contact = randomEmail();
    expectRefused(await boss.client.post('/invitations', { contact, roles: ['cashier'] }), 429, 'too_many_codes');
    expect((await admin.query('select from invitation where contact = $1', [contact])).rowCount).toBe(0);
    await expect(lastMessage(contact)).rejects.toThrow(/No message/);
    await invite(manager.client, ['cashier']);
  });

  test('ten at the same moment from one person pass, the rest are refused', async () => {
    const boss = await registerOwner();
    const answers = await Promise.all(Array.from({ length: 15 }, () => boss.client.post('/invitations', { contact: randomEmail(), roles: ['cashier'] })));
    expect(answers.filter((answer) => answer.status === 200)).toHaveLength(10);
    expect(answers.filter((answer) => answer.status === 429)).toHaveLength(5);
  });

  test('one business sends at most 30 a day, from anyone', async () => {
    const boss = await registerOwner();
    // 29 sent two hours ago: inside the day, outside the hour.
    await sentBefore(boss, 29, '2 hours');
    await invite(boss.client, ['cashier']);
    expectRefused(await boss.client.post('/invitations', { contact: randomEmail(), roles: ['cashier'] }), 429, 'too_many_codes');
  });

  test('invitations older than a day do not count', async () => {
    const boss = await registerOwner();
    await sentBefore(boss, 40, '25 hours');
    await invite(boss.client, ['cashier']);
  });

  test("another business's invitations do not count", async () => {
    const busy = await registerOwner();
    await sentBefore(busy, 30, '2 hours');
    const quiet = await registerOwner();
    await invite(quiet.client, ['cashier']);
  });
});

describe('the invitation email', () => {
  test('has a fixed subject with no business name and no link', async () => {
    const shop = await registerOwner('Test Duka la Siri');
    const manager = await addManager(shop);
    const english = await invite(shop.client, ['cashier']);
    const swahili = await invite(manager.client, ['cashier']);
    expect((await lastMessage(english.contact)).subject).toBe('You are invited to Jumlisha');
    expect((await lastMessage(swahili.contact)).subject).toBe('Umealikwa kwenye Jumlisha');
    for (const sent of [english, swahili]) {
      const { subject, text } = await lastMessage(sent.contact);
      expect(subject).not.toContain('Test Duka la Siri');
      expect(subject).not.toMatch(/https?:|\/invite\//);
      expect(text).toContain(`/invite/${sent.token}`);
    }
  });
});

describe('a signed-in person with no phone', () => {
  // migration 002 compared p.phone <> contact. With a null phone that is null, never true, so a
  // person without a phone could accept any invitation. Each must go to the person's own email.
  test('cannot accept an invitation sent to another email', async () => {
    const sent = await invite(owner.client, ['cashier']);
    const noPhone = await registerOwner(undefined, { phone: false });
    expect(noPhone.me.person.phone).toBeNull();
    expectRefused(await noPhone.client.post(`/invitations/${sent.token}/accept`), 403, 'not_allowed');
    expect((await admin.query('select used_at from invitation where id = $1', [sent.id])).rows[0]).toEqual({ used_at: null });
    const me = await noPhone.client.get<Me>('/me');
    expect(me.body.businesses.map((one) => one.id)).not.toContain(owner.me.current!.id);
  });

  test('cannot accept a manager invitation sent to another email either', async () => {
    const sent = await invite(owner.client, ['manager']);
    const noPhone = await registerOwner(undefined, { phone: false });
    expectRefused(await noPhone.client.post(`/invitations/${sent.token}/accept`), 403, 'not_allowed');
    const { rows } = await admin.query('select from membership where business_id = $1 and person_id = $2', [owner.me.current!.id, noPhone.me.person.id]);
    expect(rows).toHaveLength(0);
  });

  test('accepts one sent to their own email', async () => {
    const noPhone = await registerOwner(undefined, { phone: false });
    const sent = await invite(owner.client, ['cashier'], noPhone.email);
    const accepted = await noPhone.client.post<Me>(`/invitations/${sent.token}/accept`);
    expect(accepted.status).toBe(200);
    expect(accepted.body.current).toMatchObject({ id: owner.me.current!.id, roles: ['cashier'] });
  });
});

describe('the invitation view, seen before sign-in', () => {
  test('never contains the names, emails or phones of staff', async () => {
    const sent = await invite(owner.client, ['stock_keeper']);
    const answers = [await new Client().get(`/invitations/${sent.token}`)];
    expect(Object.keys(answers[0]!.body as object).sort()).toEqual(['businessName', 'hasAccount', 'roles']);
    answers.push(await new Client().post(`/invitations/${sent.token}/register`, { fullName: 'Test Nne', language: 'en' }));
    await registerByInvitation((await invite(owner.client, ['cashier'], sent.contact)).token, sent.contact);
    answers.push(await new Client().get(`/invitations/${sent.token}`));
    for (const answer of answers) {
      const text = JSON.stringify(answer.body);
      for (const secret of [owner.fullName, owner.email, owner.phone!, owner.phone!.slice(4), cashier.fullName, cashier.email, owner.me.person.id]) {
        expect(text).not.toContain(secret);
      }
    }
  });
});

describe('a contact that already has an account', () => {
  test('is told hasAccount, cannot register again, and joins by signing in', async () => {
    const existing = await registerOwner();
    const sent = await invite(owner.client, ['cashier'], existing.email);
    const view = await new Client().get<InvitationView>(`/invitations/${sent.token}`);
    expect(view.body).toEqual({ businessName: owner.me.current!.name, roles: ['cashier'], hasAccount: true });
    expectRefused(await new Client().post(`/invitations/${sent.token}/register`, { fullName: 'Test Dup', language: 'en' }), 409, 'email_in_use');

    const accepted = await existing.client.post<Me>(`/invitations/${sent.token}/accept`);
    expect(accepted.status).toBe(200);
    expect(accepted.body.current?.id).toBe(owner.me.current!.id);
    expect(accepted.body.current?.roles).toEqual(['cashier']);
    expect(accepted.body.businesses.map((one) => one.id).sort()).toEqual([owner.me.current!.id, existing.me.current!.id].sort());
  });

  test('cannot accept without a session', async () => {
    const existing = await registerOwner();
    const sent = await invite(owner.client, ['cashier'], existing.email);
    expectRefused(await new Client().post(`/invitations/${sent.token}/accept`), 401, 'not_signed_in');
  });

  test('inviting someone already in the business is refused', async () => {
    const answer = await owner.client.post('/invitations', { contact: cashier.email, roles: ['stock_keeper'] });
    expect(answer.status).toBe(409);
  });
});

describe('a manager invitation', () => {
  test('waits until an owner confirms with the right password', async () => {
    const manager = await addStaff(owner, ['manager']);
    expect(manager.me.current).toBeNull();
    expect(manager.me.businesses).toEqual([]);
    expect(manager.me.waiting.map((one) => one.id)).toEqual([owner.me.current!.id]);
    expectRefused(await manager.client.get('/people'), 403, 'not_allowed');
    expectRefused(await manager.client.post('/business', { businessId: owner.me.current!.id }), 403, 'not_allowed');
    expect(signInState(await signIn(manager.client.sameDevice(), manager.email, manager.password))).toBeNull();

    const listed = await owner.client.get<Member[]>('/people');
    expect(listed.body.find((one) => one.id === manager.membershipId)?.status).toBe('waiting');

    expectRefused(await owner.client.post(`/people/${manager.membershipId}/confirm`, { password: strongPassword() }), 401, 'wrong_sign_in');
    expect((await membershipStatus(manager.membershipId)).status).toBe('waiting');

    const confirmed = await owner.client.post<Member>(`/people/${manager.membershipId}/confirm`, { password: owner.password });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body).toMatchObject({ id: manager.membershipId, status: 'active', roles: ['manager'] });

    const chosen = await manager.client.post<Me>('/business', { businessId: owner.me.current!.id });
    expect(chosen.status).toBe(200);
    expect(chosen.body.current?.roles).toEqual(['manager']);
    expect((await manager.client.get('/people')).status).toBe(200);

    // Confirming twice changes nothing.
    expect((await owner.client.post(`/people/${manager.membershipId}/confirm`, { password: owner.password })).status).toBe(409);
  });

  test('an owner invitation waits as well', async () => {
    const second = await addStaff(owner, ['owner']);
    expect(second.me.current).toBeNull();
    expect((await membershipStatus(second.membershipId)).status).toBe('waiting');
  });

  test('a confirmation with no password is refused', async () => {
    const manager = await addStaff(owner, ['manager']);
    expect((await owner.client.post(`/people/${manager.membershipId}/confirm`, {})).status).toBeGreaterThanOrEqual(400);
    expect((await owner.client.post(`/people/${manager.membershipId}/confirm`, { password: '' })).status).toBeGreaterThanOrEqual(400);
    expect((await membershipStatus(manager.membershipId)).status).toBe('waiting');
  });
});

/** The business a sign-in landed in, or null. */
function signInState(answer: { body: unknown }): string | null {
  const body = answer.body as { status: string; me?: Me };
  if (body.status !== 'signed_in') throw new Error(`Expected signed_in, got ${JSON.stringify(body)}`);
  return body.me!.current?.id ?? null;
}
