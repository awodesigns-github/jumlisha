import { useEffect, useRef, useState } from 'react';
import { readBarcode } from '@jumlisha/shared';
import { openBarcodeReader, type BarcodeReader } from '../devices/barcode-reader';
import './scan-trial.css';

interface Read {
  code: string;
  ms: number;
}

function explain(error: unknown): string {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError') {
    return 'The camera was refused. Allow the camera for this page in the browser settings, then tap Scan again.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No camera was found on this device.';
  if (name === 'NotReadableError') return 'Another app is using the camera. Close it, then tap Scan again.';
  return `Scanning did not start. ${error instanceof Error ? error.message : ''}`;
}

/** A bare page for the scanning trial on real phones. Not a designed screen. */
export function ScanTrial() {
  const video = useRef<HTMLVideoElement>(null);
  const reader = useRef<BarcodeReader>(null);
  const [looking, setLooking] = useState(false);
  const [last, setLast] = useState<Read>();
  const [count, setCount] = useState(0);
  const [kind, setKind] = useState('');
  const [problem, setProblem] = useState('');

  useEffect(() => {
    const element = video.current;
    return () => {
      if (element?.srcObject instanceof MediaStream) element.srcObject.getTracks().forEach((track) => track.stop());
    };
  }, []);

  const openCamera = async (element: HTMLVideoElement) => {
    // The camera stays open between scans, because an iPhone may ask again each time it is opened.
    const open = element.srcObject instanceof MediaStream && element.srcObject.getTracks().every((track) => track.readyState === 'live');
    if (!open) {
      if (!navigator.mediaDevices) throw new Error('The camera needs a secure (https) address.');
      element.srcObject = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
      });
    }
    await element.play();
  };

  const scan = async () => {
    const element = video.current;
    if (!element || looking) return;
    setLooking(true);
    setProblem('');
    setLast(undefined);
    try {
      await openCamera(element);
      reader.current ??= await openBarcodeReader();
      setKind(reader.current.kind);
      // The clock starts when the camera shows a picture, not while the person answers the question.
      const start = performance.now();
      for (;;) {
        if (!(element.srcObject as MediaStream).active) throw new Error('The camera stopped. Tap Scan again.');
        const code = element.readyState >= element.HAVE_CURRENT_DATA ? await reader.current.read(element) : null;
        if (code) {
          setLast({ code, ms: Math.round(performance.now() - start) });
          setCount((n) => n + 1);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    } catch (error) {
      setProblem(explain(error));
    } finally {
      setLooking(false);
    }
  };

  const valid = last && readBarcode(last.code) !== null;
  return (
    <main className="scan-trial">
      <button disabled={looking} onClick={() => void scan()}>{looking ? 'Looking…' : 'Scan'}</button>
      <video ref={video} playsInline muted aria-label="Camera" />
      {problem && <p role="alert">{problem}</p>}
      <output aria-label="Number read">{last?.code ?? '–'}</output>
      {last && <p className={valid ? 'valid' : 'invalid'}>{valid ? 'Correct' : 'Not a valid barcode'}</p>}
      <p>Time: {last ? `${last.ms} ms` : '–'}</p>
      <p>Reads: {count}</p>
      {kind && <p>Reader: {kind}</p>}
    </main>
  );
}
