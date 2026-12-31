import { randomUUID } from 'node:crypto';
import type { Me, Member } from '@jumlisha/shared';
import { afterAll, expect, test } from 'vitest';
import { Client, addStaff, admin, cleanUp, invite, lastCode, registerOwner, signIn } from './helpers.js';

// A person removed from a business keeps no roles there, and invited back with an account they
// already have, they get the new role (Joseph, 31 December 2026).

afterAll(cleanUp);

test('removing the last role removes the person and clears every role they had; audited with the old ones', async () => {
  const owner = await registerOwner();
  const cashier = await addStaff(owner, ['cashier', 'stock_keeper']);
  const removed = await owner.client.put<Member>(`/people/${cashier.membershipId}/roles`, { roles: [] });
  expect(removed.status).toBe(200);
  expect(removed.body).toMatchObject({ status: 'removed', roles: [] });
  const row = await admin.query('select roles, status, ends_at from membership where id = $1', [cashier.membershipId]);
  expect(row.rows[0]).toEqual({ roles: [], status: 'removed', ends_at: null });
  const audit = await admin.query(`select before from audit_event where action = 'roles_changed' and target_id = $1`, [cashier.membershipId]);
  expect(audit.rows[0].before.roles).toEqual(['cashier', 'stock_keeper']);
  // Their open session reaches nothing there.
  expect((await cashier.client.get<Me>('/me')).body.current).toBeNull();
  expect((await cashier.client.get('/people')).status).toBe(403);
  // The database refuses an active member with no role.
  await expect(admin.query(`update membership set status = 'active' where id = $1`, [cashier.membershipId])).rejects.toThrow();
});

test('a removed person with an account, invited again, signs in, accepts and has the new role', async () => {
  const owner = await registerOwner();
  const person = await addStaff(owner, ['stock_keeper']);
  expect((await owner.client.put(`/people/${person.membershipId}/roles`, { roles: [] })).status).toBe(200);
  const sent = await invite(owner.client, ['cashier'], person.email);
  const view = await new Client().get<{ hasAccount: boolean }>(`/invitations/${sent.token}`);
  expect(view.body.hasAccount).toBe(true);
  const browser = new Client(randomUUID());
  const first = await signIn(browser, person.email, person.password);
  if (first.body.status === 'needs_code') {
    expect((await browser.post('/sign-in/code', { challengeId: first.body.challengeId, code: await lastCode(person.email) })).status).toBe(200);
  }
  const joined = await browser.post<Me>(`/invitations/${sent.token}/accept`, {});
  expect(joined.status).toBe(200);
  expect(joined.body.current).toMatchObject({ id: owner.me.current!.id, roles: ['cashier'] });
  const row = await admin.query('select roles, status from membership where id = $1', [person.membershipId]);
  // Only the new role: the stock keeper role they had before does not come back with it.
  expect(row.rows[0]).toEqual({ roles: ['cashier'], status: 'active' });
  const people = await owner.client.get<Member[]>('/people');
  expect(people.body.find((one) => one.id === person.membershipId)).toMatchObject({ roles: ['cashier'], status: 'active' });
});
