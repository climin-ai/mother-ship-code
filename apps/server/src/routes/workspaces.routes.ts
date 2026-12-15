import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Hono } from 'hono';
import {
  ApiError,
  listQuerySchema,
  workspaceCreateSchema,
  workspaceSlugSchema,
  workspaceUpdateSchema,
} from '@mothership/shared';
import { config } from '../config.js';
import { encryptSecret } from '../auth/crypto.js';
import { requireAdmin } from '../auth/middleware.js';
import {
  countWorkspaces,
  findWorkspaceById,
  findWorkspaceBySlugOrPath,
  insertWorkspace,
  listWorkspaces,
  softDeleteWorkspace,
  toWorkspaceDto,
  updateWorkspacePat,
  updateWorkspacePermissionMode,
} from '../db/queries.js';
import { cloneRepository, detectPlanMd, purgeWorkspaceFiles } from '../services/git.service.js';
import { heavyOperationRateLimit } from '../middleware/rate-limit.js';

/**
 * Workspaces resource (docs/API.md §3.3).
 *
 * A workspace is one cloned repository on the VPS SSD. Its `slug` is the single
 * directory segment under WORKSPACES_DIR and is reserved forever, even after a
 * soft delete and file purge.
 */

function parseGithubRepo(repoUrl: string): { owner: string; name: string } {
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(repoUrl.trim());

  if (!match) {
    throw new ApiError('VALIDATION_ERROR', 'repo_url must be a GitHub HTTPS repository URL');
  }

  const [, owner, name] = match;
  if (!owner || !name) {
    throw new ApiError('VALIDATION_ERROR', 'repo_url must be a GitHub HTTPS repository URL');
  }

  return { owner, name };
}

function toSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

export function createWorkspaceRoutes(): Hono {
  const workspaces = new Hono();

  workspaces.use('*', requireAdmin);

  workspaces.get('/', (c) => {
    const parsed = listQuerySchema.safeParse(c.req.query());

    if (!parsed.success) {
      throw new ApiError('VALIDATION_ERROR', 'Invalid list query');
    }

    const { limit, offset, q } = parsed.data;
    const rows = listWorkspaces({ q, limit, offset });
    const total = countWorkspaces(q);

    return c.json({
      data: rows.map(toWorkspaceDto),
      pagination: { total, limit, offset, has_more: offset + rows.length < total },
    });
  });

  workspaces.post('/', heavyOperationRateLimit, async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = workspaceCreateSchema.safeParse(raw);

    if (!parsed.success) {
      throw new ApiError('VALIDATION_ERROR', 'Invalid workspace payload', {
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }

    const { repo_url, github_pat, default_permission_mode } = parsed.data;
    const repo = parseGithubRepo(repo_url);

    const slug = toSlug(repo.name);
    const slugCheck = workspaceSlugSchema.safeParse(slug);

    if (!slugCheck.success) {
      throw new ApiError('VALIDATION_ERROR', 'Repository name cannot produce a valid slug', {
        slug,
      });
    }

    const localPath = path.join(config.workspacesDir, slug);

    // Slugs and paths stay reserved even for soft-deleted workspaces.
    const existing = findWorkspaceBySlugOrPath(slug, localPath);
    if (existing) {
      throw new ApiError('CONFLICT', 'A workspace with this slug or path already exists', {
        slug,
        local_path: localPath,
      });
    }

    const { defaultBranch } = await cloneRepository({
      repoUrl: repo_url,
      slug,
      localPath,
      githubPat: github_pat ?? null,
    });

    const id = randomUUID();

    try {
      insertWorkspace({
        id,
        name: repo.name,
        slug,
        repo_url,
        default_branch: defaultBranch,
        local_path: localPath,
        github_pat_encrypted: github_pat ? encryptSecret(github_pat) : null,
        default_permission_mode: default_permission_mode ?? 'workspace_jail',
        has_plan_md: detectPlanMd(localPath),
      });
    } catch (error) {
      // The checkout succeeded but the row lost a race — do not orphan files.
      purgeWorkspaceFiles(localPath);
      throw new ApiError('CONFLICT', 'A workspace with this slug already exists', {
        cause: error instanceof Error ? error.message : 'unique constraint',
      });
    }

    const created = findWorkspaceById(id);
    if (!created) {
      throw new ApiError('INTERNAL_ERROR', 'Workspace was created but could not be read back');
    }

    return c.json(toWorkspaceDto(created), 201);
  });

  workspaces.patch('/:id', async (c) => {
    const id = c.req.param('id');
    const existing = findWorkspaceById(id);

    if (!existing) {
      throw new ApiError('NOT_FOUND', 'Workspace not found');
    }

    const raw = await c.req.json().catch(() => null);
    const parsed = workspaceUpdateSchema.safeParse(raw);

    if (!parsed.success) {
      throw new ApiError('VALIDATION_ERROR', 'Invalid workspace update', {
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }

    if ('github_pat' in parsed.data) {
      const pat = parsed.data.github_pat ?? null;
      updateWorkspacePat(id, pat === null ? null : encryptSecret(pat));
    }

    if (parsed.data.default_permission_mode !== undefined) {
      updateWorkspacePermissionMode(id, parsed.data.default_permission_mode);
    }

    const updated = findWorkspaceById(id);
    if (!updated) {
      throw new ApiError('INTERNAL_ERROR', 'Workspace could not be read back after update');
    }

    return c.json(toWorkspaceDto(updated));
  });

  workspaces.delete('/:id', (c) => {
    const id = c.req.param('id');
    const existing = findWorkspaceById(id);

    if (!existing) {
      throw new ApiError('NOT_FOUND', 'Workspace not found');
    }

    const purge = c.req.query('purge_files') === 'true';
    const filesPurged = purge ? purgeWorkspaceFiles(existing.local_path) : false;

    softDeleteWorkspace(id);

    return c.json({ deleted: true as const, id, files_purged: filesPurged });
  });

  return workspaces;
}
