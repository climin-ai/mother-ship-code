# PLAN.md — Mothership Code Implementation Roadmap

* **Product:** Mothership Code (`https://github.com/climin-ai/mother-ship-code`)
* **Event:** Fireworks Ultra-fast Buildathon (Startup Track — Nexus Auto: Open & Closed Weights)
* **Build Window:** Monday, Dec 14 – Sunday, Dec 20, 2026
* **Final Submission Deadline:** Monday, Dec 21, 2026 at 07:59 UTC (1:29 PM IST)
* **Source of Truth:** `PRD.md`, `DESIGN.md`, `ARCHITECTURE.md`, `docs/DATABASE.md`, `docs/API.md`
* **Execution Rule:** Every phase builds **vertical slices** (schema → API → UI) so the application is runnable and testable end-to-end after every single phase.
* **Release roadmap:** `docs/FIX_AND_FEATURES.md` (approved 15 Dec 2026, release scope **Option A**). Phases D–R below implement its Part I; its Part II is the deferred backlog. `/next` reads this file from a workspace root, so this file remains the executable roadmap.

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

- **5.2 Live Linux VPS Deployment & Judge Demo Prep** — merged into **R2** in Phase R. The requirement is unchanged; it is tracked there so it is never executed twice.

**Phase 5 Definition of Done:**
* Live HTTPS instance is running cleanly on a Linux VPS via `docker compose up -d`.
* Container runs as non-root with persistent `/app/data` and `/workspaces` volumes.
* A live end-to-end GitHub PR test passes over HTTPS.

---

## Phase 6: Polish, Demo Video & Buildathon Submission (Sat, Dec 19 – Sun, Dec 20)

*Goal: Finalize documentation, record a crisp 90-second demo video, and submit on HackerSquad ahead of the Monday deadline.*

- [x] **6.1 Final README & Quickstart Documentation**
  * **Build:** Write root `README.md` with architecture overview, 1-command VPS `docker compose up -d` guide, Fireworks Nexus & Climin AI setup, and screenshots.
  * **Files:** `README.md`, `docs/SECURITY.md`
  * **Depends on:** `5.2`
  * **Verify:** Follow `README.md` from scratch on a clean directory to confirm every command is accurate.

- **6.2 90-Second Demo Video & HackerSquad Submission** — merged into **R3** in Phase R. The requirement is unchanged; it is tracked there so it is never executed twice.

**Phase 6 Definition of Done:**
* Public GitHub repo (`https://github.com/climin-ai/mother-ship-code`) is clean, documented, and reproducible.
* Live VPS demo URL, demo video, and HackerSquad Startup Track submission are complete before the deadline.

---

## Phase D: Critical fixes and release reliability (approved 15 Dec 2026)

*Goal: make `/next` trustworthy, keep the release security posture honest, and close the shipping and telemetry gaps before the Dec 18 deploy.*

- [x] **D1 Fix next-slice execution from the composer and Files drawer**
  * Priority: Critical
  * Build: The Files drawer sends `/next` as ordinary message text while the server injected a slice only for Next mode, so a Build-mode request reached the model without the actual `PLAN.md` task. Recognise an exact `/next` from the latest user message in Build or Next mode, resolve the slice server-side from the workspace plan, and refuse Ask and Plan with a clear message that a mode change is required. A missing or completed plan must not start a run.
  * Files: `apps/server/src/routes/chat.routes.ts`, `apps/server/src/services/plan.service.ts`, `apps/server/src/__tests__/e2e.agent.test.ts`, `apps/web/src/components/drawers/VpsFilesDrawer.tsx`, `apps/web/src/components/canvas/AgentWorkspace.tsx`
  * **Verify:** `pnpm --filter @mothership/server test:e2e`

- [x] **D2 Verify release security boundaries and document residual risks**
  * Priority: High
  * Build: The shell shares the application's user and container, so environment filtering is not execution isolation. Re-verify protected paths, shell environment filtering, permission enforcement and cancellation, keep elevated modes unavailable, and document the residual limits.
  * Files: `docs/SECURITY.md`, `docs/AUTH_SECURITY.md`, `VERIFICATION.md`
  * **Verify:** `pnpm --filter @mothership/server test:e2e`

- [x] **D2.1 Enforce deployment-level shell execution restrictions**
  * Priority: Critical — Release blocker
  * Build: Add an operator-controlled, server-enforced restriction for `run_command`. Shell execution is disabled by default and prohibited on the Buildathon production deployment. Preserve the six tools, permission modes, approval contracts and tool limits; support explicitly enabled isolated development environments; show the unavailable capability honestly in the UI and the agent context.
  * Depends on: D2
  * Verify: automated configuration, unit, integration and release container tests.
  * **Verify:** `pnpm --filter @mothership/server test:e2e`

- [x] **D3 Document safe native dependency approval**
  * Priority: Medium
  * Build: The command runner has no interactive stdin, so pnpm's interactive build approval cannot work through it. Document the pnpm 12 `allowBuilds` convention, require operator approval for dependency build scripts, and explain failed native installs in the agent response. This applies to explicitly enabled controlled development and test environments; the deployed instance has shell execution disabled by D2.1.
  * Files: `docs/TESTING.md`, `apps/server/src/agent/prompts.ts`, `pnpm-workspace.yaml`
  * **Verify:** `pnpm --filter @mothership/server test`

- [x] **D5 Guarantee reviewed changes match the shipped commit**
  * Priority: High
  * Build: A failed PR request after a successful push can leave a remote branch with no PR, and unrelated staged files can enter the commit. Keep full `snapshot_id` validation, reject unrelated staged changes, retain branch and commit details when PR creation fails after a push, and reconcile existing PRs before retrying.
  * Files: `apps/server/src/services/diff.service.ts`, `apps/server/src/routes/workspaces.routes.ts`, `docs/API.md`
  * **Verify:** `pnpm --filter @mothership/server test:e2e`

- [x] **D6 Preserve completed-step usage and report configured limits**
  * Priority: Medium
  * Build: Keep completed-step token usage after cancellation or upstream failure without double counting, use the configured command timeout in agent instructions, and distinguish unavailable pricing from a real zero-dollar cost.
  * Files: `apps/server/src/agent/orchestrator.ts`, `apps/server/src/agent/prompts.ts`, `apps/web/src/components/canvas/AgentFeed.tsx`
  * **Verify:** `pnpm --filter @mothership/server test:e2e`

## Phase E: Light mode and appearance

*Goal: Dark, Light and System appearance from the existing `DESIGN.md` tokens. No new palettes before submission.*

- [x] **E1 Finalize the existing Mothership light and dark themes**
  * Priority: High
  * Build: Dark stays the first-visit default, Light is explicit, System follows the operating system. Preserve cherry royal dark red, royal dark blue, the semantic status colours, Inter and JetBrains Mono, solid surfaces and the focus-ring rules. Additional presets stay deferred.
  * Files: `apps/web/src/index.css`, `DESIGN.md`
  * **Verify:** `pnpm --filter @mothership/web test`

- [x] **E2 Implement persistent appearance preferences**
  * Priority: High
  * Build: Store a validated preference in `localStorage`, tolerate unavailable or corrupted storage, apply the theme before first paint through a same-origin generated asset, keep the strict CSP, and listen for operating-system changes only in System mode.
  * Files: `apps/web/index.html`, `apps/web/src/lib/theme.ts`, `apps/web/src/main.tsx`
  * **Verify:** `pnpm --filter @mothership/web test`

- [x] **E3 Apply appearance tokens across every interface**
  * Priority: High
  * Build: Cover authentication, sidebar, composer, chat messages, markdown, code blocks, diff viewer, tool cards, drawers, dialogs, notifications and mobile layouts. Remove dark-only hardcoding that conflicts with the approved tokens.
  * Component accessibility:
    * Replace the insufficient 30% opacity focus indicators with accessible visible focus styles.
    * Preserve the required focus-ring thickness and offset.
    * Correct translucent or insufficient input boundaries.
    * Audit component-level colour opacity and hardcoded colours.
    * Verify hover, focus, disabled, loading and error states.
    * Correct semantic colour misuse.
    * Verify dialog and drawer separation in Light mode.
  * Mobile and responsive layout:
    * Verify representative viewport widths of 320, 375, 390, 430, 768, 1024 and 1440 CSS pixels.
    * The workspace canvas must remain usable at narrow widths.
    * The desktop sidebar must not permanently consume the mobile viewport or push the canvas off-screen.
    * Provide an appropriate collapsible or off-canvas sidebar on narrow screens using existing UI primitives.
    * Preserve desktop sidebar behaviour where space permits.
    * Keep navigation and workspace switching accessible.
    * Keep the composer and Send/Stop controls reachable.
    * Preserve access to model, mode and permission controls.
    * Prevent unintended page-level horizontal scrolling.
    * Allow contained horizontal scrolling for code blocks, terminal output and wide diffs.
    * Keep the top bar usable without clipped essential controls.
    * Keep drawers and dialogs within the available viewport.
    * Ensure modal content remains scrollable and dismissible.
    * Account for mobile viewport height, safe areas and the on-screen keyboard.
    * Preserve keyboard accessibility, logical focus behaviour and visible focus indicators.
    * Maintain accessible touch targets.
    * Verify both Light and Dark themes.
    * Verify no desktop layout regressions.
  * Files: `apps/web/src/components/`, `apps/web/src/pages/`
  * **Verify:** `pnpm -r typecheck` plus browser-based responsive and accessibility acceptance checks at the viewport widths above.

- [x] **E4 Add appearance controls to Settings**
  * Priority: High
  * Build: A Settings → Appearance group with Dark, Light and System. Changes apply immediately, survive reload, and are keyboard operable with AA contrast.
  * Files: `apps/web/src/components/settings/`, `apps/web/src/components/layout/LeftSidebar.tsx`
  * **Verify:** `pnpm --filter @mothership/web test`

## Phase F: Chat attachments MVP

*Goal: attach Markdown, text, code, CSV and screenshots, and have the agent read them. No seventh agent tool.*

- [x] **F0 Approve attachment specifications and dependencies**
  * Priority: High
  * Build: Update the named specifications before implementation: supported types, limits, storage layout, the attachment table, API surface, processing rules and the vision fallback. Dependency proposals (`sharp`, `file-type`) are evaluated here and require explicit approval before installation.
  * Files: `PRD.md`, `ARCHITECTURE.md`, `DESIGN.md`, `docs/API.md`, `docs/DATABASE.md`, `docs/AUTH_SECURITY.md`, `docs/SECURITY.md`, `docs/DEPENDENCIES.md`
  * **Verify:** `pnpm format:check`

- [x] **F1 Add session-scoped attachment storage**
  * Priority: High
  * Build: Store originals under `${DATA_DIR}/attachments/<session_id>/<attachment_id>/` outside the Git workspace, with an idempotent `attachments` migration, session and workspace ownership checks, and no absolute paths exposed to the model.
  * Files: `apps/server/src/db/migrations.ts`, `apps/server/src/services/attachments.service.ts`, `docs/DATABASE.md`
  * **Verify:** `pnpm --filter @mothership/server test`

- [x] **F2 Implement authenticated attachment endpoints**
  * Priority: High
  * Build: Upload, metadata, authorized raw content and delete, all admin-only with ownership validation and the documented size, count and session quotas. Reject oversized, unsupported, malformed and dangerous content.
  * Files: `apps/server/src/routes/attachments.routes.ts`, `docs/API.md`
  * **Verify:** `pnpm --filter @mothership/server test`

- [x] **F3 Normalize attachments before model access**
  * Priority: High
  * Build: Validate text encoding and reject binary disguised as text; enforce extraction and context limits with explicit truncation; validate image format, decode limits, downscale and strip metadata with processing timeouts.
  * Files: `apps/server/src/services/attachments.service.ts`
  * **Verify:** `pnpm --filter @mothership/server test`

- [x] **F4 Integrate attachments into the AI SDK message pipeline**
  * Priority: High
  * Build: Resolve authorized references, convert text to bounded context, resolve images to SDK file parts, check per-model vision capability (unknown models default to disabled), then convert and stream. Never accept external URLs or expose server paths. An uploaded `PLAN.md` must never trigger `/next`.
  * Files: `apps/server/src/agent/orchestrator.ts`, `apps/server/src/routes/chat.routes.ts`, `packages/shared/src/chat.schema.ts`
  * **Verify:** `pnpm --filter @mothership/server test:e2e`

- [x] **F5 Add file selection, drag-and-drop and screenshot paste**
  * Priority: High
  * Build: File picker, multiple files, drag-and-drop, clipboard image paste, upload progress, thumbnails, removal, retry, validation errors and mobile selection. Sending is blocked while an attachment is processing.
  * Files: `apps/web/src/components/composer/FloatingComposer.tsx`, `apps/web/src/components/composer/`
  * **Verify:** `pnpm --filter @mothership/web test`

- [x] **F6 Display persistent attachment cards in conversations**
  * Priority: High
  * Build: Filenames, sizes, types, authorized image previews, downloads, survival across reload, graceful handling of unavailable attachments, and an Attachments group in the Files drawer.
  * Files: `apps/web/src/components/canvas/AgentFeed.tsx`, `apps/web/src/components/drawers/VpsFilesDrawer.tsx`
  * **Verify:** `pnpm --filter @mothership/web test`

- [x] **F7 Implement attachment lifecycle management**
  * Priority: High
  * Build: Remove attachments with their session or workspace, clean abandoned uploads after the documented retention period, recover interrupted processing, enforce storage quotas, prevent cross-session references, keep contents out of logs, and explain what is sent to the provider.
  * Files: `apps/server/src/services/attachments.service.ts`, `apps/server/src/db/queries.ts`
  * **Verify:** `pnpm --filter @mothership/server test`

## Phase D: Release image (scheduled after Phase F)

- [x] **D4 Build and smoke-test the release image**
  * Priority: Critical
  * Build: Rebuild against the final release revision after the appearance and attachment work and repeat the smoke checks: clean build, Compose startup, health, admin auth, persistent storage, non-root execution, cloning, command execution, attachment upload, both themes, HTTPS and CSP. Record the image size, commit SHA and results.
  * Files: `VERIFICATION.md`, `Dockerfile`, `docker-compose.yml`
  * **Verify:** `docker compose build`

## Phase G: Launch readiness & UX polish

- [x] **G1 Welcome tour modal, wired sidebar navigation, Shipped PRs history, and code Copy button**
  * Priority: Critical
  * Build: Add a first-login Welcome & Feature Tour dialog with five cards, persisted dismissal, and Settings/WorkspaceDetails reopen entry points; wire sidebar Home and Automations `/next`; list Shipped PRs from `GET /api/v1/workspaces/:id/prs`; add Copy/Copied on fenced code blocks.
  * Files: `apps/web/src/lib/welcome-tour.ts`, `apps/web/src/components/modals/WelcomeTourDialog.tsx`, `apps/web/src/components/layout/LeftSidebar.tsx`, `apps/web/src/store/session-store.tsx`, `apps/web/src/components/canvas/WorkspaceDetails.tsx`, `apps/web/src/components/canvas/MarkdownText.tsx`, `apps/web/src/components/settings/SettingsDialog.tsx`, `apps/web/src/pages/WorkspacePage.tsx`, `apps/web/src/lib/api.ts`, `ARCHITECTURE.md`, `DESIGN.md`, `VERIFICATION.md`
  * **Verify:** `pnpm test`

- [x] **G2 Composer @file & / command palettes, + Add Provider UI, and live-verified Nexus Auto vision support**
  * Priority: Critical
  * Build: Add composer `@file` and `/` command palettes, a `+ Add Provider` UI, and live-verified Nexus Auto vision support.
  * Files: `apps/web/src/components/composer/FloatingComposer.tsx`, `apps/web/src/components/modals/ModelProviderModal.tsx`, `packages/shared/src/provider.schema.ts`
  * **Verify:** `pnpm test`

- [x] **G3 /compact session context handoff (POST /api/v1/sessions/:id/compact)**
  * Priority: Critical
  * Build: Implement `/compact` session context handoff via `POST /api/v1/sessions/:id/compact`.
  * Files: `apps/server/src/routes/sessions.routes.ts`, `apps/web/src/components/composer/FloatingComposer.tsx`
  * **Verify:** `pnpm test`

- [x] **G4 Remove unverified static models, fetch live provider /models, and add All/Free/Paid filters**
  * Priority: Critical
  * Build: Keep only verified `fireworks/auto` in the static catalog, accept fetched model IDs for any provider, add `GET /api/v1/providers/:id/models` with bounded live fetch and safe fallback, and update the provider modal with live model lists, Refresh, and All/Free/Paid filters.
  * Files: `packages/shared/src/provider.schema.ts`, `apps/server/src/services/provider-models.service.ts`, `apps/server/src/routes/providers.routes.ts`, `apps/web/src/lib/model-filters.ts`, `apps/web/src/components/modals/ModelProviderModal.tsx`, `docs/API.md`, `ARCHITECTURE.md`, `DESIGN.md`, `VERIFICATION.md`
  * **Verify:** `pnpm test`

- [x] **G5 IDE layout polish, read-only workspace file preview, full-pane Settings & About, and repo removal**
  * Priority: Critical
  * Build: Add a toggleable 28px IDE status bar with live/ready state, workspace@branch, changed-files shortcut, shell/permission badges and tok/s; add line-numbered syntax-tinted code blocks with Copy and wrap preference; add persisted Preferences wired to timeline width, long-message collapse and diff auto-expand; add `GET /api/v1/workspaces/:id/file?path=...` with the read_file path-jail/500-line/50 KB rules and a collapsible VPS Files tree with read-only preview and `@path` insertion; replace the Settings popup with a full-pane Settings & About workspace (Preferences, Appearance, Shortcuts, Providers, Models, Projects, Server & Security, About); add repository removal with optional `/workspaces` purge.
  * Files: `apps/server/src/services/files.service.ts`, `apps/server/src/routes/workspaces.routes.ts`, `apps/web/src/lib/preferences.ts`, `apps/web/src/lib/code-highlight.ts`, `apps/web/src/lib/file-tree.ts`, `apps/web/src/components/layout/StatusBar.tsx`, `apps/web/src/components/settings/SettingsDialog.tsx`, `apps/web/src/components/modals/RemoveWorkspaceDialog.tsx`, `apps/web/src/components/drawers/VpsFilesDrawer.tsx`, `apps/web/src/components/canvas/MarkdownText.tsx`, `apps/web/src/components/canvas/AgentFeed.tsx`, `apps/web/src/components/canvas/DiffViewerCard.tsx`, `apps/web/src/components/composer/FloatingComposer.tsx`, `apps/web/src/store/workspace-store.tsx`, `apps/web/src/pages/WorkspacePage.tsx`, `docs/API.md`, `DESIGN.md`, `ARCHITECTURE.md`, `VERIFICATION.md`
  * **Verify:** `pnpm test`

- [x] **G6 Visual polish pass for calmer IDE hierarchy and DESIGN.md §2.1/§5.6 alignment**
  * Priority: Critical
  * Build: De-duplicate Shell disabled between TopWorkspaceBar and StatusBar (compact 6px semantic dots, quiet VPS SSD mono text), group consecutive completed clean read-only tool calls into a collapsed hairline `<details>` batch with summary and target preview, calm compact read-only ToolCallCard rows, separate VpsFilesDrawer sections with hairlines and replace the royal PLAN.md Queue card with a neutral hairline card, and calm LeftSidebar active hierarchy with a 2px cherry indicator and plain mono `plan` label.
  * Files: `apps/web/src/components/layout/TopWorkspaceBar.tsx`, `apps/web/src/components/layout/StatusBar.tsx`, `apps/web/src/components/layout/LeftSidebar.tsx`, `apps/web/src/lib/feed-parts.ts`, `apps/web/src/components/canvas/AgentFeed.tsx`, `apps/web/src/components/canvas/ToolCallCard.tsx`, `apps/web/src/components/drawers/VpsFilesDrawer.tsx`, `apps/web/src/lib/__tests__/feed-parts.test.ts`, `apps/web/src/lib/__tests__/g6-ui.test.ts`, `apps/web/index.html`, `apps/web/public/csp-eval-guard.js`, `PLAN.md`, `DESIGN.md`, `VERIFICATION.md`
  * **Verify:** `pnpm test`

- [x] **G7 Smart Agent Loop, Prompt Caching, Repo `AGENTS.md` Auto-Loading & Snapshot-Bound Git Undo**
  * Priority: Critical
  * Build: Prune bulky old read-only/diff tool outputs from the model copy only (never persisted history); add a 3rd-identical-failure doom-loop circuit breaker with `doom_loop`; split the system prompt into a byte-stable static prefix and dynamic workspace/permission/mode/plan suffix with a bounded 16 KB/200-line root `AGENTS.md` loaded as untrusted guidance; add snapshot-bound `POST /api/v1/workspaces/:id/revert` for tracked, staged-new and untracked reviewed files with a quiet Discard changes confirmation in the diff card.
  * Files: `apps/server/src/agent/prune.ts`, `apps/server/src/agent/orchestrator.ts`, `apps/server/src/agent/prompts.ts`, `apps/server/src/services/files.service.ts`, `apps/server/src/services/diff.service.ts`, `apps/server/src/routes/workspaces.routes.ts`, `packages/shared/src/tools.schema.ts`, `packages/shared/src/workspace.schema.ts`, `apps/web/src/lib/api.ts`, `apps/web/src/components/canvas/DiffViewerCard.tsx`, `docs/API.md`, `ARCHITECTURE.md`, `VERIFICATION.md`
  * **Verify:** `pnpm test`

- [x] **C2 Isolated command execution (runner sidecar container)**
  * Priority: Critical — Unlocks production shell execution safely
  * Build: Add a zero-extra-dep standalone `runner` HTTP service (`dist/runner.js`) authenticated with `RUNNER_SHARED_SECRET` via timing-safe Bearer auth, strict Zod `/exec` schema, canonical workspace path-jail, command denylist, 20 KB cap, timeout and client-abort process-tree kill, and child env from the safe allowlist only. Run it as a separate hardened Compose sidecar sharing only `mothership_workspaces` and `mothership_cache` (never `mothership_data` or `MOTHERSHIP_*`/PAT/provider secrets), with `cap_drop: [ALL]`, `no-new-privileges:true`, `read_only: true`, non-root `10001:10001`, no published ports. Add `RUNNER_URL`/`RUNNER_SHARED_SECRET`/`RUNNER_SANDBOX` config, require both together, keep standalone production `RUN_COMMAND_ENABLED=true` refused, proxy `run_command` through the runner when configured, keep local spawn for dev/tests, and document the bwrap probe result honestly (`bwrap` failed under hardened Docker userns; `RUNNER_SANDBOX=off` default).
  * Files: `apps/server/src/runner/server.ts`, `apps/server/src/runner/index.ts`, `apps/server/src/agent/tools/sandbox-core.ts`, `apps/server/src/agent/tools/sandbox.ts`, `apps/server/src/agent/tools/run-command.ts`, `apps/server/src/config.ts`, `apps/server/src/agent/orchestrator.ts`, `apps/server/package.json`, `Dockerfile`, `docker-compose.yml`, `.env.example`, `PRD.md`, `ARCHITECTURE.md`, `docs/SECURITY.md`, `docs/SETUP.md`, `PLAN.md`, `VERIFICATION.md`
  * **Verify:** `pnpm --filter @mothership/server test:e2e`

- [x] **G8 Launch UI/UX polish, Option A split login and theme-aware logo**
  * Priority: High
  * Build: Add theme-aware `MothershipMark` (`/mothership-logo.png` Light, `/mothership-logo-dark.png` Dark, both 512×512); add persisted resizable `LeftSidebar` (`180–380px`, default `240px`, RTL-aware pointer/keyboard/double-click reset); dock right drawers in-flow on `lg+` while keeping anchored overlays below `lg`; widen the centred canvas (`Comfortable: max-w-[960px]`, `Wide: max-w-[1200px]`) with symmetric `px-6 sm:px-8` spacing across feed, diff, composer and workspace details; add a pure-CSS animated `Thinking…`/`Working…`/`Writing…` activity indicator derived from `useChat()` status and trailing assistant parts; redesign `LoginPage` as the Option A split screen with the login-only obsidian-to-cherry showcase mesh and the real single-admin password form (no fake OAuth); replace the login showcase orbital box with the interactive `cobe` WebGL globe (`components/ui/globe.tsx`) with horizontal drag rotation, global infrastructure markers, reduced-motion idle pause and no-WebGL fallback.
  * Files: `apps/web/public/mothership-logo-dark.png`, `apps/web/src/components/brand/MothershipMark.tsx`, `apps/web/src/components/ui/globe.tsx`, `apps/web/src/lib/preferences.ts`, `apps/web/src/components/layout/LeftSidebar.tsx`, `apps/web/src/pages/WorkspacePage.tsx`, `apps/web/src/components/drawers/SlideOverDrawer.tsx`, `apps/web/src/components/canvas/AgentFeed.tsx`, `apps/web/src/components/canvas/AgentWorkspace.tsx`, `apps/web/src/components/canvas/WorkspaceDetails.tsx`, `apps/web/src/components/composer/FloatingComposer.tsx`, `apps/web/src/lib/agent-activity.ts`, `apps/web/src/components/canvas/AgentActivityIndicator.tsx`, `apps/web/src/pages/LoginPage.tsx`, `apps/web/src/index.css`, `apps/web/src/lib/__tests__/preferences.test.ts`, `apps/web/src/lib/__tests__/agent-activity.test.ts`, `apps/web/src/lib/__tests__/g8-ui.test.ts`, `apps/web/src/lib/__tests__/globe.test.tsx`, `apps/web/package.json`, `pnpm-lock.yaml`, `DESIGN.md`, `ARCHITECTURE.md`, `PLAN.md`, `VERIFICATION.md`
  * **Verify:** `pnpm test`

- [x] **G9 Dual-Mode Workspace (Code Mode vs Chat Mode), docked Document Canvas and Markdown export**
  * Priority: High
  * Build: Add repo-free Chat Mode sessions (`kind: 'chat'`, nullable `workspace_id`, no workspace tools) alongside Code Mode; add migration `013_dual_mode_chat_sessions`; support `kind` on session create/list and chat/compact routes; add `buildChatSystemPrompt()`; add persisted Code/Chat switcher in LeftSidebar, Chat Sessions list, `ChatModeWelcome`, toolless Chat Mode composer/canvas, StatusBar/TopBar Chat Mode states, `Export .md` transcript download, docked Document Canvas (`Preview`/`Edit`, `PLAN.md`/`AGENTS.md`/`README.md`/`NOTES.md`, Copy/Export/Clear), and `Send to Document` on assistant replies and Markdown code blocks.
  * Files: `packages/shared/src/workspace.schema.ts`, `packages/shared/src/chat.schema.ts`, `apps/server/src/db/migrations.ts`, `apps/server/src/db/queries.ts`, `apps/server/src/routes/sessions.routes.ts`, `apps/server/src/routes/chat.routes.ts`, `apps/server/src/services/attachments.service.ts`, `apps/server/src/services/compact.service.ts`, `apps/server/src/agent/prompts.ts`, `apps/server/src/agent/orchestrator.ts`, `apps/web/src/lib/api.ts`, `apps/web/src/lib/chat-export.ts`, `apps/web/src/lib/document-draft.ts`, `apps/web/src/store/workspace-store.tsx`, `apps/web/src/store/session-store.tsx`, `apps/web/src/components/layout/LeftSidebar.tsx`, `apps/web/src/components/layout/TopWorkspaceBar.tsx`, `apps/web/src/components/layout/StatusBar.tsx`, `apps/web/src/components/layout/WorkspaceSubHeader.tsx`, `apps/web/src/components/canvas/ChatModeWelcome.tsx`, `apps/web/src/components/canvas/AgentWorkspace.tsx`, `apps/web/src/components/canvas/AgentFeed.tsx`, `apps/web/src/components/canvas/MarkdownText.tsx`, `apps/web/src/components/composer/FloatingComposer.tsx`, `apps/web/src/components/drawers/SlideOverDrawer.tsx`, `apps/web/src/components/drawers/DocumentDrawer.tsx`, `apps/web/src/pages/WorkspacePage.tsx`, `apps/server/src/db/__tests__/migrations.test.ts`, `apps/server/src/__tests__/e2e.agent.test.ts`, `apps/web/src/lib/__tests__/chat-export.test.ts`, `apps/web/src/lib/__tests__/g9-ui.test.ts`, `PRD.md`, `ARCHITECTURE.md`, `DESIGN.md`, `docs/DATABASE.md`, `docs/API.md`, `PLAN.md`, `VERIFICATION.md`
  * **Verify:** `pnpm test`

- [x] **G10 Markdown nested fences, per-row session delete and SSRF-hardened web_fetch tool**
  * Priority: High
  * Build: Fix Markdown fenced code block splitting for variable-length backtick/tilde fences and nested triple-backtick examples; add inline `Trash` delete buttons with a `Delete session?` confirmation dialog on every LeftSidebar session row in both Code Mode and Chat Mode (kind-safe active-session selection); add the 7th read-only tool `web_fetch { url }` with HTTP/HTTPS-only SSRF blocklists (private/loopback/link-local/CGNAT/cloud-metadata IPv4/IPv6 including IPv4-mapped), fail-closed all-answer DNS validation, pinned-IP connections, hop-by-hop redirect validation (max 5), 10s timeout, 2 MB raw cap, 50 KB output cap, HTML stripping, untrusted-external-data framing, and audit via migration `014_add_web_fetch_tool`; attach only `web_fetch` in Chat Mode (no open-ended search) and register it alongside the six workspace tools in Code Mode across all modes/permissions.
  * Files: `apps/web/src/lib/markdown.ts`, `apps/web/src/lib/__tests__/markdown.test.ts`, `apps/web/src/store/session-store.tsx`, `apps/web/src/components/layout/LeftSidebar.tsx`, `apps/web/src/components/canvas/ToolCallCard.tsx`, `apps/web/src/lib/feed-parts.ts`, `packages/shared/src/tools.schema.ts`, `apps/server/src/agent/tools/sandbox-core.ts`, `apps/server/src/agent/tools/web-fetch.ts`, `apps/server/src/agent/tools/index.ts`, `apps/server/src/agent/orchestrator.ts`, `apps/server/src/agent/prompts.ts`, `apps/server/src/agent/prune.ts`, `apps/server/src/db/migrations.ts`, `apps/server/src/agent/tools/__tests__/web-fetch.test.ts`, `apps/server/src/agent/__tests__/prompts.test.ts`, `apps/server/src/db/__tests__/migrations.test.ts`, `apps/server/src/__tests__/e2e.agent.test.ts`, `apps/web/src/lib/__tests__/g10-ui.test.ts`, `PRD.md`, `ARCHITECTURE.md`, `DESIGN.md`, `docs/DATABASE.md`, `docs/SECURITY.md`, `docs/API.md`, `PLAN.md`, `VERIFICATION.md`
  * **Verify:** `pnpm test`

## Phase R: Release verification and submission

- [x] **R1 Complete release regression testing**
  * Priority: Critical
  * Build: Run the full release gate and record it in `VERIFICATION.md`: typecheck, lint, unit tests, the end-to-end suite and the production build, then the final image and live HTTPS deployment checks.
  * Files: `VERIFICATION.md`
  * **Verify:** `pnpm -r typecheck`

- [x] **R2 Complete the live VPS deployment and judge demo prep (was 5.2)**
  * Priority: Critical
  * Build: Deploy to the Linux VPS under `https://mothership.zvirox.in` with Caddy Let's Encrypt, configure the Fireworks Nexus and Climin presets, preload two clean public demo repositories with a `PLAN.md`, and write the deployment and troubleshooting docs.
  * Files: VPS `.env` (not committed), `docs/SETUP.md`, `docs/DEBUGGING.md`
  * **Verify:** `docker compose up -d`
  * Manual acceptance: incognito sign-in, `/next` on a preloaded repository, streaming speed, HTTPS stability, live diff review, and a real `Commit & Open PR` whose pushed commit matches the preview and whose `pull_requests` row is recorded.
  * D2.1 acceptance: the deployed instance reports command execution disabled, a `run_command` request is refused without starting a process, application data stays out of reach through the disabled tool, the file tools and `/next` still work, elevated modes stay unavailable, and the operator has read the residual limitations.
  * Standing restrictions: trusted demonstration repositories only; disposable data; no production credentials; repository-scoped short-lived GitHub credentials; provider spending limits and rotation; no elevated filesystem access; prefer read-only walkthroughs.

- [x] **R3 Record the demo and submit on HackerSquad (was 6.2)**
  * Priority: Critical
  * Build: Record the 90-second demo on the live VPS at commit `b89eab5` (Phase G G1–G9 + C2, self-hosted Geist typography, the R1–R42 UI correction cycle, the final R3.3 Settings/Tour disclosure and keyboard-focus corrections, Slice G9 Code/Chat dual mode with docked Document Canvas and Markdown export, and Security A–B4 hardening plus dependency maintenance) — Welcome Tour, G8 workspace shell improvements (responsive tab strip, resizable sidebar, container-aware composer/diff layout, docked/overlay Files drawer, smart sticky auto-scroll, Option A responsive split login with an interactive silver-white globe with cherry markers, crisp `Code` wordmark, and theme-aware `MothershipMark` logo, with Dark and Light appearance support), G9 Code/Chat mode switcher, repo-free Chat Mode, per-session Document Canvas (Preview/Edit, presets, Copy, `Export .md`) and transcript Markdown export, clone, attach notes + screenshot with live-verified Nexus Auto vision, `/next` with grouped read-only tool batches and isolated C2 runner shell execution, `/compact`, snapshot-bound diff review with **Discard changes** and **Commit & Open PR** + Shipped PR history, `+ Add Provider` / live `/models` with `All / Free / Paid` filters, full-pane Settings & About, and Dark/Light themes — then submit on the HackerSquad Startup Track. The demo must be truthful about the hardened three-service stack: shell commands run only inside the isolated C2 runner sidecar (no `/app/data` or `MOTHERSHIP_*` secrets; sibling-workspace read scope documented in `docs/SECURITY.md`; verified runner mounts/tmpfs and `bwrap` namespace block under `RUNNER_SANDBOX=off`), never claim host-level access, and never show `.env`, API keys, cookies, PATs or `RUNNER_SHARED_SECRET`.
  * Files: `docs/MARKETING.md`
  * **Verify:** `pnpm test`
  * Manual acceptance: video, live URL and submission confirmed before Mon, Dec 21, 2026 at 07:59 UTC (1:29 PM IST).
  * Completed: Submitted on the HackerSquad Startup Track on Sat, 19 Dec 2026 at 05:42:11 GMT. Submission ID: `8d69ec12-41dd-4d15-a562-7666ba080c34`. Entry is locked; demo video and live URL confirmed.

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

- [x] **A1 Stop leaking server secrets into the agent shell**
  * **Evidence:** S1, [ran], HIGH.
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

- [x] **A2 Fix the PR shipping flow**
  * **Evidence:** `diff.service.ts`, [ran against a local bare remote, GitHub API stubbed], HIGH for the demo.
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

- [x] **A3 Count all steps for tokens, tok/s and session totals**
  * **Evidence:** `orchestrator.ts`, [ran], HIGH for the demo.
  * **Problem:** `onFinish` destructures `usage`, which in AI SDK v5 is the **last step only** (`ai@5.0.299`; the sum is `totalUsage`). A 3-step run at 1000 in / 50 out per step recorded `input 1000, output 50` (expected `3000 / 150`) and the session total was `1050`. tok/s is the headline metric for the Fireworks pitch and is under-reported. `cost_usd` is always `0`.
  * **Build:**
    1. Use `totalUsage` for `input_tokens`, `output_tokens`, `cache_read_tokens` and `addSessionUsage`. Keep the last step's `usage` for `context_tokens` (what is in the window now).
    2. tok/s: accumulate time spent in tool execution (including approval waits) in `executeTool`, then `tokens_per_sec = totalOutput / ((durationMs - toolMs) / 1000)` so shell time does not dilute model speed.
    3. Abort/failure path: use `streamText`'s `onAbort` / step results to record tokens already spent instead of zeros.
    4. Cost: optional. If wanted, add per-model prices to the catalog in `packages/shared/src/provider.schema.ts` and compute `cost_usd`. The spec does not define prices, so leave it at `0` unless you supply them.
  * **Files:** `apps/server/src/agent/orchestrator.ts`, `apps/server/src/agent/tools/index.ts` (if timing helpers move), `packages/shared/src/provider.schema.ts` (cost, optional)
  * **Verify:** re-run the mock-LLM scenario (3 steps × 1000/50): run row shows `input 3000`, `output 150`, `context_tokens` = last step's input + output, session `total_tokens` = `3150`. With a 2 s `sleep` tool step, tok/s must not drop by the tool's duration.

- [x] **A4 Actually send Reasoning Effort to the model**
  * **Evidence:** [ran].
  * **Problem:** the request body the server sent to the LLM contained only `model, messages, tools, tool_choice, stream, stream_options`. The Reasoning Effort selector in `ModelProviderModal` is cosmetic. `chat.routes.ts` never forwards `body.reasoning_effort` and `streamText` has no `providerOptions`.
  * **Build:** resolve `reasoning_effort = body.reasoning_effort ?? session.reasoning_effort`, pass it to `runAgentTurn`, and add `providerOptions: { <key>: { reasoningEffort } }` when the value is not `default`. **[confirm]** the key is `openaiCompatible` or the provider `name` (`'mothership'`) depending on the installed `@ai-sdk/openai-compatible`. Map `minimal` / `max` only where the provider supports them (see `docs/INTEGRATIONS.md`); otherwise clamp to `low` / `high`.
  * **Files:** `apps/server/src/routes/chat.routes.ts`, `apps/server/src/agent/orchestrator.ts`
  * **Verify:** mock LLM asserts the incoming body contains `reasoning_effort: 'high'` when the session is set to `high`, and does not contain it for `default`.

- [x] **A5 Stop must really stop**
  * **Evidence:** `run-command.ts`, `orchestrator.ts`, [ran], MEDIUM.
  * **Problem:** (a) the timeout runs `child.kill('SIGKILL')` on `sh` only. With `sleep 31337; echo done` and a short timeout, the `sleep` was still running afterwards. (b) `executeRunCommand` has no abort parameter: aborting mid-`sleep 41` marked the run `aborted` but left `sleep 41` running and the `tool_calls` row at `running` forever. This fails FEATURES F4: "Stop cleanly aborts the active stream and server process".
  * **Build:**
    1. Spawn with `detached: true` and kill the group: `process.kill(-child.pid!, 'SIGKILL')` in both the timeout and the abort path.
    2. Add `abortSignal?: AbortSignal` to `SandboxContext`; set it in `runAgentTurn`; `executeRunCommand` listens to it and returns `{ ok: false, output: 'Aborted by operator' }`.
    3. In `executeTool`, always call `completeToolCall` (try/finally). Use an existing status value, or add `aborted` to the enum together with `docs/DATABASE.md` and an idempotent migration (AGENTS.md rule).
    4. `failInterruptedRuns()` at boot should also close `tool_calls` still `running`.
  * **Files:** `apps/server/src/agent/tools/run-command.ts`, `apps/server/src/agent/tools/sandbox.ts`, `apps/server/src/agent/orchestrator.ts`, `apps/server/src/db/queries.ts`
  * **Verify:** unit test: `sleep 31337; echo done` with a 400 ms timeout leaves no `sleep 31337` process (`pgrep` empty). Mock-LLM scenario: abort the client at 3 s during `sleep 41`; run is `aborted`, tool call is not `running`, `pgrep -f 'sleep 41'` is empty.

- [x] **A6 Enforce Build / Plan / Ask / `/next` on the server**
  * **Evidence:** [ran] for Ask, [read] for `/next`.
  * **Problem:** `body.mode` is never read. In `ask` mode the mock agent created `zz_ask_mode_test.txt`. The server-side `planSlice` path in `prompts.ts` is never called (`chat.routes.ts:131` omits it). `/next` only works because `VpsFilesDrawer.tsx` builds the prompt text on the client, and the button fills the composer instead of submitting a run (PLAN 3.2 says it submits).
  * **Build:**
    1. `const mode = body.mode ?? session.mode;` pass it to `runAgentTurn`.
    2. `ask` and `plan`: run the tools with `ctx.mode = 'read_only'` regardless of the permission selector, and add a short prompt section (`ask`: answer, do not edit; `plan`: produce a plan, do not edit).
    3. `next`: call `readPlan(workspace.local_path).next_slice` on the server and pass it as `planSlice`. Remove the client-built prompt in `VpsFilesDrawer.tsx` and make "Execute /next Slice" call `submit('/next')` directly.
    4. Return a clear tool-blocked message (already exists for `read_only`) so the model adapts.
  * **Files:** `apps/server/src/routes/chat.routes.ts`, `apps/server/src/agent/orchestrator.ts`, `apps/server/src/agent/prompts.ts`, `apps/web/src/components/drawers/VpsFilesDrawer.tsx`, `apps/web/src/components/canvas/AgentWorkspace.tsx`
  * **Verify:** mock LLM in `ask` mode requests `write_file`: the tool result is `blocked` and no file exists. In a repo with `PLAN.md`, clicking the button submits a run whose system prompt (captured by the mock) contains the first unchecked task and its `Verify` command.

- [x] **A7 Restore conversation history after reload or session switch**
  * **Evidence:** [ran + read], HIGH.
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

- [x] **B1 Give the runtime image a real toolchain**
  * **Evidence:** [read], HIGH.
  * **Problem:** the runtime stage is `node:22-bookworm-slim` + `git`, `ripgrep`, `tini`. There is no `python3`, `make`, `g++`, `curl`, `pnpm`, `cargo` or `go`, the root filesystem is read-only, and the user is non-root, so the agent cannot install anything outside the workspace. Plain-npm JS repos work; pnpm (including this repo), Python, Rust, Go and native-module builds do not. **Not built or run in the audit**, so confirm with the commands below.
  * **Build:**
    1. In the runtime stage (as root, before `USER`): `apt-get install -y build-essential python3 python3-pip python3-venv curl jq unzip`, then `corepack enable && corepack prepare pnpm@12.28.0 --activate`.
    2. Writable caches: set `COREPACK_HOME`, `npm_config_cache`, `PIP_CACHE_DIR`, `XDG_CACHE_HOME` to a path on a volume (suggest `mothership_cache:/cache`). Today `HOME=/tmp` is a RAM-backed tmpfs that is wiped on restart.
    3. Optional extra toolchains behind a build arg (for example `ARG TOOLCHAINS=node,python`) so the image stays small by default.
  * **Files:** `Dockerfile`, `docker-compose.yml`
  * **Verify:** `docker compose build` then `docker compose run --rm app sh -c 'python3 --version && make --version && g++ --version && pnpm --version && curl --version'`. End to end: clone a small pnpm repo and have the agent run its tests.

- [x] **B2 Make the shell timeout operator-configurable**
  * **Evidence:** **PRD change**: PRD §4 locks 60 s.
  * **Problem:** installs, builds and test suites often exceed 60 s. They are killed mid-way (and, before A5, leave orphans and half-installed `node_modules`).
  * **Build:** update `PRD.md` §4 and `docs/FEATURES.md` first. Then add env `RUN_COMMAND_TIMEOUT_SECONDS` (default `60`, max `600`) read in `config.ts` and used by `TOOL_LIMITS`. Keep the 20 KB output cap. Do not add a model-controlled timeout argument (the tool parameter table is locked).
  * **Files:** `PRD.md`, `docs/FEATURES.md`, `.env.example`, `apps/server/src/config.ts`, `packages/shared/src/tools.schema.ts`
  * **Verify:** with `RUN_COMMAND_TIMEOUT_SECONDS=120`, `sleep 90; echo ok` succeeds. Values above 600 fail config validation at boot.

- [x] **B3 Close the cheap shell and read gaps**
  * **Evidence:** S2/S3, [ran]/[read], MEDIUM; short-term only, see C2 for the real fix.
  * **Problem:** `checkCommand` allows `rm -rf /app/data`, `rm -rf /workspaces/*` and `rm -rf --no-preserve-root /`. `read_file` can read any workspace `.env`, although `prompts.ts:33` tells the model it cannot. The shell read `/etc/passwd` and a sibling workspace's `.env`.
  * **Build:**
    1. Add denylist patterns for `--no-preserve-root` and for `rm`/`mv`/`chmod`/`chown` targeting `config.dataDir`, `config.workspacesDir` itself, or any path under `workspacesDir` that is not the active slug. Treat this as a backstop: `cd / && rm -rf app/data` still bypasses it.
    2. `read_file`: refuse `.env` and `.env.*` (allow `.env.example` / `.env.sample`), or change the prompt to say reads are allowed. Pick one so the prompt is true.
    3. Check that `PROTECTED_PATH_SEGMENTS` matching (`startsWith('.env.')`) does not block writes to `.env.example`.
  * **Files:** `apps/server/src/agent/tools/sandbox.ts`, `apps/server/src/agent/tools/read-file.ts`, `apps/server/src/agent/prompts.ts`, `apps/server/src/agent/tools/__tests__/sandbox.test.ts`
  * **Verify:** tests assert the three `rm` examples above are blocked, `rm -rf node_modules` in the workspace is still allowed, and `read_file .env` returns a blocked result.

- [x] **B4 Approvals: fix the session id and add the missing tests**
  * **Evidence:** [read], LOW.
  * **Problem:** `orchestrator.ts:89` sets `sessionId: ctx.workspaceRoot`. No test covers approval refusal, cancellation, stale decisions or replay, although FEATURES F4 requires them. `chat.routes.ts` rejects `extended_path` and `full_ssd` before streaming, so the approval path is unreachable today (acceptable per PRD, but then it should be tested at unit level).
  * **Build:** pass `input.session.id` into `buildToolSet`; add `approvals.test.ts` covering approve, reject, timeout-is-reject, wrong `runId`, and second use of the same `approval_id` (`CONFLICT`).
  * **Files:** `apps/server/src/agent/orchestrator.ts`, `apps/server/src/agent/approvals.ts`, new `apps/server/src/agent/__tests__/approvals.test.ts`
  * **Verify:** `pnpm --filter server test` passes with the new file.

- [x] **B5 Commit the mock-LLM end-to-end script as a test**
  * **Build:** move the audit's mock OpenAI-compatible server and driver into `apps/server/src/__tests__/e2e.agent.test.ts` (or a `scripts/e2e.mjs` run by CI). It should use temp `DATA_DIR` / `WORKSPACES_DIR`, a local bare git repo instead of a GitHub clone, random secrets, and cover: login, provider, 3-step run, token totals, ask mode, abort, history. Document it in `docs/TESTING.md`.
  * **Verify:** one command (`pnpm --filter server test:e2e`) passes on a clean checkout without network access.

**Phase B Definition of Done:**
* The container builds, runs a pnpm and a Python repo's tests through the agent, and `docs/TESTING.md` lists the end-to-end test.

---

## Deferred backlog — after Buildathon submission

> **Non-executable on purpose.** These use tables, not checkboxes, so `/next` can never select them. Full requirements and acceptance criteria are in `docs/FIX_AND_FEATURES.md` Part II. Nothing here is started before submission is confirmed.

### Phase C — existing deferred work

Recommended order: **C2 → C1 → C3 → C5 → C4**. C2 is the prerequisite for integrated browser execution.

> **G7/C2 note:** C3 tool-output pruning and C5 bounded `AGENTS.md` auto-loading shipped in G7; C2 isolated command execution shipped in Phase G (runner sidecar). Summarisation/configurable step caps and the remaining C3/C5 items stay deferred.

| ID | Feature | Acceptance requirement |
| :--- | :--- | :--- |
| C1 | Detached, resumable runs | A run survives a closed or backgrounded tab and re-attaches mid-stream; Stop still aborts. Needs a PRD + `docs/API.md` change first, and possibly the `resumable-stream` package. |
| C2 | Isolated command execution — **completed in Phase G (C2 runner sidecar)**; `RUNNER_SANDBOX=off` because bwrap namespaces are blocked under hardened Docker, documented in `docs/SECURITY.md` | The agent shell cannot read `/app/data` or application secrets; runner sidecar shares only workspaces/cache, never the Docker socket. |
| C3 | Context management — **G7 delivered old read-only/diff tool-output pruning**; summarisation and configurable step cap remain deferred | Bounded history: prune old tool results, then summarise; configurable step cap instead of a fixed 25. |
| C4 | Improved editing tools | Exact-string edit (and optionally glob/todo) after a PRD §4 change, with unique-match, no-match, protected-path and read-only tests. |
| C5 | Repository instructions and context chips — **G7 delivered bounded root `AGENTS.md` auto-loading**; `@file` chips resolve through read caps (G2) | The repository's `AGENTS.md` (capped) reaches the system prompt; `@file` chips resolve through the read caps. |

### Phase E+ — additional shadcn presets

Requires approved `PRD.md` and `DESIGN.md` palette amendments. Dark, Light and System for every preset; semantic status colours and focus rings preserved.

| Preset | Direction |
| :--- | :--- |
| Mothership | Existing cherry and royal blue |
| Zinc + Blue | Neutral professional |
| Slate + Violet | Cool developer theme |
| Stone + Orange | Warm neutral |
| Neutral + Green | Minimal productivity |
| Rose | Soft red |

### Phase F+ — advanced attachments

| ID | Feature | Processing |
| :--- | :--- | :--- |
| F8 | Folder attachments | Preserve relative paths; exclude protected paths, secrets, dependency and generated directories. |
| F9 | PDF | Bounded text extraction and page previews. |
| F10 | DOCX | Extract paragraphs and tables. |
| F11 | XLSX | Worksheets into bounded structured data. |
| F12 | Video | Metadata and sampled frames for vision models; audio transcription needs its own decision. |
| F13 | Archives | Controlled extraction with strict size and path limits. |
| F14 | Attachment editing | Explicit editable workspace copies or downloadable outputs. |

### Phase G — integrated browser testing

Prerequisites: C2 isolation, approved architecture and dependencies, verified image processing. Recommended: Playwright in an isolated browser execution environment, Chromium sandboxing preserved, fresh contexts, bounded resources, secrets kept out, managed processes terminated on cancellation.

| ID | Task |
| :--- | :--- |
| G1 | Provision the isolated Playwright and Chromium runtime. |
| G2 | Manage development-server startup, readiness and shutdown. |
| G3 | Add browser checks, screenshots and DOM inspection. |
| G4 | Integrate screenshots with vision-capable models. |
| G5 | Teach the agent the browser verification workflow. |
| G6 | Verify isolation, cleanup and resource enforcement. |

### Phase H — dedicated Mothership CLI

| ID | Task |
| :--- | :--- |
| H1 | TypeScript CLI package and secure authentication. |
| H2 | Workspace, provider, session, plan and diff commands. |
| H3 | Streaming chat and interactive approval handling. |
| H4 | Packaging, installation and SSH usage. |
| H5 | File attachments and resumable sessions. |

A separate interactive terminal or direct `!command` feature needs its own security review.

### Phase I — pricing and telemetry

| ID | Task |
| :--- | :--- |
| I1 | Configurable provider and model pricing, including custom rates. |
| I2 | Input, output and cached-token cost calculation. |
| I3 | Display unavailable pricing honestly; preserve historical assumptions. |
| I4 | Verify totals against known usage fixtures. |

---

## Active execution order

The parser selects the first unchecked `- [ ] **…**` task in file order, so this file's order **is** the queue.

1. **D1** → D2 → D3 → D5 → D6 — critical fixes and release reliability.
2. **E1** → E2 → E3 → E4 — appearance.
3. **F0** → F7 — attachments MVP.
4. **D4** — release image, after the feature work.
5. **R1** — regression gate, then **R2** (live deployment) and **R3** (demo and submission).
6. The deferred backlog above stays out of the queue until submission is confirmed.

Merge rule: R2 replaces the old 5.2 and R3 replaces the old 6.2. They are not duplicated.
