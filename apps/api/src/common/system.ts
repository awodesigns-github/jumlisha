import { AsyncLocalStorage } from 'node:async_hooks';

/** The browser's own description of itself, for the request being answered. Set in main.ts. */
export const requestAgent = new AsyncLocalStorage<string>();

/**
 * A short, plain name for the system a device runs, from its User-Agent, such as "Android 14, Chrome"
 * or "iPhone, iOS 18, Safari". Only for showing the owner which device is which: a browser can say
 * anything, so it never decides a right. Null when nothing is known.
 */
export function systemOf(agent: string | undefined): string | null {
  if (!agent) return null;
  const a = agent.slice(0, 512);
  let os: string | null = null;
  const android = /Android (\d+)/.exec(a);
  const ios = /(iPhone|iPad|iPod).*? OS (\d+)/.exec(a);
  if (android) os = `Android ${android[1]}`;
  else if (ios) os = `${ios[1]}, iOS ${ios[2]}`;
  else if (/Macintosh/.test(a)) os = /Mobile\//.test(a) ? 'iPad' : 'macOS';
  else if (/Windows NT/.test(a)) os = 'Windows';
  else if (/CrOS/.test(a)) os = 'ChromeOS';
  else if (/Linux/.test(a)) os = 'Linux';
  let browser: string | null = null;
  if (/SamsungBrowser\//.test(a)) browser = 'Samsung Internet';
  else if (/Edg(A|iOS)?\//.test(a)) browser = 'Edge';
  else if (/OPR\/|Opera/.test(a)) browser = 'Opera';
  else if (/Firefox\/|FxiOS\//.test(a)) browser = 'Firefox';
  else if (/Chrome\/|CriOS\//.test(a)) browser = 'Chrome';
  else if (/Safari\//.test(a)) browser = 'Safari';
  const text = [os, browser].filter(Boolean).join(', ');
  return text || null;
}
