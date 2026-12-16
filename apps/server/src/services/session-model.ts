import { ApiError, isModelAllowedForProvider } from '@mothership/shared';
import type { ProviderRow } from '../db/queries.js';

/**
 * Model selection rules for session create/update (docs/API.md §3.4).
 *
 * 1. Creating a session, or changing its provider, without a `model_id` uses
 *    the provider's `default_model`.
 * 2. An unrelated edit (rename, permission change) keeps the current model.
 * 3. An explicit blank or null `model_id` is rejected by the Zod schema before
 *    reaching here, so it can never silently fall back.
 * 4. Any provider (built-in or custom) accepts any trimmed, non-empty model
 *    ID, including live-fetched IDs; MODEL_CATALOGS only supplies verified
 *    defaults and explicit vision opt-ins.
 */
export interface ResolveModelInput {
  provider: ProviderRow;
  /** Value from the request body, when the key was present. */
  explicitModelId: string | undefined;
  /** The session's current model, for updates. */
  currentModelId: string | undefined;
  /** True on create, or when `provider_id` actually changes. */
  providerChanged: boolean;
}

export function resolveModelId(input: ResolveModelInput): string {
  const { provider, explicitModelId, currentModelId, providerChanged } = input;

  if (explicitModelId !== undefined) {
    const trimmed = explicitModelId.trim();

    if (trimmed.length === 0) {
      throw new ApiError('VALIDATION_ERROR', 'model_id must be a non-empty string', {
        field: 'model_id',
      });
    }

    if (!isModelAllowedForProvider(provider.slug, trimmed)) {
      throw new ApiError('VALIDATION_ERROR', 'Model is not part of this provider catalog', {
        field: 'model_id',
        model_id: trimmed,
        provider_slug: provider.slug,
      });
    }

    return trimmed;
  }

  if (providerChanged || currentModelId === undefined) {
    return provider.default_model;
  }

  return currentModelId;
}
