import { afterEach, describe, expect, it } from 'vitest';
import { shellEnv } from '../shell-env.js';

/**
 * B1 × A1: the package-manager caches are on a volume, and the agent's shell is
 * the only consumer. The A1 allowlist was written for secrets and stripped them,
 * so every install landed in HOME=/tmp and was wiped on restart.
 */
const CACHE_VARS = [
  'COREPACK_HOME',
  'npm_config_cache',
  'PIP_CACHE_DIR',
  'XDG_CACHE_HOME',
] as const;

afterEach(() => {
  for (const key of [...CACHE_VARS, 'MOTHERSHIP_ENCRYPTION_KEY', 'NODE_ENV', 'PORT']) {
    delete process.env[key];
  }
});

describe('shellEnv', () => {
  it('passes the package-manager caches through', () => {
    for (const key of CACHE_VARS) process.env[key] = `/cache/${key}`;

    const env = shellEnv();

    for (const key of CACHE_VARS) expect(env[key]).toBe(`/cache/${key}`);
  });

  it('still withholds secrets and server config', () => {
    process.env.MOTHERSHIP_ENCRYPTION_KEY = 'ab'.repeat(32);
    process.env.NODE_ENV = 'production';
    process.env.PORT = '3000';

    const env = shellEnv();

    expect(env.MOTHERSHIP_ENCRYPTION_KEY).toBeUndefined();
    expect(env.NODE_ENV).toBeUndefined();
    expect(env.PORT).toBeUndefined();
  });

  it('always disables the interactive credential prompt', () => {
    expect(shellEnv().GIT_TERMINAL_PROMPT).toBe('0');
  });
});
