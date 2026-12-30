import { StrictMode, Suspense, lazy, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../docs/tokens.css';
import './base.css';

// Phase 0 has no screens, only bare trial pages. A build leaves them out unless it asks for them.
const ScanTrial = __SCAN_TRIAL__ ? lazy(() => import('./trial/scan-trial').then((m) => ({ default: m.ScanTrial }))) : null;
const OfflineTrial = __OFFLINE_TRIAL__ ? lazy(() => import('./trial/offline-trial').then((m) => ({ default: m.OfflineTrial }))) : null;

function page(): ReactNode {
  const path = location.pathname.slice(import.meta.env.BASE_URL.length).replace(/\/$/, '');
  if (ScanTrial && path === 'trial/scan') return <ScanTrial />;
  if (OfflineTrial && path === 'trial/offline') return <OfflineTrial />;
  return <h1>Jumlisha</h1>;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Suspense>{page()}</Suspense>
  </StrictMode>,
);
