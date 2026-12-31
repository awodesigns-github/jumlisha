/**
 * Talking to our server from the offline code, and the "online" signal (rules.md, Working without
 * internet 4).
 *
 * - `ask` never throws. It says whether our server answered, and with what. A Wi-Fi sign-in page or
 *   a proxy that answers with HTML is not our server: our server always answers JSON or 204.
 * - Online means our server answered in the last 30 seconds. The label goes to offline after two
 *   failed checks in a row and back after two good ones, so it does not flicker. Every request made
 *   here counts as a check, and when nothing was heard for 10 seconds the health address is asked.
 */
import { useSyncExternalStore } from 'react';

/** The server answered. `body` is its JSON, or undefined for 204. */
export interface Answered {
  answered: true;
  status: number;
  body: unknown;
}

export interface NoAnswer {
  answered: false;
}

export type Asked = Answered | NoAnswer;

const ANSWER_WINDOW_MS = 30_000;
const QUIET_MS = 10_000;
const CHECK_TIMEOUT_MS = 5_000;

let lastAnswer = 0;
let label: 'online' | 'offline' = typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'online';
let good = 0;
let bad = 0;
const listeners = new Set<() => void>();

function set(next: 'online' | 'offline'): void {
  if (label === next) return;
  label = next;
  listeners.forEach((listener) => listener());
}

const answerListeners = new Set<(at: number) => void>();

/** Called each time our server answers, with the device time. For the clock check of offline unlock. */
export function onServerAnswer(listener: (at: number) => void): () => void {
  answerListeners.add(listener);
  return () => answerListeners.delete(listener);
}

function heard(): void {
  lastAnswer = Date.now();
  answerListeners.forEach((listener) => listener(lastAnswer));
  bad = 0;
  if (++good >= 2) set('online');
}

function missed(): void {
  good = 0;
  if (++bad >= 2) set('offline');
}

/** Asks our server. Patience is long for sending, because a sleeping server can take a while to wake. */
export async function ask(method: 'GET' | 'POST', path: string, body?: unknown, patienceMs = 30_000): Promise<Asked> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(patienceMs),
    });
  } catch {
    missed();
    return { answered: false };
  }
  if (response.status === 204) {
    heard();
    return { answered: true, status: 204, body: undefined };
  }
  const json = (response.headers.get('content-type') ?? '').includes('application/json');
  let parsed: unknown;
  try {
    parsed = json ? await response.json() : undefined;
  } catch {
    parsed = undefined;
  }
  // A gateway saying the server is down is not our server answering.
  if (parsed === undefined || [502, 503, 504].includes(response.status)) {
    missed();
    return { answered: false };
  }
  heard();
  return { answered: true, status: response.status, body: parsed };
}

/** The reason our server gave for a refusal: `reason` for sales, else `code`. */
export function reasonOf(answer: Answered): string {
  const body = (answer.body ?? {}) as { reason?: unknown; code?: unknown };
  if (typeof body.reason === 'string') return body.reason;
  if (typeof body.code === 'string') return body.code;
  return `status_${answer.status}`;
}

async function check(): Promise<void> {
  if (Date.now() - lastAnswer < QUIET_MS) return;
  await ask('GET', '/health', undefined, CHECK_TIMEOUT_MS);
}

let started = false;
function start(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  setInterval(() => void check(), QUIET_MS);
  addEventListener('offline', () => missed());
  addEventListener('online', () => {
    lastAnswer = 0;
    void check().then(() => check());
  });
  void check();
}

/** True when our server answered in the last 30 seconds. For a quick choice, such as trying online first. */
export function serverHeardRecently(): boolean {
  return Date.now() - lastAnswer < ANSWER_WINDOW_MS;
}

/** The label to show: 'online' or 'offline', changed only after two checks agree. */
export function onlineLabel(): 'online' | 'offline' {
  start();
  return label;
}

export function subscribeOnline(listener: () => void): () => void {
  start();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** For the Online and Offline label on every screen. */
export function useOnline(): 'online' | 'offline' {
  return useSyncExternalStore(subscribeOnline, onlineLabel, () => 'online');
}
