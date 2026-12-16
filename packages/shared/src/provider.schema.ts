import { z } from 'zod';

/**
 * Static preset catalogs for the built-in providers. These are snapshots used to
 * validate model IDs for presets only — custom / BYOK endpoints accept any
 * trimmed, non-empty model ID (docs/API.md §3.4, docs/DATABASE.md §2.1).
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
    },
    {
      id: 'accounts/fireworks/models/deepseek-v3p1',
      label: 'DeepSeek V3.1',
      contextLimit: 163_840,
    },
    {
      id: 'accounts/fireworks/models/kimi-k2-instruct',
      label: 'Kimi K2 Instruct',
      contextLimit: 131_072,
    },
    {
      id: 'accounts/fireworks/models/qwen3-coder-480b-a35b-instruct',
      label: 'Qwen3 Coder 480B A35B',
      contextLimit: 262_144,
    },
    {
      id: 'accounts/fireworks/models/llama-v3p3-70b-instruct',
      label: 'Llama 3.3 70B Instruct',
      contextLimit: 131_072,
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
 * Whether a model ID is allowed for a provider. Presets must match their static
 * catalog; custom and unknown slugs accept any trimmed, non-empty ID.
 */
export function isModelAllowedForProvider(slug: string, modelId: string): boolean {
  const trimmed = modelId.trim();
  if (trimmed.length === 0) return false;
  const catalog = MODEL_CATALOGS[slug as ProviderSlug];
  if (!catalog || catalog.length === 0) return true;
  return catalog.some((entry) => entry.id === trimmed);
}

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
