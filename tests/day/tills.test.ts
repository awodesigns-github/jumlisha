import { randomUUID } from 'node:crypto';
import type { DeviceRow, Product, Till } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Me } from '@jumlisha/shared';
import { Client, TillDevice, type Team, addProduct, admin, cleanUp, expectAnswer, lastCode, makeTeam, makeTill, seat, sell, signIn, signInOn } from './helpers.js';

// Making a device a till from the Devices list, by the owner or a manager, and the cashier on that
// device finding its till without them (asked for by Joseph on 31 December 2026).

let team: Team;
let other: Team;
let item: Product;
let counter: Client;
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; SM-A145F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

beforeAll(async () => {
  team = await makeTeam();
  other = await makeTeam();
  await makeTill(team.owner.client);
  item = await addProduct(team.owner.client, { price: 1_000, cost: 700, isCounted: true });
  // A cashier signs in on a new device, which then reaches the business but is not a till.
  counter = await signInOn(randomUUID(), team.cashier, ANDROID);
});
afterAll(cleanUp);

describe('Make a till from the Devices list', () => {
  test('a device that is not a till says so to its cashier', async () => {
    const mine = await counter.get<{ till: Till | null }>('/tills/this-device');
    expect({ status: mine.status, body: mine.body }).toEqual({ status: 200, body: { till: null } });
    const list = await team.manager.client.get<DeviceRow[]>('/devices');
    expect(list.body.find((one) => one.id === counter.deviceId)).toMatchObject({ tillNumber: null, tillSince: null, isThisDevice: false, system: 'Android 14, Chrome' });
  });

  test('cashiers, stock keepers and helpers may not make a till', async () => {
    for (const client of [counter, team.cashier.client, team.stockKeeper.client, team.helper.client]) {
      expectAnswer(await client.post(`/devices/${counter.deviceId}/till`, {}), 403, { code: 'not_allowed' });
    }
    expect((await admin.query('select till_id from device where id = $1', [counter.deviceId])).rows[0].till_id).toBeNull();
  });

  test('a manager makes it a till; the same again answers the same till; audited', async () => {
    const made = await team.manager.client.post<Till>(`/devices/${counter.deviceId}/till`, { name: 'Back counter' });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(made.body).toMatchObject({ number: 2, name: 'Back counter' });
    const again = await team.owner.client.post<Till>(`/devices/${counter.deviceId}/till`, {});
    expect(again.body).toEqual(made.body);
    const audit = await admin.query(`select count(*)::int as n from audit_event where action = 'till_added' and target_id = $1`, [made.body.id]);
    expect(audit.rows[0].n).toBe(1);
    const list = await team.owner.client.get<DeviceRow[]>('/devices');
    const row = list.body.find((one) => one.id === counter.deviceId)!;
    expect(row).toMatchObject({ tillNumber: 2, system: 'Android 14, Chrome' });
    expect(Math.abs(Date.parse(row.tillSince!) - Date.now())).toBeLessThan(60_000);
  });

  test('the cashier on that device finds its till and sells on it, without a manager there', async () => {
    const mine = await counter.get<{ till: Till | null }>('/tills/this-device');
    expect(mine.body.till).toMatchObject({ number: 2, name: 'Back counter' });
    const at = await seat(counter, new TillDevice(mine.body.till!, counter.deviceId));
    await sell(at, { lines: [{ product: item }] });
  });

  test('an unknown device, a removed one or another business’s device is not found', async () => {
    expectAnswer(await team.owner.client.post(`/devices/${randomUUID()}/till`, {}), 404, { code: 'not_found' });
    expectAnswer(await team.owner.client.post(`/devices/${other.owner.client.deviceId}/till`, {}), 404, { code: 'not_found' });
    const gone = await signInOn(randomUUID(), team.stockKeeper);
    expectAnswer(await team.owner.client.call('DELETE', `/devices/${gone.deviceId}`), 204);
    expectAnswer(await team.manager.client.post(`/devices/${gone.deviceId}/till`, {}), 404, { code: 'not_found' });
  });

  test('a name longer than 60 characters is refused', async () => {
    const spare = await signInOn(randomUUID(), team.cashier);
    expectAnswer(await team.owner.client.post(`/devices/${spare.deviceId}/till`, { name: 'x'.repeat(61) }), 400);
  });

  test('a removed device is told so, and set up again as a new device it can be made a till again', async () => {
    const oldId = randomUUID();
    const phone = await signInOn(oldId, team.cashier, IPHONE);
    expectAnswer(await team.owner.client.call('DELETE', `/devices/${oldId}`), 204);
    // Signing in again on the removed device: it reaches no business, and says why.
    const again = new Client(oldId);
    const first = await signIn(again, team.cashier.email, team.cashier.password);
    expect(first.status).toBe(200);
    const me = (await again.get<Me>('/me')).body;
    expect(me.current).toBeNull();
    expect(me.businesses).toEqual([expect.objectContaining({ id: team.owner.me.current!.id, deviceRemoved: true })]);
    expectAnswer(await again.post('/business', { businessId: team.owner.me.current!.id }), 403, { code: 'not_allowed', reason: 'device_removed' });
    expectAnswer(await phone.get('/tills/this-device'), 401);
    // Another device of the same person is not marked removed.
    expect((await counter.get<Me>('/me')).body.businesses[0]).not.toHaveProperty('deviceRemoved');
    // Set up again: a new device id, the email code, then the owner makes it a till.
    const fresh = new Client(randomUUID());
    fresh.agent = IPHONE;
    const start = await signIn(fresh, team.cashier.email, team.cashier.password);
    expect(start.body.status).toBe('needs_code');
    if (start.body.status === 'needs_code') {
      expect((await fresh.post('/sign-in/code', { challengeId: start.body.challengeId, code: await lastCode(team.cashier.email) })).status).toBe(200);
    }
    const list = await team.owner.client.get<DeviceRow[]>('/devices');
    expect(list.body.find((one) => one.id === oldId)).toBeUndefined();
    expect(list.body.find((one) => one.id === fresh.deviceId)).toMatchObject({ tillNumber: null, system: 'iPhone, iOS 18, Safari' });
    const made = await team.owner.client.post<Till>(`/devices/${fresh.deviceId}/till`, {});
    expect(made.status).toBe(200);
    expect((await fresh.get<{ till: Till | null }>('/tills/this-device')).body.till).toEqual(made.body);
    // The owner can remove it again.
    expectAnswer(await team.owner.client.call('DELETE', `/devices/${fresh.deviceId}`), 204);
  });
});
