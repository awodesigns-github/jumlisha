import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

// Journeys through the real app and a real server whose outbox tests can read. Run from the root,
// after building the server and the app (npm run build:trials, or npm run build):
//   CHROME_PATH=/usr/bin/chromium npx playwright test -c tests/products/playwright.config.ts
// The files end in .e2e.ts, so the main playwright.config.ts, whose server has no outbox, skips them.
const root = fileURLToPath(new URL('../../', import.meta.url));
if (existsSync(`${root}.env`)) process.loadEnvFile(`${root}.env`);

const chrome = process.env.CHROME_PATH ? { launchOptions: { executablePath: process.env.CHROME_PATH } } : { channel: 'chrome' };

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.e2e.ts',
  workers: 1,
  reporter: 'list',
  timeout: 90_000,
  use: { baseURL: 'http://127.0.0.1:3301/', trace: 'retain-on-failure' },
  projects: [{ name: 'chrome', use: { ...devices['Desktop Chrome'], ...chrome } }],
  webServer: [
    {
      command: 'node apps/api/dist/main.js',
      cwd: root,
      url: 'http://127.0.0.1:3300/api/health',
      env: {
        NODE_ENV: 'test',
        PORT: '3300',
        SMS_OUTBOX: '1',
        // The test sends its own made-up network address with each setup request.
        TRUST_PROXY: '1',
        // No real email from a test, not even to TEST_EMAIL.
        SMTP_URL: '',
        MAIL_FROM: '',
        TEST_EMAIL: '',
        OFFLINE_TRIAL: '',
      },
    },
    { command: 'npm run preview -w @jumlisha/web', cwd: root, url: 'http://127.0.0.1:3301' },
  ],
});
