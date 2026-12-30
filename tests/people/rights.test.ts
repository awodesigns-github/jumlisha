import { randomUUID } from 'node:crypto';
import { type Me, type Member, type RoleSetting } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  Client, type Person, addManager, addStaff, admin, cleanUp, expectRefused, invite, membershipStatus, randomPhone, registerOwner,
} from './helpers.js';

// docs/rules.md, "Invite people, attach roles": no for cashier and stock keeper, cashier and
// stock keeper only for a manager, everything for an owner. "Change business details": owner
// only, which covers the cashier's discount limit. Every refusal comes from the server.

type Staff = Person & { membershipId: string };
let owner: Person;
let manager: Staff;
let cashier: Staff;
let stockKeeper: Staff;
let helper: Staff;
let waitingManager: Staff;

beforeAll(async () => {
  owner = await registerOwner();
  manager = await addManager(owner);
  cashier = await addStaff(owner, ['cashier']);
  stockKeeper = await addStaff(owner, ['stock_keeper']);
  helper = await addStaff(owner, ['onboarding_helper'], new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString());
  waitingManager = await addStaff(owner, ['manager']);
});
afterAll(cleanUp);

/** Every address of A4 and C1 that changes or lists people, with a body that would succeed for an owner. */
function everyPeopleAction() {
  return [
    ['GET /people', (c: Client) => c.get('/people')],
    ['GET /roles', (c: Client) => c.get('/roles')],
    ['PUT /roles/cashier', (c: Client) => c.put('/roles/cashier', { discountLimitPercent: 50 })],
    ['POST /invitations cashier', (c: Client) => c.post('/invitations', { contact: randomPhone(), roles: ['cashier'] })],
    ['POST /invitations stock keeper', (c: Client) => c.post('/invitations', { contact: randomPhone(), roles: ['stock_keeper'] })],
    ['PUT /people/:id/roles add', (c: Client) => c.put(`/people/${stockKeeper.membershipId}/roles`, { roles: ['stock_keeper', 'cashier'] })],
    ['PUT /people/:id/roles remove', (c: Client) => c.put(`/people/${stockKeeper.membershipId}/roles`, { roles: [] })],
    ['POST /people/:id/confirm', (c: Client) => c.post(`/people/${waitingManager.membershipId}/confirm`, { password: owner.password })],
  ] as const;
}

describe.each([
  ['cashier', () => cashier],
  ['stock keeper', () => stockKeeper],
  ['onboarding helper', () => helper],
])('a %s', (_, who) => {
  test.each(everyPeopleAction())('is refused %s', async (_name, action) => {
    expectRefused(await action(who().client), 403, 'not_allowed');
  });

  test('changed nothing by trying', async () => {
    expect(await membershipStatus(stockKeeper.membershipId)).toEqual({ status: 'active', roles: ['stock_keeper'] });
    expect((await membershipStatus(waitingManager.membershipId)).status).toBe('waiting');
    const { rows } = await admin.query('select discount_limit_percent from role_setting where business_id = $1 and role = $2', [
      owner.me.current!.id, 'cashier',
    ]);
    expect(rows[0]?.discount_limit_percent ?? null).not.toBe(50);
  });
});

describe('without a session', () => {
  test.each(everyPeopleAction())('%s is refused', async (_name, action) => {
    expectRefused(await action(new Client()), 401, 'not_signed_in');
  });

  test('GET /me and POST /business are refused', async () => {
    expectRefused(await new Client().get('/me'), 401, 'not_signed_in');
    expectRefused(await new Client().post('/business', { businessId: owner.me.current!.id }), 401, 'not_signed_in');
  });

  test('a made-up cookie is refused', async () => {
    const client = new Client();
    client.cookie = 'x'.repeat(43);
    expectRefused(await client.get('/me'), 401, 'not_signed_in');
  });
});

describe('a manager', () => {
  test('may list people and invite cashiers and stock keepers', async () => {
    expect((await manager.client.get<Member[]>('/people')).status).toBe(200);
    await invite(manager.client, ['cashier']);
    await invite(manager.client, ['stock_keeper']);
    await invite(manager.client, ['cashier', 'stock_keeper']);
  });

  test.each([
    [['manager']],
    [['owner']],
    [['cashier', 'manager']],
    [['onboarding_helper']],
  ])('may not invite %j', async (roles) => {
    const endsAt = roles.includes('onboarding_helper') ? new Date(Date.now() + 86_400_000).toISOString() : undefined;
    expectRefused(await manager.client.post('/invitations', { contact: randomPhone(), roles, endsAt }), 403, 'not_allowed');
  });

  test('may attach and detach cashier and stock keeper', async () => {
    const person = await addStaff(owner, ['cashier']);
    const both = await manager.client.put<Member>(`/people/${person.membershipId}/roles`, { roles: ['cashier', 'stock_keeper'] });
    expect(both.status).toBe(200);
    expect(both.body.roles).toEqual(['cashier', 'stock_keeper']);
    expect((await manager.client.put(`/people/${person.membershipId}/roles`, { roles: ['stock_keeper'] })).status).toBe(200);
  });

  test('may not attach manager or owner, nor change a manager or an owner', async () => {
    expectRefused(await manager.client.put(`/people/${cashier.membershipId}/roles`, { roles: ['cashier', 'manager'] }), 403, 'not_allowed');
    expectRefused(await manager.client.put(`/people/${cashier.membershipId}/roles`, { roles: ['owner'] }), 403, 'not_allowed');
    const ownerMembership = await owner.client.get<Member[]>('/people');
    const ownerId = ownerMembership.body.find((one) => one.isYou)!.id;
    expectRefused(await manager.client.put(`/people/${ownerId}/roles`, { roles: [] }), 403, 'not_allowed');
    expectRefused(await manager.client.put(`/people/${ownerId}/roles`, { roles: ['owner', 'cashier'] }), 403, 'not_allowed');
    expectRefused(await manager.client.put(`/people/${manager.membershipId}/roles`, { roles: ['manager', 'owner'] }), 403, 'not_allowed');
    expect((await membershipStatus(ownerId)).roles).toEqual(['owner']);
    expect((await membershipStatus(cashier.membershipId)).roles).toEqual(['cashier']);
  });

  test('may not change role settings, nor confirm a waiting manager', async () => {
    expectRefused(await manager.client.put('/roles/cashier', { discountLimitPercent: 50 }), 403, 'not_allowed');
    expectRefused(await manager.client.post(`/people/${waitingManager.membershipId}/confirm`, { password: manager.password }), 403, 'not_allowed');
    expect((await membershipStatus(waitingManager.membershipId)).status).toBe('waiting');
  });
});

describe('an owner', () => {
  test('changes the cashier discount limit, and the cashier sees it', async () => {
    const changed = await owner.client.put<RoleSetting>('/roles/cashier', { discountLimitPercent: 7 });
    expect(changed.status).toBe(200);
    expect(changed.body).toEqual({ role: 'cashier', discountLimitPercent: 7 });
    expect((await cashier.client.get<Me>('/me')).body.current?.discountLimitPercent).toBe(7);
    const listed = await owner.client.get<RoleSetting[]>('/roles');
    expect(listed.body.find((one) => one.role === 'cashier')?.discountLimitPercent).toBe(7);
  });

  test.each([5.5, -1, 101, '5', true])('a discount limit of %j is refused', async (value) => {
    expectRefused(await owner.client.put('/roles/cashier', { discountLimitPercent: value }), 400, 'invalid');
  });

  test('only the cashier has a limit', async () => {
    expect((await owner.client.put('/roles/manager', { discountLimitPercent: 10 })).status).toBe(400);
    expect((await owner.client.put('/roles/nobody', { discountLimitPercent: 10 })).status).toBe(400);
  });

  test('may invite any role, and a helper only with an end time', async () => {
    await invite(owner.client, ['manager']);
    await invite(owner.client, ['owner']);
    expectRefused(await owner.client.post('/invitations', { contact: randomPhone(), roles: ['onboarding_helper'] }), 400, 'invalid');
    expectRefused(await owner.client.post('/invitations', { contact: randomPhone(), roles: ['cashier'], endsAt: new Date(Date.now() + 86_400_000).toISOString() }), 400, 'invalid');
  });

  test('the last owner cannot be removed', async () => {
    const own = (await owner.client.get<Member[]>('/people')).body.find((one) => one.isYou)!;
    expect((await owner.client.put(`/people/${own.id}/roles`, { roles: [] })).status).toBe(409);
    expect((await owner.client.put(`/people/${own.id}/roles`, { roles: ['manager'] })).status).toBe(409);
    expect((await membershipStatus(own.id)).status).toBe('active');
  });

  test('an unknown id is refused', async () => {
    expect((await owner.client.put(`/people/${randomUUID()}/roles`, { roles: ['cashier'] })).status).toBe(404);
    expect((await owner.client.put('/people/not-a-uuid/roles', { roles: ['cashier'] })).status).toBe(400);
  });
});
