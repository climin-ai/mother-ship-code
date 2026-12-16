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

describe('parseConfig — DEFAULT_MODEL', () => {
  it('defaults Fireworks Nexus to the auto-routing model', () => {
    expect(parse().defaultModel).toBe('auto');
  });

  it('keeps an explicit override', () => {
    expect(
      parse({ DEFAULT_MODEL: 'accounts/fireworks/models/kimi-k2-instruct' }).defaultModel,
    ).toBe('accounts/fireworks/models/kimi-k2-instruct');
  });
});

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

/**
 * D2.1: shell execution is a deployment policy. It defaults off, accepts only the
 * literal `true`, and production may not enable it until C2 isolates commands.
 */
describe('parseConfig — RUN_COMMAND_ENABLED', () => {
  it('defaults to disabled', () => {
    expect(parse().runCommandEnabled).toBe(false);
  });

  it('keeps an explicit false disabled', () => {
    expect(parse({ RUN_COMMAND_ENABLED: 'false' }).runCommandEnabled).toBe(false);
  });

  it('enables it in controlled development', () => {
    expect(parse({ NODE_ENV: 'development', RUN_COMMAND_ENABLED: 'true' }).runCommandEnabled).toBe(
      true,
    );
  });

  it('enables it in test fixtures', () => {
    expect(parse({ RUN_COMMAND_ENABLED: 'true' }).runCommandEnabled).toBe(true);
  });

  it('refuses to enable it in production', () => {
    expect(() => parse({ NODE_ENV: 'production', RUN_COMMAND_ENABLED: 'true' })).toThrow(
      /RUN_COMMAND_ENABLED/,
    );
  });

  it('accepts an explicit false in production', () => {
    expect(parse({ NODE_ENV: 'production', RUN_COMMAND_ENABLED: 'false' }).runCommandEnabled).toBe(
      false,
    );
  });

  it.each(['1', '0', 'TRUE', 'yes', '', 'on'])('rejects the invalid value %p', (value) => {
    expect(() => parse({ RUN_COMMAND_ENABLED: value })).toThrow(/RUN_COMMAND_ENABLED/);
  });
});
