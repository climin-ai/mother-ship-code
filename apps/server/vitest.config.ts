import { defineConfig } from 'vitest/config';

/**
 * Test environment for the server. Production configuration is deliberately
 * fail-fast; tests supply deterministic, non-secret values so modules that
 * import `config.ts` can be exercised without loading a developer `.env`.
 */
export default defineConfig({
  test: {
    env: {
      NODE_ENV: 'test',
      MOTHERSHIP_ADMIN_PASSWORD: 'test-admin-password',
      MOTHERSHIP_ENCRYPTION_KEY: '00'.repeat(32),
      MOTHERSHIP_JWT_SECRET: '11'.repeat(32),
      DATA_DIR: './.data-test',
      WORKSPACES_DIR: './workspaces-test',
    },
  },
});
