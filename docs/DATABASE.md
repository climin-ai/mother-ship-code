# DATABASE.md — Mothership Code

* **Product:** Mothership Code (`https://github.com/climin-ai/mother-ship-code`)
* **Database Engine:** SQLite 3 via `better-sqlite3` (embedded in `apps/server`)
* **Database File Path:** `${DATA_DIR}/mothership.db` (default: `/app/data/mothership.db`)
* **Source of Truth:** `PRD.md` & `ARCHITECTURE.md`

---

## 1. SQLite Configuration & Conventions

### Required Startup Pragmas
Executed immediately in `apps/server/src/db/client.ts` whenever the database connection opens:
```sql
PRAGMA journal_mode = WAL;          -- Concurrent reads during streaming writes
PRAGMA busy_timeout = 5000;         -- Wait up to 5s before throwing SQLITE_BUSY
PRAGMA foreign_keys = ON;           -- Strictly enforce FOREIGN KEY constraints
PRAGMA synchronous = NORMAL;        -- Optimal durability/speed balance for WAL mode
```

### Schema Conventions
* **Naming:** Strict `snake_case` for all tables, columns, indexes, and constraints.
* **Primary keys:** Use server-generated `TEXT` UUIDv4 or ULID values for new records. The three built-in provider IDs and optional development fixture IDs in §7 are reserved constants. Treat IDs as opaque strings. Only `workspaces.slug` determines the repository directory.
* **Timestamps:** Every table includes `created_at` and `updated_at` stored as ISO-8601 UTC `TEXT` (`strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`).
* **Soft Deletes:** `deleted_at TEXT DEFAULT NULL` is used on user-managed entities (`providers`, `workspaces`, `sessions`) so accidental deletions can be recovered and audit history (`runs`, `pull_requests`) remains intact.
* **Deletion rules:** In one transaction, mark a workspace and its active sessions deleted together, or mark a provider deleted and clear its active session references. Preserve historical runs, messages, tool calls and PRs. Exclude deleted rows from normal reads and reject runs against deleted resources. Foreign-key actions apply only to physical deletes.
* **Uniqueness after deletion:** Reserve unique provider names/slugs and workspace slugs/paths even after file purge. A duplicate create returns `409 CONFLICT`. Recovery requires restoring the original record and checking its files separately. File purge cannot be undone by restoring the row.
* **Secrets at Rest:** `api_key_encrypted` and `github_pat_encrypted` store AES-256-GCM ciphertexts (`iv:authTag:ciphertext` in hex) encrypted with `MOTHERSHIP_ENCRYPTION_KEY`. Plaintext keys are never written to SQLite.

---

## 2. Table Definitions

### 2.1 `providers`
Stores configured OpenAI-compatible API providers (Fireworks Nexus, Climin AI Gateway, Custom).

The only model field on a provider is `default_model`. Validate this default and session model IDs as trimmed, non-empty strings. Check built-in presets against their static catalog in `packages/shared/src/provider.schema.ts` when applicable. Custom and BYOK endpoints accept any non-empty trimmed model ID. There is no model allowlist table. On session creation or a change of provider, an omitted `model_id` resolves to the selected provider's `default_model` (see `docs/API.md` §3.4).

| Column | Type | Constraints / Default | Description |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | Unique provider ID (e.g., `prov_fireworks`). |
| `name` | `TEXT` | `NOT NULL UNIQUE` | Display name (e.g., `Fireworks Nexus`, `Climin AI Gateway`). |
| `slug` | `TEXT` | `NOT NULL UNIQUE` | URL/preset identifier (built-in `fireworks`, `climin`, `custom` or a unique custom slug). |
| `base_url` | `TEXT` | `NOT NULL` | OpenAI-compatible base URL. |
| `api_key_encrypted` | `TEXT` | `DEFAULT NULL` | AES-256-GCM encrypted API key (nullable for local vLLM). |
| `default_model` | `TEXT` | `NOT NULL` | Default model ID for this provider. |
| `is_default` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1))` | `1` if this is the active default provider. |
| `created_at` | `TEXT` | `NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))` | Creation timestamp (UTC). |
| `updated_at` | `TEXT` | `NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))` | Last update timestamp (UTC). |
| `deleted_at` | `TEXT` | `DEFAULT NULL` | Soft-delete timestamp. |

### 2.2 `workspaces`
Stores GitHub repositories cloned onto the VPS SSD inside `/workspaces/<slug>`.

| Column | Type | Constraints / Default | Description |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | Unique workspace ID. |
| `name` | `TEXT` | `NOT NULL` | Repository display name (e.g., `mother-ship-code`). |
| `slug` | `TEXT` | `NOT NULL` | Single directory segment matching `^[a-z0-9_-]+$` under `/workspaces/<slug>`. Uniqueness applies to **active** rows only through the partial unique index `idx_workspaces_active_slug ... WHERE deleted_at IS NULL`. |
| `repo_url` | `TEXT` | `NOT NULL` | GitHub HTTPS clone URL. |
| `default_branch` | `TEXT` | `NOT NULL DEFAULT 'main'` | Default git branch name. |
| `local_path` | `TEXT` | `NOT NULL` | Canonical path on VPS (e.g., `/workspaces/mother-ship-code`). Uniqueness applies to **active** rows only through the partial unique index `idx_workspaces_active_path ... WHERE deleted_at IS NULL`. |
| `github_pat_encrypted` | `TEXT` | `DEFAULT NULL` | Optional AES-256-GCM encrypted GitHub PAT for private repos/PRs. |
| `default_permission_mode` | `TEXT` | `NOT NULL DEFAULT 'workspace_jail' CHECK (default_permission_mode IN ('workspace_jail', 'read_only', 'extended_path', 'full_ssd'))` | Default VPS SSD permission mode for this workspace. |
| `has_plan_md` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK (has_plan_md IN (0, 1))` | `1` if a root `PLAN.md` with runnable `- [ ] **Title**` / `- [x] **Title**` slices was detected. |
| `created_at` | `TEXT` | `NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))` | Creation timestamp (UTC). |
| `updated_at` | `TEXT` | `NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))` | Last update timestamp (UTC). |
| `deleted_at` | `TEXT` | `DEFAULT NULL` | Soft-delete timestamp. |

Active-row uniqueness for `workspaces.slug` and `workspaces.local_path` is enforced by partial unique indexes (`WHERE deleted_at IS NULL`) rather than inline `UNIQUE` constraints. Historical soft-deleted workspaces keep their rows and linked `pull_requests`, `sessions`, and `runs` intact under the old workspace ID, while the slug and path become available for a fresh workspace ID after the old `/workspaces/<slug>` directory is purged/absent.

### 2.3 `sessions`
Stores Code Mode coding sessions nested under a workspace and repo-free Chat Mode sessions (`workspace_id = NULL`) in the left sidebar.

| Column | Type | Constraints / Default | Description |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | Unique session ID. |
| `workspace_id` | `TEXT` | `REFERENCES workspaces(id) ON DELETE CASCADE` (nullable) | Parent cloned repository workspace for Code Mode; `NULL` for Chat Mode. |
| `kind` | `TEXT` | `NOT NULL DEFAULT 'code' CHECK (kind IN ('code', 'chat'))` | Workspace mode: cloned repo + tools (`code`) or repo-free chat with only `web_fetch` (`chat`). |
| `provider_id` | `TEXT` | `REFERENCES providers(id) ON DELETE SET NULL` | Last selected provider for this session. |
| `title` | `TEXT` | `NOT NULL DEFAULT 'New session'` | Editable session title (e.g., `vps-sandbox-audit`; Chat Mode defaults to `New chat`). |
| `model_id` | `TEXT` | `NOT NULL` | Active model identifier. |
| `mode` | `TEXT` | `NOT NULL DEFAULT 'build' CHECK (mode IN ('build', 'plan', 'next', 'ask', 'chat'))` | Active composer mode (`chat` is reserved for Chat Mode sessions). |
| `reasoning_effort` | `TEXT` | `NOT NULL DEFAULT 'max' CHECK (reasoning_effort IN ('default', 'minimal', 'low', 'medium', 'high', 'max'))` | Selected reasoning effort level. |
| `permission_mode` | `TEXT` | `NOT NULL DEFAULT 'workspace_jail' CHECK (permission_mode IN ('workspace_jail', 'read_only', 'extended_path', 'full_ssd'))` | Active VPS SSD permission mode. |
| `total_tokens` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK (total_tokens >= 0)` | Cumulative tokens used in this session for reporting, separate from the current context window. |
| `total_cost_usd` | `REAL` | `NOT NULL DEFAULT 0.0 CHECK (total_cost_usd >= 0.0)` | Cumulative estimated session cost in USD. Deferred pricing leaves the stored `0.0` meaning "not calculated"; the API reports it as `null` until a price table exists. |
| `last_activity_at` | `TEXT` | `NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))` | Timestamp of most recent message or run. |
| `created_at` | `TEXT` | `NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))` | Creation timestamp (UTC). |
| `updated_at` | `TEXT` | `NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))` | Last update timestamp (UTC). |
| `deleted_at` | `TEXT` | `DEFAULT NULL` | Soft-delete timestamp. |

### 2.4 `messages`
Stores ordered conversation turns (`user`, `assistant`, `system`) for session replay and JSON export.

| Column | Type | Constraints / Default | Description |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | Server-generated UUIDv4 or ULID (§1), independent of the incoming UI message ID. |
| `session_id` | `TEXT` | `NOT NULL REFERENCES sessions(id) ON DELETE CASCADE` | Parent session. |
| `role` | `TEXT` | `NOT NULL CHECK (role IN ('system', 'user', 'assistant'))` | Message author role. |
| `content` | `TEXT` | `NOT NULL` | Text derived from the message's text parts for storage and search. Use an empty string when there are no text parts. |
| `parts_json` | `TEXT` | `DEFAULT NULL` | Serialized `UIMessage.parts` for chat replay, including non-text parts. |
| `created_at` | `TEXT` | `NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))` | Creation timestamp (UTC). |
| `updated_at` | `TEXT` | `NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))` | Last update timestamp (UTC). |

### 2.5 `runs`
Stores telemetry and execution metrics for every streaming agent turn (`POST /api/v1/chat`).

| Column | Type | Constraints / Default | Description |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | Unique run ID. |
| `session_id` | `TEXT` | `NOT NULL REFERENCES sessions(id) ON DELETE CASCADE` | Parent session. |
| `provider_id` | `TEXT` | `REFERENCES providers(id) ON DELETE SET NULL` | Provider used for this run. |
| `model_id` | `TEXT` | `NOT NULL` | Model ID executed. |
| `status` | `TEXT` | `NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'aborted', 'failed'))` | Run lifecycle state. |
| `input_tokens` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK (input_tokens >= 0)` | Prompt tokens consumed. |
| `output_tokens` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK (output_tokens >= 0)` | Completion tokens generated. |
| `cache_read_tokens` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK (cache_read_tokens >= 0)` | Cached prompt tokens read. |
| `context_tokens` | `INTEGER` | `DEFAULT NULL CHECK (context_tokens >= 0)` | Tokens occupying the last model request's context, including its generated output. `NULL` when the provider reported no complete input/output breakdown for the last step — never a cumulative total and never a stand-in zero. |
| `context_limit` | `INTEGER` | `DEFAULT NULL CHECK (context_limit > 0)` | Model context capacity in tokens when known. |
| `tokens_per_sec` | `REAL` | `NOT NULL DEFAULT 0.0 CHECK (tokens_per_sec >= 0.0)` | Measured throughput (`tok/s` pill). |
| `cost_usd` | `REAL` | `NOT NULL DEFAULT 0.0 CHECK (cost_usd >= 0.0)` | Estimated run cost in USD. Deferred pricing leaves the stored `0.0` meaning "not calculated"; the API reports `cost_usd: null` with `cost_status: "unavailable"`. |
| `duration_ms` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK (duration_ms >= 0)` | Total wall-clock duration in milliseconds. |
| `error_code` | `TEXT` | `DEFAULT NULL` | Standardized error code if `status = 'failed'`. |
| `created_at` | `TEXT` | `NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))` | Run start timestamp (UTC). |
| `updated_at` | `TEXT` | `NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))` | Run completion/update timestamp (UTC). |

### 2.6 `tool_calls`
Audit log of every sandboxed invocation of the 7 agent tools during a run.

| Column | Type | Constraints / Default | Description |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | Unique tool call ID. |
| `run_id` | `TEXT` | `NOT NULL REFERENCES runs(id) ON DELETE CASCADE` | Parent agent run. |
| `tool_name` | `TEXT` | `NOT NULL CHECK (tool_name IN ('list_files', 'read_file', 'write_file', 'search_code', 'run_command', 'git_diff', 'web_fetch'))` | One of the 7 locked agent tools (including read-only `web_fetch`). |
| `args_json` | `TEXT` | `NOT NULL` | JSON-serialized validated tool parameters. |
| `status` | `TEXT` | `NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'success', 'error', 'blocked'))` | Execution outcome (`blocked` = sandbox violation). |
| `exit_code` | `INTEGER` | `DEFAULT NULL` | Process exit code (for `run_command`). |
| `output_preview` | `TEXT` | `DEFAULT NULL` | Truncated stdout/stderr or result summary (max 4 KB). |
| `duration_ms` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK (duration_ms >= 0)` | Tool execution duration in milliseconds. |
| `created_at` | `TEXT` | `NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))` | Creation timestamp (UTC). |
| `updated_at` | `TEXT` | `NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))` | Last update timestamp (UTC). |

### 2.7 `pull_requests`
Records branches, commits, and GitHub PRs shipped from Mothership Code.

#### `pull_requests` recovery columns (D5)

A row is written when a push succeeds. `pr_number` and `pr_url` stay NULL until
GitHub returns the pull request, so a row with NULL means pushed with the pull
request pending.

`snapshot_id` records the reviewed snapshot that produced the commit. It is the
durable half of recovery: after a restart the in-process state is gone, and a
retry is authorised only when the stored snapshot, workspace, branch and commit
match the request **and** the remote branch still points at that commit. Rows
written before this column existed have `snapshot_id = NULL` and can never
authorise recovery; they require a fresh review.

Migration `010_add_pr_snapshot_id` adds the column behind a `PRAGMA table_info`
guard, because the migration runner re-executes every statement on each startup.
It is a single `ALTER TABLE ... ADD COLUMN`: existing rows keep their values
(`NULL`), fresh databases get the column, and repeated runs are no-ops.


| Column | Type | Constraints / Default | Description |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | Unique PR record ID. |
| `workspace_id` | `TEXT` | `NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE` | Target cloned workspace. |
| `session_id` | `TEXT` | `REFERENCES sessions(id) ON DELETE SET NULL` | Session that produced the changes. |
| `branch_name` | `TEXT` | `NOT NULL` | Created feature branch name. |
| `commit_sha` | `TEXT` | `NOT NULL` | Git commit hash pushed to remote. |
| `pr_number` | `INTEGER` | `DEFAULT NULL` | GitHub PR number (e.g., `42`). |
| `pr_url` | `TEXT` | `DEFAULT NULL` | Live GitHub Pull Request URL. |
| `snapshot_id` | `TEXT` | `DEFAULT NULL` | Reviewed snapshot bound to this commit (D5 recovery). `NULL` on legacy rows and on rows written before the review completed. |
| `title` | `TEXT` | `NOT NULL` | Pull Request title. |
| `status` | `TEXT` | `NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'merged', 'closed'))` | PR state. |
| `created_at` | `TEXT` | `NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))` | Creation timestamp (UTC). |
| `updated_at` | `TEXT` | `NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))` | Last update timestamp (UTC). |

### 2.8 `attachments`
Session-scoped uploaded files (F0). Bytes live on disk under
`${DATA_DIR}/attachments/<session_id>/<attachment_id>/`; this table is the
metadata record.

| Column | Type | Constraints / Default | Description |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | Server-generated attachment ID. |
| `session_id` | `TEXT` | `NOT NULL REFERENCES sessions(id) ON DELETE CASCADE` | Owning session. |
| `workspace_id` | `TEXT` | `REFERENCES workspaces(id) ON DELETE CASCADE` (nullable) | Owning workspace for Code Mode; `NULL` for Chat Mode sessions. |
| `original_name` | `TEXT` | `NOT NULL` | Sanitized display name (no path separators, bounded length). |
| `media_type` | `TEXT` | `NOT NULL` | Validated MIME type (from magic bytes, not the extension alone). |
| `size_bytes` | `INTEGER` | `NOT NULL CHECK (size_bytes >= 0)` | Uploaded size in bytes. |
| `kind` | `TEXT` | `NOT NULL CHECK (kind IN ('text', 'image'))` | Attachment category. |
| `storage_key` | `TEXT` | `NOT NULL` | Server-managed relative reference (`<session_id>/<attachment_id>`), never an absolute path. |
| `derived_json` | `TEXT` | `DEFAULT NULL` | Processing metadata: truncated flag, byte/character counts, image width/height, preview name. |
| `status` | `TEXT` | `NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'ready', 'failed'))` | Processing state; `ready` is required before the model may read it. |
| `created_at` | `TEXT` | `NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))` | Creation timestamp (UTC). |
| `updated_at` | `TEXT` | `NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))` | Last update timestamp (UTC). |

**Indexes:** `idx_attachments_session_created ON attachments(session_id, created_at)`
(session listing) and `idx_attachments_status_updated ON attachments(status, updated_at)`
(boot recovery of interrupted `processing` rows and the abandoned-upload sweep).

**Lifecycle rules (F0):**

* **Session or workspace deletion.** Deleting a session removes its `attachments`
  rows through the cascade and deletes the matching
  `${DATA_DIR}/attachments/<session_id>/` tree. A soft-deleted session hides its
  attachments immediately; the files are swept by the same job that purges the
  row. Deleting a workspace cascades to its sessions and therefore to their
  attachments.
* **Interrupted processing.** On boot (and on each sweep) any row still in
  `processing` past the processing timeout is marked `failed` and its partial
  files are removed, so a crash cannot leave a permanently "processing"
  attachment blocking Send.
* **Abandoned uploads.** A `ready` row never referenced by a persisted user
  message is deleted after a **24-hour** retention window. The window is long
  enough to survive a reload and a dropped connection, short enough that a
  forgotten upload does not hold the 100 MB session quota forever.
* **Storage key.** `storage_key` is relative; the absolute
  `${DATA_DIR}/attachments/...` path is never stored in a response, a message
  part or a log line.
* **No Git coupling.** Files are outside `/workspaces/<slug>`, so they never
  appear in `git diff`, the diff viewer or a pull request.

---

## 3. Relationships

`attachments` is a child of `sessions` and optionally `workspaces`: every
attachment belongs to exactly one session; Code Mode attachments also carry a
non-null `workspace_id`, while Chat Mode attachments store `workspace_id = NULL`
and are owned through their chat session. Both foreign keys cascade on delete.

* **`workspaces` → `sessions` (One-to-Many, Code Mode):** One cloned GitHub workspace can have many independent Code sessions; soft deletes follow §1. Physical deletes cascade to sessions. Chat Mode sessions have no workspace (`workspace_id = NULL`).
* **`providers` → `sessions` (One-to-Many):** One API provider can be referenced by many sessions; soft deletion explicitly clears active references. Physical deletion sets `sessions.provider_id` to `NULL` so history is preserved.
* **`sessions` → `messages` (One-to-Many):** One session contains an ordered timeline of many messages.
* **`sessions` → `runs` (One-to-Many):** One session executes many streaming agent runs.
* **`providers` → `runs` (One-to-Many):** Each run records which provider powered it for cost and `tok/s` telemetry.
* **`runs` → `tool_calls` (One-to-Many):** One agent run can invoke 0 to N sandboxed tool calls (`read_file`, `run_command`, etc.).
* **`workspaces` → `pull_requests` (One-to-Many) & `sessions` → `pull_requests` (One-to-Many):** A workspace can ship many PRs, each optionally linked back to the originating session.
* **Many-to-Many:** None required for v1.0 (single-admin model without multi-user teams or join tables).

---

## 4. ER Diagram (Mermaid)

```mermaid
erDiagram
    providers |o--o{ sessions : "configures"
    providers |o--o{ runs : "powers"
    workspaces ||--o{ sessions : "contains"
    workspaces ||--o{ pull_requests : "ships"
    sessions ||--o{ messages : "has"
    sessions ||--o{ runs : "executes"
    sessions |o--o{ pull_requests : "originates"
    runs ||--o{ tool_calls : "invokes"
    sessions ||--o{ attachments : "owns"
    workspaces ||--o{ attachments : "scopes"

    providers {
        TEXT id PK
        TEXT name UK
        TEXT slug UK
        TEXT base_url
        TEXT api_key_encrypted
        TEXT default_model
        INTEGER is_default
        TEXT created_at
        TEXT updated_at
        TEXT deleted_at
    }

    workspaces {
        TEXT id PK
        TEXT name
        TEXT slug
        TEXT repo_url
        TEXT default_branch
        TEXT local_path
        TEXT github_pat_encrypted
        TEXT default_permission_mode
        INTEGER has_plan_md
        TEXT created_at
        TEXT updated_at
        TEXT deleted_at
    }

    sessions {
        TEXT id PK
        TEXT workspace_id FK
        TEXT provider_id FK
        TEXT title
        TEXT model_id
        TEXT mode
        TEXT reasoning_effort
        TEXT permission_mode
        INTEGER total_tokens
        REAL total_cost_usd
        TEXT last_activity_at
        TEXT created_at
        TEXT updated_at
        TEXT deleted_at
    }

    messages {
        TEXT id PK
        TEXT session_id FK
        TEXT role
        TEXT content
        TEXT parts_json
        TEXT created_at
        TEXT updated_at
    }

    runs {
        TEXT id PK
        TEXT session_id FK
        TEXT provider_id FK
        TEXT model_id
        TEXT status
        INTEGER input_tokens
        INTEGER output_tokens
        INTEGER cache_read_tokens
        INTEGER context_tokens
        INTEGER context_limit
        REAL tokens_per_sec
        REAL cost_usd
        INTEGER duration_ms
        TEXT error_code
        TEXT created_at
        TEXT updated_at
    }

    tool_calls {
        TEXT id PK
        TEXT run_id FK
        TEXT tool_name
        TEXT args_json
        TEXT status
        INTEGER exit_code
        TEXT output_preview
        INTEGER duration_ms
        TEXT created_at
        TEXT updated_at
    }

    pull_requests {
        TEXT id PK
        TEXT workspace_id FK
        TEXT session_id FK
        TEXT branch_name
        TEXT commit_sha
        INTEGER pr_number
        TEXT pr_url
        TEXT title
        TEXT status
        TEXT created_at
        TEXT updated_at
    }

    attachments {
        TEXT id PK
        TEXT session_id FK
        TEXT workspace_id FK
        TEXT original_name
        TEXT media_type
        INTEGER size_bytes
        TEXT kind
        TEXT storage_key
        TEXT derived_json
        TEXT status
        TEXT created_at
        TEXT updated_at
    }
```

---

## 5. Indexes

* `idx_attachments_session_created ON attachments(session_id, created_at)` — the
  session's attachment list, newest first.
* `idx_attachments_status_updated ON attachments(status, updated_at)` — recovery
  of interrupted `processing` rows and the abandoned-upload sweep.
* `idx_sessions_kind_activity ON sessions(kind, last_activity_at DESC)` — G9
  Code/Chat session listing, including repo-free Chat Mode sessions.
* `idx_workspaces_active_slug ON workspaces(slug) WHERE deleted_at IS NULL` —
  partial unique index for active workspace slugs; soft-deleted history does not
  reserve the slug.
* `idx_workspaces_active_path ON workspaces(local_path) WHERE deleted_at IS NULL` —
  partial unique index for active workspace paths; soft-deleted history does not
  reserve the path.


At most one active provider can be the default. When switching defaults, clear the previous active flag and set the new one in the same transaction. Soft-deleted rows do not count. The other indexes support the sidebar, message replay, telemetry and workspace PR history.

```sql
CREATE UNIQUE INDEX IF NOT EXISTS idx_providers_single_default ON providers(is_default) WHERE is_default = 1 AND deleted_at IS NULL;

-- Active (non-deleted) workspaces for Top Workspace Bar & Left Sidebar
CREATE INDEX IF NOT EXISTS idx_workspaces_active ON workspaces(deleted_at, updated_at DESC);

-- Active-row uniqueness only: soft-deleted history never blocks a re-clone
CREATE UNIQUE INDEX IF NOT EXISTS idx_workspaces_active_slug
  ON workspaces(slug) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_workspaces_active_path
  ON workspaces(local_path) WHERE deleted_at IS NULL;

-- Active sessions per workspace sorted by recent activity (Left Sidebar accordion)
CREATE INDEX IF NOT EXISTS idx_sessions_workspace_active ON sessions(workspace_id, deleted_at, last_activity_at DESC);

-- G9: Chat Mode session list sorted by recent activity
CREATE INDEX IF NOT EXISTS idx_sessions_kind_activity ON sessions(kind, last_activity_at DESC);

-- Fast session title search in Left Sidebar
CREATE INDEX IF NOT EXISTS idx_sessions_title ON sessions(title) WHERE deleted_at IS NULL;

-- Chronological message replay for the Agent Execution Canvas
CREATE INDEX IF NOT EXISTS idx_messages_session_created ON messages(session_id, created_at ASC);

-- Telemetry drawer: recent runs per session
CREATE INDEX IF NOT EXISTS idx_runs_session_created ON runs(session_id, created_at DESC);

-- Tool call audit timeline per run
CREATE INDEX IF NOT EXISTS idx_tool_calls_run_created ON tool_calls(run_id, created_at ASC);

-- PR history per workspace
CREATE INDEX IF NOT EXISTS idx_pull_requests_workspace ON pull_requests(workspace_id, created_at DESC);
```

---

## 6. Access Rules & Security (SQLite)

SQLite does **not** have native Row-Level Security (RLS) like PostgreSQL. Security is enforced strictly at the **application and container layers**:

1. **Single-Admin Auth Gate:** Every `/api/v1/*` route (except `POST /api/v1/auth/login` and `GET /api/v1/health`) passes through `apps/server/src/auth/middleware.ts`, which verifies the `HttpOnly`, `Secure`, `SameSite=Strict` JWT cookie before any SQLite query executes.
2. **Column-Level Secret Encryption:** `providers.api_key_encrypted` and `workspaces.github_pat_encrypted` are encrypted with AES-256-GCM (`MOTHERSHIP_ENCRYPTION_KEY`) before `INSERT`/`UPDATE` and are **never** returned in any API response (only boolean flags like `has_api_key: true` are sent to the browser).
3. **Parameterized Queries Only:** All queries in `apps/server/src/db/queries.ts` use `better-sqlite3` prepared statements (`?` / `@named` bindings) to eliminate SQL injection.
4. **Filesystem isolation:** Keep `${DATA_DIR}/mothership.db` (default `/app/data/mothership.db`) and its auxiliary files outside all tool access, including shell commands and elevated modes. If that isolation is unavailable, reject the operation.

---

## 7. Migration Order & Sample Seed Data

### Migration Order (`apps/server/src/db/migrations.ts`)
Migrations run synchronously and idempotently (`CREATE TABLE IF NOT EXISTS`) on server boot inside a single transaction, respecting foreign-key dependencies:
1. `001_create_providers`
2. `002_create_workspaces`
3. `003_create_sessions`
4. `004_create_messages`
5. `005_create_runs`
6. `006_create_tool_calls`
7. `007_create_pull_requests`
8. `008_create_indexes`
9. `009_…` / `010_add_pr_snapshot_id` — the D5 shipping recovery migrations (already in `apps/server/src/db/migrations.ts`)
10. `011_create_attachments` — F0: `attachments` table plus its two indexes (`CREATE TABLE IF NOT EXISTS`, so re-running is a no-op)
11. `012_default_fireworks_nexus_auto` — R2: moves `prov_fireworks.default_model` and `prov_fireworks` sessions still on `accounts/fireworks/models/deepseek-v3p1` to `auto`; explicit catalog choices and other providers are untouched (`WHERE` guards make it idempotent)
12. `013_dual_mode_chat_sessions` — G9: idempotently rebuilds `sessions` and `attachments` (foreign keys paused outside the transaction) so `sessions.workspace_id` and `attachments.workspace_id` are nullable, adds `sessions.kind` (`code` | `chat`), widens `sessions.mode` to include `'chat'`, copies existing rows as `kind = 'code'`, recreates `idx_sessions_workspace_active`, `idx_sessions_title`, `idx_sessions_kind_activity`, `idx_attachments_session_created` and `idx_attachments_status_updated`, and verifies `PRAGMA foreign_key_check` before committing.
13. `014_workspaces_partial_unique_active` — Option B: removes inline table/column `UNIQUE` constraints from `workspaces.slug` and `workspaces.local_path` (keeping `id TEXT PRIMARY KEY`) and enforces active-row uniqueness with partial unique indexes `idx_workspaces_active_slug` and `idx_workspaces_active_path` (`WHERE deleted_at IS NULL`). On legacy databases it inspects `PRAGMA index_list(workspaces)`, rebuilds `workspaces` with foreign keys paused outside the transaction while copying all active and soft-deleted rows verbatim, recreates `idx_workspaces_active`, `idx_workspaces_active_slug` and `idx_workspaces_active_path`, runs `PRAGMA foreign_key_check`, and restores foreign keys in `finally`. Re-running is a no-op once the partial indexes exist and no `origin = 'u'` unique constraints remain.
14. `014_add_web_fetch_tool` — G10: idempotently rebuilds `tool_calls` so `tool_calls.tool_name` CHECK includes `'web_fetch'`. It inspects `sqlite_master` and skips cleanly when `'web_fetch'` is already present; otherwise it pauses foreign keys outside the transaction, creates `tool_calls_new` with the 7-tool CHECK, copies every existing row, drops and renames the table, recreates `idx_tool_calls_run_created`, verifies `PRAGMA foreign_key_check`, and restores foreign keys in `finally`. Registered after `014_workspaces_partial_unique_active`; both IDs are distinct.

### Sample Seed Data (First Boot)
For the optional development workspace, `apps/server/src/db/migrations.ts` resolves `workspaces.local_path` from `${WORKSPACES_DIR}/<slug>` and binds the canonical result as `@local_path`. The configured root defaults to `/workspaces`.

Use the configured `DEFAULT_PROVIDER_URL` and `DEFAULT_MODEL` on first boot. The sample shows their defaults. Insert the development workspace and its session together only when the demo checkout exists. Provider seeds are inserted idempotently (`INSERT OR IGNORE`) so **Fireworks Nexus** and **Climin AI Gateway** are available immediately on first login:

```sql
-- 1. Default Providers (API keys added later via Provider & Model Selector modal)
INSERT OR IGNORE INTO providers (id, name, slug, base_url, default_model, is_default)
VALUES
  ('prov_fireworks', 'Fireworks Nexus', 'fireworks', 'https://api.fireworks.ai/inference/v1', 'auto', 1),
  ('prov_climin', 'Climin AI Gateway', 'climin', 'https://api.climin.ai/v1', 'climin/auto-fast', 0),
  ('prov_custom', 'Custom OpenAI API', 'custom', 'https://api.openai.com/v1', 'gpt-4o', 0);

-- 2. Sample Demo Workspace (optional dev seed)
INSERT OR IGNORE INTO workspaces (id, name, slug, repo_url, default_branch, local_path, default_permission_mode, has_plan_md)
VALUES
  ('ws_mothership', 'mother-ship-code', 'mother-ship-code', 'https://github.com/climin-ai/mother-ship-code', 'main', @local_path, 'workspace_jail', 1);

-- 3. Sample Initial Session (optional dev seed, requires the workspace above)
INSERT OR IGNORE INTO sessions (id, workspace_id, provider_id, title, model_id, mode, reasoning_effort, permission_mode)
VALUES
  ('sess_init_01', 'ws_mothership', 'prov_fireworks', 'vps-sandbox-audit', 'auto', 'build', 'max', 'workspace_jail');
```
