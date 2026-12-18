import { afterEach, describe, expect, it, vi } from 'vitest';
import { config } from '../../config.js';
import {
  assertProviderDestinationAllowed,
  createSafeProviderFetch,
  validateProviderBaseUrlForServer,
} from '../provider-destination.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('AUD-04 server provider destination validation', () => {
  it('blocks the configured runner hostname at runtime while keeping loopback gateways', async () => {
    const original = config.runnerUrl;
    config.runnerUrl = 'http://runner.internal:3001';
    try {
      expect(validateProviderBaseUrlForServer('http://runner.internal:8080/v1').ok).toBe(false);
      await expect(
        assertProviderDestinationAllowed('http://runner.internal:8080/v1', {
          lookup: async () => [{ address: '127.0.0.1', family: 4 }],
        }),
      ).rejects.toMatchObject({ code: 'SANDBOX_VIOLATION' });
      await expect(
        assertProviderDestinationAllowed('http://127.0.0.1:11434/v1'),
      ).resolves.toBeTruthy();
      await expect(
        assertProviderDestinationAllowed('http://gateway.internal:8080/v1', {
          lookup: async () => [{ address: '10.0.0.5', family: 4 }],
        }),
      ).resolves.toBeTruthy();
    } finally {
      config.runnerUrl = original;
    }
  });

  it('does not block loopback when the runner URL itself is loopback', async () => {
    const original = config.runnerUrl;
    config.runnerUrl = 'http://127.0.0.1:3001';
    try {
      await expect(
        assertProviderDestinationAllowed('http://127.0.0.1:11434/v1'),
      ).resolves.toBeTruthy();
    } finally {
      config.runnerUrl = original;
    }
  });

  it.each([
    '169.254.169.254',
    '169.254.0.1',
    '::ffff:169.254.169.254',
    '::ffff:a9fe:a9fe',
    'fe80::1',
    'fd00:ec2::254',
  ])('rejects a hostname resolving to blocked address %s', async (address) => {
    await expect(
      assertProviderDestinationAllowed('https://gateway.internal/v1', {
        lookup: async () => [{ address, family: address.includes(':') ? 6 : 4 }],
      }),
    ).rejects.toMatchObject({ code: 'SANDBOX_VIOLATION' });
  });

  it('allows loopback/private resolutions and ignores ENOTFOUND test hostnames', async () => {
    for (const address of ['127.0.0.1', '10.0.0.5', '::1', '192.168.1.20']) {
      await expect(
        assertProviderDestinationAllowed('https://gateway.internal/v1', {
          lookup: async () => [{ address, family: address.includes(':') ? 6 : 4 }],
        }),
      ).resolves.toBeTruthy();
    }

    await expect(
      assertProviderDestinationAllowed('https://gateway.invalid/v1', {
        lookup: async () => {
          throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
        },
      }),
    ).resolves.toBeTruthy();

    await expect(
      assertProviderDestinationAllowed('https://gateway.internal/v1', {
        lookup: async () => {
          throw Object.assign(new Error('dns failure'), { code: 'EAI_AGAIN' });
        },
      }),
    ).rejects.toMatchObject({ code: 'SANDBOX_VIOLATION' });
  });

  it('safe fetch refuses metadata/internal targets before fetch and sets redirect error', async () => {
    const fetchMock = vi.fn(
      async (_input: unknown, _init?: RequestInit) => new Response('ok', { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const safeFetch = createSafeProviderFetch({
      lookup: async () => [{ address: '127.0.0.1', family: 4 }],
    });

    await expect(safeFetch('http://169.254.169.254/latest/meta-data/')).rejects.toMatchObject({
      code: 'SANDBOX_VIOLATION',
    });
    await expect(safeFetch('http://runner:3001/exec')).rejects.toMatchObject({
      code: 'SANDBOX_VIOLATION',
    });
    expect(fetchMock).not.toHaveBeenCalled();

    const ok = await safeFetch('http://127.0.0.1:11434/v1/models');
    expect(ok.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ redirect: 'error' });

    fetchMock.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } }),
    );
    await expect(safeFetch('http://127.0.0.1:11434/v1/models')).rejects.toThrow(/redirect/i);
  });
});
