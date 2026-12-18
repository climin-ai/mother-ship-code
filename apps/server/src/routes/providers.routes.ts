import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import {
  ApiError,
  isModelAllowedForProvider,
  listQuerySchema,
  formatZodIssuePath,
  providerCreateSchema,
  providerUpdateSchema,
} from '@mothership/shared';
import { encryptSecret } from '../auth/crypto.js';
import { requireAdmin } from '../auth/middleware.js';
import {
  getProviderModels,
  type ProviderModelsFetcher,
} from '../services/provider-models.service.js';
import { assertProviderDestinationAllowed } from '../services/provider-destination.js';
import {
  clearDefaultProviders,
  countProviders,
  findProviderByNameIncludingDeleted,
  findProviderById,
  findProviderBySlugIncludingDeleted,
  insertProvider,
  listProviders,
  softDeleteProvider,
  toProviderDto,
  updateProvider,
} from '../db/queries.js';

/**
 * Providers resource (docs/API.md §3.2).
 *
 * API keys are encrypted with AES-256-GCM on write and are never returned:
 * every response exposes only `has_api_key`.
 */

function validationDetails(error: {
  issues: { path: readonly PropertyKey[]; message: string }[];
}): Record<string, unknown> {
  return {
    issues: error.issues.map((issue) => ({
      path: formatZodIssuePath(issue.path),
      message: issue.message,
    })),
  };
}

async function assertServerProviderBaseUrl(baseUrl: string): Promise<void> {
  try {
    await assertProviderDestinationAllowed(baseUrl);
  } catch (error) {
    if (error instanceof ApiError && error.code === 'SANDBOX_VIOLATION') {
      throw new ApiError('VALIDATION_ERROR', 'Invalid provider payload', {
        issues: [{ path: 'base_url', message: error.message }],
      });
    }
    throw error;
  }
}

export interface ProviderRouteOptions {
  /** G4: injectable fetcher for deterministic /models tests. */
  providerModelsFetcher?: ProviderModelsFetcher;
}

export function createProviderRoutes(options: ProviderRouteOptions = {}): Hono {
  const providers = new Hono();

  providers.use('*', requireAdmin);

  providers.get('/', (c) => {
    const parsed = listQuerySchema.safeParse(c.req.query());

    if (!parsed.success) {
      throw new ApiError('VALIDATION_ERROR', 'Invalid list query');
    }

    const { limit, offset } = parsed.data;
    const rows = listProviders().slice(offset, offset + limit);
    const total = countProviders();

    return c.json({
      data: rows.map(toProviderDto),
      pagination: { total, limit, offset, has_more: offset + rows.length < total },
    });
  });

  providers.get('/:id/models', async (c) => {
    const id = c.req.param('id');
    const provider = findProviderById(id);

    if (!provider) {
      throw new ApiError('NOT_FOUND', 'Provider not found');
    }

    const result = await getProviderModels(provider, {
      ...(options.providerModelsFetcher ? { fetcher: options.providerModelsFetcher } : {}),
    });
    return c.json(result);
  });

  providers.post('/', async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = providerCreateSchema.safeParse(raw);

    if (!parsed.success) {
      throw new ApiError(
        'VALIDATION_ERROR',
        'Invalid provider payload',
        validationDetails(parsed.error),
      );
    }

    const input = parsed.data;
    await assertServerProviderBaseUrl(input.base_url);

    // Names and slugs stay reserved even after a soft delete.
    if (findProviderByNameIncludingDeleted(input.name)) {
      throw new ApiError('CONFLICT', 'A provider with this name already exists', {
        field: 'name',
      });
    }

    if (findProviderBySlugIncludingDeleted(input.slug)) {
      throw new ApiError('CONFLICT', 'A provider with this slug already exists', {
        field: 'slug',
      });
    }

    if (!isModelAllowedForProvider(input.slug, input.default_model)) {
      throw new ApiError('VALIDATION_ERROR', 'Model is not part of this provider catalog', {
        field: 'default_model',
        model_id: input.default_model,
      });
    }

    const isDefault = input.is_default === true;

    if (isDefault) {
      clearDefaultProviders();
    }

    const id = randomUUID();

    insertProvider({
      id,
      name: input.name,
      slug: input.slug,
      base_url: input.base_url,
      api_key_encrypted: input.api_key ? encryptSecret(input.api_key) : null,
      default_model: input.default_model,
      is_default: isDefault,
    });

    const created = findProviderById(id);
    if (!created) {
      throw new ApiError('INTERNAL_ERROR', 'Provider was created but could not be read back');
    }

    return c.json(toProviderDto(created), 201);
  });

  providers.patch('/:id', async (c) => {
    const id = c.req.param('id');
    const existing = findProviderById(id);

    if (!existing) {
      throw new ApiError('NOT_FOUND', 'Provider not found');
    }

    const raw = await c.req.json().catch(() => null);
    const parsed = providerUpdateSchema.safeParse(raw);

    if (!parsed.success) {
      throw new ApiError(
        'VALIDATION_ERROR',
        'Invalid provider update',
        validationDetails(parsed.error),
      );
    }

    const input = parsed.data;
    if (input.base_url !== undefined) await assertServerProviderBaseUrl(input.base_url);

    if (input.name !== undefined && input.name !== existing.name) {
      const clash = findProviderByNameIncludingDeleted(input.name);
      if (clash && clash.id !== id) {
        throw new ApiError('CONFLICT', 'A provider with this name already exists', {
          field: 'name',
        });
      }
    }

    const nextModel = input.default_model ?? existing.default_model;
    if (input.default_model !== undefined && !isModelAllowedForProvider(existing.slug, nextModel)) {
      throw new ApiError('VALIDATION_ERROR', 'Model is not part of this provider catalog', {
        field: 'default_model',
        model_id: nextModel,
      });
    }

    updateProvider({
      id,
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.base_url !== undefined ? { base_url: input.base_url } : {}),
      ...(input.default_model !== undefined ? { default_model: input.default_model } : {}),
      ...(input.is_default !== undefined ? { is_default: input.is_default } : {}),
      // `api_key: null` removes the credential; a string replaces it.
      ...(input.api_key !== undefined
        ? { api_key_encrypted: input.api_key === null ? null : encryptSecret(input.api_key) }
        : {}),
    });

    const updated = findProviderById(id);
    if (!updated) {
      throw new ApiError('INTERNAL_ERROR', 'Provider could not be read back after update');
    }

    return c.json(toProviderDto(updated));
  });

  providers.delete('/:id', (c) => {
    const id = c.req.param('id');

    if (!findProviderById(id)) {
      throw new ApiError('NOT_FOUND', 'Provider not found');
    }

    // Soft delete clears active session references and keeps history intact.
    softDeleteProvider(id);

    return c.json({ deleted: true as const, id });
  });

  return providers;
}
