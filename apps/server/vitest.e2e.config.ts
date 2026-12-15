import { defineConfig } from 'vitest/config';

/**
 * B5: the end-to-end suite boots the real app against a scripted provider.
 *
 * It sets its own DATA_DIR, WORKSPACES_DIR and secrets before importing config,
 * so nothing here supplies env. The default config excludes these files, which
 * keeps `pnpm test` fast and offline; this one runs only them.
 */
export default defineConfig({
  test: {
    include: ['src/**/e2e.*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    fileParallelism: false,
  },
});
