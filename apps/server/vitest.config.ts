import { configDefaults, defineConfig } from 'vitest/config';

/**
 * Test environment for the server. Production configuration is deliberately
 * fail-fast; tests supply deterministic, non-secret values so modules that
 * import `config.ts` can be exercised without loading a developer `.env`.
 */
export default defineConfig({
  test: {
    // B5: the end-to-end suite has its own config and is run by `test:e2e`.
    exclude: [...configDefaults.exclude, '**/e2e.*.test.ts'],
    env: {
      NODE_ENV: 'test',
      MOTHERSHIP_ADMIN_PASSWORD: 'test-admin-password',
      MOTHERSHIP_ENCRYPTION_KEY: '00'.repeat(32),
      MOTHERSHIP_JWT_SECRET: '11'.repeat(32),
      DATA_DIR: './.data-test',
      // D2.1: shell tests opt in explicitly; the default everywhere else is off.
      RUN_COMMAND_ENABLED: 'true',
      WORKSPACES_DIR: './workspaces-test',
    },
  },
});
