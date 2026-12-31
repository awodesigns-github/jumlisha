import { randomUUID } from 'node:crypto';
import type { BusinessDetails, DeviceRow, Me, Product } from '@jumlisha/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  Client, type Seat, type Team, addProduct, admin, approve, cleanUp, deviceKey, download, expectAnswer, giveBack,
  makeReturn, makeSale, signIn, countShift, countBody, closeShift, closeBody, openShift, makeTeam, makeTill, moveCash, offlineApproval, seat, sell, send, signInOn, unzip, outOf,
} from './helpers.js';

// A6: business details for the slip, devices and removing one, and the download of everything.

let team: Team;
let businessId: string;
let owner: Seat;
let item: Product;

beforeAll(async () => {
  team = await makeTeam();
  businessId = team.owner.me.current!.id;
  owner = await seat(team.owner.client, await makeTill(team.owner.client));
  item = await addProduct(team.owner.client, { price: 1_000, cost: 700, isCounted: true });
});
afterAll(cleanUp);

describe('Business details', () => {
  const details: BusinessDetails = { name: 'Test Duka la Mama', phone: '+255700000101', address: 'Test Mtaa 1, Arusha', taxNumber: '123-456-789', slipFooter: 'Asante, karibu tena' };

  test('the owner changes them; everyone in the business reads them for the slip; audited', async () => {
    expectAnswer(await team.owner.client.put('/business', details), 204);
    for (const person of [team.owner, team.manager, team.cashier, team.stockKeeper, team.helper]) {
      const answer = await person.client.get<BusinessDetails>('/business');
      expect({ status: answer.status, body: answer.body }).toEqual({ status: 200, body: details });
    }
    const audit = await admin.query(`select before, after from audit_event where action = 'business_changed' and business_id = $1`, [businessId]);
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].after).toEqual(details);
    expect(audit.rows[0].before).toMatchObject({ taxNumber: null, slipFooter: null });
  });

  test('only the owner may change them', async () => {
    for (const person of [team.manager, team.cashier, team.stockKeeper, team.helper]) {
      expectAnswer(await person.client.put('/business', { ...details, name: 'Test Taken' }), 403, { code: 'not_allowed' });
    }
    expect((await team.owner.client.get<BusinessDetails>('/business')).body.name).toBe(details.name);
  });

  test('empty means nothing, and wrong values are refused', async () => {
    expectAnswer(await team.owner.client.put('/business', { name: details.name, phone: null, address: '', taxNumber: '', slipFooter: null }), 204);
    expect((await team.owner.client.get<BusinessDetails>('/business')).body).toEqual({ name: details.name, phone: null, address: null, taxNumber: null, slipFooter: null });
    for (const bad of [
      { name: '' }, { name: 'x'.repeat(121) }, { taxNumber: 'TIN 123' }, { taxNumber: '-123' }, { taxNumber: '1'.repeat(21) },
      { address: 'x'.repeat(201) }, { slipFooter: 'x'.repeat(201) }, { phone: 'not a phone' }, { name: 'Line\nbreak' },
    ]) {
      expectAnswer(await team.owner.client.put('/business', { ...details, ...bad }), 400, { code: 'invalid' });
    }
    expectAnswer(await team.owner.client.put('/business', details), 204);
  });
});

describe('Devices', () => {
  let managerDevice: string;
  let cashierThere: Client;
  let freshManager: Client;

  beforeAll(async () => {
    managerDevice = team.manager.client.deviceId;
  });

  test('the owner sees the devices, which one is theirs, and the till numbers', async () => {
    const till2 = await makeTill(team.manager.client);
    expect(till2.till.number).toBe(2);
    cashierThere = await signInOn(managerDevice, team.cashier);
    const at = await seat(cashierThere, till2);
    await sell(at, { lines: [{ product: item }] });
    const devices = await team.owner.client.get<DeviceRow[]>('/devices');
    expect(devices.status).toBe(200);
    const mine = devices.body.find((one) => one.id === team.owner.client.deviceId)!;
    expect(mine).toMatchObject({ isThisDevice: true, tillNumber: 1 });
    const theirs = devices.body.find((one) => one.id === managerDevice)!;
    expect(theirs).toMatchObject({ isThisDevice: false, tillNumber: 2 });
    expect(theirs.lastSaleAt).not.toBeNull();
    expect(devices.body.filter((one) => one.isThisDevice)).toHaveLength(1);
    // Managers see the list too, to make tills; only the owner removes a device.
    expect((await team.manager.client.get<DeviceRow[]>('/devices')).status).toBe(200);
    for (const person of [team.stockKeeper, team.helper]) expectAnswer(await person.client.get('/devices'), 403, { code: 'not_allowed' });
    expectAnswer(await cashierThere.get('/devices'), 403, { code: 'not_allowed' });
  });

  test('the owner cannot remove their own device; others cannot remove any', async () => {
    expectAnswer(await team.owner.client.call('DELETE', `/devices/${team.owner.client.deviceId}`), 403, { code: 'not_allowed' });
    expectAnswer(await team.manager.client.call('DELETE', `/devices/${team.owner.client.deviceId}`), 403, { code: 'not_allowed' });
    expectAnswer(await cashierThere.call('DELETE', `/devices/${managerDevice}`), 403, { code: 'not_allowed' });
    expectAnswer(await team.owner.client.call('DELETE', `/devices/${randomUUID()}`), 404, { code: 'not_found' });
    expect((await admin.query('select removed_at from device where id = $1', [team.owner.client.deviceId])).rows[0].removed_at).toBeNull();
  });

  test('removing a device ends its sessions and its keys, keeps its till number, and is audited', async () => {
    // The manager signs in on the cashier's till device for an offline key there.
    const key = await deviceKey(team.manager.client);
    expect((await admin.query('select from device_key where device_id = $1', [managerDevice])).rowCount).toBe(1);
    const tillId = (await admin.query('select till_id from device where id = $1', [managerDevice])).rows[0].till_id;
    const shift = (await admin.query('select id from shift where till_id = $1 limit 1', [tillId])).rows[0].id;

    // Its till has a shift not closed: the owner must confirm (phase 5 security review).
    expectAnswer(await team.owner.client.call('DELETE', `/devices/${managerDevice}`), 409, { code: 'invalid', reason: 'open_shift', shiftIds: [shift] });
    expectAnswer(await team.owner.client.call('DELETE', `/devices/${managerDevice}`, { confirm: false }), 409, { code: 'invalid', reason: 'open_shift', shiftIds: [shift] });
    expect((await admin.query('select removed_at from device where id = $1', [managerDevice])).rows[0].removed_at).toBeNull();
    expect((await cashierThere.get<Me>('/me')).status).toBe(200);
    expectAnswer(await team.owner.client.call('DELETE', `/devices/${managerDevice}`, { confirm: true }), 204);
    for (const client of [team.manager.client, cashierThere]) expect((await client.get<Me>('/me')).status).toBe(401);
    const sessions = await admin.query('select from session where device_id = $1 and ended_at is null', [managerDevice]);
    expect(sessions.rowCount).toBe(0);
    expect((await admin.query('select from device_key where device_id = $1', [managerDevice])).rowCount).toBe(0);
    const audit = await admin.query(`select after from audit_event where action = 'device_removed' and target_id = $1`, [managerDevice]);
    expect(audit.rows).toEqual([{ after: { confirmed: true, openShifts: [shift] } }]);
    const devices = await team.owner.client.get<DeviceRow[]>('/devices');
    expect(devices.body.map((one) => one.id)).not.toContain(managerDevice);
    // Removing again changes nothing.
    expectAnswer(await team.owner.client.call('DELETE', `/devices/${managerDevice}`), 204);
    expect((await admin.query(`select from audit_event where action = 'device_removed' and target_id = $1`, [managerDevice])).rowCount).toBe(1);

    // The till keeps number 2: a new device gets 3.
    expect((await admin.query('select number from till where id = $1', [tillId])).rows[0].number).toBe(2);
    freshManager = await signInOn(randomUUID(), team.manager);
    const till3 = await makeTill(freshManager);
    expect(till3.till.number).toBe(3);

    // Signing in on the removed device again does not let it into the business, so it can
    // send nothing there; the old key is gone with it.
    await expect(signInOn(managerDevice, team.cashier)).rejects.toThrow(/expected 403 to be 200/);
    const again = new Client(managerDevice);
    expect((await signIn(again, team.cashier.email, team.cashier.password)).status).toBe(200);
    const me = await again.get<Me>('/me');
    expect(me.body.current ?? null).toBeNull();
    expectAnswer(await again.post('/business', { businessId }), 403, { code: 'not_allowed', reason: 'device_removed' });
    const at: Seat = { client: again, till: { till: { id: tillId, number: 2, name: '' }, deviceId: managerDevice, next: 50, number: () => 50 } as never, shiftId: shift };
    const sale = makeSale(at, { lines: [{ product: item }] });
    expect((await send(at, { ...sale, approvals: [offlineApproval(key, sale.id, 'discount_above_limit', 0)] })).status).toBe(403);
    expect((await admin.query('select from sale where id = $1', [sale.id])).rowCount).toBe(0);
  });

  test('the owner counts and closes the shift left on the removed device, from their own; flagged and audited', async () => {
    const tillId = (await admin.query('select till_id from device where id = $1', [managerDevice])).rows[0].till_id;
    const shift = (await admin.query('select id from shift where till_id = $1 limit 1', [tillId])).rows[0].id as string;
    // A manager may not: only an owner, and only for a till whose device is removed.
    expectAnswer(await countShift(freshManager, shift, countBody(1_000)), 422, { code: 'not_allowed', reason: 'not_this_till' });
    expect((await admin.query('select from shift_count where shift_id = $1', [shift])).rowCount).toBe(0);
    // One sale of 1,000 in cash: 1,000 expected.
    const answer = await countShift(team.owner.client, shift, countBody(1_000));
    expect({ status: answer.status, body: answer.body }).toEqual({ status: 200, body: { expected: 1_000, counted: 1_000, difference: 0, byMethod: [] } });
    const counted = await admin.query(`select after from audit_event where action = 'stranded_shift_counted' and target_id = $1`, [shift]);
    expect(counted.rows).toEqual([{ after: { counted: 1_000, expected: 1_000 } }]);
    const approval = await approve(owner, shift, 'close_shift', team.owner, 0);
    expectAnswer(await closeShift(team.owner.client, shift, closeBody([approval], null)), 204);
    const close = await admin.query('select closed_by, flags from shift_close where shift_id = $1', [shift]);
    expect(close.rows).toEqual([{ closed_by: team.owner.me.person.id, flags: ['stranded'] }]);
    // The owner cannot do so on a till whose device is still in use.
    const tillThree = (await admin.query('select till_id from device where id = $1', [freshManager.deviceId])).rows[0].till_id;
    const other = await openShift(freshManager, { till: { id: tillThree, number: 3, name: '' }, deviceId: freshManager.deviceId } as never);
    expectAnswer(await countShift(team.owner.client, other, countBody(0)), 422, { code: 'not_allowed', reason: 'not_this_till' });
    expect((await admin.query('select from shift_count where shift_id = $1', [other])).rowCount).toBe(0);
  });
});

describe('Download everything', () => {
  test('owner only, audited, with every file, safe text and no secrets', async () => {
    // Text that a spreadsheet would run, and a person with a known password and session.
    await addProduct(team.owner.client, { name: '=HYPERLINK("http://example.invalid","x")', price: 500 });
    await addProduct(team.owner.client, { name: '+255 Test, "quoted"', price: 500 });
    const sold = await sell(owner, { lines: [{ product: item }] });
    const ret = makeReturn(owner, { sale: sold, lines: [{ index: 0, quantity: 1 }] });
    ret.approvals = [await approve(owner, ret.id, 'refund', team.owner, outOf(ret))];
    await giveBack(owner, ret, true);
    await moveCash(owner, 'out', 500, { reason: '@SUM(1+1)' });
    const key = await deviceKey(team.owner.client);

    for (const person of [team.manager, team.cashier, team.stockKeeper, team.helper]) {
      const fresh = person.client;
      const answer = await download(fresh, '/export.zip');
      expect([401, 403]).toContain(answer.status);
      expect(answer.bytes.subarray(0, 2).toString()).not.toBe('PK');
    }
    expect((await download(null, '/export.zip')).status).toBe(401);

    const zip = await download(team.owner.client, '/export.zip');
    expect(zip.status).toBe(200);
    expect(zip.headers.get('content-type')).toBe('application/zip');
    expect(zip.headers.get('cache-control')).toBe('no-store');
    expect(zip.headers.get('content-disposition')).toMatch(/^attachment/);
    const files = unzip(zip.bytes);
    for (const name of ['products.csv', 'stock.csv', 'sales.csv', 'sale_lines.csv', 'payments.csv', 'returns.csv', 'shifts.csv', 'cash_movements.csv', 'people.csv']) {
      expect([...files.keys()], name).toContain(name);
    }
    const all = [...files.values()].map((one) => one.toString('utf8')).join('\n');
    // Safe text: a cell starting = + - @ gets a ' in front and every text is quoted.
    expect(files.get('products.csv')!.toString()).toContain(`"'=HYPERLINK(""http://example.invalid"",""x"")"`);
    expect(files.get('products.csv')!.toString()).toContain(`"'+255 Test, ""quoted"""`);
    expect(files.get('cash_movements.csv')!.toString()).toContain(`"'@SUM(1+1)"`);
    // Numbers below 0 stay numbers; nothing else starts a cell with = + - @.
    expect(all).not.toMatch(/(^|,)([=+@]|-[^0-9])/m);
    // What is in it is this business's.
    expect(files.get('sales.csv')!.toString()).toContain(sold.id);
    expect(files.get('returns.csv')!.toString()).toContain(ret.id);
    // No password hashes, session tokens, codes or keys, by name or by value.
    expect(all).not.toMatch(/\$argon2/);
    expect(all.toLowerCase()).not.toMatch(/password|_hash|token|key_cipher|cookie/);
    expect(all).not.toContain(team.owner.client.cookie!);
    expect(all).not.toContain(key.key);
    expect(all).not.toContain(ret.approvals[0]!.token);
    for (const person of [team.owner, team.manager, team.cashier]) expect(all).not.toContain(person.password);
    const hashes = await admin.query('select password_hash from person where id = any($1) and password_hash is not null', [[team.owner.me.person.id, team.cashier.me.person.id]]);
    for (const row of hashes.rows) expect(all).not.toContain(row.password_hash);

    const audit = await admin.query(`select created_by, after from audit_event where action = 'data_downloaded' and business_id = $1`, [businessId]);
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].after).toMatchObject({ what: 'everything' });
    expect(audit.rows[0].after.rows['sales.csv']).toBeGreaterThan(0);
  });
});

