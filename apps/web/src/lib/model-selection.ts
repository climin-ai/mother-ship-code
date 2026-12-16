import {
  MODEL_CATALOGS,
  type ProviderDto,
  type ProviderSlug,
  type ReasoningEffort,
  type SessionDto,
} from '@mothership/shared';

/** Shared copy for a provider whose models are locked until a key is stored. */
export const PROVIDER_KEY_LOCK_NOTE = 'Add an API key below to enable models';

export interface ModelSelectionApi {
  providers: {
    update: (
      id: string,
      input: { default_model: string; is_default: true },
    ) => Promise<ProviderDto>;
  };
  sessions: {
    update: (
      id: string,
      input: { provider_id: string; model_id: string; reasoning_effort: ReasoningEffort },
    ) => Promise<SessionDto>;
  };
}

export interface PersistModelSelectionInput {
  providerId: string;
  modelId: string;
  reasoningEffort: ReasoningEffort;
  activeSessionId: string | null;
}

export interface PersistedModelSelection {
  provider: ProviderDto;
  session: SessionDto | null;
}

/** A provider without a stored API key cannot have its models selected. */
export function isProviderKeyMissing(
  provider: Pick<ProviderDto, 'has_api_key'> | null | undefined,
): boolean {
  return !provider?.has_api_key;
}

/** Use selection requires a configured provider and a concrete model. */
export function canUseModelSelection(
  provider: Pick<ProviderDto, 'has_api_key'> | null | undefined,
  modelId: string | null | undefined,
): boolean {
  return Boolean(provider?.has_api_key && modelId);
}

/** The models a provider offers in the picker (custom endpoints use their default). */
export function providerModelIds(provider: Pick<ProviderDto, 'slug' | 'default_model'>): string[] {
  const catalog = MODEL_CATALOGS[provider.slug as ProviderSlug];
  return catalog && catalog.length > 0
    ? catalog.map((entry) => entry.id)
    : [provider.default_model];
}

/**
 * Keep a valid in-provider model when switching providers; otherwise start at
 * the provider's default so the draft never points at another provider's model.
 */
export function defaultDraftModelForProvider(
  provider: Pick<ProviderDto, 'slug' | 'default_model'>,
  currentModelId: string | null,
): string {
  return currentModelId && providerModelIds(provider).includes(currentModelId)
    ? currentModelId
    : provider.default_model;
}

/**
 * Persist the selected provider/model/effort for both future sessions (provider
 * default + default flag) and the active session, in that order. Errors are
 * propagated so the modal can show them instead of silently swallowing them.
 */
export async function persistModelSelection(
  client: ModelSelectionApi,
  input: PersistModelSelectionInput,
): Promise<PersistedModelSelection> {
  const provider = await client.providers.update(input.providerId, {
    default_model: input.modelId,
    is_default: true,
  });

  const session = input.activeSessionId
    ? await client.sessions.update(input.activeSessionId, {
        provider_id: input.providerId,
        model_id: input.modelId,
        reasoning_effort: input.reasoningEffort,
      })
    : null;

  return { provider, session };
}
