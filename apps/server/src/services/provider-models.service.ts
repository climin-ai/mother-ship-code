import {
  isVisionSupported,
  MODEL_CATALOGS,
  providerBaseUrlSchema,
  type ProviderModelOption,
  type ProviderModelPricingTier,
  type ProviderSlug,
} from '@mothership/shared';
import { decryptSecret } from '../auth/crypto.js';
import type { ProviderRow } from '../db/queries.js';
import { redactForLog } from '../lib/redact.js';

/**
 * G4 — live provider model discovery.
 *
 * Requests `${base_url}/models` with the decrypted key, parses OpenAI and
 * OpenRouter-style payloads, and always falls back to verified defaults on any
 * upstream problem. The endpoint never logs keys or full response bodies.
 */
export const PROVIDER_MODELS_TIMEOUT_MS = 10_000;
export const PROVIDER_MODELS_MAX_BYTES = 2 * 1024 * 1024;
export const PROVIDER_MODELS_FALLBACK_WARNING =
  'Could not load live models from provider; showing saved defaults.';

export type ProviderModelsSource = 'live' | 'catalog' | 'fallback';

export interface ProviderModelsResult {
  data: ProviderModelOption[];
  source: ProviderModelsSource;
  warning?: string;
}

export type ProviderModelsFetcher = (input: string, init: RequestInit) => Promise<Response>;

export interface ProviderModelsOptions {
  fetcher?: ProviderModelsFetcher;
  timeoutMs?: number;
}

type ProviderIdentity = Pick<ProviderRow, 'slug' | 'default_model'>;

/** Verified catalog entries + the provider's configured default, deduped. */
export function fallbackModels(provider: ProviderIdentity): ProviderModelOption[] {
  return mergeProviderModels(provider, []);
}

/**
 * Merge live entries with verified catalog entries and the configured default.
 * Catalog entries keep their verified label/vision opt-in; fetched metadata is
 * preserved where the catalog does not override it.
 */
export function mergeProviderModels(
  provider: ProviderIdentity,
  fetched: ProviderModelOption[],
): ProviderModelOption[] {
  const merged = new Map<string, ProviderModelOption>();

  for (const option of fetched) {
    if (!merged.has(option.id)) merged.set(option.id, option);
  }

  const catalog = MODEL_CATALOGS[provider.slug as ProviderSlug] ?? [];
  for (const entry of catalog) {
    const existing = merged.get(entry.id);
    const verified: ProviderModelOption = {
      id: entry.id,
      label: entry.label,
      ...(entry.contextLimit !== undefined
        ? { context_limit: entry.contextLimit }
        : existing?.context_limit !== undefined
          ? { context_limit: existing.context_limit }
          : {}),
      pricing_tier: existing?.pricing_tier ?? 'unknown',
      supports_vision: isVisionSupported(provider.slug, entry.id),
    };
    merged.set(entry.id, verified);
  }

  const defaultModel = provider.default_model.trim();
  if (defaultModel.length > 0 && !merged.has(defaultModel)) {
    merged.set(defaultModel, {
      id: defaultModel,
      label: defaultModel,
      pricing_tier: 'unknown',
      supports_vision: isVisionSupported(provider.slug, defaultModel),
    });
  }

  return Array.from(merged.values());
}

function parsePrice(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? value : null;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

function parsePricingTier(item: Record<string, unknown>, id: string): ProviderModelPricingTier {
  const pricing = item.pricing;
  if (pricing && typeof pricing === 'object' && !Array.isArray(pricing)) {
    const record = pricing as Record<string, unknown>;
    const prompt = parsePrice(record.prompt);
    const completion = parsePrice(record.completion);
    if (prompt !== null && completion !== null) {
      return prompt === 0 && completion === 0 ? 'free' : 'paid';
    }
  }
  if (id.endsWith(':free')) return 'free';
  return 'unknown';
}

function parseContextLimit(value: unknown): number | undefined {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim().length > 0
        ? Number(value)
        : NaN;
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return Math.trunc(parsed);
}

function parseModelOption(item: unknown, provider: ProviderIdentity): ProviderModelOption | null {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const record = item as Record<string, unknown>;
  if (typeof record.id !== 'string') return null;

  const id = record.id.trim();
  if (id.length === 0) return null;

  const label =
    typeof record.name === 'string' && record.name.trim().length > 0 ? record.name.trim() : id;
  const contextLimit = parseContextLimit(record.context_length ?? record.contextLength);

  return {
    id,
    label,
    ...(contextLimit !== undefined ? { context_limit: contextLimit } : {}),
    pricing_tier: parsePricingTier(record, id),
    supports_vision: isVisionSupported(provider.slug, id),
  };
}

function parseModelsPayload(payload: unknown, provider: ProviderIdentity): ProviderModelOption[] {
  let entries: unknown;
  if (Array.isArray(payload)) {
    entries = payload;
  } else if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const record = payload as Record<string, unknown>;
    if (Array.isArray(record.data)) entries = record.data;
  }

  if (!Array.isArray(entries)) {
    throw new Error('Invalid models payload');
  }

  const seen = new Set<string>();
  const options: ProviderModelOption[] = [];
  for (const entry of entries) {
    const option = parseModelOption(entry, provider);
    if (!option || seen.has(option.id)) continue;
    seen.add(option.id);
    options.push(option);
  }
  return options;
}

async function readBoundedBody(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return '';

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error('Provider models payload exceeded the 2 MB bound');
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Already released/cancelled.
    }
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export async function getProviderModels(
  provider: ProviderRow,
  options: ProviderModelsOptions = {},
): Promise<ProviderModelsResult> {
  if (!provider.api_key_encrypted) {
    return { data: fallbackModels(provider), source: 'catalog' };
  }

  try {
    const parsedUrl = providerBaseUrlSchema.safeParse(provider.base_url);
    if (!parsedUrl.success) {
      throw new Error('Provider base URL must be an http(s) URL');
    }

    const apiKey = decryptSecret(provider.api_key_encrypted);
    const url = `${parsedUrl.data.replace(/\/+$/, '')}/models`;
    const fetcher = options.fetcher ?? fetch;
    const timeoutMs = options.timeoutMs ?? PROVIDER_MODELS_TIMEOUT_MS;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('Provider models request timed out'));
      }, timeoutMs);
    });

    try {
      const response = await Promise.race([
        fetcher(url, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            Accept: 'application/json',
          },
          redirect: 'error',
          signal: controller.signal,
        }),
        timeout,
      ]);

      if (!response.ok) {
        throw new Error(`Provider models request failed with status ${response.status}`);
      }

      const text = await Promise.race([
        readBoundedBody(response, PROVIDER_MODELS_MAX_BYTES),
        timeout,
      ]);
      const payload: unknown = JSON.parse(text);
      const fetched = parseModelsPayload(payload, provider);
      return { data: mergeProviderModels(provider, fetched), source: 'live' };
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch (error) {
    console.error('[provider-models] upstream error', redactForLog(error));
    return {
      data: fallbackModels(provider),
      source: 'fallback',
      warning: PROVIDER_MODELS_FALLBACK_WARNING,
    };
  }
}
