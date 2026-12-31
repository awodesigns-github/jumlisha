/**
 * Lasting storage (rules.md, Working without internet 8): ask the browser to keep our data when
 * space runs short, and warn when the device is 80% full.
 */

export const STORAGE_WARN_AT = 0.8;

let asked: Promise<boolean> | null = null;

/** Asks once each time the app opens. True when the browser promises to keep the data. */
export function askLastingStorage(): Promise<boolean> {
  asked ??= (async () => {
    try {
      if (!navigator.storage?.persisted) return false;
      if (await navigator.storage.persisted()) return true;
      return await navigator.storage.persist();
    } catch {
      // Not offered by this browser. Everything still works; it may be cleared under pressure.
      return false;
    }
  })();
  return asked;
}

export interface StorageState {
  /** Bytes used and offered, or null when the browser does not say. */
  usage: number | null;
  quota: number | null;
  /** Used ÷ offered, 0 to 1, or null. */
  share: number | null;
  /** Show a warning: 80% or more is used. */
  nearlyFull: boolean;
  /** The browser promised to keep the data. */
  lasting: boolean;
}

/** For a screen to call when it opens Sell or Home: show a warning when `nearlyFull`. */
export async function checkStorage(): Promise<StorageState> {
  const lasting = await askLastingStorage();
  try {
    const estimate = await navigator.storage.estimate();
    const usage = estimate.usage ?? null;
    const quota = estimate.quota ?? null;
    const share = usage !== null && quota ? usage / quota : null;
    return { usage, quota, share, nearlyFull: share !== null && share >= STORAGE_WARN_AT, lasting };
  } catch {
    return { usage: null, quota: null, share: null, nearlyFull: false, lasting };
  }
}
