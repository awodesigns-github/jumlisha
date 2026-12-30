/**
 * The Scan button: the camera and the barcode reader (rules.md, Barcodes).
 * - The camera is asked for only in startScan, which a screen calls after Scan was tapped.
 * - It stays open from one scan to the next, because an iPhone may ask again each time it opens.
 *   closeCamera turns it off when the person leaves the screen.
 * - The reader is the browser's BarcodeDetector if it reads EAN-8, EAN-13 and UPC-A, else the bundled
 *   one, whose .wasm is served from our own address (barcode-reader.ts).
 * Returns the digits as read; the screen passes them to readBarcode. Typing the number is always offered by the screen.
 */
import { openBarcodeReader, type BarcodeReader } from './barcode-reader';

export type ScanProblemKind = 'denied' | 'no_camera' | 'busy' | 'insecure' | 'failed';

export class ScanProblem extends Error {
  constructor(readonly kind: ScanProblemKind) {
    super(kind);
  }
}

let preview: HTMLVideoElement | null = null;
let stream: MediaStream | null = null;
let reader: Promise<BarcodeReader> | null = null;
let cancel: (() => void) | null = null;

/** The video element that shows the camera picture. Without one, the picture is not shown. */
export function showPreviewIn(element: HTMLVideoElement | null): void {
  preview = element;
}

function problemOf(error: unknown): ScanProblem {
  if (error instanceof ScanProblem) return error;
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return new ScanProblem('denied');
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return new ScanProblem('no_camera');
  if (name === 'NotReadableError') return new ScanProblem('busy');
  return new ScanProblem('failed');
}

async function openCamera(video: HTMLVideoElement): Promise<void> {
  const live = stream?.getTracks().every((track) => track.readyState === 'live');
  if (!stream || !live) {
    if (!navigator.mediaDevices) throw new ScanProblem('insecure');
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } });
  }
  if (video.srcObject !== stream) video.srcObject = stream;
  video.muted = true;
  video.playsInline = true;
  await video.play();
}

/**
 * Asks for the camera only now, after the person tapped Scan. Resolves with the digits of the first
 * barcode seen, or null when stopScan is called. Throws ScanProblem.
 */
export async function startScan(): Promise<string | null> {
  stopScan();
  let stopped = false;
  cancel = () => {
    stopped = true;
  };
  const video = preview ?? document.createElement('video');
  try {
    await openCamera(video);
    reader ??= openBarcodeReader().catch((error: unknown) => {
      reader = null;
      throw error;
    });
    const read = await reader;
    while (!stopped) {
      if (!stream?.active) throw new ScanProblem('failed');
      const code = video.readyState >= video.HAVE_CURRENT_DATA ? await read.read(video) : null;
      if (code && !stopped) return code;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return null;
  } catch (error) {
    if (stopped) return null;
    throw problemOf(error);
  }
}

/** Stops looking. The camera stays open for the next scan. */
export function stopScan(): void {
  cancel?.();
  cancel = null;
}

/** Stops looking and turns the camera off, when the person leaves the screen. */
export function closeCamera(): void {
  stopScan();
  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
}
