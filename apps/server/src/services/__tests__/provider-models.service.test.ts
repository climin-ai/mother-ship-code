import { describe, expect, it, vi } from 'vitest';
import { MODEL_CATALOGS } from '@mothership/shared';
import { encryptSecret } from '../../auth/crypto.js';
import type { ProviderRow } from '../../db/queries.js';
import {
  fallbackModels,
  getProviderModels,
  PROVIDER_MODELS_FALLBACK_WARNING,
  type ProviderModelsFetcher,
} from '../provider-models.service.js';

function providerRow(overrides: Partial<ProviderRow> = {}): ProviderRow {
  return {
    id: 'prov-test',
    name: 'Test Provider',
    slug: 'custom',
    base_url: 'https://openrouter.example/v1',
    api_key_encrypted: encryptSecret('test-key'),
    default_model: 'default-model',
    is_default: 0,
    created_at: '2026-12-16T00:00:00.000Z',
    updated_at: '2026-12-16T00:00:00.000Z',
    deleted_at: null,
    ...overrides,
  };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('G4 provider-models service', () => {
  it('returns catalog fallback without an outbound request when no key is stored', async () => {
    const fetcher = vi.fn<ProviderModelsFetcher>();
    const provider = providerRow({
      id: 'prov_fireworks',
      slug: 'fireworks',
      default_model: 'auto',
      api_key_encrypted: null,
    });

    const result = await getProviderModels(provider, { fetcher });

    expect(fetcher).not.toHaveBeenCalled();
    expect(result.source).toBe('catalog');
    expect(result.warning).toBeUndefined();
    expect(result.data).toEqual([
      {
        id: 'auto',
        label: 'Nexus Auto',
        pricing_tier: 'unknown',
        supports_vision: true,
        supported_inputs: ['text', 'image', 'tools'],
      },
    ]);
  });

  it('parses 300+ OpenRouter-style models with pricing tiers, context and dedupe', async () => {
    const entries = Array.from({ length: 305 }, (_, index) => {
      const id = `vendor/model-${index}`;
      if (index === 0) {
        return {
          id,
          name: 'Free Model',
          context_length: 8192,
          pricing: { prompt: '0', completion: '0' },
        };
      }
      if (index === 1) {
        return {
          id,
          name: 'Paid Model',
          context_length: 128000,
          pricing: { prompt: '0.000001', completion: 0.000002 },
        };
      }
      if (index === 2) {
        return { id: `${id}:free`, contextLength: 4096 };
      }
      if (index === 3) {
        return { id, name: 'Unknown Pricing', pricing: { prompt: 0 } };
      }
      return { id, name: `Model ${index}` };
    });
    entries.push({ id: 'vendor/model-0', name: 'Duplicate' });

    const fetcher = vi.fn<ProviderModelsFetcher>(async () => jsonResponse({ data: entries }));
    const provider = providerRow({ default_model: 'default-model' });

    const result = await getProviderModels(provider, { fetcher });

    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://openrouter.example/v1/models');
    expect(init?.method).toBe('GET');
    expect(init?.redirect).toBe('error');
    expect((init?.headers as Record<string, string>).Accept).toBe('application/json');
    expect((init?.headers as Record<string, string>).Authorization).toMatch(/^Bearer /);
    expect(init?.signal).toBeInstanceOf(AbortSignal);

    expect(result.source).toBe('live');
    expect(result.warning).toBeUndefined();
    expect(result.data.length).toBeGreaterThanOrEqual(306);
    const byId = new Map(result.data.map((model) => [model.id, model]));
    expect(byId.get('vendor/model-0')).toMatchObject({
      label: 'Free Model',
      context_limit: 8192,
      pricing_tier: 'free',
      supports_vision: false,
    });
    expect(byId.get('vendor/model-1')).toMatchObject({
      label: 'Paid Model',
      context_limit: 128000,
      pricing_tier: 'paid',
    });
    expect(byId.get('vendor/model-2:free')).toMatchObject({
      context_limit: 4096,
      pricing_tier: 'free',
    });
    expect(byId.get('vendor/model-3')).toMatchObject({ pricing_tier: 'unknown' });
    expect(byId.get('default-model')).toMatchObject({ pricing_tier: 'unknown' });
    expect(result.data.filter((model) => model.id === 'vendor/model-0')).toHaveLength(1);
  });

  it('parses expanded context keys and capability metadata without weakening F4 vision gating', async () => {
    const fetcher = vi.fn<ProviderModelsFetcher>(async () =>
      jsonResponse({
        data: [
          {
            id: 'vendor/rich-model',
            name: 'Rich Model',
            max_context_length: 1_000_000,
            architecture: { input_modalities: ['text', 'image'] },
            supports_tools: true,
            supports_vision: true,
            supports_reasoning: true,
            reasoning_levels: ['low', 'medium', 'high'],
          },
          {
            id: 'vendor/context-window',
            context_window: 32768,
            modalities: ['text'],
            supported_parameters: ['tools', 'tool_choice', 'reasoning_effort'],
          },
          {
            id: 'vendor/max-model-len',
            max_model_len: 65536,
            capabilities: {
              vision: true,
              tools: true,
              reasoning: { levels: ['high', 'low', 'bogus'] },
            },
          },
          { id: 'vendor/bare-model' },
        ],
      }),
    );
    const provider = providerRow({ default_model: 'default-model' });

    const result = await getProviderModels(provider, { fetcher });
    const byId = new Map(result.data.map((model) => [model.id, model]));

    expect(byId.get('vendor/rich-model')).toMatchObject({
      context_limit: 1_000_000,
      supported_inputs: ['text', 'image', 'tools'],
      supports_reasoning: true,
      reasoning_levels: ['low', 'medium', 'high'],
      supports_vision: false,
    });
    expect(byId.get('vendor/context-window')).toMatchObject({
      context_limit: 32768,
      supported_inputs: ['text', 'tools'],
      supports_reasoning: true,
    });
    expect(byId.get('vendor/context-window')).not.toHaveProperty('reasoning_levels');
    expect(byId.get('vendor/max-model-len')).toMatchObject({
      context_limit: 65536,
      supported_inputs: ['text', 'image', 'tools'],
      supports_reasoning: true,
      reasoning_levels: ['low', 'high'],
      supports_vision: false,
    });
    const bare = byId.get('vendor/bare-model');
    expect(bare).toMatchObject({ pricing_tier: 'unknown', supports_vision: false });
    expect(bare).not.toHaveProperty('supported_inputs');
    expect(bare).not.toHaveProperty('supports_reasoning');
    expect(bare).not.toHaveProperty('reasoning_levels');
  });

  it('inherits auto context and reasoning metadata from fetched auto and the Nexus router entry', async () => {
    const autoFetcher = vi.fn<ProviderModelsFetcher>(async () =>
      jsonResponse({
        data: [
          {
            id: 'auto',
            context_length: 200000,
            reasoning_levels: ['low', 'high'],
          },
        ],
      }),
    );
    const autoProvider = providerRow({
      id: 'prov_fireworks',
      slug: 'fireworks',
      default_model: 'auto',
    });
    const autoResult = await getProviderModels(autoProvider, { fetcher: autoFetcher });
    expect(autoResult.data.find((model) => model.id === 'auto')).toMatchObject({
      context_limit: 200000,
      reasoning_levels: ['low', 'high'],
      supports_reasoning: true,
      supports_vision: true,
      supported_inputs: ['text', 'image', 'tools'],
    });

    const routerFetcher = vi.fn<ProviderModelsFetcher>(async () =>
      jsonResponse({
        data: [
          {
            id: 'accounts/fireworks/routers/nexus',
            max_context_length: 1_000_000,
            reasoning_levels: ['medium', 'high', 'max'],
            supported_parameters: ['reasoning_effort'],
          },
          {
            id: 'accounts/fireworks/models/vision-claim',
            supports_vision: true,
            architecture: { input_modalities: ['image'] },
          },
        ],
      }),
    );
    const routerResult = await getProviderModels(autoProvider, { fetcher: routerFetcher });
    const auto = routerResult.data.find((model) => model.id === 'auto');
    expect(auto).toMatchObject({
      context_limit: 1_000_000,
      reasoning_levels: ['medium', 'high', 'max'],
      supports_reasoning: true,
      supports_vision: true,
      supported_inputs: ['text', 'image', 'tools'],
    });
    const claimedVision = routerResult.data.find(
      (model) => model.id === 'accounts/fireworks/models/vision-claim',
    );
    expect(claimedVision).toMatchObject({
      supports_vision: false,
      supported_inputs: ['text', 'image'],
    });
  });

  it('merges verified Fireworks auto even when upstream omits it', async () => {
    const fetcher = vi.fn<ProviderModelsFetcher>(async () =>
      jsonResponse([{ id: 'accounts/fireworks/models/live-model', name: 'Live' }]),
    );
    const provider = providerRow({
      id: 'prov_fireworks',
      slug: 'fireworks',
      default_model: 'auto',
    });

    const result = await getProviderModels(provider, { fetcher });

    expect(result.source).toBe('live');
    const auto = result.data.find((model) => model.id === 'auto');
    expect(auto).toMatchObject({
      label: 'Nexus Auto',
      supports_vision: true,
      pricing_tier: 'unknown',
    });
    expect(result.data.some((model) => model.id === 'accounts/fireworks/models/live-model')).toBe(
      true,
    );
  });

  it.each([
    ['upstream 500', async () => jsonResponse({ error: 'nope' }, 500)],
    [
      'redirect',
      async () => {
        throw new TypeError('redirect is not allowed');
      },
    ],
    ['invalid JSON', async () => new Response('not json', { status: 200 })],
    [
      'oversized payload',
      async () =>
        new Response('x'.repeat(2 * 1024 * 1024 + 1), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    ],
  ])('falls back cleanly on %s without leaking keys', async (_label, fetcherImpl) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const fetcher: ProviderModelsFetcher = async () => fetcherImpl();
      const provider = providerRow({ default_model: 'default-model' });

      const result = await getProviderModels(provider, { fetcher });

      expect(result).toEqual({
        data: fallbackModels(provider),
        source: 'fallback',
        warning: PROVIDER_MODELS_FALLBACK_WARNING,
      });
      expect(log).toHaveBeenCalled();
      const logged = log.mock.calls.flat().map(String).join(' ');
      expect(logged).toContain('[provider-models] upstream error');
      expect(logged).not.toContain('Bearer');
    } finally {
      log.mockRestore();
    }
  });

  it('times out and falls back cleanly', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const fetcher: ProviderModelsFetcher = () => new Promise(() => undefined);
      const provider = providerRow({ default_model: 'default-model' });

      const result = await getProviderModels(provider, { fetcher, timeoutMs: 20 });

      expect(result.source).toBe('fallback');
      expect(result.warning).toBe(PROVIDER_MODELS_FALLBACK_WARNING);
      expect(result.data).toEqual(fallbackModels(provider));
    } finally {
      log.mockRestore();
    }
  });

  it('keeps only verified auto in the Fireworks catalog', () => {
    expect(MODEL_CATALOGS.fireworks).toEqual([
      {
        id: 'auto',
        label: 'Nexus Auto',
        supportsVision: true,
        supportedInputs: ['text', 'image', 'tools'],
      },
    ]);
  });
});

describe('AUD-04 provider models SSRF protections', () => {
  it.each([
    'http://169.254.169.254/latest/meta-data',
    'http://[::ffff:a9fe:a9fe]/',
    'http://[fe80::1]/',
    'http://[fd00:ec2::254]/',
    'http://metadata.google.internal/computeMetadata/v1',
    'http://runner:3001/exec',
  ])('refuses metadata/internal base URL %s without calling the fetcher', async (base_url) => {
    const fetcher = vi.fn<ProviderModelsFetcher>();
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const result = await getProviderModels(providerRow({ base_url }), { fetcher });
      expect(fetcher).not.toHaveBeenCalled();
      expect(result.source).toBe('fallback');
      expect(result.warning).toBe(PROVIDER_MODELS_FALLBACK_WARNING);
    } finally {
      log.mockRestore();
    }
  });

  it('refuses a hostname that resolves to a metadata address without calling the fetcher', async () => {
    const fetcher = vi.fn<ProviderModelsFetcher>();
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const result = await getProviderModels(
        providerRow({ base_url: 'https://gateway.internal/v1' }),
        {
          fetcher,
          lookup: async () => [{ address: '169.254.169.254', family: 4 }],
        },
      );
      expect(fetcher).not.toHaveBeenCalled();
      expect(result.source).toBe('fallback');
    } finally {
      log.mockRestore();
    }
  });

  it('keeps loopback gateways allowed and checks redirect status defensively', async () => {
    const fetcher = vi.fn<ProviderModelsFetcher>(async () => jsonResponse({ data: [] }));
    const loopback = await getProviderModels(
      providerRow({ base_url: 'http://127.0.0.1:11434/v1' }),
      { fetcher },
    );
    expect(loopback.source).toBe('live');
    expect(fetcher.mock.calls[0]?.[0]).toBe('http://127.0.0.1:11434/v1/models');

    const redirectFetcher = vi.fn<ProviderModelsFetcher>(
      async () =>
        new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } }),
    );
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const redirected = await getProviderModels(
        providerRow({ base_url: 'https://gateway.internal/v1' }),
        {
          fetcher: redirectFetcher,
          lookup: async () => [{ address: '10.0.0.5', family: 4 }],
        },
      );
      expect(redirected.source).toBe('fallback');
    } finally {
      log.mockRestore();
    }
  });
});
