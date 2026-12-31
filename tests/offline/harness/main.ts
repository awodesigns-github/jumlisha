// A test-only page: the real sale trial page of apps/web, with the device's sale store, sign-in
// and products copy reachable from Playwright as window.lib, so a test can stop in the middle of
// a sale. Built and served by the root playwright.config.ts on port 3302. Never part of the app.
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
// The sale store first: the offline modules import each other in a circle (through
// screens/session.tsx), and work only when sale-store.ts starts the circle.
import * as sales from '../../../apps/web/src/offline/sale-store';
import * as copy from '../../../apps/web/src/offline/products-copy';
import * as signIn from '../../../apps/web/src/offline/offline-sign-in';
// Phase 4: counts on the device, the file reader for imports, and the stock copy.
import * as counts from '../../../apps/web/src/offline/count-store';
import * as imports from '../../../apps/web/src/offline/import-file';
import * as stock from '../../../apps/web/src/offline/stock-copy';
import * as shelves from '../../../apps/web/src/offline/shelf-store';
// Phase 5: returns, swaps, cash in and out, counting and closing on the device.
import * as day from '../../../apps/web/src/offline/day-store';
import { SaleTrial } from '../../../apps/web/src/offline/sale-trial';

Object.assign(window, { lib: { copy, sales, signIn, counts, imports, stock, shelves, day } });
createRoot(document.getElementById('root')!).render(createElement(SaleTrial));
