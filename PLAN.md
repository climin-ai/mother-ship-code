# PLAN.md — Mothership Code Implementation Roadmap

* **Product:** Mothership Code (`https://github.com/climin-ai/mother-ship-code`)
* **Event:** Fireworks Ultra-fast Buildathon (Startup Track — Nexus Auto: Open & Closed Weights)
* **Build Window:** Monday, Dec 14 – Sunday, Dec 20, 2026
* **Final Submission Deadline:** Monday, Dec 21, 2026 at 07:59 UTC (1:29 PM IST)
* **Source of Truth:** `PRD.md`, `DESIGN.md`, `ARCHITECTURE.md`, `docs/DATABASE.md`, `docs/API.md`
* **Execution Rule:** Every phase builds **vertical slices** (schema → API → UI) so the application is runnable and testable end-to-end after every single phase.

---

## Phase 1: Foundation, Auth & First Vertical Slice (Mon, Dec 14 — Kickoff Day)

*Goal: Redeem Nexus coupon, initialize the `pnpm` monorepo, boot SQLite + Hono + React/Vite, and ship a working Single-Admin Login + Workspace Shell.*

- [x] **1.1 Monorepo & Toolchain Bootstrap**
  * **Build:** Initialize `pnpm` workspaces (`packages/shared`, `apps/server`, `apps/web`), strict TypeScript configs, Tailwind CSS with locked `DESIGN.md` solid-color tokens, ESLint, Prettier and `.env.example` using `ARCHITECTURE.md` §5.2. Exclude `.env` in `.gitignore` before handling local credentials. Include package entry points for type checking, a minimal server, a local HTTPS Vite proxy with a trusted development certificate and the web entry point.
  * **Fonts:** Bundle `@fontsource/inter` and `@fontsource/jetbrains-mono` in `apps/web` via `apps/web/src/main.tsx`. Serve font assets locally under `default-src 'self'`.
  * **Files:** `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `.env.example`, `packages/shared/package.json`, `apps/server/package.json`, `apps/web/package.json`, `apps/web/tailwind.config.ts`, `apps/web/src/index.css`, `.gitignore`, `packages/shared/tsconfig.json`, `packages/shared/src/index.ts`, `apps/server/tsconfig.json`, `apps/server/src/index.ts`, `apps/web/tsconfig.json`, `apps/web/vite.config.ts`, `apps/web/index.html`, `apps/web/src/main.tsx`, `apps/web/src/App.tsx`, `apps/web/src/lib/utils.ts`, ESLint and Prettier configuration
  * **Depends on:** None
  * **Verify:** `pnpm install && pnpm -r typecheck` succeeds with zero errors.

- [x] **1.2 Shared Schemas & SQLite Bootstrapping**
  * **Build:** Implement shared Zod schemas (`tools`, `provider`, `workspace`, `errors`) and `better-sqlite3` client with WAL pragmas, idempotent startup migrations (`001`–`008`), and first-boot seed data (Fireworks Nexus, Climin AI, Custom). Wire the database bootstrap into the existing server entry point. Follow `PRD.md` §4 for tool arguments and `docs/DATABASE.md` §2 for enums, timestamps, context fields and soft-delete rules.
  * **Files:** `packages/shared/src/index.ts`, `packages/shared/src/tools.schema.ts`, `packages/shared/src/provider.schema.ts`, `packages/shared/src/workspace.schema.ts`, `packages/shared/src/errors.schema.ts`, `apps/server/src/config.ts`, `apps/server/src/db/client.ts`, `apps/server/src/db/migrations.ts`, `apps/server/src/db/queries.ts`, `apps/server/src/index.ts`
  * **Depends on:** `1.1`
  * **Verify:** Configure a local untracked `.env` with the required secrets and writable data and workspace directories. Start the server (`pnpm --filter server dev`) and confirm `${DATA_DIR}/mothership.db` (container default `/app/data/mothership.db`) is created with all 7 tables and 3 seeded providers.

- [x] **1.3 Vertical Slice — Single-Admin Auth (Backend + Login UI)**
  * **Build:** Implement AES-256-GCM crypto helper, timing-safe password check, `HttpOnly` JWT cookie middleware, `POST /api/v1/auth/login` (5 requests per 15 minutes), `POST /api/v1/auth/logout` and `GET /api/v1/auth/me` (120 requests per minute each), and the solid matte charcoal `LoginPage.tsx` + `App.tsx` auth gate.
  * **Files:** `apps/server/src/auth/crypto.ts`, `apps/server/src/auth/middleware.ts`, `apps/server/src/routes/auth.routes.ts`, `apps/server/src/index.ts`, `apps/web/src/lib/api.ts`, `apps/web/src/pages/LoginPage.tsx`, `apps/web/src/App.tsx`
  * **Depends on:** `1.2`
  * **Verify:** Run `pnpm dev`, open `https://localhost:5173`, verify redirect to `/login`, test wrong password (`401` crimson error), then sign in and reach the empty authenticated shell.

- [x] **1.4 Vertical Slice — GitHub Workspace Clone & Horizontal Tabs**
  * **Build:** Implement `git.service.ts` (`git clone` into `${WORKSPACES_DIR}/<slug>`, `PLAN.md` detection), `GET /api/v1/workspaces`, `POST /api/v1/workspaces`, `PATCH /api/v1/workspaces/:id` (PAT management), `DELETE /api/v1/workspaces/:id`, `workspace-store.tsx`, `TopWorkspaceBar.tsx`, `LeftSidebar.tsx`, and `CloneRepoModal.tsx`.
  * **Status:** Use public `GET /api/v1/health` for the `Docker OK` badge and admin-only `GET /api/v1/system` for the VPS hostname and SSD usage.
  * **Files:** `apps/server/src/services/git.service.ts`, `apps/server/src/routes/workspaces.routes.ts`, `apps/web/src/store/workspace-store.tsx`, `apps/web/src/pages/WorkspacePage.tsx`, `apps/web/src/components/layout/TopWorkspaceBar.tsx`, `apps/web/src/components/layout/LeftSidebar.tsx`, `apps/web/src/components/modals/CloneRepoModal.tsx`, `apps/server/src/routes/system.routes.ts`
  * **Depends on:** `1.3`
  * **Verify:** Click `+ Clone Repo` in browser, clone a public GitHub repo, and confirm it appears as a horizontal tab and in `${WORKSPACES_DIR}/<slug>`. Verify credential addition, rotation and removal expose only `has_github_pat`. Check that health returns only `{"status":"ok"}` and system metrics require login.

**Phase 1 Definition of Done:**
* App runs locally via `pnpm dev` (Hono + Vite proxy).
* Admin can log in, stay authenticated via `HttpOnly` cookie, and clone a real GitHub repo onto disk via the UI.
* `pnpm -r typecheck` passes cleanly.

---

## Phase 2: Core Agent Loop, 6 Sandboxed Tools & Streaming UI (Tue, Dec 15)

*Goal: Ship the complete autonomous coding loop—providers, sessions, 6 sandboxed tools, and live streaming execution in the browser.*

- [x] **2.1 Vertical Slice — Providers & Sessions Management**
  * **Build:** Implement `GET /api/v1/providers`, `POST /api/v1/providers`, `PATCH /api/v1/providers/:id`, `DELETE /api/v1/providers/:id` (encrypted API keys) and `GET /api/v1/sessions`, `POST /api/v1/sessions`, `GET /api/v1/sessions/:id`, `PATCH /api/v1/sessions/:id`, `DELETE /api/v1/sessions/:id`, wired to `ModelProviderModal.tsx` (with Reasoning Effort selector) and `LeftSidebar.tsx` session accordion + live search. Keep Rename and Delete on the session menu and connect Export in 3.3. Follow `docs/API.md` §3.4 for model selection.
  * **Files:** `apps/server/src/routes/providers.routes.ts`, `apps/server/src/routes/sessions.routes.ts`, `apps/web/src/components/modals/ModelProviderModal.tsx`, `apps/web/src/components/layout/LeftSidebar.tsx`, `apps/web/src/components/layout/WorkspaceSubHeader.tsx`
  * **Depends on:** `1.4`
  * **Verify:** Save a Fireworks Nexus API key in `ModelProviderModal`, create a new session in the sidebar, rename it, and confirm `has_api_key: true` with no plaintext key in network responses. Check provider-only changes select `provider.default_model`, blank IDs fail, built-in catalogs are enforced where applicable and custom/BYOK models accept non-empty trimmed IDs.

- [x] **2.2 Sandboxed 6-Tool Engine & Unit Tests**
  * **Build:** Implement `sandbox.ts` (canonical path-jail, 4-tier VPS permission checks, destructive command denylist) and the 6 locked tools (`list_files`, `read_file`, `write_file`, `search_code`, `run_command`, `git_diff`) with the exact parameter schemas, caps and timeouts in `PRD.md` §4. Keep unprovisioned modes disabled and require server-side confirmation for elevated operations.
  * **Files:** `apps/server/src/agent/tools/sandbox.ts`, `apps/server/src/agent/tools/list-files.ts`, `apps/server/src/agent/tools/read-file.ts`, `apps/server/src/agent/tools/write-file.ts`, `apps/server/src/agent/tools/search-code.ts`, `apps/server/src/agent/tools/run-command.ts`, `apps/server/src/agent/tools/git-diff.ts`, sandbox and tool unit tests, `docs/TESTING.md` (test strategy and runner configuration)
  * **Depends on:** `1.2`
  * **Verify:** Run `pnpm --filter server test`; verify unit tests pass for the full `docs/FEATURES.md` Feature 4 safety matrix, including both sides of each limit, protected paths and permission decisions.

- [x] **2.3 Vertical Slice — Streaming Chat Orchestrator & Agent Canvas**
  * **Build:** Validate `UIMessage[]` from `@ai-sdk/react` and await `convertToModelMessages()` before `streamText()` in `orchestrator.ts`. Wire `POST /api/v1/chat` using `createOpenAICompatible` (`includeUsage: true`) and `createUIMessageStreamResponse`, persisting `messages`, `runs`, and `tool_calls` to SQLite. Build `AgentFeed.tsx`, `ToolCallCard.tsx`, `FloatingComposer.tsx`, and `PermissionSelector.tsx` using `@ai-sdk/react` `useChat()`. Handle `POST /api/v1/runs/:id/approvals` and the confirmation prompt per `docs/API.md` §3.6.
  * **Files:** `apps/server/src/agent/prompts.ts`, `apps/server/src/agent/orchestrator.ts`, `apps/server/src/routes/chat.routes.ts`, `apps/web/src/components/canvas/AgentFeed.tsx`, `apps/web/src/components/canvas/ToolCallCard.tsx`, `apps/web/src/components/composer/FloatingComposer.tsx`, `apps/web/src/components/composer/PermissionSelector.tsx`
  * **Depends on:** `2.1`, `2.2`
  * **Verify:** Send a prompt in the browser to a cloned repo using Fireworks Nexus; watch live `Read File`, `Shell`, and `Edit File` cards stream in real time, verify the Stop button aborts a run, and confirm the top `tok/s` pill updates. Verify rejection, disconnect and stale approval cannot execute a pending call.

**Phase 2 Definition of Done:**
* A user can prompt the agent from the browser, watch it autonomously read files, edit code, and run shell commands inside `${WORKSPACES_DIR}/<slug>`, and see live `tok/s` telemetry.
* All sandbox security unit tests pass.

---

## Phase 3: Integrations — Diff Viewer, PR Shipper, `/next` Mode & Drawers (Wed, Dec 16)

*Goal: Complete all Startup-ready developer workflows—inline git diffs, one-click GitHub PRs, `/next` `PLAN.md` execution, and telemetry/files drawers.*

- [x] **3.1 Vertical Slice — Live Git Diff & One-Click GitHub PR Shipper**
  * **Build:** Implement `GET /api/v1/workspaces/:id/diff` and `POST /api/v1/workspaces/:id/pr` (revalidate combined `snapshot_id`, branch, stage reviewed contents, commit, push via encrypted PAT, GitHub REST PR creation, insert into `pull_requests`), wired to inline collapsible `DiffViewerCard.tsx` with `Commit & Open PR` button.
  * **Review:** Cap the browser preview at 250 KB after auto-collapsing known lockfiles (`pnpm-lock.yaml`, `package-lock.json`, `Cargo.lock`). Bind `snapshot_id` to the workspace, HEAD, complete reviewed file list and full content hashes, including collapsed files. Keep the 50 KB limit on the LLM's `git_diff` tool. Read paginated PR history from `GET /api/v1/workspaces/:id/prs` using `idx_pull_requests_workspace`.
  * **Files:** `apps/server/src/services/git.service.ts`, `apps/server/src/routes/workspaces.routes.ts`, `apps/web/src/components/canvas/DiffViewerCard.tsx`, `apps/server/src/db/queries.ts`
  * **Depends on:** `2.3`
  * **Verify:** Let the agent edit a file in a test GitHub repo, inspect the solid green/cherry unified diff in the feed, click `Commit & Open PR`, and confirm a real PR opens on GitHub. Verify a large collapsed lockfile can ship and that the resulting PR appears in history. Changing its contents invalidates the snapshot. Stale or genuinely truncated previews cannot ship.

- [x] **3.2 Vertical Slice — `/next` `PLAN.md` Parser & VPS Files Drawer**
  * **Build:** Implement `plan.service.ts`, `GET /api/v1/workspaces/:id/files`, and `GET /api/v1/workspaces/:id/plan`, wired to `VpsFilesDrawer.tsx` (`Changed on VPS` + `Execute /next Slice` button) and `/next` prompt injection in `prompts.ts`.
  * **Files:** `apps/server/src/services/plan.service.ts`, `apps/server/src/routes/workspaces.routes.ts`, `apps/server/src/agent/prompts.ts`, `apps/web/src/components/drawers/VpsFilesDrawer.tsx`
  * **Depends on:** `2.3`
  * **Verify:** Open a repo containing `PLAN.md`, open the VPS Files Drawer, click `Execute /next Slice`, and confirm the agent targets the first unchecked task.

- [x] **3.3 Vertical Slice — Context & Telemetry Inspector Drawer + JSON Export**
  * **Build:** Implement `GET /api/v1/sessions/:id/export` and wire `ContextDrawer.tsx` (circular usage ring from the latest context size and model capacity, provider/model, cache tokens, session cost, raw message log table, and `Export JSON` download). Share the export endpoint with the session menu.
  * **Files:** `apps/server/src/routes/sessions.routes.ts`, `apps/web/src/components/drawers/ContextDrawer.tsx`, `apps/web/src/components/layout/WorkspaceSubHeader.tsx`
  * **Depends on:** `2.3`
  * **Verify:** Click the circular Context Ring in the sub-header, confirm live token/cost metrics match SQLite `runs`, and download a valid session JSON export.

**Phase 3 Definition of Done:**
* Full end-to-end loop works in the browser: **Clone → `/next` Edit & Test → Inspect Diff → Open GitHub PR → Export Telemetry**.
* Every screen and drawer matches `DESIGN.md` (zero neon glows, zero glassmorphism, all 6 component states).

---

## Phase 4: Rest Day & Light Hardening (Thu, Dec 17 — Buildathon Rest Day)

*Goal: Official Buildathon rest day. Only light, optional bug triage if needed.*

- [x] **4.1 Optional Edge-Case Triage & Accessibility Pass**
  * **Build:** Verify keyboard navigation (`Escape` closes modals/drawers, `Enter` submits composer, `Ctrl+K` focuses search), large diff truncation, and clean error toasts (`role="alert"`) on rate-limit or upstream `502` errors.
  * **Files:** `apps/web/src/components/composer/FloatingComposer.tsx`, `apps/web/src/components/canvas/DiffViewerCard.tsx`, `apps/server/src/agent/tools/git-diff.ts`
  * **Depends on:** `3.1`, `3.2`, `3.3`
  * **Verify:** Complete a full keyboard-only pass and simulate an invalid API key to confirm graceful crimson toast recovery without losing composer text.

**Phase 4 Definition of Done:**
* No known crashers or unhandled promise rejections; UI passes WCAG AA contrast and keyboard focus checks.

---

## Phase 5: VPS Docker Packaging & Live Deployment (Fri, Dec 18 — Submissions Open)

*Goal: Package Mothership Code into a hardened 2-service Docker Compose stack and deploy live on a Linux VPS with Caddy Auto-HTTPS.*

- [x] **5.1 Production Multi-Stage Dockerfile & Static SPA Serving**
  * **Build:** Configure Hono to serve `apps/web/dist` in production, write multi-stage non-root `Dockerfile` (Node 22 + `git` + `ripgrep`), `docker-compose.yml` (`cap_drop: [ALL]`, `no-new-privileges:true`), and `Caddyfile`. Use `GET /api/v1/health` for the Docker healthcheck.
  * **Files:** `Dockerfile`, `docker-compose.yml`, `Caddyfile`, `apps/server/src/index.ts`
  * **Depends on:** `3.3`
  * **Verify:** Run `docker compose up --build` locally, use the local Caddy HTTPS configuration with a trusted development certificate, open `https://localhost`, and run a full Clone → Chat → Diff flow inside the container.

- [ ] **5.2 Live Linux VPS Deployment & Judge Demo Prep**
  * **Build:** Deploy `mother-ship-code` to Linux VPS under `https://mothership.zvirox.in`, verify Caddy Let's Encrypt SSL, configure Fireworks Nexus + Climin AI presets, and preload 2 clean public demo repos with `PLAN.md`.
  * **Files:** VPS `.env` (not committed), `docs/SETUP.md`, `docs/DEBUGGING.md` (deployment troubleshooting)
  * **Depends on:** `5.1`
  * **Verify:** Open `https://mothership.zvirox.in` in an incognito browser, sign in, run `/next` on a preloaded repo, and verify streaming speed and HTTPS stability. On a dedicated test repository with an authorized PAT, review the live diff and use `Commit & Open PR`. Verify the pushed commit matches the preview, the GitHub PR opens and `pull_requests` records it.

**Phase 5 Definition of Done:**
* Live HTTPS instance is running cleanly on a Linux VPS via `docker compose up -d`.
* Container runs as non-root with persistent `/app/data` and `/workspaces` volumes.
* A live end-to-end GitHub PR test passes over HTTPS.

---

## Phase 6: Polish, Demo Video & Buildathon Submission (Sat, Dec 19 – Sun, Dec 20)

*Goal: Finalize documentation, record a crisp 90-second demo video, and submit on HackerSquad ahead of the Monday deadline.*

- [ ] **6.1 Final README & Quickstart Documentation**
  * **Build:** Write root `README.md` with architecture overview, 1-command VPS `docker compose up -d` guide, Fireworks Nexus & Climin AI setup, and screenshots.
  * **Files:** `README.md`, `docs/SECURITY.md`
  * **Depends on:** `5.2`
  * **Verify:** Follow `README.md` from scratch on a clean directory to confirm every command is accurate.

- [ ] **6.2 90-Second Demo Video & HackerSquad Submission**
  * **Build:** Record a 90-second video showing Mothership Code on the live VPS: cloning a GitHub repo from the browser, running `/next` at ultra-fast Fireworks Nexus speed, inspecting the live diff, and opening a real GitHub PR. Submit on HackerSquad (Startup Track).
  * **Files:** `docs/MARKETING.md` (submission copy & demo script)
  * **Depends on:** `6.1`
  * **Verify:** Submission confirmed on HackerSquad well before **Monday, Dec 21, 2026 at 07:59 UTC (1:29 PM IST)**.

**Phase 6 Definition of Done:**
* Public GitHub repo (`https://github.com/climin-ai/mother-ship-code`) is clean, documented, and reproducible.
* Live VPS demo URL, demo video, and HackerSquad Startup Track submission are complete before the deadline.

---

> The audit below is tracked here so `/next` can execute it one task at a time.
> It was supplied as `fix.md` and is kept verbatim.

## Audit fixes (fix.md)

* **Source:** audit of `climin-ai/mother-ship-code` @ `f92996f` (15 Dec 2026), checked against `PLAN.md`, `PRD.md`, `ARCHITECTURE.md`, `docs/FEATURES.md`.
* **Deadline:** Mon, Dec 21, 2026 at 07:59 UTC (1:29 PM IST). VPS deploy (`PLAN.md` 5.2) is Fri, Dec 18, so Phase A must land before it.
* **Format:** same as `PLAN.md` (`## Phase`, `- [ ]`, `Verify:`), so `/next` can execute this file one task at a time.
* **Evidence tags:** **[ran]** reproduced by executing code. **[read]** found by reading code only. **[confirm]** my reading of a library API that must be checked on the wire.
* **AGENTS.md rule 3:** tasks marked **PRD change** conflict with a locked spec. Update the named doc first, or skip the task. Do not work around it.
* **Not verified in the audit:** the Docker image (no daemon in the audit sandbox), a real GitHub PR with a PAT, a real LLM provider.

---

## Phase A: Demo-critical (before the Dec 18 deploy)

- [x] **A1 Stop leaking server secrets into the agent shell** (S1, [ran], HIGH)
  * **Problem:** `run-command.ts:35` spawns `sh` with `env: { ...process.env }`. Through the real server, `env | grep -c '^MOTHERSHIP_'` returned `3` (encryption key, JWT secret, admin password). The shell runs as the server user and can read `mothership.db`, so it can decrypt every stored API key and PAT and forge an admin cookie. This breaks PRD §4 ("never expose the application database, credentials…").
  * **Also [read]:** Docker sets `NODE_ENV=production` and `PORT=3000`. Both leak into the shell. `NODE_ENV=production` makes `npm install` / `pnpm install` skip devDependencies in cloned repos, and `PORT=3000` collides with dev servers started by the agent.
  * **Build:**
    1. In `config.ts`, after `loadConfig()` has copied the values, run `delete process.env.MOTHERSHIP_ADMIN_PASSWORD`, `MOTHERSHIP_ENCRYPTION_KEY`, `MOTHERSHIP_JWT_SECRET`. Confirm `crypto.ts` and `auth` read from `config`, not `process.env`.
    2. In `run-command.ts`, replace the spread with an allowlist:
       ```ts
       const SHELL_ENV_ALLOWLIST = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TERM', 'TZ', 'CI'] as const;
       function shellEnv(): NodeJS.ProcessEnv {
         const env: NodeJS.ProcessEnv = { GIT_TERMINAL_PROMPT: '0' };
         for (const key of SHELL_ENV_ALLOWLIST) if (process.env[key]) env[key] = process.env[key];
         return env;
       }
       ```
       Do not pass `NODE_ENV`, `PORT`, `DATA_DIR`, `WORKSPACES_DIR`, `WEB_DIST_DIR`.
  * **Files:** `apps/server/src/config.ts`, `apps/server/src/agent/tools/run-command.ts`, `apps/server/src/agent/tools/__tests__/tools.test.ts`
  * **Verify:** new test sets `process.env.MOTHERSHIP_ENCRYPTION_KEY = 'x'` and `NODE_ENV=production`, runs `env` through `executeRunCommand`, and asserts the output contains no `MOTHERSHIP_`, `NODE_ENV` or `PORT`. `pnpm --filter server test` passes. Re-run the mock-LLM `env | grep -c '^MOTHERSHIP_'` scenario: result `0`.

- [x] **A2 Fix the PR shipping flow** (`diff.service.ts`, [ran against a local bare remote, GitHub API stubbed], HIGH for the demo)
  * **Problem 1 (stacked PRs):** after PR #1 the checkout stays on `feat-one`. PR #2 was sent with `base: "feat-one"` (observed bases `["main","feat-one"]`) because `base` is `current.branch`.
  * **Problem 2 (failed push strands the repo):** with the remote unreachable, `checkout -b` and `commit` had already run. The repo stayed on the new branch with the change committed locally, the working tree looked clean (so the UI hid the PR button), and a retry returned "Nothing to ship".
  * **Build:**
    1. Pass `baseBranch: workspace.default_branch` from `workspaces.routes.ts` into `shipPullRequest` and send it as the PR `base`.
    2. Wrap the mutating steps with rollback:
       ```ts
       const original = current.branch;
       let created = false, committed = false, pushed = false;
       try {
         await runGit(['checkout', '-b', input.branchName], { cwd });  created = true;
         await runGit(['add', '--', ...paths], { cwd });
         await runGit([... 'commit', '-m', msg], { cwd });              committed = true;
         await runGit([... 'push', 'origin', `HEAD:refs/heads/${input.branchName}`], { cwd }); pushed = true;
         /* GitHub REST call */
       } catch (error) {
         if (committed) await runGit(['reset', '--soft', 'HEAD~1'], { cwd });   // changes return to the index
         if (created) {
           await runGit(['checkout', original], { cwd });
           await runGit(['branch', '-D', input.branchName], { cwd });
         }
         if (pushed) { /* best effort: git push origin --delete <branch> so a retry can reuse the name */ }
         throw error;
       }
       await runGit(['checkout', input.baseBranch], { cwd });   // success: leave the checkout on the default branch
       ```
    3. Surface the pushed branch name in the error `details` if the GitHub call fails after a successful push.
  * **Files:** `apps/server/src/services/diff.service.ts`, `apps/server/src/routes/workspaces.routes.ts`, new `apps/server/src/services/__tests__/diff.service.test.ts`
  * **Verify:** permanent test using a local bare repo as `origin` and `vi.stubGlobal('fetch')` (the audit harness did exactly this). Assert: (a) two consecutive ships send `base` = default branch both times; (b) after a ship the checkout is on the default branch; (c) with a dead `origin`, `ship` rejects and afterwards `HEAD` is the original branch, `git status --porcelain` still lists the file, and `getDiff` returns `snapshot_id !== null`; (d) a retry after fixing `origin` succeeds with the same branch name. Then, on a dedicated test repo with a real PAT, open two PRs in a row.

- [x] **A3 Count all steps for tokens, tok/s and session totals** (`orchestrator.ts`, [ran], HIGH for the demo)
  * **Problem:** `onFinish` destructures `usage`, which in AI SDK v5 is the **last step only** (`ai@5.0.299`; the sum is `totalUsage`). A 3-step run at 1000 in / 50 out per step recorded `input 1000, output 50` (expected `3000 / 150`) and the session total was `1050`. tok/s is the headline metric for the Fireworks pitch and is under-reported. `cost_usd` is always `0`.
  * **Build:**
    1. Use `totalUsage` for `input_tokens`, `output_tokens`, `cache_read_tokens` and `addSessionUsage`. Keep the last step's `usage` for `context_tokens` (what is in the window now).
    2. tok/s: accumulate time spent in tool execution (including approval waits) in `executeTool`, then `tokens_per_sec = totalOutput / ((durationMs - toolMs) / 1000)` so shell time does not dilute model speed.
    3. Abort/failure path: use `streamText`'s `onAbort` / step results to record tokens already spent instead of zeros.
    4. Cost: optional. If wanted, add per-model prices to the catalog in `packages/shared/src/provider.schema.ts` and compute `cost_usd`. The spec does not define prices, so leave it at `0` unless you supply them.
  * **Files:** `apps/server/src/agent/orchestrator.ts`, `apps/server/src/agent/tools/index.ts` (if timing helpers move), `packages/shared/src/provider.schema.ts` (cost, optional)
  * **Verify:** re-run the mock-LLM scenario (3 steps × 1000/50): run row shows `input 3000`, `output 150`, `context_tokens` = last step's input + output, session `total_tokens` = `3150`. With a 2 s `sleep` tool step, tok/s must not drop by the tool's duration.

- [ ] **A4 Actually send Reasoning Effort to the model** ([ran])
  * **Problem:** the request body the server sent to the LLM contained only `model, messages, tools, tool_choice, stream, stream_options`. The Reasoning Effort selector in `ModelProviderModal` is cosmetic. `chat.routes.ts` never forwards `body.reasoning_effort` and `streamText` has no `providerOptions`.
  * **Build:** resolve `reasoning_effort = body.reasoning_effort ?? session.reasoning_effort`, pass it to `runAgentTurn`, and add `providerOptions: { <key>: { reasoningEffort } }` when the value is not `default`. **[confirm]** the key is `openaiCompatible` or the provider `name` (`'mothership'`) depending on the installed `@ai-sdk/openai-compatible`. Map `minimal` / `max` only where the provider supports them (see `docs/INTEGRATIONS.md`); otherwise clamp to `low` / `high`.
  * **Files:** `apps/server/src/routes/chat.routes.ts`, `apps/server/src/agent/orchestrator.ts`
  * **Verify:** mock LLM asserts the incoming body contains `reasoning_effort: 'high'` when the session is set to `high`, and does not contain it for `default`.

- [ ] **A5 Stop must really stop** (`run-command.ts`, `orchestrator.ts`, [ran], MEDIUM)
  * **Problem:** (a) the timeout runs `child.kill('SIGKILL')` on `sh` only. With `sleep 31337; echo done` and a short timeout, the `sleep` was still running afterwards. (b) `executeRunCommand` has no abort parameter: aborting mid-`sleep 41` marked the run `aborted` but left `sleep 41` running and the `tool_calls` row at `running` forever. This fails FEATURES F4: "Stop cleanly aborts the active stream and server process".
  * **Build:**
    1. Spawn with `detached: true` and kill the group: `process.kill(-child.pid!, 'SIGKILL')` in both the timeout and the abort path.
    2. Add `abortSignal?: AbortSignal` to `SandboxContext`; set it in `runAgentTurn`; `executeRunCommand` listens to it and returns `{ ok: false, output: 'Aborted by operator' }`.
    3. In `executeTool`, always call `completeToolCall` (try/finally). Use an existing status value, or add `aborted` to the enum together with `docs/DATABASE.md` and an idempotent migration (AGENTS.md rule).
    4. `failInterruptedRuns()` at boot should also close `tool_calls` still `running`.
  * **Files:** `apps/server/src/agent/tools/run-command.ts`, `apps/server/src/agent/tools/sandbox.ts`, `apps/server/src/agent/orchestrator.ts`, `apps/server/src/db/queries.ts`
  * **Verify:** unit test: `sleep 31337; echo done` with a 400 ms timeout leaves no `sleep 31337` process (`pgrep` empty). Mock-LLM scenario: abort the client at 3 s during `sleep 41`; run is `aborted`, tool call is not `running`, `pgrep -f 'sleep 41'` is empty.

- [ ] **A6 Enforce Build / Plan / Ask / `/next` on the server** ([ran] for Ask, [read] for `/next`)
  * **Problem:** `body.mode` is never read. In `ask` mode the mock agent created `zz_ask_mode_test.txt`. The server-side `planSlice` path in `prompts.ts` is never called (`chat.routes.ts:131` omits it). `/next` only works because `VpsFilesDrawer.tsx` builds the prompt text on the client, and the button fills the composer instead of submitting a run (PLAN 3.2 says it submits).
  * **Build:**
    1. `const mode = body.mode ?? session.mode;` pass it to `runAgentTurn`.
    2. `ask` and `plan`: run the tools with `ctx.mode = 'read_only'` regardless of the permission selector, and add a short prompt section (`ask`: answer, do not edit; `plan`: produce a plan, do not edit).
    3. `next`: call `readPlan(workspace.local_path).next_slice` on the server and pass it as `planSlice`. Remove the client-built prompt in `VpsFilesDrawer.tsx` and make "Execute /next Slice" call `submit('/next')` directly.
    4. Return a clear tool-blocked message (already exists for `read_only`) so the model adapts.
  * **Files:** `apps/server/src/routes/chat.routes.ts`, `apps/server/src/agent/orchestrator.ts`, `apps/server/src/agent/prompts.ts`, `apps/web/src/components/drawers/VpsFilesDrawer.tsx`, `apps/web/src/components/canvas/AgentWorkspace.tsx`
  * **Verify:** mock LLM in `ask` mode requests `write_file`: the tool result is `blocked` and no file exists. In a repo with `PLAN.md`, clicking the button submits a run whose system prompt (captured by the mock) contains the first unchecked task and its `Verify` command.

- [ ] **A7 Restore conversation history after reload or session switch** ([ran + read], HIGH)
  * **Problem:** `AgentWorkspace` is `key={activeSession.id}` and calls `useChat({ transport })` with no `messages`, so a fresh mount is empty. Simulating a reloaded tab (sending only the new prompt) gave the model 2 messages (system + prompt). Assistant turns are saved with `parts_json = null` (final text only), so even a hydrated history would lose tool calls and tool results.
  * **Build:**
    1. Persist the full assistant `UIMessage` (all parts) in `messages.parts_json` using `result.toUIMessageStream({ originalMessages: input.uiMessages, onFinish: ({ messages }) => … })`. Keep `content` as the plain-text copy for search and export.
    2. `GET /api/v1/sessions/:id` already returns messages; map rows to `UIMessage` (`id`, `role`, `parts`). Rows with `parts_json = null` become a single text part.
    3. In `AgentWorkspace`, fetch the session messages first and mount `useChat({ id: session.id, messages: initialMessages, transport })`.
  * **Files:** `apps/server/src/agent/orchestrator.ts`, `apps/server/src/routes/sessions.routes.ts`, `apps/web/src/components/canvas/AgentWorkspace.tsx`, `docs/API.md` (response shape, if it changes)
  * **Verify:** two turns in one session, then reload the page: the thread, including tool cards, is back. Mock LLM request for the third turn contains the first turn's tool call and tool result.

**Phase A Definition of Done:**
* `pnpm -r typecheck`, `pnpm test`, `pnpm build`, `pnpm lint` pass.
* The mock-LLM end-to-end script (login → clone → 3-step run → abort → reload) shows secrets hidden, correct token totals, no orphan processes, and history restored.

---

## Phase B: Container and VPS fitness (with PLAN 5.2)

- [ ] **B1 Give the runtime image a real toolchain** ([read], HIGH)
  * **Problem:** the runtime stage is `node:22-bookworm-slim` + `git`, `ripgrep`, `tini`. There is no `python3`, `make`, `g++`, `curl`, `pnpm`, `cargo` or `go`, the root filesystem is read-only, and the user is non-root, so the agent cannot install anything outside the workspace. Plain-npm JS repos work; pnpm (including this repo), Python, Rust, Go and native-module builds do not. **Not built or run in the audit**, so confirm with the commands below.
  * **Build:**
    1. In the runtime stage (as root, before `USER`): `apt-get install -y build-essential python3 python3-pip python3-venv curl jq unzip`, then `corepack enable && corepack prepare pnpm@12.28.0 --activate`.
    2. Writable caches: set `COREPACK_HOME`, `npm_config_cache`, `PIP_CACHE_DIR`, `XDG_CACHE_HOME` to a path on a volume (suggest `mothership_cache:/cache`). Today `HOME=/tmp` is a RAM-backed tmpfs that is wiped on restart.
    3. Optional extra toolchains behind a build arg (for example `ARG TOOLCHAINS=node,python`) so the image stays small by default.
  * **Files:** `Dockerfile`, `docker-compose.yml`
  * **Verify:** `docker compose build` then `docker compose run --rm app sh -c 'python3 --version && make --version && g++ --version && pnpm --version && curl --version'`. End to end: clone a small pnpm repo and have the agent run its tests.

- [ ] **B2 Make the shell timeout operator-configurable** (**PRD change**: PRD §4 locks 60 s)
  * **Problem:** installs, builds and test suites often exceed 60 s. They are killed mid-way (and, before A5, leave orphans and half-installed `node_modules`).
  * **Build:** update `PRD.md` §4 and `docs/FEATURES.md` first. Then add env `RUN_COMMAND_TIMEOUT_SECONDS` (default `60`, max `600`) read in `config.ts` and used by `TOOL_LIMITS`. Keep the 20 KB output cap. Do not add a model-controlled timeout argument (the tool parameter table is locked).
  * **Files:** `PRD.md`, `docs/FEATURES.md`, `.env.example`, `apps/server/src/config.ts`, `packages/shared/src/tools.schema.ts`
  * **Verify:** with `RUN_COMMAND_TIMEOUT_SECONDS=120`, `sleep 90; echo ok` succeeds. Values above 600 fail config validation at boot.

- [ ] **B3 Close the cheap shell and read gaps** (S2/S3, [ran]/[read], MEDIUM; short-term only, see C2 for the real fix)
  * **Problem:** `checkCommand` allows `rm -rf /app/data`, `rm -rf /workspaces/*` and `rm -rf --no-preserve-root /`. `read_file` can read any workspace `.env`, although `prompts.ts:33` tells the model it cannot. The shell read `/etc/passwd` and a sibling workspace's `.env`.
  * **Build:**
    1. Add denylist patterns for `--no-preserve-root` and for `rm`/`mv`/`chmod`/`chown` targeting `config.dataDir`, `config.workspacesDir` itself, or any path under `workspacesDir` that is not the active slug. Treat this as a backstop: `cd / && rm -rf app/data` still bypasses it.
    2. `read_file`: refuse `.env` and `.env.*` (allow `.env.example` / `.env.sample`), or change the prompt to say reads are allowed. Pick one so the prompt is true.
    3. Check that `PROTECTED_PATH_SEGMENTS` matching (`startsWith('.env.')`) does not block writes to `.env.example`.
  * **Files:** `apps/server/src/agent/tools/sandbox.ts`, `apps/server/src/agent/tools/read-file.ts`, `apps/server/src/agent/prompts.ts`, `apps/server/src/agent/tools/__tests__/sandbox.test.ts`
  * **Verify:** tests assert the three `rm` examples above are blocked, `rm -rf node_modules` in the workspace is still allowed, and `read_file .env` returns a blocked result.

- [ ] **B4 Approvals: fix the session id and add the missing tests** ([read], LOW)
  * **Problem:** `orchestrator.ts:89` sets `sessionId: ctx.workspaceRoot`. No test covers approval refusal, cancellation, stale decisions or replay, although FEATURES F4 requires them. `chat.routes.ts` rejects `extended_path` and `full_ssd` before streaming, so the approval path is unreachable today (acceptable per PRD, but then it should be tested at unit level).
  * **Build:** pass `input.session.id` into `buildToolSet`; add `approvals.test.ts` covering approve, reject, timeout-is-reject, wrong `runId`, and second use of the same `approval_id` (`CONFLICT`).
  * **Files:** `apps/server/src/agent/orchestrator.ts`, `apps/server/src/agent/approvals.ts`, new `apps/server/src/agent/__tests__/approvals.test.ts`
  * **Verify:** `pnpm --filter server test` passes with the new file.

- [ ] **B5 Commit the mock-LLM end-to-end script as a test**
  * **Build:** move the audit's mock OpenAI-compatible server and driver into `apps/server/src/__tests__/e2e.agent.test.ts` (or a `scripts/e2e.mjs` run by CI). It should use temp `DATA_DIR` / `WORKSPACES_DIR`, a local bare git repo instead of a GitHub clone, random secrets, and cover: login, provider, 3-step run, token totals, ask mode, abort, history. Document it in `docs/TESTING.md`.
  * **Verify:** one command (`pnpm --filter server test:e2e`) passes on a clean checkout without network access.

**Phase B Definition of Done:**
* The container builds, runs a pnpm and a Python repo's tests through the agent, and `docs/TESTING.md` lists the end-to-end test.

---

## Phase C: After the buildathon

- [ ] **C1 Detached, resumable runs** (**PRD change** + `docs/API.md`; new endpoints, possibly a new dependency, so ask first per AGENTS.md)
  * **Problem:** [ran] the only abort source is the request signal, so closing or backgrounding the tab (common on a phone) aborts the run. A cloud-first agent should keep running and let you re-attach.
  * **Build:** run the agent independent of the HTTP request; keep a per-run event buffer; add `GET /api/v1/chat/:sessionId/stream` that replays the buffer then continues live (client: `useChat({ id: session.id, resume: true })`); add explicit `POST /api/v1/runs/:id/abort` and make the Stop button call it. AI SDK v5 resumable streams use the `resumable-stream` package; a small in-memory buffer is enough for a single-process deployment.
  * **Verify:** start a long run, close the tab, reopen: the run continued and the feed reattaches mid-stream. Stop still aborts.

- [ ] **C2 Isolate command execution from the app and database** (**ARCHITECTURE change**)
  * **Problem:** [ran] the shell is only `cwd`-jailed and shares user, filesystem and container with the SQLite database and every workspace. A1 and B3 reduce the risk but cannot remove it.
  * **Build:** options, in order of effort: (a) a second compose service `runner` with only `/workspaces/<slug>` mounted, no secrets and no `/app/data`, called over an internal HTTP exec endpoint (do not expose the Docker socket); (b) `bwrap`/`nsjail` inside the container, which may need relaxed seccomp or user-namespace settings that conflict with `cap_drop: ALL` (**[confirm]**). Also consider egress limits for the runner so a prompt-injected repo cannot send data out.
  * **Verify:** from the agent shell, `cat /app/data/mothership.db`, `ls /workspaces/other-slug` and `env` all fail or show nothing.

- [ ] **C3 Context management** ([read], MEDIUM)
  * **Problem:** the whole history, including every tool result up to 50 KB, is resent at each step, and `stopWhen: stepCountIs(25)` ends long tasks mid-way.
  * **Build:** use `prepareStep` to replace tool results older than the last N steps with a short `[pruned]` marker when estimated input exceeds ~75 % of `context_limit`; add summarisation as a second stage; make the step cap an env value (`MAX_AGENT_STEPS`).
  * **Verify:** a scripted 40-step run stays under the model's `context_limit` and completes.

- [ ] **C4 Better editing tools** (**PRD change**: PRD §4 locks six tools)
  * **Problem:** [read] `write_file` rewrites whole files; there is no exact-string edit, glob, or todo tool. Whole-file rewrites cost tokens and risk dropping content on large files.
  * **Build:** after updating `PRD.md`, `tools.schema.ts` and the tool table, add `edit_file { path, old_string, new_string, replace_all? }` (fail if `old_string` is not unique). Optional later: `glob`, `todo`.
  * **Verify:** tests for unique match, no match, multiple matches, protected paths, and read-only mode.

- [ ] **C5 Use repo instructions and context chips** ([read], LOW)
  * **Problem:** `AGENTS.md` / `CLAUDE.md` in a cloned repo is not loaded into the system prompt, and `context_chips` (`@file`, `#skill`) are accepted by the API but ignored.
  * **Build:** append the repo's `AGENTS.md` (capped, e.g. 8 KB) to the system prompt; resolve `@file` chips through the same caps as `read_file` and prepend them to the user turn.
  * **Verify:** mock LLM request shows the `AGENTS.md` text and the chip file contents.

---

## Suggested order

1. A1 → A2 → A3 → A4 (small, and each is visible in the demo).
2. A5 → A6 → A7.
3. B1, then deploy (PLAN 5.2) and run a real repo.
4. B2–B5.
5. Phase C after submission.
