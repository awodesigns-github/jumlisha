import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Phase 3 tests against a real server, started as for phase 1. Run from the repository root:
//   npx vitest run --config tests/selling/vitest.config.ts
const root = fileURLToPath(new URL('../../', import.meta.url));
if (existsSync(`${root}.env`)) process.loadEnvFile(`${root}.env`);

export default defineConfig({
  root,
  test: {
    include: ['tests/selling/**/*.test.ts'],
    globalSetup: ['tests/people/server.setup.ts'],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 180_000,
  },
});
