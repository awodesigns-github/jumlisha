import { randomUUID } from 'node:crypto';
import type {
  CountResult, ImportResult, ImportRow, PriceSuggestion, Product, ShelfCheck, ShelfCheckSaved, StockLevel, StockPage, SwitchList,
} from '@jumlisha/shared';
import { expect } from 'vitest';
import { type Answer, type Client, admin } from '../selling/helpers.js';

export * from '../selling/helpers.js';

// Phase 4: stock and bringing in a shop. Every amount here is written out by hand from tests.md
// and docs/phases/phase-4.md; stock is read back with the admin user as the sum of movements, so
// a fault in the server's own sums is seen.

export const now = (offsetMs = 0): string => new Date(Date.now() + offsetMs).toISOString();

/** Stock of a variant as the database holds it: the sum of its movements. */
export async function heldStock(variantId: string): Promise<number> {
  const { rows } = await admin.query<{ sum: string | null }>('select sum(quantity) from stock_movement where variant_id = $1', [variantId]);
  return Number(rows[0]!.sum ?? 0);
}

export async function movementsOf(variantId: string): Promise<{ quantity: number; reason: string; source_id: string | null; note: string | null }[]> {
  const { rows } = await admin.query('select quantity, reason, source_id, note from stock_movement where variant_id = $1 order by created_at, id', [variantId]);
  return rows;
}

/** The level the server answers for a variant, through its category. */
export async function levelOf(by: Client, product: Product, variantIndex = 0): Promise<StockLevel> {
  const answer = await by.get<StockPage>(`/stock?categoryId=${product.categoryId}`);
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  const level = answer.body.levels.find((one) => one.variantId === product.variants[variantIndex]!.id);
  expect(level).toBeDefined();
  return level!;
}

export interface LineIn {
  variantId: string;
  unitId?: string | null;
  quantity: number;
  unitCost?: number | null;
}

export function deliveryBody(lines: LineIn[], more: { id?: string; supplierName?: string | null; deviceTime?: string } = {}) {
  return {
    id: more.id ?? randomUUID(),
    supplierName: more.supplierName === undefined ? 'Test Msambazaji' : more.supplierName,
    deviceTime: more.deviceTime ?? now(),
    lines: lines.map((one) => ({ id: randomUUID(), unitId: null, unitCost: null, ...one })),
  };
}

export async function receive(by: Client, lines: LineIn[]): Promise<ReturnType<typeof deliveryBody>> {
  const body = deliveryBody(lines);
  const answer = await by.post('/deliveries', body);
  expect(answer.status, JSON.stringify(answer.body)).toBe(204);
  return body;
}

export function correctionBody(variantId: string, quantity: number, reason: 'damage' | 'correction' | 'opening', more: { id?: string; note?: string | null; deviceTime?: string } = {}) {
  return { id: more.id ?? randomUUID(), variantId, quantity, reason, note: more.note ?? null, deviceTime: more.deviceTime ?? now() };
}

export async function correct(by: Client, variantId: string, quantity: number, reason: 'damage' | 'correction' | 'opening' = 'correction') {
  const body = correctionBody(variantId, quantity, reason);
  const answer = await by.post('/stock/corrections', body);
  expect(answer.status, JSON.stringify(answer.body)).toBe(204);
  return body;
}

// ---- Counts ----

export async function openCount(by: Client, categoryId: string | null = null, id = randomUUID()): Promise<string> {
  const answer = await by.post('/counts', { id, categoryId, deviceTime: now() });
  expect(answer.status, JSON.stringify(answer.body)).toBe(204);
  return id;
}

export const countLine = (variantId: string, counted: number, countedAt = now()) => ({ id: randomUUID(), variantId, counted, countedAt });

export async function addLines(by: Client, countId: string, lines: ReturnType<typeof countLine>[]): Promise<void> {
  const answer = await by.post(`/counts/${countId}/lines`, lines);
  expect(answer.status, JSON.stringify(answer.body)).toBe(204);
}

export async function acceptCount(by: Client, countId: string): Promise<CountResult> {
  const answer = await by.post<CountResult>(`/counts/${countId}/accept`);
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return answer.body;
}

// ---- Imports ----

export interface ImportBody {
  id: string;
  fileName: string;
  mapping: Record<string, string>;
  rows: ImportRow[];
}

export const importBody = (rows: ImportRow[], id: string = randomUUID()): ImportBody => ({
  id, fileName: 'Test bidhaa.csv', mapping: { Jina: 'name', Bei: 'price', Msimbo: 'barcode', Aina: 'category', Idadi: 'stock' }, rows,
});

export async function importRows(by: Client, rows: ImportRow[], id?: string): Promise<ImportResult & { batchId: string }> {
  const body = importBody(rows, id);
  const answer = await by.post<ImportResult>('/imports', body);
  expect(answer.status, JSON.stringify(answer.body).slice(0, 400)).toBe(200);
  return { ...answer.body, batchId: body.id };
}

export const testName = (label = 'Bidhaa'): string => `Test ${label} ${randomUUID().slice(0, 8)}`;

/** The products an import made, read with the admin user. */
export async function importedProducts(batchId: string): Promise<{ id: string; name: string; status: string }[]> {
  const { rows } = await admin.query('select id, name, status from product where import_id = $1 order by name', [batchId]);
  return rows;
}

// ---- Shelf checks and prices ----

export function shelfBody(check: Partial<ShelfCheck> & Pick<ShelfCheck, 'categoryId' | 'result'>): ShelfCheck {
  return { id: randomUUID(), variantId: null, barcode: null, seenPrice: null, name: null, deviceTime: now(), ...check };
}

export async function checkShelf(by: Client, check: Partial<ShelfCheck> & Pick<ShelfCheck, 'categoryId' | 'result'>): Promise<ShelfCheckSaved & { id: string }> {
  const body = shelfBody(check);
  const answer = await by.post<ShelfCheckSaved>('/shelf-checks', body);
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return { ...answer.body, id: body.id };
}

export async function suggestions(owner: Client): Promise<PriceSuggestion[]> {
  const answer = await owner.get<PriceSuggestion[]>('/price-suggestions');
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return answer.body;
}

export async function switchList(owner: Client): Promise<SwitchList> {
  const answer = await owner.get<SwitchList>('/switch');
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return answer.body;
}

/** Expects a refusal with a reason. */
export function expectReason(answer: Answer<unknown>, status: number, code: string, reason: string): void {
  expect({ status: answer.status, body: answer.body }).toEqual({ status, body: { code, reason } });
}

/** Price, cost and status as the database holds them. */
export async function variantRow(variantId: string): Promise<{ price: number; cost: number | null; status: string }> {
  const { rows } = await admin.query(
    'select v.price, v.cost, p.status from variant v join product p on p.id = v.product_id where v.id = $1',
    [variantId],
  );
  return rows[0];
}

export async function priceChanges(variantId: string): Promise<{ old_price: number | null; new_price: number; old_cost: number | null; new_cost: number | null; reason: string | null }[]> {
  const { rows } = await admin.query('select * from price_change where variant_id = $1 order by created_at, id', [variantId]);
  return rows;
}
