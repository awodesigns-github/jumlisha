import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Phase 2 tests against a real server, started as for phase 1. Run from the repository root:
//   npx vitest run --config tests/products/vitest.config.ts
const root = fileURLToPath(new URL('../../', import.meta.url));
if (existsSync(`${root}.env`)) process.loadEnvFile(`${root}.env`);

export default defineConfig({
  root,
  test: {
    include: ['tests/products/**/*.test.ts'],
    globalSetup: ['tests/people/server.setup.ts'],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 180_000,
  },
});
