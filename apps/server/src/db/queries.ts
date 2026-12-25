import { costReport, MODEL_PRICING_DEFERRED } from '@mothership/shared';
import type {
  CostStatus,
  PermissionMode,
  ProviderDto,
  SessionDto,
  SessionKind,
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
  workspace_id: string | null;
  kind: SessionKind;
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
    kind: row.kind,
    provider_id: row.provider_id,
    title: row.title,
    model_id: row.model_id,
    mode: row.mode,
    reasoning_effort: row.reasoning_effort,
    permission_mode: row.permission_mode,
    total_tokens: row.total_tokens,
    // D6: `total_cost_usd` is NOT NULL DEFAULT 0.0, so the stored value is a
    // deferred placeholder until a price table exists. Reporting it as `$0.00`
    // would claim a cost the server cannot support, so it stays unavailable.
    total_cost_usd: costReport({
      storedCostUsd: row.total_cost_usd,
      pricingAvailable: !MODEL_PRICING_DEFERRED,
    }).cost_usd,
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

/** Active-row lookup only; soft-deleted history does not reserve a slug/path. */
export function findWorkspaceBySlugOrPath(
  slug: string,
  localPath: string,
): WorkspaceRow | undefined {
  return getDb()
    .prepare<[string, string], WorkspaceRow>(
      `SELECT * FROM workspaces WHERE (slug = ? OR local_path = ?) AND deleted_at IS NULL LIMIT 1`,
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
    .prepare(
      `UPDATE workspaces SET has_plan_md = ?, updated_at = ${NOW} WHERE id = ? AND deleted_at IS NULL`,
    )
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
  kind?: SessionKind;
  q?: string;
  limit: number;
  offset: number;
}

export function listSessions(options: SessionListOptions): SessionRow[] {
  const like = options.q ? `%${options.q.toLowerCase()}%` : null;
  const workspaceId = options.workspace_id ?? null;
  const kind = options.kind ?? null;

  return getDb()
    .prepare<
      [
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        number,
        number,
      ],
      SessionRow
    >(
      `SELECT * FROM sessions
       WHERE deleted_at IS NULL
         AND (? IS NULL OR workspace_id = ?)
         AND (? IS NULL OR kind = ?)
         AND (? IS NULL OR lower(title) LIKE ?)
       ORDER BY last_activity_at DESC
       LIMIT ? OFFSET ?`,
    )
    .all(workspaceId, workspaceId, kind, kind, like, like, options.limit, options.offset);
}

export function countSessions(workspaceId?: string, q?: string, kind?: SessionKind): number {
  const like = q ? `%${q.toLowerCase()}%` : null;
  const workspace = workspaceId ?? null;
  const sessionKind = kind ?? null;

  return (
    getDb()
      .prepare<
        [string | null, string | null, string | null, string | null, string | null, string | null],
        { total: number }
      >(
        `SELECT COUNT(*) AS total FROM sessions
         WHERE deleted_at IS NULL
           AND (? IS NULL OR workspace_id = ?)
           AND (? IS NULL OR kind = ?)
           AND (? IS NULL OR lower(title) LIKE ?)`,
      )
      .get(workspace, workspace, sessionKind, sessionKind, like, like)?.total ?? 0
  );
}

export function findSessionById(id: string): SessionRow | undefined {
  return getDb()
    .prepare<[string], SessionRow>(`SELECT * FROM sessions WHERE id = ? AND deleted_at IS NULL`)
    .get(id);
}

export interface InsertSessionInput {
  id: string;
  workspace_id: string | null;
  kind: SessionKind;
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
         (id, workspace_id, provider_id, title, model_id, kind, mode, reasoning_effort,
          permission_mode, created_at, updated_at, last_activity_at)
       VALUES
         (@id, @workspace_id, @provider_id, @title, @model_id, @kind, @mode, @reasoning_effort,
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

/* ── Provider uniqueness (soft-deleted rows keep their name and slug) ──────── */

export function findProviderByNameIncludingDeleted(name: string): ProviderRow | undefined {
  return getDb()
    .prepare<[string], ProviderRow>(`SELECT * FROM providers WHERE name = ? LIMIT 1`)
    .get(name);
}

export function findProviderBySlugIncludingDeleted(slug: string): ProviderRow | undefined {
  return getDb()
    .prepare<[string], ProviderRow>(`SELECT * FROM providers WHERE slug = ? LIMIT 1`)
    .get(slug);
}

/* ── Messages ──────────────────────────────────────────────────────────────── */

export interface MessageRow {
  id: string;
  session_id: string;
  role: 'system' | 'user' | 'assistant';
  content: string;
  parts_json: string | null;
  created_at: string;
  updated_at: string;
}

export function listMessagesBySession(sessionId: string): MessageRow[] {
  return getDb()
    .prepare<[string], MessageRow>(
      `SELECT * FROM messages WHERE session_id = ? ORDER BY created_at ASC, rowid ASC`,
    )
    .all(sessionId);
}

export interface MessagePage {
  messages: MessageRow[];
  hasMore: boolean;
  nextBefore: string | null;
}

/**
 * Cursor-paginated session message loader. Returns the latest `limit` messages
 * strictly before `before` (when given) in chronological ASC order. Returns
 * `null` when the supplied `before` cursor does not belong to this session.
 */
export function listMessagesBySessionPage(
  sessionId: string,
  options: { limit: number; before?: string },
): MessagePage | null {
  const db = getDb();
  let rows: MessageRow[];

  if (options.before) {
    const cursor = db
      .prepare<[string, string], { created_at: string; rowid: number }>(
        `SELECT created_at, rowid FROM messages WHERE id = ? AND session_id = ?`,
      )
      .get(options.before, sessionId);
    if (!cursor) return null;

    rows = db
      .prepare<[string, string, string, number, number], MessageRow>(
        `SELECT * FROM messages
          WHERE session_id = ?
            AND (created_at < ? OR (created_at = ? AND rowid < ?))
          ORDER BY created_at DESC, rowid DESC
          LIMIT ?`,
      )
      .all(sessionId, cursor.created_at, cursor.created_at, cursor.rowid, options.limit + 1);
  } else {
    rows = db
      .prepare<[string, number], MessageRow>(
        `SELECT * FROM messages
          WHERE session_id = ?
          ORDER BY created_at DESC, rowid DESC
          LIMIT ?`,
      )
      .all(sessionId, options.limit + 1);
  }

  const hasMore = rows.length > options.limit;
  const page = (hasMore ? rows.slice(0, options.limit) : rows).reverse();
  const nextBefore = hasMore && page[0] ? page[0].id : null;

  return { messages: page, hasMore, nextBefore };
}

export interface InsertMessageInput {
  id: string;
  session_id: string;
  role: 'system' | 'user' | 'assistant';
  content: string;
  parts_json: string | null;
}

export function insertMessage(input: InsertMessageInput): void {
  getDb()
    .prepare(
      `INSERT INTO messages (id, session_id, role, content, parts_json, created_at, updated_at)
       VALUES (@id, @session_id, @role, @content, @parts_json, ${NOW}, ${NOW})`,
    )
    .run(input);
}

/* ── Runs (telemetry) ──────────────────────────────────────────────────────── */

export type RunStatus = 'running' | 'completed' | 'aborted' | 'failed';

export interface RunRow {
  id: string;
  session_id: string;
  provider_id: string | null;
  model_id: string;
  status: RunStatus;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  context_tokens: number | null;
  context_limit: number | null;
  tokens_per_sec: number;
  cost_usd: number;
  duration_ms: number;
  error_code: string | null;
  created_at: string;
  updated_at: string;
}

export function listRecentRuns(sessionId: string, limit = 20): RunRow[] {
  return getDb()
    .prepare<[string, number], RunRow>(
      `SELECT * FROM runs WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    )
    .all(sessionId, limit);
}

/** A run as the API reports it: the stored cost replaced by an honest status. */
export type RunDto = Omit<RunRow, 'cost_usd'> & {
  cost_usd: number | null;
  cost_status: CostStatus;
};

/**
 * D6: distinguish "no price is known" from "this run genuinely cost nothing".
 *
 * The column is `NOT NULL DEFAULT 0.0`, so the stored value alone cannot tell
 * the two apart. `cost_status` makes the difference explicit instead of letting
 * a deferred calculation surface as a confident `$0.00`.
 */
export function toRunDto(row: RunRow): RunDto {
  const cost = costReport({
    storedCostUsd: row.cost_usd,
    pricingAvailable: !MODEL_PRICING_DEFERRED,
  });

  return { ...row, cost_usd: cost.cost_usd, cost_status: cost.cost_status };
}

/** Session-wide cache reads, independent of the recent-run page (docs/API.md §3.4). */
export function sumCacheReadTokens(sessionId: string): number {
  return (
    getDb()
      .prepare<[string], { total: number }>(
        `SELECT COALESCE(SUM(cache_read_tokens), 0) AS total FROM runs WHERE session_id = ?`,
      )
      .get(sessionId)?.total ?? 0
  );
}

export interface InsertRunInput {
  id: string;
  session_id: string;
  provider_id: string | null;
  model_id: string;
  context_limit: number | null;
}

export function insertRun(input: InsertRunInput): void {
  getDb()
    .prepare(
      `INSERT INTO runs (id, session_id, provider_id, model_id, status, context_limit, created_at, updated_at)
       VALUES (@id, @session_id, @provider_id, @model_id, 'running', @context_limit, ${NOW}, ${NOW})`,
    )
    .run(input);
}

export interface CompleteRunInput {
  id: string;
  status: RunStatus;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  context_tokens: number | null;
  tokens_per_sec: number;
  cost_usd: number;
  duration_ms: number;
  error_code: string | null;
}

export function completeRun(input: CompleteRunInput): void {
  getDb()
    .prepare(
      `UPDATE runs SET
         status = @status,
         input_tokens = @input_tokens,
         output_tokens = @output_tokens,
         cache_read_tokens = @cache_read_tokens,
         context_tokens = @context_tokens,
         tokens_per_sec = @tokens_per_sec,
         cost_usd = @cost_usd,
         duration_ms = @duration_ms,
         error_code = @error_code,
         updated_at = ${NOW}
       WHERE id = @id`,
    )
    .run(input);
}

/** Roll a finished run into the session totals shown in the sidebar and drawer. */
export function addSessionUsage(sessionId: string, tokens: number, costUsd: number): void {
  getDb()
    .prepare(
      `UPDATE sessions SET
         total_tokens = total_tokens + @tokens,
         total_cost_usd = total_cost_usd + @cost,
         last_activity_at = ${NOW},
         updated_at = ${NOW}
       WHERE id = @id`,
    )
    .run({ id: sessionId, tokens: Math.max(0, Math.round(tokens)), cost: Math.max(0, costUsd) });
}

/* ── Tool call audit log ───────────────────────────────────────────────────── */

export type ToolCallStatus = 'running' | 'success' | 'error' | 'blocked';

export interface ToolCallRow {
  id: string;
  run_id: string;
  tool_name: string;
  args_json: string;
  status: ToolCallStatus;
  exit_code: number | null;
  output_preview: string | null;
  duration_ms: number;
  created_at: string;
  updated_at: string;
}

export interface InsertToolCallInput {
  id: string;
  run_id: string;
  tool_name: string;
  args_json: string;
}

export function insertToolCall(input: InsertToolCallInput): void {
  getDb()
    .prepare(
      `INSERT INTO tool_calls (id, run_id, tool_name, args_json, status, created_at, updated_at)
       VALUES (@id, @run_id, @tool_name, @args_json, 'running', ${NOW}, ${NOW})`,
    )
    .run(input);
}

export interface CompleteToolCallInput {
  id: string;
  status: ToolCallStatus;
  exit_code: number | null;
  output_preview: string | null;
  duration_ms: number;
}

export function completeToolCall(input: CompleteToolCallInput): void {
  getDb()
    .prepare(
      `UPDATE tool_calls SET
         status = @status,
         exit_code = @exit_code,
         output_preview = @output_preview,
         duration_ms = @duration_ms,
         updated_at = ${NOW}
       WHERE id = @id`,
    )
    .run(input);
}

export function listToolCallsByRun(runId: string): ToolCallRow[] {
  return getDb()
    .prepare<[string], ToolCallRow>(
      `SELECT * FROM tool_calls WHERE run_id = ? ORDER BY created_at ASC, rowid ASC`,
    )
    .all(runId);
}

export function listToolCallsBySession(sessionId: string): ToolCallRow[] {
  return getDb()
    .prepare<[string], ToolCallRow>(
      `SELECT tc.* FROM tool_calls tc
       JOIN runs r ON r.id = tc.run_id
       WHERE r.session_id = ?
       ORDER BY tc.created_at ASC, tc.rowid ASC`,
    )
    .all(sessionId);
}

/** Clear the active default so exactly one provider can hold the flag. */
export function clearDefaultProviders(exceptId?: string): void {
  getDb()
    .prepare(
      `UPDATE providers SET is_default = 0, updated_at = ${NOW}
       WHERE is_default = 1 AND deleted_at IS NULL AND (@except IS NULL OR id <> @except)`,
    )
    .run({ except: exceptId ?? null });
}

/**
 * A single-process server cannot have a live `running` run at boot, so any such
 * row was interrupted by a crash or restart. Close them out instead of leaving
 * telemetry permanently stuck in the running state.
 */
export function failInterruptedRuns(): number {
  const db = getDb();

  const sweep = db.transaction(() => {
    const runs = db
      .prepare(
        `UPDATE runs SET status = 'failed', error_code = 'INTERRUPTED', updated_at = ${NOW}
         WHERE status = 'running'`,
      )
      .run();

    // A5: a tool call cannot outlive its run, so any row still `running` here was
    // orphaned by the same crash.
    db.prepare(
      `UPDATE tool_calls SET status = 'error', updated_at = ${NOW}
       WHERE status = 'running'`,
    ).run();

    return runs.changes;
  });

  return sweep();
}

/* ── Pull requests ─────────────────────────────────────────────────────────── */

export interface PullRequestRow {
  id: string;
  workspace_id: string;
  session_id: string | null;
  branch_name: string;
  commit_sha: string;
  /** D5: the reviewed snapshot bound to this commit; NULL on legacy rows. */
  snapshot_id: string | null;
  pr_number: number | null;
  pr_url: string | null;
  title: string;
  status: 'open' | 'merged' | 'closed';
  created_at: string;
  updated_at: string;
}

export interface InsertPullRequestInput {
  id: string;
  workspace_id: string;
  session_id: string | null;
  branch_name: string;
  commit_sha: string;
  snapshot_id: string | null;
  pr_number: number | null;
  pr_url: string | null;
  title: string;
}

export function insertPullRequest(input: InsertPullRequestInput): void {
  getDb()
    .prepare(
      `INSERT INTO pull_requests
         (id, workspace_id, session_id, branch_name, commit_sha, snapshot_id, pr_number, pr_url, title, status, created_at, updated_at)
       VALUES
         (@id, @workspace_id, @session_id, @branch_name, @commit_sha, @snapshot_id, @pr_number, @pr_url, @title, 'open', ${NOW}, ${NOW})`,
    )
    .run(input);
}

/**
 * D5: the pending record for a pushed branch whose pull request has not been
 * created yet. `pr_number` is NULL until GitHub returns one, which is what makes
 * this recovery state possible without a schema change.
 */
export function findPendingPullRequest(
  workspaceId: string,
  branchName: string,
): PullRequestRow | null {
  const row = getDb()
    .prepare(
      `SELECT * FROM pull_requests
        WHERE workspace_id = ? AND branch_name = ? AND pr_number IS NULL
        ORDER BY created_at DESC LIMIT 1`,
    )
    .get(workspaceId, branchName) as PullRequestRow | undefined;

  return row ?? null;
}

/** Attach the GitHub pull request to a record created at push time. */
/**
 * D5-R26: the record for a reviewed snapshot, pending or finalized. Used by the
 * durable recovery path after a restart, where the in-process state is gone.
 */
export function findPullRequestBySnapshot(
  workspaceId: string,
  branchName: string,
  snapshotId: string,
): PullRequestRow | null {
  const row = getDb()
    .prepare(
      `SELECT * FROM pull_requests
        WHERE workspace_id = ? AND branch_name = ? AND snapshot_id = ?
        ORDER BY created_at DESC LIMIT 1`,
    )
    .get(workspaceId, branchName, snapshotId) as PullRequestRow | undefined;

  return row ?? null;
}

/**
 * D5-R24: the record for a specific shipment, pending or already finalized.
 *
 * A retry after the PR was recorded (for example when only the checkout failed)
 * must find this row instead of inserting a second one.
 */
export function findPullRequestForCommit(
  workspaceId: string,
  branchName: string,
  commitSha: string,
  snapshotId: string | null,
): PullRequestRow | null {
  const row = getDb()
    .prepare(
      `SELECT * FROM pull_requests
        WHERE workspace_id = ? AND branch_name = ? AND commit_sha = ? AND snapshot_id IS ?
        ORDER BY created_at DESC LIMIT 1`,
    )
    .get(workspaceId, branchName, commitSha, snapshotId) as PullRequestRow | undefined;

  return row ?? null;
}

/**
 * Attach the GitHub pull request to a record created at push time.
 *
 * D5-R20: the update must target the expected *pending* row.
 * - A missing row is a persistence failure.
 * - A row already holding the same PR is an idempotent success (a repeated retry).
 * - A row already holding a different PR is never overwritten.
 * - Zero affected rows means the recording step did not happen.
 */
export function attachPullRequestPr(id: string, prNumber: number, prUrl: string): void {
  const db = getDb();

  const row = db.prepare('SELECT pr_number, pr_url FROM pull_requests WHERE id = ?').get(id) as
    { pr_number: number | null; pr_url: string | null } | undefined;

  if (!row) throw new Error('The pull request record does not exist');

  if (row.pr_number !== null) {
    if (row.pr_number === prNumber && row.pr_url === prUrl) return;
    throw new Error('The pull request record was already finalized');
  }

  const result = db
    .prepare(
      `UPDATE pull_requests SET pr_number = ?, pr_url = ?, updated_at = ${NOW}
        WHERE id = ? AND pr_number IS NULL`,
    )
    .run(prNumber, prUrl, id);

  if (result.changes !== 1) {
    throw new Error('The pull request record could not be updated');
  }
}

/** Newest first, using idx_pull_requests_workspace (docs/API.md §3.3). */
export function listPullRequests(
  workspaceId: string,
  limit: number,
  offset: number,
): PullRequestRow[] {
  return getDb()
    .prepare<[string, number, number], PullRequestRow>(
      `SELECT * FROM pull_requests
       WHERE workspace_id = ?
       ORDER BY created_at DESC, id DESC
       LIMIT ? OFFSET ?`,
    )
    .all(workspaceId, limit, offset);
}

export function countPullRequests(workspaceId: string): number {
  return (
    getDb()
      .prepare<[string], { total: number }>(
        `SELECT COUNT(*) AS total FROM pull_requests WHERE workspace_id = ?`,
      )
      .get(workspaceId)?.total ?? 0
  );
}

/* ── Attachments (F1) ──────────────────────────────────────────────────────── */

export interface AttachmentRow {
  id: string;
  session_id: string;
  workspace_id: string | null;
  original_name: string;
  media_type: string;
  size_bytes: number;
  kind: 'text' | 'image';
  /** Relative `<session_id>/<attachment_id>`; never an absolute path. */
  storage_key: string;
  derived_json: string | null;
  status: 'processing' | 'ready' | 'failed';
  created_at: string;
  updated_at: string;
}

export interface InsertAttachmentInput {
  id: string;
  session_id: string;
  workspace_id: string | null;
  original_name: string;
  media_type: string;
  size_bytes: number;
  kind: 'text' | 'image';
  storage_key: string;
  derived_json: string | null;
  status: 'processing' | 'ready' | 'failed';
}

export function insertAttachment(input: InsertAttachmentInput): void {
  getDb()
    .prepare(
      `INSERT INTO attachments
         (id, session_id, workspace_id, original_name, media_type, size_bytes, kind,
          storage_key, derived_json, status, created_at, updated_at)
       VALUES
         (@id, @session_id, @workspace_id, @original_name, @media_type, @size_bytes, @kind,
          @storage_key, @derived_json, @status, ${NOW}, ${NOW})`,
    )
    .run(input);
}

/**
 * F1: read an attachment only when its session **and** its workspace are both
 * active. A soft-deleted session or workspace makes the row invisible, so a
 * caller can never resolve an attachment through a deleted owner.
 */
export function findAttachmentOwned(id: string): AttachmentRow | null {
  const row = getDb()
    .prepare(
      `SELECT a.* FROM attachments a
         JOIN sessions s ON s.id = a.session_id
         LEFT JOIN workspaces w ON w.id = a.workspace_id
        WHERE a.id = ?
          AND s.deleted_at IS NULL
          AND (
            (s.kind = 'chat' AND s.workspace_id IS NULL AND a.workspace_id IS NULL)
            OR (s.kind = 'code' AND w.id IS NOT NULL AND w.deleted_at IS NULL)
          )
        LIMIT 1`,
    )
    .get(id) as AttachmentRow | undefined;

  return row ?? null;
}

/** F1: the same ownership check, additionally pinned to one session. */
export function findAttachmentInSession(sessionId: string, id: string): AttachmentRow | null {
  const row = getDb()
    .prepare(
      `SELECT a.* FROM attachments a
         JOIN sessions s ON s.id = a.session_id
         LEFT JOIN workspaces w ON w.id = a.workspace_id
        WHERE a.id = ?
          AND a.session_id = ?
          AND s.deleted_at IS NULL
          AND (
            (s.kind = 'chat' AND s.workspace_id IS NULL AND a.workspace_id IS NULL)
            OR (s.kind = 'code' AND w.id IS NOT NULL AND w.deleted_at IS NULL)
          )
        LIMIT 1`,
    )
    .get(id, sessionId) as AttachmentRow | undefined;

  return row ?? null;
}

export function listAttachmentsForSession(sessionId: string): AttachmentRow[] {
  return getDb()
    .prepare(
      `SELECT a.* FROM attachments a
         JOIN sessions s ON s.id = a.session_id
         LEFT JOIN workspaces w ON w.id = a.workspace_id
        WHERE a.session_id = ?
          AND s.deleted_at IS NULL
          AND (
            (s.kind = 'chat' AND s.workspace_id IS NULL AND a.workspace_id IS NULL)
            OR (s.kind = 'code' AND w.id IS NOT NULL AND w.deleted_at IS NULL)
          )
        ORDER BY a.created_at ASC, a.rowid ASC`,
    )
    .all(sessionId) as AttachmentRow[];
}

export interface UpdateAttachmentInput {
  id: string;
  status: 'processing' | 'ready' | 'failed';
  derived_json: string | null;
  media_type: string;
  size_bytes: number;
}

export function updateAttachment(input: UpdateAttachmentInput): void {
  getDb()
    .prepare(
      `UPDATE attachments SET
         status = @status,
         derived_json = @derived_json,
         media_type = @media_type,
         size_bytes = @size_bytes,
         updated_at = ${NOW}
       WHERE id = @id`,
    )
    .run(input);
}

/** F1: bytes currently stored for an active session, for the 100 MB quota. */
export function sumAttachmentBytesForSession(sessionId: string): number {
  return (
    getDb()
      .prepare<[string], { total: number }>(
        `SELECT COALESCE(SUM(a.size_bytes), 0) AS total FROM attachments a
           JOIN sessions s ON s.id = a.session_id
           LEFT JOIN workspaces w ON w.id = a.workspace_id
          WHERE a.session_id = ?
            AND s.deleted_at IS NULL
            AND (
              (s.kind = 'chat' AND s.workspace_id IS NULL AND a.workspace_id IS NULL)
              OR (s.kind = 'code' AND w.id IS NOT NULL AND w.deleted_at IS NULL)
            )`,
      )
      .get(sessionId)?.total ?? 0
  );
}

export function deleteAttachmentRow(id: string): boolean {
  return getDb().prepare('DELETE FROM attachments WHERE id = ?').run(id).changes > 0;
}

/** F1: does this session exist, and is it active in Code or Chat mode? */
export function findActiveSession(
  sessionId: string,
): { id: string; workspace_id: string | null; kind: SessionKind } | null {
  const row = getDb()
    .prepare(
      `SELECT s.id, s.workspace_id, s.kind FROM sessions s
         LEFT JOIN workspaces w ON w.id = s.workspace_id
        WHERE s.id = ?
          AND s.deleted_at IS NULL
          AND (
            (s.kind = 'chat' AND s.workspace_id IS NULL)
            OR (s.kind = 'code' AND w.id IS NOT NULL AND w.deleted_at IS NULL)
          )
        LIMIT 1`,
    )
    .get(sessionId) as { id: string; workspace_id: string | null; kind: SessionKind } | undefined;

  return row ?? null;
}

/* ── Attachment lifecycle (F7) ─────────────────────────────────────────────── */

/** Every session id belonging to a workspace, including soft-deleted ones. */
export function listSessionIdsForWorkspace(workspaceId: string): string[] {
  const rows = getDb()
    .prepare('SELECT id FROM sessions WHERE workspace_id = ?')
    .all(workspaceId) as Array<{ id: string }>;
  return rows.map((row) => row.id);
}

/** Delete every attachment row for one session; returns how many were removed. */
export function deleteAttachmentsForSession(sessionId: string): number {
  return getDb().prepare('DELETE FROM attachments WHERE session_id = ?').run(sessionId).changes;
}

/** Delete every attachment row for a workspace (all of its sessions). */
export function deleteAttachmentsForWorkspace(workspaceId: string): number {
  return getDb().prepare('DELETE FROM attachments WHERE workspace_id = ?').run(workspaceId).changes;
}

/**
 * F7: mark interrupted `processing` rows as failed. With no cutoff this is the
 * boot recovery (nothing can still be processing); with one it is the sweep,
 * which only touches rows older than the processing timeout.
 */
export function failProcessingAttachments(cutoffIso: string | null): AttachmentRow[] {
  const db = getDb();
  const rows = (
    cutoffIso === null
      ? db.prepare("SELECT * FROM attachments WHERE status = 'processing'").all()
      : db
          .prepare("SELECT * FROM attachments WHERE status = 'processing' AND updated_at < ?")
          .all(cutoffIso)
  ) as AttachmentRow[];

  for (const row of rows) {
    db.prepare(
      `UPDATE attachments SET status = 'failed', derived_json = NULL, updated_at = ${NOW}
        WHERE id = ?`,
    ).run(row.id);
  }

  return rows;
}

/** F7: ready rows older than the retention cutoff, for the abandoned sweep. */
export function listReadyAttachmentsBefore(cutoffIso: string): AttachmentRow[] {
  return getDb()
    .prepare("SELECT * FROM attachments WHERE status = 'ready' AND updated_at < ?")
    .all(cutoffIso) as AttachmentRow[];
}

/** F7: every message's parts JSON for a session, to test attachment references. */
export function listMessagePartsForSession(sessionId: string): string[] {
  const rows = getDb()
    .prepare('SELECT parts_json FROM messages WHERE session_id = ? AND parts_json IS NOT NULL')
    .all(sessionId) as Array<{ parts_json: string }>;
  return rows.map((row) => row.parts_json);
}

/** F7: all attachment rows, for the orphan-directory sweep. */
export function listAllAttachments(): Array<{ id: string; session_id: string }> {
  return getDb().prepare('SELECT id, session_id FROM attachments').all() as Array<{
    id: string;
    session_id: string;
  }>;
}

/** F7: every session id and whether it is soft-deleted. */
export function listAllSessionIds(): Array<{ id: string; deleted_at: string | null }> {
  return getDb().prepare('SELECT id, deleted_at FROM sessions').all() as Array<{
    id: string;
    deleted_at: string | null;
  }>;
}
