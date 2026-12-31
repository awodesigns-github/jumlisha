import { randomUUID } from 'node:crypto';
import type { DeviceRow, Product, Till } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { Client, TillDevice, type Team, addProduct, admin, cleanUp, expectAnswer, makeTeam, makeTill, seat, sell, signInOn } from './helpers.js';

// Making a device a till from the Devices list, by the owner or a manager, and the cashier on that
// device finding its till without them (asked for by Joseph on 31 December 2026).

let team: Team;
let other: Team;
let item: Product;
let counter: Client;

beforeAll(async () => {
  team = await makeTeam();
  other = await makeTeam();
  await makeTill(team.owner.client);
  item = await addProduct(team.owner.client, { price: 1_000, cost: 700, isCounted: true });
  // A cashier signs in on a new device, which then reaches the business but is not a till.
  counter = await signInOn(randomUUID(), team.cashier);
});
afterAll(cleanUp);

describe('Make a till from the Devices list', () => {
  test('a device that is not a till says so to its cashier', async () => {
    const mine = await counter.get<{ till: Till | null }>('/tills/this-device');
    expect({ status: mine.status, body: mine.body }).toEqual({ status: 200, body: { till: null } });
    const list = await team.manager.client.get<DeviceRow[]>('/devices');
    expect(list.body.find((one) => one.id === counter.deviceId)).toMatchObject({ tillNumber: null, isThisDevice: false });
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
    expect(list.body.find((one) => one.id === counter.deviceId)).toMatchObject({ tillNumber: 2 });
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
});
