import { existsSync } from 'node:fs';
import { defineConfig, devices } from '@playwright/test';

if (existsSync('.env')) process.loadEnvFile('.env');

export const TRIAL_BUSINESS_ID = '00000000-0000-4000-8000-000000000001';

// SITE tests a site that is already running, for example under another path. It ends with a slash.
const SITE = process.env.SITE;

// CHROME_PATH points at a browser already on the computer. CI has one of its own.
const chrome = process.env.CHROME_PATH ? { launchOptions: { executablePath: process.env.CHROME_PATH } } : { channel: 'chrome' };

export default defineConfig({
  testDir: 'tests',
  testMatch: '**/*.spec.ts',
  workers: 1,
  reporter: 'list',
  use: { baseURL: SITE ?? 'http://127.0.0.1:3301/', trace: 'off' },
  projects: [
    { name: 'chrome', use: { ...devices['Desktop Chrome'], ...chrome } },
    // The same engine as Safari on an iPhone. Runs in CI, where it can be installed.
    ...(process.env.WEBKIT ? [{ name: 'webkit', testMatch: '**/scanning.spec.ts', use: devices['iPhone 13'] }] : []),
  ],
  webServer: SITE ? [] : [
    {
      command: 'node apps/api/dist/main.js',
      url: 'http://127.0.0.1:3300/api/health',
      env: {
        NODE_ENV: 'test', OFFLINE_TRIAL: '1', TRIAL_BUSINESS_ID, PORT: '3300',
        // Phase 3: the offline trial with real sales registers its own owner and reads the code here.
        SMS_OUTBOX: '1',
        // Its setup requests send a made-up network address, so repeated runs never meet the code limits.
        TRUST_PROXY: '1',
        // No real email from a test, not even to TEST_EMAIL from .env.
        SMTP_URL: '', MAIL_FROM: '', TEST_EMAIL: '',
      },
    },
    {
      command: 'npm run preview -w @jumlisha/web',
      url: 'http://127.0.0.1:3301',
    },
    // The power cut test page, tests/offline/harness: the real sale store, reachable from the test.
    {
      command: 'npx vite build --config tests/offline/harness/vite.config.mts && npx vite preview --config tests/offline/harness/vite.config.mts',
      url: 'http://127.0.0.1:3302',
      timeout: 120_000,
    },
  ],
});
