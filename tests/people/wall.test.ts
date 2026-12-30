import { type Me, type Member, type RoleSetting } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  type Person, addStaff, admin, cleanUp, expectRefused, invite, membershipStatus, registerOwner,
} from './helpers.js';

// docs/tests.md, Always: business A can never read or change anything of business B, through
// every address of the API. Here: every address that takes an id or a token.

type Staff = Person & { membershipId: string };
let ownerA: Person;
let cashierA: Staff;
let ownerB: Person;
let cashierB: Staff;
let waitingB: Staff;
let invitationB: { id: string; token: string; contact: string };
let idA: string;
let idB: string;

beforeAll(async () => {
  ownerA = await registerOwner('Test Duka A');
  ownerB = await registerOwner('Test Duka B');
  idA = ownerA.me.current!.id;
  idB = ownerB.me.current!.id;
  cashierA = await addStaff(ownerA, ['cashier']);
  cashierB = await addStaff(ownerB, ['cashier']);
  waitingB = await addStaff(ownerB, ['manager']);
  invitationB = await invite(ownerB.client, ['stock_keeper']);
  expect((await ownerB.client.put<RoleSetting>('/roles/cashier', { discountLimitPercent: 3 })).status).toBe(200);
});
afterAll(cleanUp);

async function cashierLimit(businessId: string): Promise<number | null> {
  const { rows } = await admin.query<{ discount_limit_percent: number | null }>(
    `select discount_limit_percent from role_setting where business_id = $1 and role = 'cashier'`, [businessId],
  );
  return rows[0]?.discount_limit_percent ?? null;
}

describe('the owner of A', () => {
  test('sees no one from B in GET /people', async () => {
    const listed = await ownerA.client.get<Member[]>('/people');
    expect(listed.status).toBe(200);
    const text = JSON.stringify(listed.body);
    for (const secret of [ownerB.email, ownerB.phone!, ownerB.fullName, cashierB.email, cashierB.fullName, cashierB.membershipId, waitingB.membershipId, invitationB.id, invitationB.contact]) {
      expect(text).not.toContain(secret);
    }
    expect(listed.body.map((one) => one.id)).toContain(cashierA.membershipId);
  });

  test.each([[[]], [['cashier', 'stock_keeper']], [['owner']]])('cannot set the roles of a person in B to %j', async (roles) => {
    expectRefused(await ownerA.client.put(`/people/${cashierB.membershipId}/roles`, { roles }), 404, 'invalid');
    expect(await membershipStatus(cashierB.membershipId)).toEqual({ status: 'active', roles: ['cashier'] });
    expect((await cashierB.client.get<Me>('/me')).body.current?.id).toBe(idB);
  });

  test('cannot change or cancel an invitation of B', async () => {
    expectRefused(await ownerA.client.put(`/people/${invitationB.id}/roles`, { roles: [] }), 404, 'invalid');
    expectRefused(await ownerA.client.put(`/people/${invitationB.id}/roles`, { roles: ['owner'] }), 404, 'invalid');
    const { rows } = await admin.query<{ roles: string[]; cancelled_at: Date | null }>('select roles, cancelled_at from invitation where id = $1', [invitationB.id]);
    expect(rows[0]).toEqual({ roles: ['stock_keeper'], cancelled_at: null });
  });

  test('cannot confirm a waiting manager of B, even with the right password', async () => {
    const answer = await ownerA.client.post(`/people/${waitingB.membershipId}/confirm`, { password: ownerA.password });
    expect(answer.status).toBeGreaterThanOrEqual(400);
    expect((await membershipStatus(waitingB.membershipId)).status).toBe('waiting');
  });

  test('cannot choose business B, and stays in A', async () => {
    expectRefused(await ownerA.client.post('/business', { businessId: idB }), 403, 'not_allowed');
    const me = await ownerA.client.get<Me>('/me');
    expect(me.body.current?.id).toBe(idA);
    expect(me.body.businesses.map((one) => one.id)).toEqual([idA]);
    expect(JSON.stringify(me.body)).not.toContain('Test Duka B');
  });

  test('cannot accept an invitation of B sent to someone else', async () => {
    expectRefused(await ownerA.client.post(`/invitations/${invitationB.token}/accept`), 403, 'not_allowed');
    expect((await admin.query('select used_at from invitation where id = $1', [invitationB.id])).rows[0]).toEqual({ used_at: null });
  });

  test('changes only the role settings of A', async () => {
    expect((await ownerA.client.put('/roles/cashier', { discountLimitPercent: 9 })).status).toBe(200);
    expect(await cashierLimit(idA)).toBe(9);
    expect(await cashierLimit(idB)).toBe(3);
    const fromB = await ownerB.client.get<RoleSetting[]>('/roles');
    expect(fromB.body.find((one) => one.role === 'cashier')?.discountLimitPercent).toBe(3);
    expect((await cashierB.client.get<Me>('/me')).body.current?.discountLimitPercent).toBe(3);
  });
});

describe('a person in both businesses', () => {
  let both: Staff;

  beforeAll(async () => {
    // The owner of B is invited to A as a cashier.
    const sent = await invite(ownerA.client, ['cashier'], ownerB.email);
    const accepted = await ownerB.client.post<Me>(`/invitations/${sent.token}/accept`);
    expect(accepted.status).toBe(200);
    const { rows } = await admin.query<{ id: string }>('select id from membership where business_id = $1 and person_id = $2', [idA, ownerB.me.person.id]);
    both = { ...ownerB, me: accepted.body, membershipId: rows[0]!.id };
  });

  test('has only the roles of the business the session is in', async () => {
    expect(both.me.current).toMatchObject({ id: idA, roles: ['cashier'] });
    // Owner in B, but a cashier in A: listing people in A is refused.
    expectRefused(await both.client.get('/people'), 403, 'not_allowed');
    expectRefused(await both.client.put('/roles/cashier', { discountLimitPercent: 50 }), 403, 'not_allowed');
    expectRefused(await both.client.put(`/people/${cashierA.membershipId}/roles`, { roles: [] }), 403, 'not_allowed');
    expect(await cashierLimit(idA)).toBe(9);
    expect((await membershipStatus(cashierA.membershipId)).status).toBe('active');
  });

  test('in B as owner, sees and changes only B', async () => {
    const chosen = await both.client.post<Me>('/business', { businessId: idB });
    expect(chosen.body.current).toMatchObject({ id: idB, roles: ['owner'] });
    const listed = await both.client.get<Member[]>('/people');
    expect(listed.status).toBe(200);
    const text = JSON.stringify(listed.body);
    for (const secret of [ownerA.email, ownerA.phone!, ownerA.fullName, cashierA.email, cashierA.membershipId]) expect(text).not.toContain(secret);
    // The membership of A that this person holds is not reachable from B either.
    expectRefused(await both.client.put(`/people/${cashierA.membershipId}/roles`, { roles: [] }), 404, 'invalid');
    expectRefused(await both.client.put(`/people/${both.membershipId}/roles`, { roles: ['owner'] }), 404, 'invalid');
    expect(await membershipStatus(cashierA.membershipId)).toEqual({ status: 'active', roles: ['cashier'] });
    expect(await membershipStatus(both.membershipId)).toEqual({ status: 'active', roles: ['cashier'] });
  });

  test('removed from A, can no longer choose A', async () => {
    expect((await ownerA.client.put(`/people/${both.membershipId}/roles`, { roles: [] })).status).toBe(200);
    expectRefused(await both.client.post('/business', { businessId: idA }), 403, 'not_allowed');
    const me = await both.client.get<Me>('/me');
    expect(me.body.businesses.map((one) => one.id)).toEqual([idB]);
  });
});

describe('the audit trail', () => {
  test('records each change in its own business only', async () => {
    const { rows } = await admin.query<{ business_id: string; target_id: string | null }>(
      `select business_id, target_id from audit_event where target_id = any($1)`,
      [[cashierB.membershipId, waitingB.membershipId, invitationB.id]],
    );
    expect(rows.every((row) => row.business_id === idB)).toBe(true);
  });
});
