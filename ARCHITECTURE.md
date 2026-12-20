# ARCHITECTURE.md — Mothership Code

* **Product:** Mothership Code
* **Repository:** [https://github.com/climin-ai/mother-ship-code](https://github.com/climin-ai/mother-ship-code)
* **Source of Truth:** `PRD.md` & `DESIGN.md`
* **Deployment Model:** Single-admin, self-hosted Linux VPS (Docker Compose + Caddy Auto-HTTPS)

---

## 1. Chosen Tech Stack

Every tool is selected for high velocity, low VPS RAM overhead, and zero unnecessary glue code during the 7-day Buildathon.

| Layer | Technology | One-Line Reason |
| :--- | :--- | :--- |
| **Monorepo** | `pnpm` Workspaces + TypeScript | Fast installs and shared Zod schemas between frontend and backend with zero duplication. |
| **Frontend** | React + Vite + Tailwind CSS + shadcn/ui | Industry-standard SPA setup that maps directly to `DESIGN.md` tokens with fast HMR builds. |
| **AI Streaming UI** | Vercel AI SDK (`@ai-sdk/react`) | Native `useChat()` hook handles streaming text, tool-call cards, and run aborting out of the box. |
| **Backend** | Node.js 22 + Hono (TypeScript) | Ultralight web framework with native Web Standards `Request`/`Response` streaming for the AI SDK. |
| **LLM Client** | `@ai-sdk/openai-compatible` | Single unified adapter for Fireworks Nexus, Climin AI Gateway, and any custom OpenAI-compatible API. |
| **Database** | SQLite (`better-sqlite3`) | Zero external DB container, synchronous speed, and tiny RAM footprint on a 2–4 GB VPS. |
| **Validation & Crypto** | Zod + Node.js `crypto` (AES-256-GCM) | Runtime schema validation for the 7 agent tools and built-in zero-dependency encryption for API keys/PATs. |
| **Host Tools** | `git` CLI + `ripgrep` (`rg`) | Battle-tested native binaries for repo cloning, diffs, PR pushes, and millisecond code search. |
| **Hosting & SSL** | Docker Compose + Caddy 2 (`caddy:2-alpine`) | One-command VPS deployment (`docker compose up -d`) with automatic Let's Encrypt HTTPS. |

---

## 2. Complete Folder & File Structure

```text
mother-ship-code/
├── README.md                         # Quickstart, VPS deploy guide, and Buildathon overview
├── AGENTS.md                         # AI coding assistant rulebook
├── PRD.md                            # Product Requirements Document (source of truth)
├── DESIGN.md                         # Strict solid-color UI Design System (source of truth)
├── ARCHITECTURE.md                   # This system architecture specification
├── PLAN.md                           # Slice-by-slice Buildathon execution roadmap (/next compatible)
├── docker-compose.yml                # Caddy (auto-HTTPS) + Mothership app stack
├── Dockerfile                        # Multi-stage Node 22 non-root image (with git & ripgrep)
├── Caddyfile                         # Reverse proxy & TLS configuration
├── .gitignore                        # Exclude local secrets and generated files
├── .env.example                      # Required environment variables template
├── package.json                      # Root scripts (dev, build, typecheck, test, lint)
├── pnpm-workspace.yaml               # Workspace definition (packages/*, apps/*)
├── tsconfig.base.json                # Shared strict TypeScript compiler options
│
├── docs/                             # Planned project & engineering documentation
│   ├── PROJECT_OVERVIEW.md           # High-level vision, architecture summary, and roadmap
│   ├── SETUP.md                      # Local dev setup and Linux VPS Docker deployment guide
│   ├── HOSTING.md                    # VPS hosting options and deployment checklist
│   ├── AUTH_SECURITY.md              # Single-admin JWT cookie auth and AES-256-GCM key encryption
│   ├── SECURITY.md                   # VPS sandbox rules, path-jail, denylist, and container hardening
│   ├── API.md                        # REST & streaming endpoint contracts (/api/v1/*)
│   ├── DATABASE.md                   # SQLite schema (providers, workspaces, sessions, runs) & WAL setup
│   ├── FEATURES.md                   # Detailed specs for /next mode, 7 tools, diff viewer, and PR shipper
│   ├── INTEGRATIONS.md               # Fireworks Nexus, Climin AI Gateway, and GitHub PAT integrations
│   ├── MCP.md                        # Optional developer tooling outside the v1 agent
│   ├── TESTING.md                    # Unit, sandbox security, and end-to-end verification strategy
│   ├── DEBUGGING.md                  # VPS log inspection, stream troubleshooting, and common fixes
│   └── MARKETING.md                  # Startup Track positioning, demo script, and launch copy
│
├── packages/
│   └── shared/                       # Shared types and Zod schemas (no runtime side effects)
│       ├── package.json
│       ├── tsconfig.json
│       └── src/
│           ├── index.ts              # Barrel exports
│           ├── tools.schema.ts       # Zod schemas for the 7 agent tools
│           ├── provider.schema.ts    # Verified model defaults, vision opt-ins, pricing/model option schemas and effort levels
│           ├── workspace.schema.ts   # Workspace, session, PLAN.md slice, and permission enums
│           ├── attachment.schema.ts  # F0: attachment references, kinds, limits and upload rules
│           └── errors.schema.ts      # Standardized API error codes and response shapes
│
└── apps/
    ├── server/                       # Hono API, AI agent loop, 7-tool sandbox, SQLite
    │   ├── package.json
    │   ├── tsconfig.json
    │   └── src/
    │       ├── index.ts              # Hono entry point, middleware, and static SPA serving
    │       ├── config.ts             # Env var parsing and validation via Zod (incl. C2 RUNNER_URL/SECRET, D2.1 policy)
    │       ├── db/
    │       │   ├── client.ts         # better-sqlite3 connection (WAL mode enabled)
    │       │   ├── migrations.ts     # Idempotent CREATE TABLE startup migrations
    │       │   └── queries.ts        # Prepared statements for workspaces, sessions, providers, runs
    │       ├── auth/
    │       │   ├── middleware.ts     # HTTP-only JWT cookie verification middleware
    │       │   └── crypto.ts         # AES-256-GCM encrypt/decrypt for API keys and GitHub PATs
    │       ├── routes/
    │       │   ├── auth.routes.ts    # POST /api/v1/auth/login, POST /api/v1/auth/logout, GET /api/v1/auth/me
    │       │   ├── system.routes.ts  # Public GET /api/v1/health and admin GET /api/v1/system
    │       │   ├── workspaces.routes.ts # Clone, list, rotate PAT, delete repos, read PLAN.md/file preview, POST /revert, create PR, GET /api/v1/workspaces/:id/prs
    │       │   ├── sessions.routes.ts   # CRUD, /compact handoff & JSON export for chat sessions
    │       │   ├── providers.routes.ts  # Manage encrypted API keys, presets and GET /:id/models
    │       │   └── chat.routes.ts       # POST /api/v1/chat and POST /api/v1/runs/:id/approvals
    │       ├── runner/
    │       │   ├── index.ts          # C2 runner entrypoint: RUNNER_* env only, wipes shared secret at boot
    │       │   └── server.ts         # C2 authenticated /health + /exec, path-jail, denylist, caps, process-tree kill
    │       ├── agent/
    │       │   ├── orchestrator.ts   # UIMessage validation, convertToModelMessages(), streamText(), telemetry, G7 pruning/doom-loop breaker
    │       │   ├── prompts.ts        # G7 static/dynamic system prompt split, bounded AGENTS.md & /next PLAN.md slice injection
    │       │   ├── prune.ts          # G7: model-only pruning of bulky old read-only/diff tool outputs
    │       │   └── tools/
    │       │       ├── sandbox-core.ts # Shared canonical path-jail, command denylist, approval gates (server + runner)
    │       │       ├── sandbox.ts    # Server wrapper: configured roots + D2.1 deployment policy
    │       │       ├── list-files.ts # Tool 1: list_files
    │       │       ├── read-file.ts  # Tool 2: read_file (500-line / 50 KB cap)
    │       │       ├── write-file.ts # Tool 3: write_file (blocks .git & .env)
    │       │       ├── search-code.ts# Tool 4: search_code (ripgrep, 5s timeout, 50-hit cap)
    │       │       ├── run-command.ts# Tool 5: run_command (C2 runner proxy or local dev spawn; timeout + 20 KB cap)
    │       │       ├── git-diff.ts   # Tool 6: git_diff (read-only, 50 KB cap)
│       │       └── web-fetch.ts   # Tool 7: web_fetch (SSRF-safe read-only URL fetch, pinned DNS, 50 KB cap)
    │       └── services/
    │           ├── git.service.ts    # git clone, branch, commit, push, and GitHub PR API call
    │           ├── files.service.ts  # VPS file tree, G5 file preview + G7 bounded root AGENTS.md loader
    │           ├── diff.service.ts   # Snapshot-bound diff review, PR shipping + G7 snapshot-bound revert
    │           ├── compact.service.ts # G3: bounded transcript + /compact handoff summary
    │           ├── provider-models.service.ts # G4: live /models fetch, parse and safe fallback
    │           └── plan.service.ts   # PLAN.md checkbox parser for /next execution
    │
    └── web/                          # React + Vite + Tailwind + shadcn/ui + beUI agent components SPA
        └── src/components/
            ├── agents/               # beUI AI agent library (22 components; solid-token sanitized, pure-JS Shiki)
            ├── motion/               # beUI motion primitives (tooltip, disclosure, shimmer, loaders)
            ├── canvas/               # Active canvas wrappers (AgentFeed, ToolCallCard, MarkdownText, AgentActivityIndicator, ContextRing)
            └── drawers/              # ContextDrawer (mounts beUI ContextMeter), VpsFilesDrawer, DocumentDrawer
        ├── package.json
        ├── tsconfig.json
        ├── vite.config.ts            # Vite build + HTTPS /api/v1 dev proxy to Hono
        ├── tailwind.config.ts        # Locked DESIGN.md tokens
        ├── index.html                # Dark class default, no external font links
        ├── public/
        │   ├── mothership-logo.png       # G8: Light-mode brand mark (512×512)
        │   ├── mothership-logo-dark.png  # G8: Dark-mode brand mark (512×512)
        │   ├── zvirox-logo.png           # About: Maintainer brand mark (280px wide)
        │   ├── climin-logo.png           # About: Climin AI Gateway mark (256×256)
        │   └── csp-eval-guard.js         # G6: same-origin CSP eval guard
        └── src/
            ├── main.tsx              # React root, local @fontsource/geist and @fontsource/geist-mono imports
            ├── App.tsx               # Auth gate (/login vs /)
            ├── index.css             # CSS custom properties from DESIGN.md (Dark & Light)
            ├── lib/
            │   ├── api.ts            # Typed fetch wrapper with credentials & error normalization
            │   ├── welcome-tour.ts   # First-login tour dismissal persistence (localStorage)
            │   ├── preferences.ts    # G5/G8: persisted preferences incl. sidebarWidth clamp (180–380) + timelineWidthClass
            │   ├── agent-activity.ts # G8: derive Thinking…/Working…/Writing… from useChat status + trailing parts
            │   ├── auto-scroll.ts    # G8: pure bottom-distance/threshold helpers for sticky canvas auto-scroll
            │   ├── code-highlight.ts # G5: zero-dependency syntax tokenizer for code blocks
            │   ├── file-tree.ts      # G5: flat workspace file list → collapsible tree
            │   ├── composer-menus.ts # G2: @file mention lifecycle (completed suppression, Unicode/spaces) and / slash-command helpers
            │   ├── provider-form.ts  # G2: + Add Provider validation and slug derivation
            │   ├── model-filters.ts  # G4: All/Free/Paid model filtering and counts
            │   ├── chat-export.ts    # G9: .md transcript serializer + safe download helper
            │   ├── document-draft.ts # G9: Document Canvas draft state, presets and safe filenames
            │   └── utils.ts          # cn() class merger and formatters (tokens, cost, tok/s)
            ├── store/
            │   ├── workspace-store.tsx # Lightweight React Context for active tabs, drawers, modals, settings
            │   ├── session-store.tsx   # Providers, sessions, streaming state and /compact handoff
            │   └── inspector-store.tsx # Diff, plan, file tree and telemetry fetches
            ├── pages/
            │   ├── LoginPage.tsx     # G8: Option A split-screen showcase (cobe globe) + real single-admin password auth
            │   └── WorkspacePage.tsx # 5-zone shell; drawers live inside the flex row for symmetric lg+ docking
            └── components/
                ├── ui/               # shadcn/ui primitives styled strictly to DESIGN.md
                │   └── globe.tsx     # G8: cobe WebGL globe (drag rotation, global markers, reduced-motion/no-WebGL guards)
                ├── layout/
                │   ├── TopWorkspaceBar.tsx   # Horizontal repo tabs, + Clone Repo, tok/s pill; Chat Mode badge
                │   ├── StatusBar.tsx          # G5: 28px IDE status bar (live, branch, changed, shell, tok/s); Chat Mode status
                │   ├── LeftSidebar.tsx       # G8/G9: resizable persisted sidebar, Code/Chat switcher, projects or flat chats
                │   └── WorkspaceSubHeader.tsx# Breadcrumb, ... menu, Context Ring, Export .md, Document/Files toggles, Setup Provider
                ├── canvas/
                │   ├── ChatModeWelcome.tsx   # G9: repo-free Chat Mode quick-start landing
                │   ├── AgentFeed.tsx         # Streaming feed; G8 activity + G9 Chat Mode quick starts and Send to Document
                │   ├── AgentActivityIndicator.tsx # G8: animated orbital/3-bar Thinking…/Working…/Writing… strip
                │   ├── AgentWorkspace.tsx    # Chat controller, composer, streaming + G8 sticky auto-scroll; G9/G10 Chat Mode (web_fetch only)
                │   ├── MarkdownText.tsx      # Safe Markdown; G5 code blocks + G9 Send to Document
                │   ├── WorkspaceDetails.tsx  # Repo summary, PAT, PLAN, PR history, Product Tour, Remove Repo
                │   ├── AttachmentCard.tsx    # F0: persistent attachment cards in the feed
                │   ├── ToolCallCard.tsx      # Read/Search pills, collapsible Shell & Edit File cards
                │   └── DiffViewerCard.tsx    # Collapsible Changed files + unified diff + Open PR (Code Mode only)
                ├── composer/
                │   ├── FloatingComposer.tsx  # Context chips, prompt textarea, bottom toolbar
                │   ├── AttachmentBar.tsx     # F0: picker, drop target, chips, progress, errors
                │   └── PermissionSelector.tsx# 4-tier VPS SSD permission popover
                ├── drawers/
                │   ├── SlideOverDrawer.tsx   # G8/G9: overlay below lg, inline-docked flex panel at lg+ (340/360/440px)
                │   ├── ContextDrawer.tsx     # Telemetry grid, raw message log, Export JSON
                │   ├── DocumentDrawer.tsx    # G9: docked Markdown Document Canvas (Preview/Edit, presets, Copy/Export/Clear)
                │   └── VpsFilesDrawer.tsx    # G5 file tree + read-only preview, changed files, PLAN.md /next
                ├── settings/
                │   └── SettingsDialog.tsx    # G5: full-pane Settings & About workspace
                └── modals/
                    ├── WelcomeTourDialog.tsx # G1: five-card first-login product tour
                    ├── ModelProviderModal.tsx# Searchable providers/models + Reasoning Effort
                    ├── RemoveWorkspaceDialog.tsx # G5: repo removal confirm + optional /workspaces purge
                    └── CloneRepoModal.tsx    # GitHub URL + optional encrypted PAT clone modal
```

Provider model IDs fetched from `GET /api/v1/providers/:id/models` or configured for any provider (built-in or custom) are accepted as trimmed non-empty strings; `MODEL_CATALOGS` supplies verified defaults and explicit `supportsVision` opt-ins only.

Bundle `@fontsource/geist` and `@fontsource/geist-mono` in `apps/web` through imports in `apps/web/src/main.tsx`. Serve the compiled fonts from the application origin under `default-src 'self'`.

`system.routes.ts` provides public liveness for Docker healthchecks and the sidebar badge. The authenticated system response supplies the VPS hostname and workspace disk usage for the top bar. Neither route queries SQLite.

---

## 3. Data Flow

### 3.1 Authentication & Workspace Clone Flow
1. **Browser → Caddy → Hono (`POST /api/v1/auth/login`):** Admin submits password; Hono verifies against `MOTHERSHIP_ADMIN_PASSWORD` and sets an `HttpOnly`, `Secure`, `SameSite=Strict` JWT cookie.
2. **Browser → Hono (`POST /api/v1/workspaces`):** User submits a GitHub URL (and optional PAT).
3. **Hono → SQLite + VPS SSD:** Hono encrypts the PAT with `MOTHERSHIP_ENCRYPTION_KEY` (AES-256-GCM), stores the workspace record in SQLite, and runs `git clone` into `${WORKSPACES_DIR}/<slug>`.

### 3.2 Streaming Agent Execution Flow (`POST /api/v1/chat`)
```text
[ Browser (@ai-sdk/react useChat) ]
        │  1. POST /api/v1/chat { session_id, workspace_id, provider_id, model_id, mode, reasoning_effort, permission_mode, context_chips, messages: UIMessage[] }
        ▼
[ Hono Server (apps/server) ]
        │  2. Validate the session and workspace, resolve the selected provider and enforce the authorized permission scope
        │  3. Validate UIMessage[], await convertToModelMessages(), then call streamText() via @ai-sdk/openai-compatible
        ▼
[ Third-Party LLM API ] ◄──► [ 6 Sandboxed Tools on VPS SSD (/workspaces/<slug>) ]
        │  4. Stream text deltas, reasoning, tool calls, tool results, and token usage
        ▼
[ Hono Server ] ──► Persists completed turn, token counts, and tok/s to SQLite
        │  5. Streams UIMessage chunks over HTTP back to browser
        ▼
[ Browser ] ──► Renders live ToolCallCards, updates Context Ring & tok/s pill, refreshes git diff
```

`@ai-sdk/react` sends `messages` as `UIMessage[]`. Each entry has an `id`, a `role` and typed `parts`, for example `{"id":"turn-1","role":"user","parts":[{"type":"text","text":"Review this change"}]}`. In `apps/server/src/agent/orchestrator.ts`, validate the incoming messages and parts, reject malformed input with `400 VALIDATION_ERROR`, then await `convertToModelMessages()` before passing the converted array to `streamText()`. Keep the original parts for replay.

Use snake_case for application fields around the SDK messages and map to camelCase inside TypeScript. Keep the tool argument names from `PRD.md` §4 unchanged. The server resolves workspace IDs to stored slugs. Before any operation that requires confirmation, pause and request the decision defined in `docs/API.md` §3.6. The permission selector alone cannot grant access.

#### 3.2.1 Attachment data flow (F0)

Attachments never touch the Git workspace and never add an eighth tool.

```text
[ Browser ]  pick / drop / paste
     │  1. POST /api/v1/sessions/:id/attachments (multipart/form-data, admin cookie + same origin)
     ▼
[ Hono Server — attachments.routes.ts ]
     │  2. attachments.service.ts validates: extension + declared MIME + magic bytes (file-type),
     │     size (2 MB text/code, 10 MB image), count (10 per message), quotas
     │     (25 MB per message, 100 MB per session) and ownership of session + workspace
     │  3. Text: decode as UTF-8, reject binary disguised as text, bound the extracted text.
     │     Image: sharp decode with pixel/memory caps, downscale to <= 1568 px, strip EXIF
     │     and metadata, write a normalized preview. Processing has a hard timeout.
     │  4. Store original + preview under ${DATA_DIR}/attachments/<session_id>/<attachment_id>/
     │     and write the SQLite `attachments` row (status processing -> ready | failed).
     ▼
[ Browser ]  shows chips + thumbnails; Send is disabled while anything is `processing`
     │  5. POST /api/v1/chat with the normal UIMessage[]; the user message carries
     │     attachment references ({ type: 'data-attachment', data: { id, ... } })
     ▼
[ Hono Server — chat.routes.ts / orchestrator.ts ]
     │  6. Validate the UIMessage[], resolve each referenced attachment by id **within the
     │     same session and workspace** (a cross-session id is rejected), reject unknown or
     │     not-ready ids, and never accept an external URL or an absolute server path
     │  7. Text attachments become bounded context parts; image attachments become SDK file
     │     parts **only** when the selected model is vision-capable. `fireworks/auto`
     │     (Nexus Auto) is vision-enabled (live-verified); every other catalog entry,
     │     custom/unknown model and unverified endpoint stays vision disabled
     │  8. await convertToModelMessages() -> streamText()
     ▼
[ Persistence ]  the original parts (including attachment references) are stored in
                 messages.parts_json so the cards survive a reload; the model never sees
                 a filesystem path, only the bounded content.
```

Exclusions and limits:

* Attachments live outside `/workspaces/<slug>`, so `git diff`, the diff viewer and PR creation never include them.
* No external attachment URL is accepted, fetched or forwarded.
* Server and reverse proxy (Caddy) enforce matching upload limits; the proxy limit is the outer bound and the service re-checks every file.
* An uploaded `PLAN.md` is inert reference material: it never replaces the repository file, never modifies the workspace and never triggers `/next`.

### 3.2.2 Dual-Mode Workspace (Code Mode + Chat Mode)
* **Code Mode (`sessions.kind = 'code'`)** keeps the existing repository contract: non-null `workspace_id`, the 7 sandboxed tools (including read-only `web_fetch` across all modes/permissions), Diff/PR workflow, `VPS Projects`, and `/next` plan execution.
* **Chat Mode (`sessions.kind = 'chat'`, `workspace_id = NULL`)** is repo-free and attaches **only `web_fetch`** (no workspace, filesystem or shell tools; no open-ended search without an explicit URL): `POST /api/v1/chat` rejects a non-null `workspace_id` (`400 VALIDATION_ERROR`) and rejects `/next` or non-`chat` modes (`409 CONFLICT`), then calls `runAgentTurn` with `workspace: null`, `tools: { web_fetch }`, `stopWhen: stepCountIs(5)`, `mode: 'chat'`, `permission_mode: 'read_only'` and `buildChatSystemPrompt()`. It keeps streaming text, reasoning, live `tok/s`, `ContextRing`, `/compact`, reasoning effort and F4 normalized text + vision attachments.
* **`web_fetch` safety:** HTTP/HTTPS only; credentials, `localhost`/`*.localhost`/`*.local`/`*.internal`/metadata hostnames and private/loopback/link-local/CGNAT/cloud-metadata IPv4/IPv6 addresses are rejected, including IPv4-mapped forms. Non-IP hostnames are resolved with `dns.lookup(..., { all: true })`, any blocked address fails closed, and the connection uses a pinned lookup to prevent DNS rebinding. Redirects are validated hop-by-hop (max 5), the request has a 10s timeout, raw downloads are capped at 2 MB, only text/JSON/XML/HTML is accepted, HTML is stripped to readable text, output is capped at 50 KB, and fetched content is framed as untrusted external data.
* **Persistence:** migration `013_dual_mode_chat_sessions` rebuilds `sessions` and `attachments` so `sessions.workspace_id` and `attachments.workspace_id` are nullable, adds `sessions.kind` (`code` | `chat`) and adds `'chat'` to the `sessions.mode` CHECK. Existing rows copy as `kind = 'code'`; chat attachments store `workspace_id = NULL` and are owned through the chat session. Migration `014_add_web_fetch_tool` idempotently rebuilds `tool_calls` so `tool_calls.tool_name` CHECK includes `'web_fetch'`, preserving existing rows and verifying `PRAGMA foreign_key_check`.
* **Frontend:** `workspace-store` persists `appMode` (`mothership.appMode`), `session-store` derives `codeSessions`/`chatSessions` and creates chat sessions without a workspace, `LeftSidebar` exposes the Code Mode / Chat Mode switcher below Automations plus per-row `Trash` delete controls and a `Delete session?` confirmation dialog in both lists (deleting an active session selects the next same-kind session, matching the workspace for Code Mode, or none), and `WorkspacePage` renders `ChatModeWelcome` or the `web_fetch`-only chat canvas plus the docked `DocumentDrawer` (`440px` on `lg+`). `WorkspaceSubHeader` exports the live transcript as `.md`; assistant replies and Markdown code blocks can `Send to Document` into per-session persisted drafts (`PLAN.md`, `AGENTS.md`, `README.md`, `NOTES.md`).

### 3.3 Diff & Pull Request Flow
1. **Browser → Hono (`GET /api/v1/workspaces/:id/diff`):** Previews staged, unstaged and eligible new files inside `/workspaces/<slug>` against HEAD and returns unified hunks for the inline `DiffViewerCard`. The HTTP preview is capped at 250 KB. Collapse `pnpm-lock.yaml`, `package-lock.json`, `Cargo.lock` and other known lockfiles before measuring the preview. Keep their entries and counts visible. Build `snapshot_id` from the workspace, HEAD, complete reviewed file list and full content hashes before collapsing any hunks. The 50 KB `git_diff` limit applies only to the LLM tool.
2. **Browser → Hono (`POST /api/v1/workspaces/:id/pr`):** Revalidates every path and hash, including collapsed lockfiles, rejects stale or incomplete reviews with `409 CONFLICT`, then creates a feature branch, stages and commits only that snapshot, pushes using the decrypted GitHub PAT, and calls the GitHub REST API (`POST /repos/{owner}/{repo}/pulls`) to return the live PR URL.
3. **PR history (`GET /api/v1/workspaces/:id/prs`):** Return a paginated list from `pull_requests` using `idx_pull_requests_workspace`, newest first.

---

## 4. State Management & Error-Handling Strategy

### 4.1 Frontend State Management (Keep It Simple)
Avoid Redux or heavy global state libraries. Split state cleanly into three buckets:
* **Streaming Chat State:** Owned entirely by `@ai-sdk/react`'s `useChat()` hook (messages, tool-call statuses, `status: 'streaming' | 'ready' | 'error'`, and `stop()`).
* **UI Shell State:** A single lightweight React Context (`workspace-store.tsx`) managing the non-destructive open tab strip (`openWorkspaceIds`), active `workspaceId`/`sessionId`, health state from `GET /api/v1/health` + `GET /api/v1/system`, sidebar collapse, active slide-over drawer (`context` | `files` | `document` | `null`), persisted `appMode` (`code` | `chat`, `mothership.appMode`), selected provider/model/effort, and VPS permission mode. `session-store.tsx` derives `codeSessions`/`chatSessions`, supports repo-free `createChatSession()`, and publishes the active live messages for `.md` export; `lib/document-draft.ts` persists per-session Document Canvas drafts in guarded localStorage. `session-store.tsx` scopes queued drawer prompts to the session that created them, publishes the live composer mode/permission for shell status, and paginates providers/sessions via `collectPaginated`. Workspace reconciliation tracks known vs intentionally closed ids so refresh never reopens closed tabs; a genuinely new repository discovered while all tabs were closed becomes active, while an existing active selection stays stable. Health/list/system requests each use latest-request tokens (`lib/latest-request.ts` `applyLatestSettled`), offline marks capability unknown (fail closed), and reconnect rechecks health + system without allowing stale responses to win.
* **Server Data:** Simple typed `fetch` helpers in `apps/web/src/lib/api.ts` with local React state (workspaces list, sessions list, `PLAN.md` slices, git diff). `collectPaginated` reads every page, and `inspector-store.tsx` tracks per-resource request sequences, workspace/session scope and loaded flags so stale or failed diff/plan/files/telemetry responses are never shown as empty success; `refreshDiff()` also rejects a current response whose `workspace_id` does not match the requested workspace before publishing `diff`/`diffLoaded`, returning a retryable error state instead; it tracks a monotonic `diffRequestId`, exposes an optional `onRequestStart(requestId)` callback and returns `{ diff, error, requestId, current }` so consumers can bind transient outcomes to the exact shared request and ignore superseded responses (`current: false`). `App.tsx` classifies only a genuine `401` as anonymous and shows a retryable connectivity error for offline/server failures during auth restoration. `lib/diff-review.ts` binds shipping/discard to the reviewed snapshot and classifies fresh-review outcomes (`error`/`clean`/`truncated`/`incomplete`/`complete`); `DiffViewerCard` binds its transient fresh-review state to `diffRequestId` so any newer independent preview refresh immediately hides stale outcomes without touching recovery identity/warnings or enabling actions; `lib/ship-recovery.ts` persists retryable/terminal/incomplete-rollback recovery with its explanation and merge rules (terminal conflicts keep identity without a replayable payload; incomplete rollback is a distinct checkout-safety state that never fabricates identity or permits retry/payload; fresh verified complete review supersedes them); `lib/composer-menus.ts` owns active/completed mention lifecycle, edit-range reconciliation for completed mentions (`TextEditRange` from explicit selection or `inferTextEdit()` textarea input type/data/caret, preserving unaffected independently completed identical mentions), `selectFileMention()` (reconciles existing ranges before appending/deduplicating the new selection), and slash-command filtering; `lib/escape-stack.ts` + `hooks/use-escape-key.ts` coordinate prioritized topmost Escape while yielding to visible native/UI-SDK dialogs and menus; `lib/focus.ts` contains tabbable/visible helpers.

### 4.2 Error-Handling Strategy
* **Standardized API Errors:** Every Hono error returns a consistent JSON payload validated by `errors.schema.ts`:
  ```json
  { "error": { "code": "SANDBOX_VIOLATION", "message": "Path escapes /workspaces/mother-ship-code" } }
  ```
* **Tool-Level Resilience:** If a shell command exits non-zero, times out (60s), or hits the denylist, the tool **does not crash the HTTP stream**—it returns the structured error string back to the LLM so the agent can self-correct and renders an `EXIT 1` crimson badge in the UI.
* **Stream & Auth Recovery:** `401 Unauthorized` redirects cleanly to `/login`. Mid-stream network or rate-limit errors display a solid crimson toast (`role="alert"`) and preserve the user's prompt in the composer for instant retry.

---

## 5. Naming Conventions, Code Style & Environment Variables

### 5.1 Naming Conventions & Code Style
* **Files:** `kebab-case.ts` for backend modules, services, and schemas (`run-command.ts`, `git.service.ts`); `PascalCase.tsx` for React components (`FloatingComposer.tsx`).
* **Symbols:** `camelCase` for variables/functions, `PascalCase` for types/interfaces/components, `UPPER_SNAKE_CASE` for constants and env vars, `snake_case` for SQLite columns and the 7 agent tool names (`list_files`, `run_command`).
* **Formatting & Linting:** Strict TypeScript (`"strict": true`, no `any`), Prettier (2-space indent, single quotes, semicolons), and ESLint.

### 5.2 Environment Variables (`.env`)
| Variable | Required | Default | Description |
| :--- | :--- | :--- | :--- |
| `MOTHERSHIP_DOMAIN` | Yes (VPS) | `localhost` | Public domain for Caddy Auto-HTTPS (e.g., `mothership.zvirox.in`). |
| `MOTHERSHIP_ADMIN_PASSWORD` | Yes | — | Admin login password (hashed/compared via timing-safe check). |
| `MOTHERSHIP_ENCRYPTION_KEY` | Yes | — | 32 random bytes encoded as 64 hex characters used for AES-256-GCM encryption of API keys & PATs. |
| `MOTHERSHIP_JWT_SECRET` | Yes | — | Independent 32 random bytes encoded as 64 hex characters for signing HTTP-only admin session cookies. |
| `PORT` | No | `3000` | Internal Hono server port inside the Docker container. |
| `DATA_DIR` | No | `/app/data` | Directory for the SQLite database file (`mothership.db`). |
| `WORKSPACES_DIR` | No | `/workspaces` | Root directory for isolated cloned GitHub repositories. |
| `DEFAULT_PROVIDER_URL` | No | `https://api.fireworks.ai/inference/v1` | Default OpenAI-compatible base URL. |
| `DEFAULT_MODEL` | No | `auto` | Default model ID preselected on first boot (Fireworks Nexus Auto). |
| `RUN_COMMAND_ENABLED` | No | `false` | D2.1/C2 deployment policy for agent shell execution. Strict boolean string (`true`/`false` only). Production accepts `true` only when `RUNNER_URL` + `RUNNER_SHARED_SECRET` are configured; standalone production with `true` refuses to boot. |
| `RUN_COMMAND_TIMEOUT_SECONDS` | No | `60` | Per-call shell timeout in seconds (1–600). Operator setting only; the model cannot change it. |
| `RUNNER_URL` | With C2 | — | Internal HTTP URL of the isolated runner (Compose sets `http://runner:3001`). Must be configured together with `RUNNER_SHARED_SECRET`. |
| `RUNNER_SHARED_SECRET` | With C2 | — | 32+ character shared Bearer secret for `/exec` (`openssl rand -hex 32`). Wiped from `process.env` after boot; runner reads only `RUNNER_PORT`, `RUNNER_SHARED_SECRET`, `WORKSPACES_DIR`, `RUNNER_SANDBOX`. |
| `RUNNER_SANDBOX` | No | `off` | Runner sandbox mode: `off` (isolated sidecar only) or `bwrap` when bubblewrap works under container hardening. |

`RUN_COMMAND_ENABLED` is deployment policy, not a workspace preference: it is checked in `sandbox.ts` before the permission matrix and before any approval request, so no session, API request, model output or workspace setting can override it. `docker-compose.yml` defaults it to `false` and sets `RUNNER_URL=http://runner:3001`; production with `true` requires `RUNNER_URL` + `RUNNER_SHARED_SECRET`. The runner container receives no `MOTHERSHIP_*` variables and never mounts `mothership_data`.

Generate the two keys separately and decode each from hex before use. Validate the domain for VPS deployment and require the three secrets at server startup. Use the configured directories consistently in volume targets, sandbox checks and SQLite paths. Only the first boot uses the provider defaults. Existing provider settings survive restarts.

For local development, serve Vite on `https://localhost:5173` with a trusted local certificate. Proxy `/api/v1` to the loopback Hono listener on `PORT`. Keep `Secure` enabled on the session cookie. For Compose verification, use `https://localhost` through Caddy.

---

## 6. Scalability & Performance Notes

* **Low VPS Footprint:** Running Node 22 + SQLite in a single container keeps idle memory under ~120 MB, leaving maximum RAM for cloned repos running `pnpm build`, `cargo test`, or `pytest` on a $5–$10/mo VPS (2 vCPU, 4–8 GB RAM).
* **SQLite WAL Mode:** Enable `PRAGMA journal_mode = WAL;` and `PRAGMA busy_timeout = 5000;` on startup so concurrent session reads and streaming run writes never lock.
* **Context & Memory Protection:** Hard caps on `read_file` (500 lines / 50 KB), `search_code` (50 matches, 5s timeout), `run_command` (20 KB stdout/stderr, 60s timeout), and `git_diff` (50 KB) prevent runaway processes or massive lockfiles from OOM-killing the VPS or blowing up the LLM context window.
* **Single-Origin Serving:** In production, Hono serves the compiled Vite static bundle directly from `apps/web/dist` behind Caddy—eliminating CORS overhead and keeping latency minimal for 1,200+ tok/s Fireworks Nexus streams.
