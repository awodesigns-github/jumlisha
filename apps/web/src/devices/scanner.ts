/**
 * Catching a USB (or Bluetooth keyboard mode) barcode scanner: to the browser it is fast typing that ends in Enter.
 * A screen that asks for it (Sell, Barcode, Delivery, Count, Shelf check) calls useScanner(onCode) or catchScanner(onCode).
 *
 * Thresholds:
 * - MAX_GAP_MS 50: the longest pause between two keys of one scan, Enter included. Scanners send a key
 *   every 2 to 30 ms. A quick person rarely keeps under 80 ms, and never for 8 keys in a row.
 * - MIN_DIGITS 8: the shortest code we read (EAN-8). Fewer fast digits are taken as typing.
 * - MAX_DIGITS 14: more than that is not one of our barcodes, so it is dropped.
 * Only digits are gathered; any other key starts again. Shift, Control, Alt and Meta are passed over.
 *
 * While a person types in a field (a text input, textarea, select or contenteditable), nothing is caught:
 * the keys go to the field, and a form there gets the code with its Enter, as today.
 * The Enter that ends a scan is stopped, so it does not also press a button that has the focus.
 * The code is handed over as the scanner sent it; the screen passes it to readBarcode.
 * When two screens ask at once, the one that asked last gets the codes.
 */
import { useEffect, useRef } from 'react';

export const MAX_GAP_MS = 50;
export const MIN_DIGITS = 8;
export const MAX_DIGITS = 14;

const PASSED_OVER = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'NumLock']);

/** The timing rules alone, without the page, so they can be tested with invented times. */
export class ScanCatcher {
  private digits = '';
  private last = Number.NEGATIVE_INFINITY;

  /** Feeds one key pressed at `time` (ms). Returns the code when this key ends a scan, else null. */
  key(key: string, time: number): string | null {
    if (PASSED_OVER.has(key)) return null;
    const quick = time - this.last <= MAX_GAP_MS;
    this.last = time;
    if (key.length === 1 && key >= '0' && key <= '9') {
      this.digits = quick ? this.digits + key : key;
      if (this.digits.length > MAX_DIGITS) this.digits = '';
      return null;
    }
    const code = key === 'Enter' && quick && this.digits.length >= MIN_DIGITS ? this.digits : null;
    this.digits = '';
    return code;
  }

  reset(): void {
    this.digits = '';
    this.last = Number.NEGATIVE_INFINITY;
  }
}

const TEXT_INPUTS = new Set(['', 'text', 'search', 'tel', 'number', 'email', 'url', 'password']);

/** True while the key goes to a field a person types in. */
export function inField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  return target instanceof HTMLInputElement && TEXT_INPUTS.has(target.type);
}

const catchers: ((code: string) => void)[] = [];
const catcher = new ScanCatcher();

function onKey(event: KeyboardEvent): void {
  if (event.isComposing || event.repeat || event.ctrlKey || event.altKey || event.metaKey || inField(event.target)) {
    catcher.reset();
    return;
  }
  const code = catcher.key(event.key, event.timeStamp);
  const take = catchers[catchers.length - 1];
  if (code && take) {
    event.preventDefault();
    event.stopPropagation();
    take(code);
  }
}

/** Starts catching scans for this screen. Returns the function that stops it. */
export function catchScanner(onCode: (code: string) => void): () => void {
  const mine = (code: string) => onCode(code);
  catchers.push(mine);
  if (catchers.length === 1) {
    catcher.reset();
    addEventListener('keydown', onKey, true);
  }
  return () => {
    const at = catchers.indexOf(mine);
    if (at >= 0) catchers.splice(at, 1);
    if (catchers.length === 0) removeEventListener('keydown', onKey, true);
  };
}

/** Catches scans while the screen is shown and `enabled` is true. `onCode` may change on each render. */
export function useScanner(onCode: (code: string) => void, enabled = true): void {
  const latest = useRef(onCode);
  latest.current = onCode;
  useEffect(() => {
    if (!enabled) return;
    return catchScanner((code) => latest.current(code));
  }, [enabled]);
}
