import { type Me, type SignInResult } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { Client, type Person, addManager, admin, baseUrl, addStaff, cleanUp, expectRefused, lastCode, registerOwner, signIn } from './helpers.js';

// docs/tests.md, Stage 2, Role removed: stops working on a connected device within 5 seconds.
// Sessions live on the server, so a removal takes effect on the next request.
// C2: signing out ends the session on the server, not only in the browser.

let owner: Person;

beforeAll(async () => {
  owner = await registerOwner();
});
afterAll(cleanUp);

describe('role removed', () => {
  test('a manager is refused on the very next request, well within 5 seconds', async () => {
    const manager = await addManager(owner);
    expect((await manager.client.get('/people')).status).toBe(200);
    const removed = await owner.client.put(`/people/${manager.membershipId}/roles`, { roles: [] });
    expect(removed.status).toBe(200);
    const started = Date.now();
    expectRefused(await manager.client.get('/people'), 403, 'not_allowed');
    expect(Date.now() - started).toBeLessThan(5000);
    const me = await manager.client.get<Me>('/me');
    expect(me.body.current).toBeNull();
    expect(me.body.businesses).toEqual([]);
  });

  test('a cashier loses the business on the next request, on every device', async () => {
    const cashier = await addStaff(owner, ['cashier']);
    const second = cashier.client.sameDevice();
    // A second device, signed in with the SMS code.
    const other = new Client();
    const started = await signIn(other, cashier.email, cashier.password);
    const { challengeId } = started.body as Extract<SignInResult, { status: 'needs_code' }>;
    expect((await other.post('/sign-in/code', { challengeId, code: await lastCode(cashier.email) })).status).toBe(200);
    expect((await signIn(second, cashier.phone!, cashier.password)).status).toBe(200);
    for (const device of [cashier.client, second, other]) {
      expect((await device.get<Me>('/me')).body.current?.id).toBe(owner.me.current!.id);
    }

    expect((await owner.client.put(`/people/${cashier.membershipId}/roles`, { roles: [] })).status).toBe(200);
    for (const device of [cashier.client, second, other]) {
      const me = await device.get<Me>('/me');
      expect(me.body.current).toBeNull();
      expectRefused(await device.post('/business', { businessId: owner.me.current!.id }), 403, 'not_allowed');
    }
    // Signing in again does not bring the business back.
    const again = await signIn(cashier.client.sameDevice(), cashier.email, cashier.password);
    expect((again.body as Extract<SignInResult, { status: 'signed_in' }>).me.current).toBeNull();
  });

  test('a manager made a cashier loses the manager rights on the next request', async () => {
    const manager = await addManager(owner);
    expect((await owner.client.put(`/people/${manager.membershipId}/roles`, { roles: ['cashier'] })).status).toBe(200);
    expectRefused(await manager.client.get('/people'), 403, 'not_allowed');
    expect((await manager.client.get<Me>('/me')).body.current?.roles).toEqual(['cashier']);
  });

  test('roles given back work again', async () => {
    const cashier = await addStaff(owner, ['cashier']);
    await owner.client.put(`/people/${cashier.membershipId}/roles`, { roles: [] });
    expect((await owner.client.put(`/people/${cashier.membershipId}/roles`, { roles: ['stock_keeper'] })).status).toBe(200);
    const chosen = await cashier.client.post<Me>('/business', { businessId: owner.me.current!.id });
    expect(chosen.body.current?.roles).toEqual(['stock_keeper']);
  });
});

describe('an onboarding helper', () => {
  test('loses the business on the next request once the end time has passed', async () => {
    const helper = await addStaff(owner, ['onboarding_helper'], new Date(Date.now() + 3_600_000).toISOString());
    expect((await helper.client.get<Me>('/me')).body.current?.roles).toEqual(['onboarding_helper']);
    // Time cannot be moved on the server, so the stored end is moved into the past.
    await admin.query(`update membership set ends_at = now() - interval '1 second' where id = $1`, [helper.membershipId]);
    const me = await helper.client.get<Me>('/me');
    expect(me.body.current).toBeNull();
    expectRefused(await helper.client.post('/business', { businessId: owner.me.current!.id }), 403, 'not_allowed');
  });
});

describe('a removed device', () => {
  test('is refused the business on the next request', async () => {
    const cashier = await addStaff(owner, ['cashier']);
    expect((await cashier.client.get<Me>('/me')).body.current).not.toBeNull();
    // There is no address to remove a device in phase 1, so the owner's removal is made in the database.
    await admin.query('update device set removed_at = now() where business_id = $1 and id = $2', [owner.me.current!.id, cashier.client.deviceId]);
    expect((await cashier.client.get<Me>('/me')).body.current).toBeNull();
    // It says why, so the app can offer to set the device up again as a new one.
    const chosen = await cashier.client.post('/business', { businessId: owner.me.current!.id });
    expect({ status: chosen.status, body: chosen.body }).toEqual({ status: 403, body: { code: 'not_allowed', reason: 'device_removed' } });
    expect((await cashier.client.get<Me>('/me')).body.current).toBeNull();
  });
});

describe('sign-out', () => {
  test('ends the session on the server, so the old cookie is refused', async () => {
    const person = await registerOwner();
    const oldCookie = person.client.cookie!;
    // Another device of the same person keeps working.
    const other = person.client.sameDevice();
    expect((await signIn(other, person.email, person.password)).status).toBe(200);

    const out = await person.client.post('/sign-out');
    expect(out.status).toBe(204);
    expect(out.cookie).toBe('');
    expect(person.client.cookie).toBeNull();

    const replay = new Client(person.client.deviceId);
    replay.cookie = oldCookie;
    expectRefused(await replay.get('/me'), 401, 'not_signed_in');
    expectRefused(await replay.get('/people'), 401, 'not_signed_in');
    expectRefused(await replay.post('/unlock', { password: person.password }), 401, 'not_signed_in');
    expect((await other.get('/me')).status).toBe(200);
  });

  test('without a session is harmless', async () => {
    expect((await new Client().post('/sign-out')).status).toBe(204);
  });
});

describe('the session cookie', () => {
  test('is httpOnly and SameSite=Lax', async () => {
    const person = await registerOwner();
    const response = await fetch(`${baseUrl()}/api/sign-in`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': person.client.address },
      body: JSON.stringify({ login: person.email, password: person.password, deviceId: person.client.deviceId }),
    });
    const line = response.headers.getSetCookie().find((one) => one.startsWith('jumlisha_session='))!;
    expect(line).toMatch(/HttpOnly/i);
    expect(line).toMatch(/SameSite=Lax/i);
    expect(line).toMatch(/Path=\//);
  });
});
