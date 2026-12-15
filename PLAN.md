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

- [ ] **3.1 Vertical Slice — Live Git Diff & One-Click GitHub PR Shipper**
  * **Build:** Implement `GET /api/v1/workspaces/:id/diff` and `POST /api/v1/workspaces/:id/pr` (revalidate combined `snapshot_id`, branch, stage reviewed contents, commit, push via encrypted PAT, GitHub REST PR creation, insert into `pull_requests`), wired to inline collapsible `DiffViewerCard.tsx` with `Commit & Open PR` button.
  * **Review:** Cap the browser preview at 250 KB after auto-collapsing known lockfiles (`pnpm-lock.yaml`, `package-lock.json`, `Cargo.lock`). Bind `snapshot_id` to the workspace, HEAD, complete reviewed file list and full content hashes, including collapsed files. Keep the 50 KB limit on the LLM's `git_diff` tool. Read paginated PR history from `GET /api/v1/workspaces/:id/prs` using `idx_pull_requests_workspace`.
  * **Files:** `apps/server/src/services/git.service.ts`, `apps/server/src/routes/workspaces.routes.ts`, `apps/web/src/components/canvas/DiffViewerCard.tsx`, `apps/server/src/db/queries.ts`
  * **Depends on:** `2.3`
  * **Verify:** Let the agent edit a file in a test GitHub repo, inspect the solid green/cherry unified diff in the feed, click `Commit & Open PR`, and confirm a real PR opens on GitHub. Verify a large collapsed lockfile can ship and that the resulting PR appears in history. Changing its contents invalidates the snapshot. Stale or genuinely truncated previews cannot ship.

- [ ] **3.2 Vertical Slice — `/next` `PLAN.md` Parser & VPS Files Drawer**
  * **Build:** Implement `plan.service.ts`, `GET /api/v1/workspaces/:id/files`, and `GET /api/v1/workspaces/:id/plan`, wired to `VpsFilesDrawer.tsx` (`Changed on VPS` + `Execute /next Slice` button) and `/next` prompt injection in `prompts.ts`.
  * **Files:** `apps/server/src/services/plan.service.ts`, `apps/server/src/routes/workspaces.routes.ts`, `apps/server/src/agent/prompts.ts`, `apps/web/src/components/drawers/VpsFilesDrawer.tsx`
  * **Depends on:** `2.3`
  * **Verify:** Open a repo containing `PLAN.md`, open the VPS Files Drawer, click `Execute /next Slice`, and confirm the agent targets the first unchecked task.

- [ ] **3.3 Vertical Slice — Context & Telemetry Inspector Drawer + JSON Export**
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

- [ ] **4.1 Optional Edge-Case Triage & Accessibility Pass**
  * **Build:** Verify keyboard navigation (`Escape` closes modals/drawers, `Enter` submits composer, `Ctrl+K` focuses search), large diff truncation, and clean error toasts (`role="alert"`) on rate-limit or upstream `502` errors.
  * **Files:** `apps/web/src/components/composer/FloatingComposer.tsx`, `apps/web/src/components/canvas/DiffViewerCard.tsx`, `apps/server/src/agent/tools/git-diff.ts`
  * **Depends on:** `3.1`, `3.2`, `3.3`
  * **Verify:** Complete a full keyboard-only pass and simulate an invalid API key to confirm graceful crimson toast recovery without losing composer text.

**Phase 4 Definition of Done:**
* No known crashers or unhandled promise rejections; UI passes WCAG AA contrast and keyboard focus checks.

---

## Phase 5: VPS Docker Packaging & Live Deployment (Fri, Dec 18 — Submissions Open)

*Goal: Package Mothership Code into a hardened 2-service Docker Compose stack and deploy live on a Linux VPS with Caddy Auto-HTTPS.*

- [ ] **5.1 Production Multi-Stage Dockerfile & Static SPA Serving**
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
