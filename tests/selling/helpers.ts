import { createDecipheriv, createHmac, pbkdf2Sync, randomBytes, randomUUID } from 'node:crypto';
import type { Approval, ApprovalAction, ApprovalToken, DeviceKey, Me, PaymentMethod, Product, Sale, SaleLine, SealedDeviceKey, SignInResult, Till } from '@jumlisha/shared';
import { shareDiscount } from '@jumlisha/shared';
import { expect } from 'vitest';
import { type Answer, Client, type Person, admin, lastCode, signIn } from '../products/helpers.js';

export * from '../products/helpers.js';

// Phase 3: selling. Amounts in the tests are written out by hand from tests.md. Only the sharing
// of a sale discount over several lines uses shareDiscount, which tests/unit/money.test.ts checks
// on its own.

/**
 * Signs a person in on a device, with the code from the outbox when the device is new to them.
 * Each new device costs one code, and a contact may have 5 an hour, so tests keep to few devices.
 */
export async function signInOn(deviceId: string, person: Person, agent?: string): Promise<Client> {
  const client = new Client(deviceId);
  if (agent) client.agent = agent;
  const first = await signIn(client, person.email, person.password);
  expect(first.status, JSON.stringify(first.body)).toBe(200);
  if (first.body.status === 'needs_code') {
    const done = await client.post<Me>('/sign-in/code', { challengeId: first.body.challengeId, code: await lastCode(person.email) });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
  }
  const me = await client.get<Me>('/me');
  if (!me.body.current) {
    const chosen = await client.post<Me>('/business', { businessId: me.body.businesses[0]!.id });
    expect(chosen.status).toBe(200);
  }
  return client;
}

/** A till on a device, with the counter for its slip numbers. */
export class TillDevice {
  next = 1;
  constructor(
    readonly till: Till,
    readonly deviceId: string,
  ) {}
  number(): number {
    return this.next++;
  }
}

/** Makes the client's device a till. The client must be a manager or owner. */
export async function makeTill(by: Client, name?: string): Promise<TillDevice> {
  const answer = await by.post<Till>('/tills/this-device', { deviceId: by.deviceId, ...(name ? { name } : {}) });
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return new TillDevice(answer.body, by.deviceId);
}

/** Opens a shift on the till for the client's person. */
export async function openShift(by: Client, till: TillDevice, openingCash = 0): Promise<string> {
  const id = randomUUID();
  const answer = await by.post('/shifts', { id, tillId: till.till.id, openingCash, deviceTime: new Date().toISOString() });
  expect(answer.status, JSON.stringify(answer.body)).toBe(204);
  return id;
}

/** A seller at a till, with an open shift. */
export interface Seat {
  client: Client;
  till: TillDevice;
  shiftId: string;
}

export async function seat(client: Client, till: TillDevice): Promise<Seat> {
  return { client, till, shiftId: await openShift(client, till) };
}

export interface LineSpec {
  product: Product;
  /** Defaults to the first variant. */
  variantIndex?: number;
  unitId?: string | null;
  quantity?: number;
  /** Defaults to the variant's or the unit's price. */
  unitPrice?: number;
  pricedPer?: 1 | 1000;
  /** The line's own discount. */
  discount?: number;
}

export interface SaleSpec {
  lines: LineSpec[];
  saleDiscount?: number;
  /** Payments; without them, cash for the total. `cash` is the cash taken, for change. */
  payments?: { method: PaymentMethod; amount: number; reference?: string | null }[];
  approvals?: Approval[];
  isPractice?: boolean;
  number?: number;
  id?: string;
}

/** The base-unit price of a line, worked out without the code under test. */
function priceOf(spec: LineSpec): number {
  const variant = spec.product.variants[spec.variantIndex ?? 0]!;
  if (spec.unitPrice !== undefined) return spec.unitPrice;
  if (spec.unitId) return variant.units.find((one) => one.id === spec.unitId)!.price;
  return variant.price;
}

/** A sale as a correct device makes it. Tests spoil it on purpose afterwards. */
export function makeSale(at: Seat, spec: SaleSpec): Sale {
  const raw = spec.lines.map((one) => {
    const variant = one.product.variants[one.variantIndex ?? 0]!;
    const pricedPer = one.pricedPer ?? (one.unitId ? 1 : one.product.baseUnit === 'piece' ? 1 : 1000);
    const quantity = one.quantity ?? 1;
    const unitPrice = priceOf(one);
    // Halves up, in whole numbers: (2qp + d) / 2d.
    const gross = Math.floor((2 * quantity * unitPrice + pricedPer) / (2 * pricedPer));
    return { one, variant, pricedPer, quantity, unitPrice, own: one.discount ?? 0, afterOwn: gross - (one.discount ?? 0) };
  });
  const saleDiscount = spec.saleDiscount ?? 0;
  const shares = shareDiscount(raw.map((one) => one.afterOwn), saleDiscount);
  const lines: SaleLine[] = raw.map((one, i) => ({
    id: randomUUID(),
    variantId: one.variant.id,
    unitId: one.one.unitId ?? null,
    quantity: one.quantity,
    unitPrice: one.unitPrice,
    pricedPer: one.pricedPer,
    discount: one.own + shares[i]!,
    total: one.afterOwn - shares[i]!,
    taxCategory: null,
    taxAmount: 0,
    nameAtSale: one.one.product.name,
  }));
  const total = lines.reduce((sum, one) => sum + one.total, 0);
  const payments = (spec.payments ?? [{ method: 'cash' as const, amount: total }]).map((one) => ({
    id: randomUUID(), method: one.method, amount: one.amount, reference: one.reference ?? null,
  }));
  const paid = payments.reduce((sum, one) => sum + one.amount, 0);
  return {
    id: spec.id ?? randomUUID(),
    tillId: at.till.till.id,
    shiftId: at.shiftId,
    number: spec.number ?? at.till.number(),
    deviceTime: new Date().toISOString(),
    isPractice: spec.isPractice ?? false,
    lines,
    saleDiscount,
    total,
    payments,
    change: paid - total,
    approvals: spec.approvals ?? [],
    parkedSaleId: null,
  };
}

export const send = (at: Seat, sale: Sale) => at.client.post<{ saved: string; flagged: boolean } | { code: string; reason?: string }>('/sales', sale);

/** Sends a sale and expects it kept. */
export async function sell(at: Seat, spec: SaleSpec): Promise<Sale> {
  const sale = makeSale(at, spec);
  const answer = await send(at, sale);
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  expect(answer.body).toEqual({ saved: sale.id, flagged: false });
  return sale;
}

/** Expects the sale refused with exactly this code and reason. */
export function expectRefusedSale(answer: Answer<unknown>, status: number, code: string, reason: string): void {
  expect({ status: answer.status, body: answer.body }).toEqual({ status, body: { code, reason } });
}

/**
 * Online approval: the approver signs on the till, for one action on one sale, return or shift, and
 * one amount (sales.ts ApprovalAsk): the sale's discount, the payment whose reference was used
 * before, the money going out, or counted − expected.
 */
export async function approve(at: Seat, saleId: string, action: ApprovalAction, approver: Person, amount: number): Promise<Approval> {
  const answer = await at.client.post<ApprovalToken>('/approvals', { action, saleId, amount, login: approver.email, password: approver.password });
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  expect(answer.body.approvedBy).toBe(approver.me.person.id);
  return { id: answer.body.approvalId, action, amount, approvedBy: answer.body.approvedBy, method: 'online', token: answer.body.token };
}

/** The whole discount of a sale as the server works it out: subtotal less total, so every line's discount. */
export const discountOf = (sale: Sale): number => sale.lines.reduce((sum, one) => sum + one.discount, 0);

/** Adds stock with the admin user, as a delivery would in a later phase. */
export async function addStock(businessId: string, product: Product, quantity: number, variantIndex = 0): Promise<void> {
  await admin.query(
    `insert into stock_movement (id, business_id, branch_id, variant_id, quantity, reason)
     values ($1, $2, (select id from branch where business_id = $2 order by created_at limit 1), $3, $4, 'delivery')`,
    [randomUUID(), businessId, product.variants[variantIndex]!.id, quantity],
  );
}

/** Stock left and Check shelf, as the server answers them to someone who may see stock. */
export async function stockOf(by: Client, product: Product, variantIndex = 0): Promise<{ stockOnHand?: number; checkShelf?: boolean }> {
  const answer = await by.get<Product>(`/products/${product.id}`);
  expect(answer.status).toBe(200);
  const variant = answer.body.variants.find((one) => one.id === product.variants[variantIndex]!.id)!;
  return { stockOnHand: variant.stockOnHand, checkShelf: variant.checkShelf };
}

/** Everything the database holds for one sale, read with the admin user. */
export async function stored(saleId: string) {
  const sale = await admin.query('select * from sale where id = $1', [saleId]);
  const lines = await admin.query('select * from sale_line where sale_id = $1 order by position', [saleId]);
  const payments = await admin.query('select * from payment where sale_id = $1 order by amount desc', [saleId]);
  const movements = await admin.query(
    'select m.* from stock_movement m join sale_line l on l.id = m.source_id where l.sale_id = $1',
    [saleId],
  );
  const approvals = await admin.query('select * from approval where target_id = $1', [saleId]);
  return { sale: sale.rows, lines: lines.rows, payments: payments.rows, movements: movements.rows, approvals: approvals.rows };
}

/** The key a manager or owner signed in on this device gets for offline approvals here. */
export async function deviceKey(by: Client): Promise<DeviceKey> {
  const answer = await by.post<DeviceKey>('/device-key');
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  expect(answer.body.deviceId).toBe(by.deviceId);
  return answer.body;
}

/** A key nobody was given, for forged approvals. */
export const forgedKey = (personId: string, deviceId: string): DeviceKey => ({ personId, deviceId, key: randomBytes(32).toString('base64url') });

/**
 * An offline approval as the device signs it (packages/shared/src/sales.ts): hex HMAC-SHA256 with
 * the approver's device key over `${id}|${saleId}|${action}|${approvedBy}|${deviceId}|${amount}`.
 * Written here from the contract, not taken from the app.
 */
export function offlineApproval(
  key: DeviceKey, saleId: string, action: ApprovalAction, amount: number,
  { id = randomUUID(), approvedBy = key.personId, deviceId = key.deviceId }: { id?: string; approvedBy?: string; deviceId?: string } = {},
): Approval {
  const token = createHmac('sha256', Buffer.from(key.key, 'base64url')).update([id, saleId, action, approvedBy, deviceId, String(amount)].join('|')).digest('hex');
  return { id, action, amount, approvedBy, method: 'offline', token };
}

/**
 * Opens a sealed key as the device does (sales.ts SealedDeviceKey): PBKDF2-SHA-256 of the password,
 * 600,000 rounds, to AES-256-GCM; data is the ciphertext and then the 16 byte tag. Throws when the
 * password is not the one it was sealed under.
 */
export function openSealed(sealed: SealedDeviceKey, password: string): DeviceKey {
  const aes = pbkdf2Sync(Buffer.from(password, 'utf8'), Buffer.from(sealed.salt, 'base64url'), 600_000, 32, 'sha256');
  const data = Buffer.from(sealed.data, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', aes, Buffer.from(sealed.iv, 'base64url'));
  decipher.setAuthTag(data.subarray(data.length - 16));
  const key = Buffer.concat([decipher.update(data.subarray(0, data.length - 16)), decipher.final()]);
  return { personId: sealed.personId, deviceId: sealed.deviceId, key: key.toString('base64url') };
}

export type { Sale, SignInResult };
