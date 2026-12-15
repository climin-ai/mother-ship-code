import { describe, expect, it } from 'vitest';
import { parseConfig } from '../config.js';

/**
 * B2: the shell timeout is an operator setting. It must default to 60 s so
 * nothing changes for an untouched host, and refuse anything past 600 s so a
 * typo cannot leave a command running for a day (PRD.md §4).
 */
const BASE = {
  NODE_ENV: 'test',
  MOTHERSHIP_ADMIN_PASSWORD: 'a-long-enough-password',
  MOTHERSHIP_ENCRYPTION_KEY: 'ab'.repeat(32),
  MOTHERSHIP_JWT_SECRET: 'cd'.repeat(32),
};

function parse(overrides: Record<string, string> = {}) {
  return parseConfig({ ...BASE, ...overrides });
}

describe('parseConfig — RUN_COMMAND_TIMEOUT_SECONDS', () => {
  it('defaults to 60 seconds', () => {
    expect(parse().runCommandTimeoutMs).toBe(60_000);
  });

  it('accepts a raised value', () => {
    expect(parse({ RUN_COMMAND_TIMEOUT_SECONDS: '120' }).runCommandTimeoutMs).toBe(120_000);
  });

  it('accepts the 600 second ceiling', () => {
    expect(parse({ RUN_COMMAND_TIMEOUT_SECONDS: '600' }).runCommandTimeoutMs).toBe(600_000);
  });

  it('refuses anything above the ceiling', () => {
    expect(() => parse({ RUN_COMMAND_TIMEOUT_SECONDS: '601' })).toThrow(
      /RUN_COMMAND_TIMEOUT_SECONDS/,
    );
  });

  it('refuses zero and non-numeric values', () => {
    expect(() => parse({ RUN_COMMAND_TIMEOUT_SECONDS: '0' })).toThrow(
      /RUN_COMMAND_TIMEOUT_SECONDS/,
    );
    expect(() => parse({ RUN_COMMAND_TIMEOUT_SECONDS: 'soon' })).toThrow(
      /RUN_COMMAND_TIMEOUT_SECONDS/,
    );
  });
});
