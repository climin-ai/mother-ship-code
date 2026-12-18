import { randomUUID } from 'node:crypto';
import { removeWorkspaceAttachments } from '../services/attachments.service.js';
import path from 'node:path';
import { Hono } from 'hono';
import {
  ApiError,
  formatZodIssuePath,
  listQuerySchema,
  pullRequestCreateSchema,
  workspaceCreateSchema,
  workspaceRevertSchema,
  workspaceSlugSchema,
  workspaceUpdateSchema,
} from '@mothership/shared';
import { config } from '../config.js';
import { decryptSecret, encryptSecret } from '../auth/crypto.js';
import { requireAdmin } from '../auth/middleware.js';
import {
  countPullRequests,
  countWorkspaces,
  findSessionById,
  findWorkspaceById,
  findWorkspaceBySlugOrPath,
  insertWorkspace,
  listPullRequests,
  listWorkspaces,
  softDeleteWorkspace,
  toWorkspaceDto,
  updateWorkspacePat,
  updateWorkspacePermissionMode,
} from '../db/queries.js';
import {
  cleanupOwnedClone,
  cloneRepository,
  detectPlanMd,
  parseCanonicalGitHubRepo,
  purgeWorkspaceFiles,
  validateGitHubPullRequestUrl,
  workspaceCheckoutExists,
} from '../services/git.service.js';
import { getDiff, revertWorkspaceChanges, shipPullRequest } from '../services/diff.service.js';
import { listWorkspaceFiles, readWorkspaceFile } from '../services/files.service.js';
import { readPlan } from '../services/plan.service.js';
import { assertTrustedReadRootSync } from '../services/read-containment.js';
import { heavyOperationRateLimit } from '../middleware/rate-limit.js';

/**
 * Workspaces resource (docs/API.md §3.3).
 *
 * A workspace is one cloned repository on the VPS SSD. Its `slug` is the single
 * directory segment under WORKSPACES_DIR. Active-row uniqueness is enforced by
 * partial unique indexes (`WHERE deleted_at IS NULL`), so historical
 * soft-deleted workspaces keep their child records while the same repository
 * can be re-cloned after `/workspaces/<slug>` is purged/absent.
 */

function isWorkspaceUniqueConflict(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = 'code' in error ? String((error as { code?: unknown }).code ?? '') : '';
  if (code === 'SQLITE_CONSTRAINT_UNIQUE' || code === 'SQLITE_CONSTRAINT_PRIMARYKEY') {
    return true;
  }
  const message = 'message' in error ? String((error as { message?: unknown }).message ?? '') : '';
  return /UNIQUE constraint failed:\s*workspaces\.(slug|local_path|id)\b/i.test(message);
}

function toSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

function assertReadableWorkspaceRoot(workspace: { slug: string; local_path: string }): void {
  assertTrustedReadRootSync(workspace.local_path, {
    workspaceSlug: workspace.slug,
    allowMissing: true,
  });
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
          path: formatZodIssuePath(issue.path),
          message: issue.message,
        })),
      });
    }

    const { repo_url, github_pat, default_permission_mode } = parsed.data;
    const repo = parseCanonicalGitHubRepo(repo_url);

    const slug = toSlug(repo.name);
    const slugCheck = workspaceSlugSchema.safeParse(slug);

    if (!slugCheck.success) {
      throw new ApiError('VALIDATION_ERROR', 'Repository name cannot produce a valid slug', {
        slug,
      });
    }

    const localPath = path.join(config.workspacesDir, slug);

    // Only active rows block a clone; soft-deleted history does not reserve
    // the slug/path. cloneRepository rejects a pre-existing /workspaces/<slug>
    // directory with 409 CONFLICT without overwriting it, and the partial
    // unique indexes + isWorkspaceUniqueConflict handle concurrent same-slug
    // registration races.
    const existing = findWorkspaceBySlugOrPath(slug, localPath);
    if (existing) {
      throw new ApiError('CONFLICT', 'A workspace with this slug or path already exists', {
        slug,
        local_path: localPath,
      });
    }

    let cloned: Awaited<ReturnType<typeof cloneRepository>>;
    try {
      cloned = await cloneRepository({
        repoUrl: repo.repoUrl,
        slug,
        localPath,
        githubPat: github_pat ?? null,
      });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError('UPSTREAM_ERROR', 'The repository could not be cloned', {
        stage: 'clone',
        retryable: true,
      });
    }

    const { defaultBranch, ownership } = cloned;
    const id = randomUUID();

    try {
      insertWorkspace({
        id,
        name: repo.name,
        slug,
        repo_url: repo.repoUrl,
        default_branch: defaultBranch,
        local_path: localPath,
        github_pat_encrypted: github_pat ? encryptSecret(github_pat) : null,
        default_permission_mode: default_permission_mode ?? 'workspace_jail',
        has_plan_md: detectPlanMd(localPath, slug),
      });
    } catch (error) {
      const cleanup = cleanupOwnedClone(ownership);
      const preserved = cleanup === 'not_owned' || cleanup === 'failed';

      if (isWorkspaceUniqueConflict(error)) {
        if (preserved) {
          throw new ApiError(
            'CONFLICT',
            'The workspace could not be registered. The existing folder was left in place because its owner could not be verified.',
            { slug, cleanup: 'preserved', retryable: true },
          );
        }
        throw new ApiError('CONFLICT', 'A workspace with this slug or path already exists', {
          slug,
          local_path: localPath,
        });
      }

      if (preserved) {
        throw new ApiError(
          'INTERNAL_ERROR',
          'The workspace could not be registered. The existing folder was left in place because its owner could not be verified.',
          { stage: 'register', cleanup: 'preserved', retryable: true },
        );
      }

      throw new ApiError(
        'INTERNAL_ERROR',
        cleanup === 'missing'
          ? 'Workspace registration failed. No workspace was created.'
          : 'Workspace registration failed — the cloned checkout was removed',
        {
          stage: 'register',
          cleanup: cleanup === 'missing' ? 'missing' : 'removed',
          retryable: true,
        },
      );
    }

    const created = findWorkspaceById(id);
    if (!created) {
      throw new ApiError('INTERNAL_ERROR', 'The workspace was created but could not be loaded.');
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
          path: formatZodIssuePath(issue.path),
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
      throw new ApiError('INTERNAL_ERROR', 'The workspace was updated but could not be loaded.');
    }

    return c.json(toWorkspaceDto(updated));
  });

  workspaces.delete('/:id', async (c) => {
    const id = c.req.param('id');
    const existing = findWorkspaceById(id);

    if (!existing) {
      throw new ApiError('NOT_FOUND', 'Workspace not found');
    }

    const purge = c.req.query('purge_files') === 'true';
    const filesPurged = purge ? purgeWorkspaceFiles(existing.local_path, existing.slug) : false;

    softDeleteWorkspace(id);
    // F7: every session in this workspace loses its attachments too.
    await removeWorkspaceAttachments(id);

    return c.json({ deleted: true as const, id, files_purged: filesPurged });
  });

  /* ── Review & ship (docs/API.md §3.3) ─────────────────────────────────────── */

  workspaces.get('/:id/diff', async (c) => {
    const id = c.req.param('id');
    const existing = findWorkspaceById(id);

    if (!existing) {
      throw new ApiError('NOT_FOUND', 'Workspace not found');
    }

    assertReadableWorkspaceRoot(existing);

    if (!workspaceCheckoutExists(existing.local_path)) {
      throw new ApiError('NOT_FOUND', 'The workspace folder is missing on the server.');
    }

    return c.json(await getDiff(id, existing.local_path));
  });

  workspaces.post('/:id/revert', heavyOperationRateLimit, async (c) => {
    const id = c.req.param('id');
    const existing = findWorkspaceById(id);

    if (!existing) {
      throw new ApiError('NOT_FOUND', 'Workspace not found');
    }

    assertReadableWorkspaceRoot(existing);

    if (!workspaceCheckoutExists(existing.local_path)) {
      throw new ApiError('NOT_FOUND', 'The workspace folder is missing on the server.');
    }

    const raw = await c.req.json().catch(() => null);
    const parsed = workspaceRevertSchema.safeParse(raw);

    if (!parsed.success) {
      throw new ApiError('VALIDATION_ERROR', 'Invalid revert payload', {
        issues: parsed.error.issues.map((issue) => ({
          path: formatZodIssuePath(issue.path),
          message: issue.message,
        })),
      });
    }

    return c.json(
      await revertWorkspaceChanges({
        workspaceId: id,
        root: existing.local_path,
        workspaceSlug: existing.slug,
        snapshotId: parsed.data.snapshot_id,
        ...(parsed.data.paths ? { paths: parsed.data.paths } : {}),
      }),
    );
  });

  workspaces.post('/:id/pr', heavyOperationRateLimit, async (c) => {
    const id = c.req.param('id');
    const existing = findWorkspaceById(id);

    if (!existing) {
      throw new ApiError('NOT_FOUND', 'Workspace not found');
    }

    const raw = await c.req.json().catch(() => null);
    const parsed = pullRequestCreateSchema.safeParse(raw);

    if (!parsed.success) {
      throw new ApiError('VALIDATION_ERROR', 'Invalid pull request payload', {
        issues: parsed.error.issues.map((issue) => ({
          path: formatZodIssuePath(issue.path),
          message: issue.message,
        })),
      });
    }

    // A missing PAT is an actionable refusal, not a server fault.
    if (!existing.github_pat_encrypted) {
      throw new ApiError(
        'SANDBOX_VIOLATION',
        'This workspace has no GitHub access token. Add one before shipping.',
        { workspace_id: id },
      );
    }

    const body = parsed.data;

    if (body.session_id && !findSessionById(body.session_id)) {
      throw new ApiError('NOT_FOUND', 'Session not found', { field: 'session_id' });
    }

    const shipped = await shipPullRequest({
      workspaceId: id,
      root: existing.local_path,
      repoUrl: existing.repo_url,
      githubPat: decryptSecret(existing.github_pat_encrypted),
      snapshotId: body.snapshot_id,
      branchName: body.branch_name,
      commitMessage: body.commit_message,
      prTitle: body.pr_title,
      prBody: body.pr_body ?? 'Automated PR shipped via Mothership Code.',
      // A2: PRs always target the workspace's default branch, never the checkout.
      baseBranch: existing.default_branch,
      // D5: recorded with the pull request for audit.
      sessionId: body.session_id ?? null,
    });

    // D5: the service writes the record (at push time, so a failed PR call is
    // recoverable) and returns its id. A reconciled PR already existed, so 200.
    return c.json(
      {
        id: shipped.record_id,
        workspace_id: id,
        branch_name: shipped.branch_name,
        commit_sha: shipped.commit_sha,
        pr_number: shipped.pr_number,
        pr_url: shipped.pr_url,
        status: 'open' as const,
        reconciled: shipped.reconciled,
        created_at: new Date().toISOString(),
      },
      shipped.reconciled ? 200 : 201,
    );
  });

  workspaces.get('/:id/prs', (c) => {
    const id = c.req.param('id');
    const existing = findWorkspaceById(id);

    if (!existing) {
      throw new ApiError('NOT_FOUND', 'Workspace not found');
    }

    const parsed = listQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      throw new ApiError('VALIDATION_ERROR', 'Invalid list query');
    }

    const canonical = parseCanonicalGitHubRepo(existing.repo_url);
    const { limit, offset } = parsed.data;
    const rows = listPullRequests(id, limit, offset);
    const total = countPullRequests(id);

    return c.json({
      data: rows.map((row) => {
        const validated =
          row.pr_number !== null && row.pr_url !== null
            ? validateGitHubPullRequestUrl(row.pr_url, canonical, row.pr_number)
            : null;
        return {
          id: row.id,
          workspace_id: row.workspace_id,
          pr_number: validated?.number ?? null,
          title: row.title,
          // A-R5: never return an unvalidated upstream PR URL to the client.
          pr_url: validated?.url ?? null,
          status: row.status,
          created_at: row.created_at,
        };
      }),
      pagination: { total, limit, offset, has_more: offset + rows.length < total },
    });
  });

  workspaces.get('/:id/files', async (c) => {
    const id = c.req.param('id');
    const existing = findWorkspaceById(id);

    if (!existing) {
      throw new ApiError('NOT_FOUND', 'Workspace not found');
    }

    assertReadableWorkspaceRoot(existing);

    if (!workspaceCheckoutExists(existing.local_path)) {
      throw new ApiError('NOT_FOUND', 'The workspace folder is missing on the server.');
    }

    const requestedPath = c.req.query('path');
    const maxDepthRaw = c.req.query('max_depth');
    const maxDepth = maxDepthRaw ? Number.parseInt(maxDepthRaw, 10) : undefined;

    return c.json(
      await listWorkspaceFiles(id, existing.local_path, {
        ...(requestedPath ? { path: requestedPath } : {}),
        ...(maxDepth !== undefined && Number.isFinite(maxDepth) ? { maxDepth } : {}),
        workspaceSlug: existing.slug,
      }),
    );
  });

  workspaces.get('/:id/file', async (c) => {
    const id = c.req.param('id');
    const existing = findWorkspaceById(id);

    if (!existing) {
      throw new ApiError('NOT_FOUND', 'Workspace not found');
    }

    assertReadableWorkspaceRoot(existing);

    if (!workspaceCheckoutExists(existing.local_path)) {
      throw new ApiError('NOT_FOUND', 'The workspace folder is missing on the server.');
    }

    const requestedPath = c.req.query('path');
    if (!requestedPath || requestedPath.trim().length === 0) {
      throw new ApiError('VALIDATION_ERROR', 'path query parameter is required');
    }

    return c.json(await readWorkspaceFile(id, existing.local_path, requestedPath, existing.slug));
  });

  workspaces.get('/:id/plan', (c) => {
    const id = c.req.param('id');
    const existing = findWorkspaceById(id);

    if (!existing) {
      throw new ApiError('NOT_FOUND', 'Workspace not found');
    }

    assertReadableWorkspaceRoot(existing);

    return c.json(readPlan(existing.local_path, existing.slug));
  });

  return workspaces;
}
