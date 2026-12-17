import { z } from 'zod';

export const PROVIDER_MODEL_INPUTS = ['text', 'image', 'tools'] as const;
export const providerModelInputSchema = z.enum(PROVIDER_MODEL_INPUTS);
export type ProviderModelInput = z.infer<typeof providerModelInputSchema>;

/**
 * Verified preset defaults and explicit vision opt-ins for built-in providers.
 * Live model IDs fetched from any provider (built-in or custom) are accepted as
 * trimmed non-empty strings; the catalog is not an allowlist
 * (docs/API.md §3.4, docs/DATABASE.md §2.1).
 */
export interface ModelCatalogEntry {
  id: string;
  label: string;
  /** Context capacity in tokens, when known. Drives the Context Ring. */
  contextLimit?: number;
  /**
   * F4: whether this model accepts image input. Absent means **vision disabled**
   * — an unknown or custom model is never assumed to support images
   * (docs/API.md §3.5.1, ARCHITECTURE.md §3.2.1).
   */
  supportsVision?: boolean;
  /** Provider-advertised input capabilities for display metadata only. */
  supportedInputs?: ProviderModelInput[];
  /** Provider-advertised reasoning support for display metadata only. */
  supportsReasoning?: boolean;
  /** Provider-advertised reasoning effort levels, when explicitly published. */
  reasoningLevels?: ReasoningEffort[];
}

export const PROVIDER_SLUGS = ['fireworks', 'climin', 'custom'] as const;
export type ProviderSlug = (typeof PROVIDER_SLUGS)[number];

export const providerSlugSchema = z.enum(PROVIDER_SLUGS);

export const MODEL_CATALOGS: Record<ProviderSlug, ModelCatalogEntry[]> = {
  fireworks: [
    {
      // Fireworks' auto-routing model. Context capacity is not published, so the
      // Context Ring reports it as unavailable rather than guessing.
      // Live-verified on Fireworks Nexus: `auto` routed an image to
      // deepseek-v4p1-flash-1214-ultrafast while direct kimi-k3p1-pro returned
      // 403 FORBIDDEN. Only this explicit opt-in enables vision.
      id: 'auto',
      label: 'Nexus Auto',
      supportsVision: true,
      supportedInputs: ['text', 'image', 'tools'],
    },
  ],
  climin: [
    { id: 'climin/auto-fast', label: 'Climin Auto Fast', contextLimit: 131_072 },
    { id: 'climin/auto-smart', label: 'Climin Auto Smart', contextLimit: 131_072 },
  ],
  // Custom endpoints are BYOK: the catalog is intentionally empty.
  custom: [],
};

/** Reasoning effort levels, ordered from least to most compute. */
export const REASONING_EFFORTS = ['default', 'minimal', 'low', 'medium', 'high', 'max'] as const;
export const reasoningEffortSchema = z.enum(REASONING_EFFORTS);
export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>;

export const REASONING_EFFORT_LABELS: Record<ReasoningEffort, string> = {
  default: 'Default',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  max: 'Max',
};

/**
 * Any provider (built-in or custom) accepts a trimmed non-empty model ID,
 * including live-fetched IDs. The catalog is verified defaults, not an allowlist.
 */
export function isModelAllowedForProvider(_slug: string, modelId: string): boolean {
  return modelId.trim().length > 0;
}

/** G4: pricing tier reported by a provider's live `/models` endpoint. */
export const PROVIDER_MODEL_PRICING_TIERS = ['free', 'paid', 'unknown'] as const;
export const providerModelPricingTierSchema = z.enum(PROVIDER_MODEL_PRICING_TIERS);
export type ProviderModelPricingTier = z.infer<typeof providerModelPricingTierSchema>;

/** G4: normalized model option returned by `GET /api/v1/providers/:id/models`. */
export const providerModelOptionSchema = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    context_limit: z.number().int().positive().optional(),
    pricing_tier: providerModelPricingTierSchema,
    supports_vision: z.boolean(),
    supported_inputs: z.array(providerModelInputSchema).optional(),
    supports_reasoning: z.boolean().optional(),
    reasoning_levels: z.array(reasoningEffortSchema).optional(),
  })
  .strict();

export type ProviderModelOption = z.infer<typeof providerModelOptionSchema>;

/** Context capacity for a provider/model pair, when the catalog knows it. */
export function getContextLimit(slug: string, modelId: string): number | undefined {
  const catalog = MODEL_CATALOGS[slug as ProviderSlug];
  return catalog?.find((entry) => entry.id === modelId.trim())?.contextLimit;
}

/**
 * F4: whether a provider/model pair can accept image input.
 *
 * Only an explicit `supportsVision: true` in the static catalog enables vision.
 * An unknown model, a custom endpoint or an entry without the flag is disabled —
 * the pipeline must never send image bytes to a model that may not accept them.
 */
export function isVisionSupported(slug: string, modelId: string): boolean {
  const catalog = MODEL_CATALOGS[slug as ProviderSlug];
  return catalog?.find((entry) => entry.id === modelId.trim())?.supportsVision === true;
}

/**
 * F2: the server POSTs to this URL with the stored API key attached, so the
 * scheme must be one the HTTP client speaks. `file:`, `gopher:` and `data:` were
 * accepted by `z.url()` and turned that request into a local read or a different
 * protocol. Loopback is allowed: a self-hosted gateway is a normal deployment.
 */
export const providerBaseUrlSchema = z
  .string()
  .trim()
  .url()
  .refine((value) => /^https?:\/\//i.test(value), {
    message: 'base_url must be an http(s) URL',
  });

export const providerCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    slug: z
      .string()
      .trim()
      .min(1)
      .max(60)
      .regex(/^[a-z0-9-]+$/, 'slug must match ^[a-z0-9-]+$'),
    base_url: providerBaseUrlSchema,
    api_key: z.string().trim().min(1).optional(),
    default_model: z.string().trim().min(1),
    is_default: z.boolean().optional(),
  })
  .strict();

export const providerUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    base_url: providerBaseUrlSchema.optional(),
    api_key: z.string().trim().min(1).nullable().optional(),
    default_model: z.string().trim().min(1).optional(),
    is_default: z.boolean().optional(),
  })
  .strict();

/** Public provider shape. Secrets are only ever exposed as booleans. */
export interface ProviderDto {
  id: string;
  name: string;
  slug: string;
  base_url: string;
  has_api_key: boolean;
  default_model: string;
  is_default: boolean;
  created_at: string;
  updated_at: string;
}
