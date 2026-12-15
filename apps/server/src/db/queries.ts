import type {
  PermissionMode,
  ProviderDto,
  SessionDto,
  SessionMode,
  WorkspaceDto,
} from '@mothership/shared';
import { getDb } from './client.js';

/**
 * All SQL lives here and every statement is a parameterised prepared statement
 * (docs/DATABASE.md §6.3). User input is never concatenated into SQL.
 */

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

/* ── Row shapes ─────────────────────────────────────────────────────────────── */

export interface ProviderRow {
  id: string;
  name: string;
  slug: string;
  base_url: string;
  api_key_encrypted: string | null;
  default_model: string;
  is_default: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface WorkspaceRow {
  id: string;
  name: string;
  slug: string;
  repo_url: string;
  default_branch: string;
  local_path: string;
  github_pat_encrypted: string | null;
  default_permission_mode: PermissionMode;
  has_plan_md: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface SessionRow {
  id: string;
  workspace_id: string;
  provider_id: string | null;
  title: string;
  model_id: string;
  mode: SessionMode;
  reasoning_effort: string;
  permission_mode: PermissionMode;
  total_tokens: number;
  total_cost_usd: number;
  last_activity_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

/* ── Mappers (secrets collapse to booleans) ─────────────────────────────────── */

export function toProviderDto(row: ProviderRow): ProviderDto {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    base_url: row.base_url,
    has_api_key: row.api_key_encrypted !== null,
    default_model: row.default_model,
    is_default: row.is_default === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function toWorkspaceDto(row: WorkspaceRow): WorkspaceDto {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    repo_url: row.repo_url,
    default_branch: row.default_branch,
    local_path: row.local_path,
    has_github_pat: row.github_pat_encrypted !== null,
    default_permission_mode: row.default_permission_mode,
    has_plan_md: row.has_plan_md === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function toSessionDto(row: SessionRow): SessionDto {
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    provider_id: row.provider_id,
    title: row.title,
    model_id: row.model_id,
    mode: row.mode,
    reasoning_effort: row.reasoning_effort,
    permission_mode: row.permission_mode,
    total_tokens: row.total_tokens,
    total_cost_usd: row.total_cost_usd,
    last_activity_at: row.last_activity_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/* ── Providers ──────────────────────────────────────────────────────────────── */

export function listProviders(): ProviderRow[] {
  return getDb()
    .prepare<[], ProviderRow>(
      `SELECT * FROM providers WHERE deleted_at IS NULL ORDER BY is_default DESC, name ASC`,
    )
    .all();
}

export function countProviders(): number {
  return (
    getDb()
      .prepare<[], { total: number }>(
        `SELECT COUNT(*) AS total FROM providers WHERE deleted_at IS NULL`,
      )
      .get()?.total ?? 0
  );
}

export function findProviderById(id: string): ProviderRow | undefined {
  return getDb()
    .prepare<[string], ProviderRow>(`SELECT * FROM providers WHERE id = ? AND deleted_at IS NULL`)
    .get(id);
}

export function findDefaultProvider(): ProviderRow | undefined {
  return getDb()
    .prepare<[], ProviderRow>(
      `SELECT * FROM providers WHERE is_default = 1 AND deleted_at IS NULL LIMIT 1`,
    )
    .get();
}

export function findProviderBySlug(slug: string): ProviderRow | undefined {
  return getDb()
    .prepare<[string], ProviderRow>(`SELECT * FROM providers WHERE slug = ? AND deleted_at IS NULL`)
    .get(slug);
}

export interface InsertProviderInput {
  id: string;
  name: string;
  slug: string;
  base_url: string;
  api_key_encrypted: string | null;
  default_model: string;
  is_default: boolean;
}

export function insertProvider(input: InsertProviderInput): void {
  getDb()
    .prepare(
      `INSERT INTO providers
         (id, name, slug, base_url, api_key_encrypted, default_model, is_default, created_at, updated_at)
       VALUES
         (@id, @name, @slug, @base_url, @api_key_encrypted, @default_model, @is_default, ${NOW}, ${NOW})`,
    )
    .run({ ...input, is_default: input.is_default ? 1 : 0 });
}

export interface UpdateProviderInput {
  id: string;
  name?: string;
  base_url?: string;
  api_key_encrypted?: string | null;
  default_model?: string;
  is_default?: boolean;
}

export function updateProvider(input: UpdateProviderInput): void {
  const db = getDb();

  const run = db.transaction(() => {
    if (input.is_default === true) {
      // docs/DATABASE.md §5: exactly one active default, switched atomically.
      db.prepare(
        `UPDATE providers SET is_default = 0, updated_at = ${NOW}
         WHERE is_default = 1 AND id <> ? AND deleted_at IS NULL`,
      ).run(input.id);
    }

    const sets: string[] = [];
    const params: Record<string, unknown> = { id: input.id };

    if (input.name !== undefined) {
      sets.push('name = @name');
      params.name = input.name;
    }
    if (input.base_url !== undefined) {
      sets.push('base_url = @base_url');
      params.base_url = input.base_url;
    }
    if (input.api_key_encrypted !== undefined) {
      sets.push('api_key_encrypted = @api_key_encrypted');
      params.api_key_encrypted = input.api_key_encrypted;
    }
    if (input.default_model !== undefined) {
      sets.push('default_model = @default_model');
      params.default_model = input.default_model;
    }
    if (input.is_default !== undefined) {
      sets.push('is_default = @is_default');
      params.is_default = input.is_default ? 1 : 0;
    }

    if (sets.length === 0) return;

    db.prepare(
      `UPDATE providers SET ${sets.join(', ')}, updated_at = ${NOW} WHERE id = @id AND deleted_at IS NULL`,
    ).run(params);
  });

  run();
}

export function softDeleteProvider(id: string): boolean {
  const db = getDb();

  const run = db.transaction(() => {
    const result = db
      .prepare(
        `UPDATE providers SET deleted_at = ${NOW}, updated_at = ${NOW}, is_default = 0
         WHERE id = ? AND deleted_at IS NULL`,
      )
      .run(id);

    if (result.changes === 0) return false;

    // Historical runs keep their provider_id (ON DELETE SET NULL only applies to
    // physical deletes); active sessions must stop referencing the provider.
    db.prepare(
      `UPDATE sessions SET provider_id = NULL, updated_at = ${NOW}
       WHERE provider_id = ? AND deleted_at IS NULL`,
    ).run(id);

    return true;
  });

  return run();
}

/* ── Workspaces ─────────────────────────────────────────────────────────────── */

export interface WorkspaceListOptions {
  q?: string;
  limit: number;
  offset: number;
}

export function listWorkspaces(options: WorkspaceListOptions): WorkspaceRow[] {
  const like = options.q ? `%${options.q.toLowerCase()}%` : null;

  return getDb()
    .prepare<[string | null, string | null, string | null, number, number], WorkspaceRow>(
      `SELECT * FROM workspaces
       WHERE deleted_at IS NULL
         AND (? IS NULL OR lower(name) LIKE ? OR lower(repo_url) LIKE ?)
       ORDER BY updated_at DESC
       LIMIT ? OFFSET ?`,
    )
    .all(like, like, like, options.limit, options.offset);
}

export function countWorkspaces(q?: string): number {
  const like = q ? `%${q.toLowerCase()}%` : null;
  return (
    getDb()
      .prepare<[string | null, string | null, string | null], { total: number }>(
        `SELECT COUNT(*) AS total FROM workspaces
         WHERE deleted_at IS NULL AND (? IS NULL OR lower(name) LIKE ? OR lower(repo_url) LIKE ?)`,
      )
      .get(like, like, like)?.total ?? 0
  );
}

export function findWorkspaceById(id: string): WorkspaceRow | undefined {
  return getDb()
    .prepare<[string], WorkspaceRow>(`SELECT * FROM workspaces WHERE id = ? AND deleted_at IS NULL`)
    .get(id);
}

/** Includes soft-deleted rows: slugs and paths stay reserved forever. */
export function findWorkspaceBySlugOrPath(slug: string, localPath: string): WorkspaceRow | undefined {
  return getDb()
    .prepare<[string, string], WorkspaceRow>(
      `SELECT * FROM workspaces WHERE slug = ? OR local_path = ? LIMIT 1`,
    )
    .get(slug, localPath);
}

export interface InsertWorkspaceInput {
  id: string;
  name: string;
  slug: string;
  repo_url: string;
  default_branch: string;
  local_path: string;
  github_pat_encrypted: string | null;
  default_permission_mode: PermissionMode;
  has_plan_md: boolean;
}

export function insertWorkspace(input: InsertWorkspaceInput): void {
  getDb()
    .prepare(
      `INSERT INTO workspaces
         (id, name, slug, repo_url, default_branch, local_path, github_pat_encrypted,
          default_permission_mode, has_plan_md, created_at, updated_at)
       VALUES
         (@id, @name, @slug, @repo_url, @default_branch, @local_path, @github_pat_encrypted,
          @default_permission_mode, @has_plan_md, ${NOW}, ${NOW})`,
    )
    .run({ ...input, has_plan_md: input.has_plan_md ? 1 : 0 });
}

export function updateWorkspacePat(id: string, githubPatEncrypted: string | null): boolean {
  const result = getDb()
    .prepare(
      `UPDATE workspaces SET github_pat_encrypted = ?, updated_at = ${NOW}
       WHERE id = ? AND deleted_at IS NULL`,
    )
    .run(githubPatEncrypted, id);

  return result.changes > 0;
}

export function updateWorkspacePermissionMode(id: string, mode: PermissionMode): boolean {
  const result = getDb()
    .prepare(
      `UPDATE workspaces SET default_permission_mode = ?, updated_at = ${NOW}
       WHERE id = ? AND deleted_at IS NULL`,
    )
    .run(mode, id);

  return result.changes > 0;
}

export function updateWorkspacePlanFlag(id: string, hasPlan: boolean): void {
  getDb()
    .prepare(`UPDATE workspaces SET has_plan_md = ?, updated_at = ${NOW} WHERE id = ?`)
    .run(hasPlan ? 1 : 0, id);
}

/** Soft-delete a workspace and its active sessions in one transaction. */
export function softDeleteWorkspace(id: string): boolean {
  const db = getDb();

  const run = db.transaction(() => {
    const result = db
      .prepare(
        `UPDATE workspaces SET deleted_at = ${NOW}, updated_at = ${NOW}
         WHERE id = ? AND deleted_at IS NULL`,
      )
      .run(id);

    if (result.changes === 0) return false;

    db.prepare(
      `UPDATE sessions SET deleted_at = ${NOW}, updated_at = ${NOW}
       WHERE workspace_id = ? AND deleted_at IS NULL`,
    ).run(id);

    return true;
  });

  return run();
}

/* ── Sessions ───────────────────────────────────────────────────────────────── */

export interface SessionListOptions {
  workspace_id?: string;
  q?: string;
  limit: number;
  offset: number;
}

export function listSessions(options: SessionListOptions): SessionRow[] {
  const like = options.q ? `%${options.q.toLowerCase()}%` : null;
  const workspaceId = options.workspace_id ?? null;

  return getDb()
    .prepare<
      [string | null, string | null, string | null, string | null, number, number],
      SessionRow
    >(
      `SELECT * FROM sessions
       WHERE deleted_at IS NULL
         AND (? IS NULL OR workspace_id = ?)
         AND (? IS NULL OR lower(title) LIKE ?)
       ORDER BY last_activity_at DESC
       LIMIT ? OFFSET ?`,
    )
    .all(
      workspaceId,
      workspaceId,
      like,
      like,
      options.limit,
      options.offset,
    );
}

export function countSessions(workspaceId?: string, q?: string): number {
  const like = q ? `%${q.toLowerCase()}%` : null;
  const workspace = workspaceId ?? null;

  return (
    getDb()
      .prepare<
        [string | null, string | null, string | null, string | null],
        { total: number }
      >(
        `SELECT COUNT(*) AS total FROM sessions
         WHERE deleted_at IS NULL
           AND (? IS NULL OR workspace_id = ?)
           AND (? IS NULL OR lower(title) LIKE ?)`,
      )
      .get(workspace, workspace, like, like)?.total ?? 0
  );
}

export function findSessionById(id: string): SessionRow | undefined {
  return getDb()
    .prepare<[string], SessionRow>(`SELECT * FROM sessions WHERE id = ? AND deleted_at IS NULL`)
    .get(id);
}

export interface InsertSessionInput {
  id: string;
  workspace_id: string;
  provider_id: string | null;
  title: string;
  model_id: string;
  mode: SessionMode;
  reasoning_effort: string;
  permission_mode: PermissionMode;
}

export function insertSession(input: InsertSessionInput): void {
  getDb()
    .prepare(
      `INSERT INTO sessions
         (id, workspace_id, provider_id, title, model_id, mode, reasoning_effort,
          permission_mode, created_at, updated_at, last_activity_at)
       VALUES
         (@id, @workspace_id, @provider_id, @title, @model_id, @mode, @reasoning_effort,
          @permission_mode, ${NOW}, ${NOW}, ${NOW})`,
    )
    .run(input);
}

export interface UpdateSessionInput {
  id: string;
  title?: string;
  provider_id?: string | null;
  model_id?: string;
  mode?: SessionMode;
  reasoning_effort?: string;
  permission_mode?: PermissionMode;
}

export function updateSession(input: UpdateSessionInput): boolean {
  const sets: string[] = [];
  const params: Record<string, unknown> = { id: input.id };

  const assign = (column: string, value: unknown): void => {
    if (value === undefined) return;
    sets.push(`${column} = @${column}`);
    params[column] = value;
  };

  assign('title', input.title);
  assign('provider_id', input.provider_id);
  assign('model_id', input.model_id);
  assign('mode', input.mode);
  assign('reasoning_effort', input.reasoning_effort);
  assign('permission_mode', input.permission_mode);

  if (sets.length === 0) return false;

  const result = getDb()
    .prepare(
      `UPDATE sessions SET ${sets.join(', ')}, updated_at = ${NOW}
       WHERE id = @id AND deleted_at IS NULL`,
    )
    .run(params);

  return result.changes > 0;
}

export function touchSession(id: string): void {
  getDb()
    .prepare(`UPDATE sessions SET last_activity_at = ${NOW}, updated_at = ${NOW} WHERE id = ?`)
    .run(id);
}

export function softDeleteSession(id: string): boolean {
  const result = getDb()
    .prepare(
      `UPDATE sessions SET deleted_at = ${NOW}, updated_at = ${NOW}
       WHERE id = ? AND deleted_at IS NULL`,
    )
    .run(id);

  return result.changes > 0;
}
