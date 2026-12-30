import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Phase 1 tests against a real server. Run from the repository root:
//   npx vitest run --config tests/people/vitest.config.ts
const root = fileURLToPath(new URL('../../', import.meta.url));
if (existsSync(`${root}.env`)) process.loadEnvFile(`${root}.env`);

export default defineConfig({
  root,
  test: {
    include: ['tests/people/**/*.test.ts'],
    globalSetup: ['tests/people/server.setup.ts'],
    // One server for all files. Files run one after another so timings stay honest.
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 180_000,
  },
});
