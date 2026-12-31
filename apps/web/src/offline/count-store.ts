/**
 * Counts on the device (phase 4, decisions 1 and 2; E4). A count works without internet:
 *
 * - openCount, countItem and countOneMore save on the device first (strict durability), each with an
 *   entry in the same waiting list as sales (sale-store.ts), so they are sent in order, after the sales
 *   made before them: POST /api/counts, then POST /api/counts/:id/lines with { lines: CountLine[] }.
 * - One line per item in a count. Counting the item again replaces it, with a new countedAt: the
 *   server compares each line with the stock at that moment, so a sale during the count makes no
 *   false difference.
 * - Quantities are whole base units: pieces, grams or millilitres.
 * - Accepting needs internet: everything of the count is sent first, then POST /api/counts/:id/accept.
 *   The expected stock is shown only after that, from CountResult. Nothing here gives it before.
 * - A count belongs to the person who opened it on this device. Stock keeper, manager or owner
 *   (change_stock); the server checks it again.
 */
import { can, type CountLine, type CountOpened, type CountResult } from '@jumlisha/shared';
import { useCallback, useEffect, useState } from 'react';
import { done, result, strict } from './idb';
import {
  deviceWork, onSent, queued, reloadPending, sendNow, SaleStoreError, type CountLineBody, type DeviceWork, type SetAside, type Waiting,
} from './sale-store';
import { ask, reasonOf } from './server';
import { refreshStock } from './stock-copy';

/** A count as the device keeps it. */
export interface CountOnDevice {
  id: string;
  /** A category, or null for the whole shop. */
  categoryId: string | null;
  deviceTime: string;
  personId: string;
  /** When the server accepted it, or null while it is open. */
  acceptedAt: string | null;
  acceptedAtMs: number | null;
  /** Expected, counted and difference for each line. Null until accepted. */
  result: CountResult | null;
}

/** One counted item. */
export interface CountedLine extends CountLine {
  countId: string;
}

export type CountErrorCode =
  | 'no_business'
  | 'no_storage'
  | 'not_allowed'
  | 'not_found'
  /** Accepted already: it cannot change. */
  | 'accepted'
  | 'not_whole'
  /** Accepting needs internet. */
  | 'offline'
  /** Online, but some of the count is not on the server yet. Try again in a moment. */
  | 'not_sent'
  /** The server refused part of the count; the owner sees it with what was set aside. */
  | 'set_aside'
  | 'refused'
  | 'server';

export class CountError extends Error {
  constructor(
    readonly code: CountErrorCode,
    /** The server's reason, for 'refused'. */
    readonly reason?: string,
  ) {
    super(code);
  }
}

async function work(): Promise<DeviceWork> {
  try {
    return await deviceWork();
  } catch (error) {
    if (error instanceof SaleStoreError && (error.code === 'no_business' || error.code === 'no_storage')) throw new CountError(error.code);
    throw error;
  }
}

function mayCount(w: DeviceWork): void {
  if (!can(w.roles, 'change_stock')) throw new CountError('not_allowed');
}

const listeners = new Set<(countId: string) => void>();
function changed(countId: string): void {
  listeners.forEach((listener) => listener(countId));
}

/** Called each time a count or its lines change on this device. */
export function subscribeCounts(listener: (countId: string) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// Changes one after another, so two quick scans of one item never lose one.
let writing: Promise<unknown> = Promise.resolve();
function serial<T>(task: () => Promise<T>): Promise<T> {
  const next = writing.then(task, task);
  writing = next.catch(() => undefined);
  return next;
}

async function keptCount(w: DeviceWork, countId: string): Promise<CountOnDevice> {
  const kept = await result(w.db.transaction('count').objectStore('count').get(countId) as IDBRequest<CountOnDevice | undefined>);
  if (!kept || kept.personId !== w.personId) throw new CountError('not_found');
  return kept;
}

/** Opens a count of a category (a shelf), or of the whole shop with null. Works without internet. */
export function openCount(categoryId: string | null): Promise<CountOnDevice> {
  return serial(async () => {
    const w = await work();
    mayCount(w);
    const body: CountOpened = { id: crypto.randomUUID(), categoryId, deviceTime: new Date().toISOString() };
    const kept: CountOnDevice = { ...body, personId: w.personId, acceptedAt: null, acceptedAtMs: null, result: null };
    const write = strict(w.db, ['count', 'waiting']);
    const saved = done(write);
    write.objectStore('count').add(kept);
    write.objectStore('waiting').add({ kind: 'count', id: body.id, personId: w.personId, body } satisfies Waiting);
    await saved;
    queued(w, 1);
    changed(body.id);
    return kept;
  });
}

async function setLine(countId: string, variantId: string, next: (before: number | null) => number): Promise<CountedLine> {
  const w = await work();
  mayCount(w);
  const count = await keptCount(w, countId);
  if (count.acceptedAt) throw new CountError('accepted');
  const write = strict(w.db, ['countLine', 'waiting']);
  const saved = done(write);
  const lines = write.objectStore('countLine');
  const before = await result(lines.index('countVariant').get([countId, variantId]) as IDBRequest<CountedLine | undefined>);
  const counted = next(before?.counted ?? null);
  if (!Number.isSafeInteger(counted) || counted < 0) {
    write.abort();
    await saved.catch(() => undefined);
    throw new CountError('not_whole');
  }
  const line: CountedLine = { id: before?.id ?? crypto.randomUUID(), countId, variantId, counted, countedAt: new Date().toISOString() };
  lines.put(line);
  const body: CountLineBody = { countId, line: { id: line.id, variantId, counted, countedAt: line.countedAt } };
  write.objectStore('waiting').add({ kind: 'countLines', id: line.id, personId: w.personId, body } satisfies Waiting);
  await saved;
  queued(w, 1);
  changed(countId);
  return line;
}

/** Sets how many of this item were counted, in base units. Counting it again replaces the line. Works without internet. */
export function countItem(countId: string, variantId: string, counted: number): Promise<CountedLine> {
  return serial(() => setLine(countId, variantId, () => counted));
}

/** Adds `by` (default 1) to what was counted of this item: for scanning each piece. Works without internet. */
export function countOneMore(countId: string, variantId: string, by = 1): Promise<CountedLine> {
  return serial(() => setLine(countId, variantId, (before) => (before ?? 0) + by));
}

/** The lines of a count, the one counted last first. */
export async function countLines(countId: string): Promise<CountedLine[]> {
  const w = await work();
  await keptCount(w, countId);
  const lines = await result(w.db.transaction('countLine').objectStore('countLine').index('count').getAll(countId) as IDBRequest<CountedLine[]>);
  return lines.sort((a, b) => b.countedAt.localeCompare(a.countedAt));
}

/** This person's counts on this device, newest first. */
export async function countsOnDevice(): Promise<CountOnDevice[]> {
  const w = await work();
  const counts = await result(w.db.transaction('count').objectStore('count').index('person').getAll(w.personId) as IDBRequest<CountOnDevice[]>);
  return counts.sort((a, b) => b.deviceTime.localeCompare(a.deviceTime));
}

/** One count of this person, or throws CountError 'not_found'. */
export async function countOnDevice(countId: string): Promise<CountOnDevice> {
  return keptCount(await work(), countId);
}

function ofCount(countId: string) {
  return (one: Waiting) => (one.kind === 'count' && one.id === countId) || (one.kind === 'countLines' && (one.body as CountLineBody).countId === countId);
}

export interface Accepted {
  result: CountResult;
  /**
   * Sales by other people, made on this device before the last line was counted and not sent yet.
   * The server did not have them when it compared, so their items show a false difference. Say so.
   */
  othersWaiting: number;
}

/**
 * Accepts the count, with internet: sends what waits, then POST /api/counts/:id/accept. Saves the
 * result on the device and asks for the new stock. Accepting again gives the result kept.
 * Throws CountError 'offline', 'not_sent', 'set_aside', 'not_allowed', 'refused' or 'server'.
 */
export async function acceptCount(countId: string): Promise<Accepted> {
  const w = await work();
  mayCount(w);
  const count = await keptCount(w, countId);
  if (count.result) return { result: count.result, othersWaiting: 0 };
  await sendNow();
  const read = w.db.transaction(['waiting', 'aside', 'countLine']);
  const [waiting, aside, lines] = await Promise.all([
    result(read.objectStore('waiting').getAll() as IDBRequest<Waiting[]>),
    result(read.objectStore('aside').getAll() as IDBRequest<SetAside[]>),
    result(read.objectStore('countLine').index('count').getAll(countId) as IDBRequest<CountedLine[]>),
  ]);
  if (aside.some(ofCount(countId))) throw new CountError('set_aside');
  if (waiting.some(ofCount(countId))) {
    // Still waiting: our server not answering now is "offline", even if it answered a moment ago.
    if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new CountError('offline');
    const heard = await ask('GET', '/health', undefined, 5_000);
    throw new CountError(heard.answered ? 'not_sent' : 'offline');
  }
  const lastCounted = lines.reduce((last, line) => (line.countedAt > last ? line.countedAt : last), count.deviceTime);
  const othersWaiting = waiting.filter(
    (one) => one.kind === 'sale' && one.personId !== w.personId && ((one.body as { deviceTime?: string }).deviceTime ?? '') <= lastCounted,
  ).length;

  const answer = await ask('POST', `/counts/${encodeURIComponent(countId)}/accept`, {}, 20_000);
  if (!answer.answered) throw new CountError('offline');
  if (answer.status === 403) throw new CountError('not_allowed');
  const body = answer.body as Partial<CountResult> | undefined;
  if (answer.status !== 200 || body?.id !== countId || !Array.isArray(body.lines)) {
    const ours = typeof (answer.body as { code?: unknown } | undefined)?.code === 'string';
    if (ours && answer.status >= 400 && answer.status < 500) throw new CountError('refused', reasonOf(answer));
    throw new CountError('server');
  }
  const accepted: CountResult = {
    id: countId,
    lines: body.lines.map((line) => ({ variantId: line.variantId, expected: line.expected, counted: line.counted, difference: line.difference })),
  };
  const now = Date.now();
  const kept: CountOnDevice = { ...count, acceptedAt: new Date(now).toISOString(), acceptedAtMs: now, result: accepted };
  const write = strict(w.db, ['count']);
  const saved = done(write);
  write.objectStore('count').put(kept);
  await saved;
  changed(countId);
  // Until the stock copy has the count movements, stock left adds the differences itself.
  await reloadPending();
  void refreshStock();
  return { result: accepted, othersWaiting };
}

onSent((sent) => {
  if (sent.kind === 'count') changed(sent.id);
});

export interface CountView {
  count: CountOnDevice | undefined;
  /** Newest first. */
  lines: CountedLine[];
  /** Set when the count cannot be read: 'not_found', 'no_business' or 'no_storage'. */
  problem: CountErrorCode | null;
  reload: () => void;
}

/** A count and its lines, read again whenever they change on this device. */
export function useCount(countId: string | null): CountView {
  const [view, setView] = useState<Omit<CountView, 'reload'>>({ count: undefined, lines: [], problem: null });
  const [turn, setTurn] = useState(0);
  const reload = useCallback(() => setTurn((n) => n + 1), []);
  useEffect(() => {
    if (!countId) return;
    let open = true;
    const read = () =>
      void Promise.all([countOnDevice(countId), countLines(countId)])
        .then(([count, lines]) => open && setView({ count, lines, problem: null }))
        .catch((error: unknown) => open && setView({ count: undefined, lines: [], problem: error instanceof CountError ? error.code : 'server' }));
    read();
    const stop = subscribeCounts((id) => {
      if (id === countId) read();
    });
    return () => {
      open = false;
      stop();
    };
  }, [countId, turn]);
  return { ...view, reload };
}
