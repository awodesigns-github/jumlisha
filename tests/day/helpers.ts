import { randomUUID } from 'node:crypto';
import { crc32, inflateRawSync } from 'node:zlib';
import type { Approval, Payment, PaymentMethod, ReturnNew, Sale, ShiftCounted } from '@jumlisha/shared';
import { expect } from 'vitest';
import { type Answer, type Client, type Seat, SESSION_COOKIE, admin, baseUrl, makeSale, type SaleSpec, send } from '../stock/helpers.js';

export * from '../stock/helpers.js';

// Phase 5: money control. What a return gives back is worked out here on its own, not with the
// shared returnValue(), which tests/unit/return-value.test.ts checks by itself.

/** What was paid for the first `q` of a line of `quantity` for `total`: rounded down, the last takes the rest. */
const paidFor = (total: number, quantity: number, q: number): number => (q === quantity ? total : Math.floor((total * q) / quantity));

/** What `returning` more of a line give back, when `already` came back before. */
export const valueOf = (total: number, quantity: number, already: number, returning: number): number =>
  paidFor(total, quantity, already + returning) - paidFor(total, quantity, already);

export interface ReturnSpec {
  sale: Sale;
  /** By line position in the sale. `already` is what came back of it before. */
  lines: { index: number; quantity: number; goesTo?: 'shelf' | 'damaged'; already?: number }[];
  swapCredit?: number;
  swapSaleId?: string | null;
  /** Without them, cash for what goes out. */
  refunds?: { method: PaymentMethod; amount: number; reference?: string | null }[];
  approvals?: Approval[];
  id?: string;
  deviceTime?: string;
  reason?: string;
}

/** A return as a correct device makes it. Tests spoil it on purpose afterwards. */
export function makeReturn(at: Seat, spec: ReturnSpec): ReturnNew {
  const lines = spec.lines.map((one) => {
    const sold = spec.sale.lines[one.index]!;
    return { id: randomUUID(), saleLineId: sold.id, quantity: one.quantity, goesTo: one.goesTo ?? 'shelf', value: valueOf(sold.total, sold.quantity, one.already ?? 0, one.quantity) };
  });
  const value = lines.reduce((a, b) => a + b.value, 0);
  const swapCredit = spec.swapCredit ?? 0;
  const out = value - swapCredit;
  const refunds: Payment[] = (spec.refunds ?? (out > 0 ? [{ method: 'cash' as const, amount: out }] : [])).map((one) => ({
    id: randomUUID(), method: one.method, amount: one.amount, reference: one.reference ?? null,
  }));
  return {
    id: spec.id ?? randomUUID(),
    originalSaleId: spec.sale.id,
    tillId: at.till.till.id,
    shiftId: at.shiftId,
    deviceTime: spec.deviceTime ?? new Date().toISOString(),
    reason: spec.reason ?? 'Test: customer changed their mind',
    lines,
    value,
    swapCredit,
    swapSaleId: spec.swapSaleId ?? null,
    refunds,
    approvals: spec.approvals ?? [],
  };
}

export const sendReturn = (at: Seat, ret: ReturnNew) => at.client.post<{ saved: string; flagged: boolean } | { code: string; reason?: string }>('/returns', ret);

/** Sends a return and expects it kept and not flagged. */
export async function giveBack(at: Seat, ret: ReturnNew, flagged = false): Promise<ReturnNew> {
  const answer = await sendReturn(at, ret);
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  expect(answer.body).toEqual({ saved: ret.id, flagged });
  return ret;
}

/** The new sale of a swap: paid from the return's swap credit, the rest in cash. */
export function swapSale(at: Seat, ret: ReturnNew, spec: SaleSpec): Sale & { credit: { returnId: string; amount: number } } {
  const draft = makeSale(at, spec);
  const due = draft.total - ret.swapCredit;
  const payments = spec.payments
    ? draft.payments
    : due > 0 ? [{ id: randomUUID(), method: 'cash' as const, amount: due, reference: null }] : [];
  const paid = payments.reduce((a, b) => a + b.amount, 0);
  return { ...draft, id: ret.swapSaleId ?? draft.id, payments, change: paid - due, credit: { returnId: ret.id, amount: ret.swapCredit } };
}

export const sendSale = send;

export function cashBody(at: Seat, direction: 'in' | 'out', amount: number, more: { id?: string; deviceTime?: string; reason?: string } = {}) {
  return { id: more.id ?? randomUUID(), shiftId: at.shiftId, direction, amount, reason: more.reason ?? 'Test: change for the till', deviceTime: more.deviceTime ?? new Date().toISOString() };
}

export async function moveCash(at: Seat, direction: 'in' | 'out', amount: number, more: Parameters<typeof cashBody>[3] = {}) {
  const answer = await at.client.post('/cash-movements', cashBody(at, direction, amount, more));
  expect(answer.status, JSON.stringify(answer.body)).toBe(204);
}

/** Notes for an amount, largest first, as a cashier counts them. */
export function notesFor(amount: number): { note: 10000 | 5000 | 2000 | 1000 | 500 | 200 | 100 | 50; count: number }[] {
  const out = [];
  let left = amount;
  for (const note of [10000, 5000, 2000, 1000, 500, 200, 100, 50] as const) {
    const count = Math.floor(left / note);
    if (count > 0) out.push({ note, count });
    left -= count * note;
  }
  if (left !== 0) throw new Error(`No notes for ${amount}`);
  return out;
}

export const countBody = (counted: number, more: { deviceTime?: string; expected?: number } = {}) => ({
  byNote: notesFor(counted), counted, deviceTime: more.deviceTime ?? new Date().toISOString(), ...(more.expected !== undefined ? { expected: more.expected } : {}),
});

export const countShift = (by: Client, shiftId: string, body: ReturnType<typeof countBody>) => by.post<ShiftCounted>(`/shifts/${shiftId}/count`, body);

export async function counted(by: Client, shiftId: string, amount: number, more: Parameters<typeof countBody>[1] = {}): Promise<ShiftCounted> {
  const answer = await countShift(by, shiftId, countBody(amount, more));
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return answer.body;
}

export const closeBody = (approvals: Approval[], explanation: string | null = null, deviceTime = new Date().toISOString()) => ({ explanation, deviceTime, approvals });

export const closeShift = (by: Client, shiftId: string, body: ReturnType<typeof closeBody>) => by.post(`/shifts/${shiftId}/close`, body);

export function expectAnswer(answer: Answer<unknown>, status: number, body?: unknown): void {
  if (body === undefined) expect(answer.status, JSON.stringify(answer.body)).toBe(status);
  else expect({ status: answer.status, body: answer.body }).toEqual({ status, body });
}

/** Everything the database holds for one return, read with the admin user. */
export async function storedReturn(returnId: string) {
  const ret = await admin.query('select * from sale_return where id = $1', [returnId]);
  const lines = await admin.query('select * from return_line where return_id = $1 order by created_at, id', [returnId]);
  const refunds = await admin.query('select * from return_refund where return_id = $1 order by amount desc', [returnId]);
  const movements = await admin.query(
    `select m.quantity, m.reason, m.variant_id from stock_movement m join return_line l on l.id = m.source_id
     where l.return_id = $1 order by m.created_at, m.quantity desc`,
    [returnId],
  );
  const approvals = await admin.query('select * from approval where target_id = $1', [returnId]);
  return { ret: ret.rows, lines: lines.rows, refunds: refunds.rows, movements: movements.rows, approvals: approvals.rows };
}

/** A UTC moment as the shop's date in Tanzania (UTC+3). */
export const shopDate = (at = new Date()): string => new Date(at.getTime() + 3 * 3600 * 1000).toISOString().slice(0, 10);

/** A file the server sends, as bytes, with its status and headers. */
export async function download(by: Client | null, path: string): Promise<{ status: number; headers: Headers; bytes: Buffer }> {
  const headers: Record<string, string> = by ? { 'x-forwarded-for': by.address } : {};
  if (by?.cookie) headers.cookie = `${SESSION_COOKIE}=${by.cookie}`;
  const response = await fetch(`${baseUrl()}/api${path}`, { headers });
  return { status: response.status, headers: response.headers, bytes: Buffer.from(await response.arrayBuffer()) };
}

/**
 * The files of a zip, read here from its central directory, not with the server's code. Stored
 * and deflated files are both read, and each file's CRC is checked.
 */
export function unzip(zip: Buffer): Map<string, Buffer> {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error('No end record');
  const files = new Map<string, Buffer>();
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error('Bad central entry');
    const method = zip.readUInt16LE(at + 10);
    const crc = zip.readUInt32LE(at + 16);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const extra = zip.readUInt16LE(at + 30);
    const comment = zip.readUInt16LE(at + 32);
    const offset = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    const local = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
    const raw = zip.subarray(local, local + size);
    const data = method === 0 ? Buffer.from(raw) : method === 8 ? inflateRawSync(raw) : null;
    if (!data) throw new Error(`Unknown method ${method}`);
    if (crc32(data) !== crc) throw new Error(`Bad CRC for ${name}`);
    files.set(name, data);
    at += 46 + nameLength + extra + comment;
  }
  return files;
}

/** The money going out of a return, which a refund approval is for. */
export const outOf = (ret: ReturnNew): number => ret.value - ret.swapCredit;
