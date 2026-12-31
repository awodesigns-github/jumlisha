import { fail } from '../common/errors.js';

/**
 * Tanzania keeps East Africa Time, UTC+3, all year. A shop's day runs from midnight to midnight
 * there, by the time the device wrote on each record.
 */
const SHOP_OFFSET_MS = 3 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The shop's date of a moment, as YYYY-MM-DD. */
export function shopDate(at: Date): string {
  return new Date(at.getTime() + SHOP_OFFSET_MS).toISOString().slice(0, 10);
}

/** Midnight at the shop at the start of a YYYY-MM-DD date, or null when it is not one. */
function dayStart(value: string): Date | null {
  const match = DATE.exec(value);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const utc = Date.UTC(year, month - 1, day);
  // 2026-02-30 is not a date.
  if (new Date(utc).getUTCDate() !== day || new Date(utc).getUTCMonth() !== month - 1) return null;
  return new Date(utc - SHOP_OFFSET_MS);
}

/** One shop day: its date and its start and end (the end not included). Today when no date is given. */
export function shopDay(value: unknown): { date: string; from: Date; to: Date } {
  const date = value === undefined || value === '' ? shopDate(new Date()) : value;
  const from = typeof date === 'string' ? dayStart(date) : null;
  if (!from || typeof date !== 'string') throw fail('invalid');
  return { date, from, to: new Date(from.getTime() + DAY_MS) };
}

/** A moment: an ISO time, or a date that means the start of that shop day. */
function moment(value: unknown, endOfDay: boolean): Date {
  if (typeof value !== 'string' || value.length > 40) throw fail('invalid');
  const day = dayStart(value);
  if (day) return endOfDay ? new Date(day.getTime() + DAY_MS) : day;
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value)) throw fail('invalid');
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) throw fail('invalid');
  return time;
}

/**
 * From and to, as times or shop dates. A date for `to` takes in the whole of that day. Both are
 * needed for finding a sale; the list of sales takes the last 7 days without them.
 */
export function saleWindow(from: unknown, to: unknown, fallbackDays?: number): { from: Date; to: Date } {
  if (from === undefined && to === undefined && fallbackDays !== undefined) {
    const end = shopDay(undefined).to;
    return { from: new Date(end.getTime() - fallbackDays * DAY_MS), to: end };
  }
  const window = { from: moment(from, false), to: moment(to, true) };
  if (window.to.getTime() <= window.from.getTime()) throw fail('invalid');
  return window;
}
