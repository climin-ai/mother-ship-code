# FEATURES.md — Mothership Code MVP Build Guide

* **Product:** Mothership Code (`https://github.com/climin-ai/mother-ship-code`)
* **Source of Truth:** `PRD.md`, `DESIGN.md`, `ARCHITECTURE.md`, `docs/DATABASE.md`, `docs/API.md`. Follow `PLAN.md` for scheduling.

> **Mandatory Build Execution Rule:**
> 1. Build **one feature at a time** in the exact order below.
> 2. After finishing and verifying a feature, **update its checkboxes in `PLAN.md`**.
> 3. **STOP and wait for explicit user confirmation** before starting the next feature.

---

## Feature 1: Single-Admin Authentication & Session Gate (`PLAN.md` 1.3)

### What It Does & User Story
Protects the self-hosted VPS instance with a single-admin password login backed by an `HttpOnly`, `Secure`, `SameSite=Strict` JWT cookie.
* **User Story:** *As a self-hosting developer, I want my VPS coding agent locked behind a password login so that no unauthorized user can access my repos, API keys, or VPS shell.*

### Screens & Components (`DESIGN.md`)
* **Screen:** `/login` (`apps/web/src/pages/LoginPage.tsx`) — full-viewport `#0A0B0D` canvas with centered `380px` solid `#16181D` card (`1px` `#23262E` border).
* **Components:** `App.tsx` auth gate, `Admin Password` input (`bg-[#0A0B0D]`), Cherry Red `Sign In` button (`bg-[#8E132D]`), solid crimson error banner (`bg-[#2D0E14]`).

### Database Tables & API Endpoints
* **Tables:** None (stateless JWT verified against `MOTHERSHIP_ADMIN_PASSWORD` and `MOTHERSHIP_JWT_SECRET`).
* **Endpoints:**
  * `POST /api/v1/auth/login` (Rate limit: 5 req / 15 min)
  * `POST /api/v1/auth/logout`
  * `GET /api/v1/auth/me`

### Step-by-Step Build Order
1. Implement `apps/server/src/auth/crypto.ts` (AES-256-GCM encrypt/decrypt + timing-safe password comparison).
2. Implement `apps/server/src/auth/middleware.ts` (JWT cookie verification + `401 UNAUTHORIZED` JSON response).
3. Implement `apps/server/src/routes/auth.routes.ts` with rate limiting on `POST /api/v1/auth/login`.
4. Build `apps/web/src/lib/api.ts` (typed fetch wrapper with `credentials: 'include'` and automatic `401` redirect for protected routes only).
5. Build `LoginPage.tsx` and wire the boot-time `/api/v1/auth/me` gate in `App.tsx`.

### Edge Cases, Validation & States
* **Validation:** Password must be non-empty string (`VALIDATION_ERROR` 400).
* **Edge Cases:** Expired cookie mid-session redirects cleanly to `/login`; brute-force attempts trigger `429 RATE_LIMITED` with `Retry-After`.
* **Loading:** Full-screen matte `#0A0B0D` spinner during `GET /api/v1/auth/me` boot check; inline button spinner + disabled input during sign-in.
* **Empty:** Empty password submission shows inline `#F87171` helper text.
* **Error:** Invalid credentials display `#2D0E14` / `#7F1D1D` / `#F87171` alert without clearing focus.

### Acceptance Criteria
- [ ] Unauthenticated requests to `/` redirect to `/login` and protected `/api/v1/*` routes return `401`. `POST /api/v1/auth/login` and `GET /api/v1/health` are public.
- [ ] Valid password sets `mothership_session` (`HttpOnly`, `SameSite=Strict`) and loads the workspace shell.
- [ ] Refreshing the browser preserves the authenticated session.
- [ ] 6th failed login within 15 minutes returns `429 RATE_LIMITED`.

---

## Feature 2: GitHub Workspace Manager & Horizontal Tabs (`PLAN.md` 1.4)

### What It Does & User Story
Clones public or private GitHub repositories onto the VPS SSD (`/workspaces/<slug>`), detects `PLAN.md`, and exposes each repo as a switchable horizontal workspace tab.
* **User Story:** *As a developer, I want to paste a GitHub repo URL (and optional PAT) in my browser so the VPS clones it into an isolated workspace tab ready for my coding agent.*

### Screens & Components (`DESIGN.md`)
* **Screen:** Main Workspace (`/`) shell (`WorkspacePage.tsx`).
* **Components:** `TopWorkspaceBar.tsx` (`44px`, `#111215`, active tab `#0A0B0D` with `2px` `#8E132D` bottom bar), `LeftSidebar.tsx` (`240px` collapsible), `CloneRepoModal.tsx` (`max-w-md`, opaque `#000000` backdrop, no blur).

### Database Tables & API Endpoints
* **Tables:** `workspaces` (encrypts `github_pat_encrypted`, sets `has_plan_md`).
* **Endpoints:**
  * `GET /api/v1/health` (public Docker healthcheck and sidebar `Docker OK` badge)
  * `GET /api/v1/system` (admin-only VPS hostname and SSD usage for the top bar)
  * `GET /api/v1/workspaces`
  * `POST /api/v1/workspaces` (Rate limit: 10 req / min)
  * `PATCH /api/v1/workspaces/:id` (add, rotate or remove a PAT)
  * `DELETE /api/v1/workspaces/:id?purge_files=true`

### Step-by-Step Build Order
1. Implement `workspaces` prepared queries in `apps/server/src/db/queries.ts`.
2. Implement `apps/server/src/services/git.service.ts` (`git clone` into `${WORKSPACES_DIR}/<slug>`, safe slug sanitization, `PLAN.md` check).
3. Implement `GET/POST/PATCH/DELETE` in `apps/server/src/routes/workspaces.routes.ts`. Reuse the credential input for existing workspaces. Send `github_pat: null` to remove a PAT. Expose only `has_github_pat` for the credential.
4. Build `workspace-store.tsx` (open tabs, active `workspaceId`, sidebar toggle).
5. Build `TopWorkspaceBar.tsx`, `LeftSidebar.tsx` project list, and `CloneRepoModal.tsx`.

### Edge Cases, Validation & States
* **Validation:** `repo_url` must be a valid `https://github.com/<owner>/<repo>` URL; slug sanitized to `^[a-z0-9_-]+$`.
* **Edge Cases:** Duplicate repo slug returns `409 CONFLICT`; invalid/private repo without PAT returns `502 UPSTREAM_ERROR`; closing the last tab shows an empty-workspace prompt.
* **Loading:** `Clone to /workspaces` button shows spinner and disables modal inputs while `git clone` runs.
* **Empty:** No cloned repos shows a centered matte empty state with a primary `+ Clone Your First Repo` button.
* **Error:** Failed clone shows crimson toast (`role="alert"`) and cleans up any partial directory on disk.

### Acceptance Criteria
- [ ] Cloning a public repo creates `/workspaces/<slug>`, inserts a `workspaces` row, and opens a horizontal tab.
- [ ] Optional GitHub PAT is stored encrypted (`has_github_pat: true`) and never returned in plaintext.
- [ ] Switching horizontal tabs updates the active workspace context immediately.
- [ ] Deleting a workspace soft-deletes the workspace and its active sessions together, removes attachments, and purges `/workspaces/<slug>` when requested. Historical records remain under the old `workspace_id`; active-row uniqueness uses partial unique indexes (`WHERE deleted_at IS NULL`), so the same repository can be re-cloned cleanly once `/workspaces/<slug>` is purged/absent.

---

## Feature 3: Providers, Models & Sessions Management (`PLAN.md` 2.1)

### What It Does & User Story
Lets the admin configure OpenAI-compatible API keys (Fireworks Nexus, Climin AI Gateway, Custom), pick models + reasoning effort, and manage nested chat sessions per workspace.
* **User Story:** *As a developer, I want to switch between Fireworks Nexus, Climin AI, or custom OpenAI endpoints and organize multiple chat sessions per repo without losing history.*

### Screens & Components (`DESIGN.md`)
* **Components:** `ModelProviderModal.tsx` (`max-w-2xl`, searchable grouped providers + `208px` Reasoning Effort column), `LeftSidebar.tsx` (session accordion, live `Search sessions...`, `New session`), `WorkspaceSubHeader.tsx` (breadcrumb + `...` Rename/Export/Delete menu).

### Database Tables & API Endpoints
* **Tables:** `providers`, `sessions`.
* **Endpoints:**
  * `GET /api/v1/providers`, `POST /api/v1/providers`, `PATCH /api/v1/providers/:id`, `DELETE /api/v1/providers/:id`
  * `GET /api/v1/sessions`, `POST /api/v1/sessions`, `GET /api/v1/sessions/:id`, `PATCH /api/v1/sessions/:id`, `DELETE /api/v1/sessions/:id`

### Step-by-Step Build Order
1. Add `providers` and `sessions` queries in `apps/server/src/db/queries.ts`.
2. Build `apps/server/src/routes/providers.routes.ts` (AES-256-GCM encryption on create/update; mask keys on `GET`).
3. Build `apps/server/src/routes/sessions.routes.ts` (filter by `workspace_id`, substring search `?q=`, soft delete).
4. Build `ModelProviderModal.tsx` and wire provider/model/effort selection into `workspace-store.tsx`. Follow `docs/API.md` §3.4 on creation and update. A provider change without `model_id` selects `provider.default_model`. Validate trimmed, non-empty IDs against applicable built-in catalogs and allow arbitrary non-empty IDs for custom/BYOK endpoints.
5. Wire `LeftSidebar.tsx` accordion + search and `WorkspaceSubHeader.tsx` session actions.

### Edge Cases, Validation & States
* **Validation:** `base_url` must be valid `http(s)://` URL; `reasoning_effort` strictly in `['default','minimal','low','medium','high','max']`.
* **Edge Cases:** Soft-deleting a provider explicitly sets active `sessions.provider_id = NULL` in the same transaction without deleting chat history. Its name and slug remain reserved; searching sessions with no matches shows a muted empty label.
* **Loading:** Solid `#1C1F26` skeleton rows in sidebar while fetching sessions.
* **Empty:** Workspace with 0 sessions auto-creates or prompts `Start a new session`.
* **Error:** Duplicate provider slug returns `409 CONFLICT` with inline field error.

### Acceptance Criteria
- [ ] First boot seeds Fireworks Nexus, Climin AI Gateway, and Custom OpenAI API.
- [ ] Saving an API key encrypts it in SQLite and returns `has_api_key: true` only.
- [ ] Creating, renaming, searching, and soft-deleting sessions works from the left sidebar and sub-header.

---

## Feature 4: Sandboxed 6-Tool Engine & Streaming Agent Execution (`PLAN.md` 2.2 & 2.3)

### What It Does & User Story
Powers the autonomous coding loop using `@ai-sdk/openai-compatible` and 6 strictly sandboxed tools, streaming live execution cards, shell output, and `tok/s` telemetry to the browser.
* **User Story:** *As a developer, I want to prompt the agent from my browser, watch it read/edit files and run shell commands safely on my VPS, and abort a run at any time.*

### Screens & Components (`DESIGN.md`)
* **Components:** `AgentFeed.tsx` (`max-w-4xl mx-auto`, `aria-live="polite"`), `ToolCallCard.tsx` (`Read File` / `Search Code` royal-blue pills, collapsible `Shell` stdout/stderr cards, amber `Edit File` badges), `FloatingComposer.tsx` (context chips, prompt textarea, `+` menu, Mode selector, Cherry Red Send/Stop button), `PermissionSelector.tsx` (4-tier VPS SSD popover).

### Database Tables & API Endpoints
* **Tables:** `messages`, `runs`, `tool_calls`, `sessions` (updates `total_tokens`, `total_cost_usd`, `last_activity_at`).
* **Endpoints:** `POST /api/v1/chat` (Rate limit: 30 req / min; Vercel AI SDK `UIMessage` stream).
* **Request:** Send `messages` from `@ai-sdk/react` as `UIMessage[]`, for example `[{"id":"turn-1","role":"user","parts":[{"type":"text","text":"Review this change"}]}]`. See `docs/API.md` §3.5.
* **Confirmation:** `POST /api/v1/runs/:id/approvals` resolves a paused call using the single-use decision contract in `docs/API.md` §3.6.

### Step-by-Step Build Order
1. Implement `apps/server/src/agent/tools/sandbox.ts` (canonical `realpath` path-jail, 4-tier permission enforcement, destructive command denylist).
2. Implement the 6 tools (`list-files.ts`, `read-file.ts`, `write-file.ts`, `search-code.ts`, `run-command.ts`, `git-diff.ts`) with caps (500 lines / 50 KB read, 50 search hits / 5s, 20 KB / 60s shell (operator-raisable to 600s), 50 KB diff) + unit tests.
3. In `apps/server/src/agent/orchestrator.ts`, validate the incoming `UIMessage[]` and typed parts, await `convertToModelMessages()` and pass the converted array to `streamText()`. Preserve the original parts for replay. Wire `prompts.ts`, `chat.routes.ts`, `createOpenAICompatible({ includeUsage: true })`, telemetry and SQLite persistence.
4. Build `FloatingComposer.tsx`, `PermissionSelector.tsx`, `ToolCallCard.tsx`, and `AgentFeed.tsx` wired to `@ai-sdk/react` `useChat()`. Disable unavailable modes and show the exact operation and target before requesting approval. Reject unconfirmed actions.

### Edge Cases, Validation & States
* **Validation:** Tool arguments validated with `packages/shared/src/tools.schema.ts`; `permission_mode` enforced server-side on every tool call.
* **Deployment shell policy (D2.1):** when `RUN_COMMAND_ENABLED=false`, `run_command` returns a `blocked` result before any process starts or approval is requested, the run stream continues, and the authenticated system endpoint reports `run_command_enabled: false` so the UI shows a "Shell disabled" indicator. The other five tools keep working.
* **Edge Cases:** Path traversal (`../etc/passwd`), `.git`/`.env` writes, or `read_only` writes return `blocked` tool status to the LLM without crashing the stream; clicking **Stop** aborts the `AbortController` and marks `runs.status = 'aborted'`.
* **Loading:** Streaming turns show `RUNNING` royal-blue badge + Stop square button in composer.
* **Empty:** Fresh session displays quick-start prompt suggestions (`/next`, `Explain this repo`, `Run tests`).
* **Error:** Upstream `502` or `429` shows crimson toast (`role="alert"`) and preserves the user's unsent prompt in the composer.

### Acceptance Criteria
- [ ] Validate all six tool signatures against `PRD.md` §4, including optional arguments, types and unknown-field rejection.
- [ ] Exercise traversal, symlink escapes, sibling workspaces, protected database files and denial of `.git/` and `.env` changes through file and shell tools.
- [ ] Verify `list_files` ignores `.git/` and `node_modules/`. Enforce the first of 500 lines or 50 KB for `read_file`.
- [ ] Verify `search_code` stops at 50 matches or 5 seconds. Verify non-root `run_command`, the destructive command denylist, a combined 20 KB stdout/stderr limit and the 60-second default timeout.
- [ ] Verify read-only `git_diff` stops at 50 KB. Test exact limits, overflow and explicit truncation notices on all bounded outputs.
- [ ] Test `read_only` mutation refusal and unavailable elevated modes. Confirm Extended Path writes and shell calls and every Full SSD operation require a matching single-use approval. Test refusal, cancellation, stale decisions and replay.
- [ ] Sending a prompt streams text and live tool-call cards in real time and updates the top `tok/s` pill.
- [ ] Clicking Stop cleanly aborts the active stream and server process.
- [ ] Completed runs persist `messages`, `runs`, and `tool_calls` to SQLite.

---

## Feature 5: Inline Unified Git Diff & One-Click GitHub PR Shipper (`PLAN.md` 3.1)

### What It Does & User Story
Displays live unified `git diff` changes directly inside the Agent Execution Canvas and lets the user create a branch, commit, push, and open a real GitHub Pull Request in one click.
* **User Story:** *As a developer, I want to review every line the agent changed in a clean diff view and ship a GitHub Pull Request directly from the browser.*

### Screens & Components (`DESIGN.md`)
* **Components:** `DiffViewerCard.tsx` (collapsible `Changed files` summary bar, solid `#0F2920`/`#34D399` additions, `#260E14`/`#E85A76` deletions, `#15233D`/`#7BA7F0` hunk headers, branch/commit footer, Cherry Red `Commit & Open PR` button).

### Database Tables & API Endpoints
* **Tables:** `pull_requests`, `workspaces` (reads encrypted PAT).
* **Endpoints:**
  * `GET /api/v1/workspaces/:id/diff`
  * `POST /api/v1/workspaces/:id/pr` (Rate limit: 10 req / min)
  * `GET /api/v1/workspaces/:id/prs` (admin-only paginated PR history)

### Step-by-Step Build Order
1. Add `getDiff()` and `createPullRequest()` (revalidate snapshot → branch → stage reviewed contents → commit → push with PAT → GitHub REST `POST /repos/{owner}/{repo}/pulls`) to `git.service.ts`.
2. Add `pull_requests` insert and workspace history queries to `db/queries.ts`. Use `idx_pull_requests_workspace` for newest-first pagination. Wire all three endpoints in `workspaces.routes.ts`.
3. Build `DiffViewerCard.tsx` and refresh it automatically after any `write_file` or mutating `run_command` finishes.

### Edge Cases, Validation & States
* **Validation:** `snapshot_id`, `branch_name`, `commit_message`, and `pr_title` required; branch name sanitized.
* **Review:** For the 250 KB HTTP preview, automatically collapse `pnpm-lock.yaml`, `package-lock.json`, `Cargo.lock` and other known lockfiles. Display their paths and counts with `collapsed: true`. The LLM's `git_diff` tool retains its separate 50 KB cap.
* **Edge Cases:** If the remaining preview exceeds 250 KB, show a truncation notice and disable shipping. Collapsing lockfiles alone preserves shipping. A missing PAT returns `403 SANDBOX_VIOLATION` with an action to add one via `PATCH /api/v1/workspaces/:id`. Hide the PR button on a clean working tree.
* **Loading:** `Commit & Open PR` button shows inline spinner while pushing and calling GitHub API.
* **Empty:** `Working tree clean — no uncommitted changes`.
* **Error:** GitHub API failure returns `502 UPSTREAM_ERROR` and displays crimson toast.

### Acceptance Criteria
- [ ] File edits made by the agent immediately appear in the collapsible `DiffViewerCard` with `+N / -N` counts.
- [ ] The combined preview includes staged, unstaged and eligible new files. Bind `snapshot_id` to the workspace, HEAD, entire reviewed file list and every full content hash, including collapsed lockfiles. Submit it and refresh on `409 CONFLICT`. Never commit changes outside the reviewed snapshot.
- [ ] Clicking `Commit & Open PR` creates a real branch, pushes to GitHub, opens a PR, logs it in `pull_requests`, and turns the button into a clickable emerald `PR #N Opened ✓` link.

---

## Feature 6: Built-in `/next` `PLAN.md` Parser & VPS Files Drawer (`PLAN.md` 3.2)

### What It Does & User Story
Reads `PLAN.md` from the cloned repository, identifies the next unchecked task slice and its verification command, and lets the user trigger `/next` execution with one click from the VPS Files Drawer.
* **User Story:** *As a developer using `PLAN.md`, I want Mothership Code to automatically pick up the next unfinished task slice so the agent stays focused without context drift.*

### Screens & Components (`DESIGN.md`)
* **Components:** `VpsFilesDrawer.tsx` (`340px` slide-over drawer, `#111215`, `Changed on VPS` list + royal-blue `PLAN.md Queue` card + Cherry Red `Execute /next Slice` button), `LeftSidebar.tsx` (`Automations / PLAN.md` trigger).

### Database Tables & API Endpoints
* **Tables:** `workspaces` (`has_plan_md`).
* **Endpoints:**
  * `GET /api/v1/workspaces/:id/files?path=&max_depth=3`
  * `GET /api/v1/workspaces/:id/plan`

### Step-by-Step Build Order
1. Implement `apps/server/src/services/plan.service.ts` (parse `## Phase`, `- [ ]` checkboxes, and `Verify:` commands).
2. Wire `GET /api/v1/workspaces/:id/files` and `GET /api/v1/workspaces/:id/plan` in `workspaces.routes.ts`.
3. Update `apps/server/src/agent/prompts.ts` to inject the active `PLAN.md` slice when `mode === 'next'` or prompt starts with `/next`.
4. Build `VpsFilesDrawer.tsx` and connect the `Execute /next Slice` button to `useChat()`.

### Edge Cases, Validation & States
* **Edge Cases:** Repo has no `PLAN.md` (`has_plan_md: false`); all checkboxes already `[x]` (`completed_count === total_count`).
* **Loading:** Solid `#1C1F26` skeleton lines inside drawer while reading VPS SSD.
* **Empty:** Displays `No PLAN.md found in repo root` or `All PLAN.md slices complete ✓`.
* **Error:** Filesystem read error shows crimson alert row inside the drawer.

### Acceptance Criteria
- [ ] Opening the VPS Files Drawer displays modified files and the exact next unchecked `PLAN.md` slice.
- [ ] Clicking `Execute /next Slice` submits a `/next` run that injects the slice objective and verify command into the agent prompt.

---

## Feature 7: Context & Telemetry Inspector Drawer + JSON Export (`PLAN.md` 3.3)

### What It Does & User Story
Gives full visibility into token usage, context window saturation, provider/model, cache reads, session cost, and raw message logs, with one-click JSON export.
* **User Story:** *As a developer running ultra-fast Fireworks Nexus sessions, I want to inspect my exact context usage, `tok/s`, cost, and raw logs and export sessions for debugging.*

### Screens & Components (`DESIGN.md`)
* **Components:** `WorkspaceSubHeader.tsx` (circular SVG Context Usage Ring), `ContextDrawer.tsx` (`360px` slide-over drawer, 2-column `#16181D` metric grid, `Raw Message Log` table, `Export JSON` secondary button).

### Database Tables & API Endpoints
* **Tables:** `sessions`, `messages`, `runs`, `tool_calls`.
* **Endpoints:**
  * `GET /api/v1/sessions/:id`
  * `GET /api/v1/sessions/:id/export`

### Step-by-Step Build Order
1. Add `GET /api/v1/sessions/:id/export` in `sessions.routes.ts` returning `Content-Disposition: attachment; filename="session-<id>.json"`.
2. Build `ContextDrawer.tsx` with the 2-column metric grid and `Raw Message Log` table.
3. Connect the circular Context Ring in `WorkspaceSubHeader.tsx` to toggle `ContextDrawer` and update live after each `POST /api/v1/chat` run completes.

### Edge Cases, Validation & States
* **Edge Cases:** Session with 0 runs displays `0` tokens / `$0.000` cleanly; pressing `Escape` closes the drawer and restores focus to the Context Ring button.
* **Loading:** Solid `#1C1F26` skeleton blocks in the metric grid and log table.
* **Empty:** `No runs recorded in this session yet.`
* **Error:** Failed export triggers a crimson toast (`role="alert"`).

### Acceptance Criteria
- [ ] The Context Ring uses `runs.context_tokens / runs.context_limit` for the latest completed run on the selected provider and model. Show an unavailable state for missing capacity and keep cumulative session totals separate.
- [ ] `ContextDrawer` displays accurate Provider, Model, Total Tokens, Cache Tokens, Cost, and Raw Message Log from SQLite. Sum cache reads across the session, including runs outside the recent page.
- [ ] Clicking `Export JSON` downloads a valid JSON file containing the session, messages, runs, and tool calls.
