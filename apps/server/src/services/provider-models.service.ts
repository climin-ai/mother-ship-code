import {
  isVisionSupported,
  MODEL_CATALOGS,
  PROVIDER_MODEL_INPUTS,
  REASONING_EFFORTS,
  type ProviderModelInput,
  type ProviderModelOption,
  type ProviderModelPricingTier,
  type ProviderSlug,
  type ReasoningEffort,
} from '@mothership/shared';
import { decryptSecret } from '../auth/crypto.js';
import type { ProviderRow } from '../db/queries.js';
import { redactForLog } from '../lib/redact.js';
import {
  assertProviderDestinationAllowed,
  createSafeProviderFetch,
  type ProviderDnsLookup,
} from './provider-destination.js';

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
  /** Test seam for deterministic DNS-resolution checks. */
  lookup?: ProviderDnsLookup;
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

  const nexusRouter =
    provider.slug === 'fireworks'
      ? fetched.find((option) => option.id === 'accounts/fireworks/routers/nexus')
      : undefined;
  const catalog = MODEL_CATALOGS[provider.slug as ProviderSlug] ?? [];
  for (const entry of catalog) {
    const existing = merged.get(entry.id);
    const contextLimit =
      entry.contextLimit ?? existing?.context_limit ?? nexusRouter?.context_limit;
    const supportedInputs =
      entry.supportedInputs ?? existing?.supported_inputs ?? nexusRouter?.supported_inputs;
    const supportsReasoning =
      entry.supportsReasoning ?? existing?.supports_reasoning ?? nexusRouter?.supports_reasoning;
    const reasoningLevels =
      entry.reasoningLevels ?? existing?.reasoning_levels ?? nexusRouter?.reasoning_levels;
    const verified: ProviderModelOption = {
      id: entry.id,
      label: entry.label,
      ...(contextLimit !== undefined ? { context_limit: contextLimit } : {}),
      pricing_tier: existing?.pricing_tier ?? 'unknown',
      supports_vision: isVisionSupported(provider.slug, entry.id),
      ...(supportedInputs !== undefined ? { supported_inputs: supportedInputs } : {}),
      ...(supportsReasoning !== undefined ? { supports_reasoning: supportsReasoning } : {}),
      ...(reasoningLevels !== undefined ? { reasoning_levels: reasoningLevels } : {}),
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

function parseContextLimit(record: Record<string, unknown>): number | undefined {
  const value =
    record.context_length ??
    record.contextLength ??
    record.max_context_length ??
    record.context_window ??
    record.max_model_len;
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim().length > 0
        ? Number(value)
        : NaN;
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return Math.trunc(parsed);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function normalizeStringList(value: unknown): string[] {
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    return trimmed.length > 0 ? [trimmed] : [];
  }
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
}

function parseCapabilityFlag(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (
      [
        'true',
        'yes',
        'supported',
        'enabled',
        'available',
        'on',
        'image',
        'vision',
        'tools',
      ].includes(normalized)
    ) {
      return true;
    }
    if (
      ['false', 'no', 'unsupported', 'disabled', 'unavailable', 'none', 'off'].includes(normalized)
    ) {
      return false;
    }
    return undefined;
  }
  if (Array.isArray(value)) return value.length > 0;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.supported === 'boolean') return record.supported;
    if (typeof record.enabled === 'boolean') return record.enabled;
    return true;
  }
  return undefined;
}

function parseSupportedInputs(record: Record<string, unknown>): ProviderModelInput[] | undefined {
  const architecture = asRecord(record.architecture);
  const capabilities = asRecord(record.capabilities);
  const inputs = new Set<ProviderModelInput>();
  let hasCapability = false;

  const modalitySources = [
    architecture?.input_modalities,
    record.input_modalities,
    record.modalities,
  ];
  for (const source of modalitySources) {
    if (source === undefined) continue;
    hasCapability = true;
    const modalities = normalizeStringList(source);
    if (modalities.some((modality) => modality.includes('text'))) inputs.add('text');
    if (modalities.some((modality) => modality.includes('image') || modality.includes('vision'))) {
      inputs.add('image');
    }
  }

  const imageFlags = [record.supports_image_input, record.supports_vision, capabilities?.vision];
  for (const flag of imageFlags) {
    const parsed = parseCapabilityFlag(flag);
    if (parsed === undefined) continue;
    hasCapability = true;
    if (parsed) inputs.add('image');
  }

  const toolFlags = [record.supports_tools, record.supports_tool_use, capabilities?.tools];
  for (const flag of toolFlags) {
    const parsed = parseCapabilityFlag(flag);
    if (parsed === undefined) continue;
    hasCapability = true;
    if (parsed) inputs.add('tools');
  }

  const supportedParameters = normalizeStringList(record.supported_parameters);
  if (supportedParameters.length > 0) {
    hasCapability = true;
    if (
      supportedParameters.some(
        (parameter) =>
          parameter === 'tools' ||
          parameter === 'tool_choice' ||
          parameter === 'tool_use' ||
          parameter === 'tool-use',
      )
    ) {
      inputs.add('tools');
    }
  }

  if (!hasCapability) return undefined;
  inputs.add('text');
  return PROVIDER_MODEL_INPUTS.filter((input) => inputs.has(input));
}

function parseReasoningLevels(record: Record<string, unknown>): ReasoningEffort[] | undefined {
  const capabilities = asRecord(record.capabilities);
  const capabilityReasoning = asRecord(capabilities?.reasoning);
  const reasoning = asRecord(record.reasoning);
  const candidates = [
    record.reasoning_levels,
    record.reasoningLevels,
    record.reasoning_efforts,
    record.reasoningEfforts,
    record.supported_reasoning_efforts,
    capabilities?.reasoning_levels,
    capabilities?.reasoningLevels,
    capabilityReasoning?.levels,
    reasoning?.levels,
  ];
  for (const candidate of candidates) {
    if (!Array.isArray(candidate)) continue;
    const valid = new Set<ReasoningEffort>();
    for (const value of candidate) {
      if (typeof value !== 'string') continue;
      const normalized = value.trim().toLowerCase();
      if ((REASONING_EFFORTS as readonly string[]).includes(normalized)) {
        valid.add(normalized as ReasoningEffort);
      }
    }
    if (valid.size > 0) return REASONING_EFFORTS.filter((effort) => valid.has(effort));
  }
  return undefined;
}

function parseReasoningSupport(
  record: Record<string, unknown>,
  levels: ReasoningEffort[] | undefined,
): boolean | undefined {
  const capabilities = asRecord(record.capabilities);
  const flags = [record.supports_reasoning, record.reasoning, capabilities?.reasoning];
  let explicit: boolean | undefined;

  for (const flag of flags) {
    if (
      typeof flag === 'string' &&
      (REASONING_EFFORTS as readonly string[]).includes(flag.trim().toLowerCase())
    ) {
      explicit = true;
      continue;
    }
    const parsed = parseCapabilityFlag(flag);
    if (parsed === undefined) continue;
    explicit = explicit === undefined ? parsed : explicit || parsed;
  }

  const supportedParameters = normalizeStringList(record.supported_parameters);
  if (
    supportedParameters.some(
      (parameter) =>
        parameter === 'reasoning' ||
        parameter === 'include_reasoning' ||
        parameter === 'reasoning_effort',
    )
  ) {
    explicit = true;
  }

  if (levels && levels.length > 0) return explicit ?? true;
  return explicit;
}

function parseModelOption(item: unknown, provider: ProviderIdentity): ProviderModelOption | null {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const record = item as Record<string, unknown>;
  if (typeof record.id !== 'string') return null;

  const id = record.id.trim();
  if (id.length === 0) return null;

  const label =
    typeof record.name === 'string' && record.name.trim().length > 0 ? record.name.trim() : id;
  const contextLimit = parseContextLimit(record);
  const supportedInputs = parseSupportedInputs(record);
  const reasoningLevels = parseReasoningLevels(record);
  const supportsReasoning = parseReasoningSupport(record, reasoningLevels);

  return {
    id,
    label,
    ...(contextLimit !== undefined ? { context_limit: contextLimit } : {}),
    pricing_tier: parsePricingTier(record, id),
    supports_vision: isVisionSupported(provider.slug, id),
    ...(supportedInputs !== undefined ? { supported_inputs: supportedInputs } : {}),
    ...(supportsReasoning !== undefined ? { supports_reasoning: supportsReasoning } : {}),
    ...(reasoningLevels !== undefined ? { reasoning_levels: reasoningLevels } : {}),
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
    const destinationUrl = await assertProviderDestinationAllowed(provider.base_url, {
      ...(options.lookup ? { lookup: options.lookup } : {}),
    });

    const apiKey = decryptSecret(provider.api_key_encrypted);
    const url = `${destinationUrl.toString().replace(/\/+$/, '')}/models`;
    const fetcher =
      options.fetcher ??
      createSafeProviderFetch({
        ...(options.lookup ? { lookup: options.lookup } : {}),
      });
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

      if (response.status >= 300 && response.status < 400) {
        throw new Error('Provider models redirect refused');
      }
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
