import { StrictMode, Suspense, lazy, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../docs/tokens.css';
import './base.css';
import { App } from './screens/app';
import { startServiceWorker } from './screens/update';
import { followTheme } from './ui/theme';

// The bare trial pages from phase 0. A build leaves them out unless it asks for them.
const ScanTrial = __SCAN_TRIAL__ ? lazy(() => import('./trial/scan-trial').then((m) => ({ default: m.ScanTrial }))) : null;
const SaleTrial = __SALE_TRIAL__ ? lazy(() => import('./offline/sale-trial').then((m) => ({ default: m.SaleTrial }))) : null;
const OfflineTrial = __OFFLINE_TRIAL__ ? lazy(() => import('./trial/offline-trial').then((m) => ({ default: m.OfflineTrial }))) : null;

function trial(): ReactNode {
  const path = location.pathname.slice(import.meta.env.BASE_URL.length).replace(/\/$/, '');
  if (ScanTrial && path === 'trial/scan') return <ScanTrial />;
  if (OfflineTrial && path === 'trial/offline') return <OfflineTrial />;
  if (SaleTrial && path === 'trial/sale') return <SaleTrial />;
  return null;
}

followTheme();
startServiceWorker();
const page = trial();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {page ? (
      <div className="trial">
        <Suspense>{page}</Suspense>
      </div>
    ) : (
      <App />
    )}
  </StrictMode>,
);
