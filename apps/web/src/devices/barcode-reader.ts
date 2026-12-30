import { BarcodeDetector as BundledDetector, prepareZXingModule } from 'barcode-detector/ponyfill';
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';

const FORMATS = ['ean_8', 'ean_13', 'upc_a'] as const;

export interface BarcodeReader {
  kind: 'browser' | 'bundled';
  /** The digits of the first barcode in the picture, or null. */
  read(picture: HTMLVideoElement): Promise<string | null>;
}

interface Detector {
  detect(picture: HTMLVideoElement): Promise<{ rawValue: string }[]>;
}
interface DetectorClass {
  new (options: { formats: string[] }): Detector;
  getSupportedFormats(): Promise<readonly string[]>;
}

/** The browser's reader if it exists and reads all three kinds, otherwise the bundled one. */
export async function openBarcodeReader(): Promise<BarcodeReader> {
  const own = (globalThis as { BarcodeDetector?: DetectorClass }).BarcodeDetector;
  const supported: readonly string[] = (await own?.getSupportedFormats().catch(() => [])) ?? [];
  const useOwn = own !== undefined && FORMATS.every((format) => supported.includes(format));

  let detector: Detector;
  if (useOwn) {
    detector = new own({ formats: [...FORMATS] });
  } else {
    // From our own address, so that it also works without internet. The default is a public CDN.
    await prepareZXingModule({ overrides: { locateFile: () => wasmUrl }, fireImmediately: true });
    detector = new BundledDetector({ formats: [...FORMATS] });
  }
  return {
    kind: useOwn ? 'browser' : 'bundled',
    read: async (picture) => (await detector.detect(picture))[0]?.rawValue ?? null,
  };
}
