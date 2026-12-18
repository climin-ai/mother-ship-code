# Product Requirements Document (PRD): Mothership Code

* **Product Name:** Mothership Code
* **Repository:** [https://github.com/climin-ai/mother-ship-code](https://github.com/climin-ai/mother-ship-code)
* **Version:** v1.0 (Fireworks Ultra-fast Buildathon MVP)
* **Build Window:** December 14–20, 2026 (Startup Track — Nexus Auto: Open & Closed Weights)
* **Deployment Target:** Self-hosted Linux VPS only (Docker + Caddy Auto-HTTPS; not shared hosting)

---

## 1. Executive Summary

**Mothership Code** is a self-hosted, browser-based AI coding agent designed to run directly on any Linux VPS. Developers deploy it once via `docker compose up -d`, open it in any browser, connect any OpenAI-compatible API (**Fireworks AI / Nexus**, **Climin AI Gateway**, or custom endpoints), and let the agent clone GitHub repositories, inspect code, run shell commands, edit files, and ship Pull Requests—without needing a local development machine.

### Core Value Proposition
* **Zero Local Machine Dependency:** Clone, build, test, and open PRs from any browser using your own VPS compute and SSD.
* **BYO OpenAI-Compatible API:** First-class presets for **Fireworks Nexus** (ultra-fast 1,200+ tok/s inference) and **Climin AI Gateway**, plus any custom OpenAI-compatible base URL and key.
* **Built-in `/next` Plan Execution:** Automatically detects `PLAN.md` in cloned repos and executes the next unchecked task slice end-to-end.
* **Strict VPS Security Controls:** Non-root Docker execution, path-jail enforcement, encrypted secrets at rest, and explicit VPS SSD permission levels.

---

## 2. Scope (v1.0 MVP)

### In Scope
1. **One-Command VPS Deployment:** Two-service `docker-compose.yml` (Caddy auto-HTTPS + Mothership Node.js app).
2. **GitHub Workspace Manager:** Clone public or private repos (via encrypted GitHub PAT) into isolated `/workspaces/<slug>` directories.
3. **Autonomous 7-Tool Agent Loop:** Streaming text, reasoning, and tool execution with live `tokens/sec` and context telemetry.
4. **OpenCode-Inspired Web UI:** Horizontal workspace tabs, collapsible project/session sidebar, full-width live agent canvas, slide-over drawers, and a floating bottom composer.
5. **Diff & PR Shipper:** Inline unified `git diff` viewer with one-click branch creation, commit, push, and GitHub PR creation.
6. **Single-Admin Auth:** Password login with HTTP-only JWT cookie and AES-256-GCM encryption for stored API keys and PATs.
7. **Chat Attachments MVP:** Attach Markdown (including `PLAN.md`), plain text and logs, source code, bounded JSON/YAML/XML, CSV and PNG/JPEG/WebP screenshots to a prompt and have the agent read them. Files are stored per session outside the Git workspace, and **no eighth agent tool is added** — attachments flow through authenticated upload/session storage and the `UIMessage` / model pipeline.
   * **Accepted:** `.md`, `.txt`, `.log`, common source extensions (`.ts`, `.tsx`, `.js`, `.py`, `.css`), `.json`, `.yaml`/`.yml`, `.xml`, `.csv`, and PNG/JPEG/WebP images.
   * **Refused with a clear explanation:** any other type. PDF, DOCX, XLSX, video, archives and folders remain deferred post-submission.
   * **Storage:** session-scoped under `${DATA_DIR}/attachments/<session_id>/<attachment_id>/`, outside `/workspaces/<slug>`, so attachments never enter a Git diff or a pull request.
   * **Vision:** each model declares whether it accepts images. Unknown models default to **vision disabled** until configured or verified; attaching an image to a text-only model returns an explanation rather than a failed request.
   * **An attached `PLAN.md` is reference material only.** It never replaces the repository's `PLAN.md`, never modifies the workspace and never triggers `/next`.
8. **Dual-Mode Workspace (Code Mode + Chat Mode):** Code Mode (`kind: 'code'`) keeps the cloned repository, 7 sandboxed tools (including read-only `web_fetch`), Diff/PR workflow and `VPS Projects` tree. Chat Mode (`kind: 'chat'`, `workspace_id = null`) is a repo-free unlocked chat canvas that attaches **only `web_fetch`** (zero workspace/filesystem/shell tools; no open-ended search without an explicit URL) and keeps live `tok/s`, `ContextRing`, `/compact`, reasoning effort and F4 normalized text + vision attachments. Chat Mode includes a docked Markdown Document Canvas (`PLAN.md`, `AGENTS.md`, `README.md`, `NOTES.md`, Preview/Edit, Copy/Export `.md`) and direct `.md` chat transcript export. LeftSidebar exposes per-row session delete controls (`Trash` icon + confirmation dialog) for both `Chat Sessions` and `VPS Projects`.

### Out of Scope (Cut for v1.0)
* Full browser LSP / autocomplete code editor (the agent writes code; the UI focuses on live execution, diffs, and verification).
* Multi-user RBAC / team workspaces (single-admin self-hosted VPS model for v1.0).
* Shared web hosting support or Kubernetes orchestration.

---

## 3. Locked Tech Stack & Architecture

### Monorepo Structure (`pnpm` Workspaces)

This is a high-level overview. See `ARCHITECTURE.md` §2 for the full canonical tree, including `DESIGN.md`, `ARCHITECTURE.md`, `AGENTS.md` and `docs/`.

```text
mother-ship-code/
├── PLAN.md                     # Buildathon execution roadmap
├── PRD.md                      # This Product Requirements Document
├── docker-compose.yml          # Caddy (auto-HTTPS) + Mothership app
├── Dockerfile                  # Multi-stage Node 22 build (non-root user)
├── Caddyfile                   # Reverse proxy configuration
├── .env.example                # Domain, admin password, encryption secret
├── packages/
│   └── shared/                 # Shared Zod schemas (6 tools, presets, types)
└── apps/
    ├── server/                 # Hono + Vercel AI SDK + better-sqlite3
    └── web/                    # React + Vite + Tailwind + shadcn/ui + @ai-sdk/react
```

### Technology Choices
| Layer | Stack | Rationale |
| :--- | :--- | :--- |
| **Frontend** | React, Vite, Tailwind CSS, shadcn/ui, `@ai-sdk/react` | Fast iteration, pitch-black Linear/OpenCode aesthetic, native AI SDK streaming & abort support. |
| **Backend** | 100% TypeScript — Node.js 22, Hono, `@ai-sdk/openai-compatible` | Zero glue-code overhead; shared Zod schemas; `createUIMessageStreamResponse` + `includeUsage: true` for live `tok/s`. |
| **Database** | SQLite (`better-sqlite3`) | Embedded storage for all eight tables in `docs/DATABASE.md` §2. These are `providers`, `workspaces`, `sessions`, `messages`, `runs`, `tool_calls`, `pull_requests` and `attachments`. |
| **Proxy & SSL** | Caddy 2 (`caddy:2-alpine`) | Automatic Let's Encrypt HTTPS for custom domains (e.g., `mothership.zvirox.in`). |

---

## 4. Agent Tools & VPS Safety Specification

The agent is strictly limited to **7 core tools** with shared Zod validation and server-side safety guards. Attachments do **not** add an eighth tool: uploaded text and images reach the model through the message pipeline, not through a tool call. Chat Mode sessions have no repository workspace and attach **only `web_fetch`** (zero workspace/filesystem/shell tools); Chat Mode explicitly does **not** include open-ended search without a URL — the operator must supply an explicit `http://` or `https://` URL. Chat Mode still supports F4 normalized text + vision attachments:

| Tool | JSON Parameters | Safety & Sandbox Rules |
| :--- | :--- | :--- |
| `list_files` | `{ path?: string, maxDepth?: number }` | Canonical path resolution strictly inside `/workspaces/<slug>`; ignores `.git/` and `node_modules/`. |
| `read_file` | `{ path: string, startLine?: number, endLine?: number }` | Blocks path traversal (`..`); caps output at 500 lines / 50 KB to protect context window. |
| `write_file` | `{ path: string, content: string }` | Blocks writes outside `/workspaces/<slug>` and blocks overwrites to `.git/` or `.env` files. |
| `search_code` | `{ query: string, path?: string }` | Executes `ripgrep` (`rg`) with a 5-second timeout and 50-match cap. |
| `run_command` | `{ command: string, cwd?: string }` | Runs inside the isolated C2 `runner` sidecar as non-root user in `/workspaces/<slug>`; operator-configurable hard timeout (`RUN_COMMAND_TIMEOUT_SECONDS`, default 60s, maximum 600s), 20 KB stdout/stderr cap, path-jail and denylist for destructive commands (`rm -rf /`, `sudo`, `chmod 777`, fork bombs). |
| `git_diff` | `{ staged?: boolean }` | Read-only. Limit the LLM's unified diff output to 50 KB and report truncation. |
| `web_fetch` | `{ url: string }` | Read-only URL fetch. HTTP/HTTPS only on standard ports (80/443); private/loopback/link-local/cloud-metadata SSRF blocklist with DNS resolution and pinned connection lookup; manual redirect hop validation; 10s timeout; 2 MB raw download cap; 50 KB extracted output cap; HTML stripped to plain text/Markdown; output strictly tagged as untrusted external data. |

**Deployment policy for `run_command` (D2.1 + C2).** The deployment may withhold shell execution entirely through `RUN_COMMAND_ENABLED` (strict `true`/`false`, default `false`). When it is off, every `run_command` call is refused before a process is spawned and before any approval is requested, and the refusal is a `blocked` tool result with a clear reason. Deployment policy outranks every permission mode: `read_only`, Ask and Plan stay blocked regardless, and no workspace, session or API setting can enable it. The other six tools are unaffected.

**G10 storage and UI contracts.** SQLite migration `014_add_web_fetch_tool` idempotently rebuilds `tool_calls` so `tool_calls.tool_name` CHECK includes `'web_fetch'`. LeftSidebar renders a per-row `Trash` delete button with a `Delete session?` confirmation dialog on every session row in both `Chat Sessions` and `VPS Projects`; deleting an active session selects the next remaining session of the same kind (same workspace for Code Mode) or none, never jumping from Chat Mode to Code Mode.

**C2 isolated runner.** Command execution is isolated in a separate `runner` sidecar container that shares only the `mothership_workspaces` volume (`/workspaces`) and the `mothership_cache` volume (`/cache`) — never `mothership_data`, SQLite, application secrets, provider API keys or GitHub PATs. The runner drops all capabilities, enables `no-new-privileges`, uses a read-only rootfs, runs as non-root `10001:10001`, exposes no host ports, and requires `Authorization: Bearer <RUNNER_SHARED_SECRET>` on `/exec` with timing-safe comparison, strict Zod request validation, its own canonical path-jail and command denylist, 20 KB output cap and process-tree kill on timeout/client abort. `RUNNER_URL` and `RUNNER_SHARED_SECRET` must be configured together. In production, `RUN_COMMAND_ENABLED=true` is accepted only when both are configured; standalone production with `true` still refuses to boot. `RUNNER_SANDBOX` is `off` (default) or `bwrap`; when bubblewrap cannot create namespaces under the hardened Docker container, `off` is used and that residual limitation is documented in `docs/SECURITY.md`.

Use `${WORKSPACES_DIR}/<slug>` as the canonical repository root. `WORKSPACES_DIR` defaults to `/workspaces`. A slug is one sanitized directory name. Route IDs identify database records. The tool table describes Workspace Jail by default. The modes below change which roots may be used. All modes retain protected paths, command restrictions, non-root execution and hard limits. Output limits use 1 KB = 1,024 bytes. Stop at the first applicable limit and report truncation.

**Browser review.** `GET /api/v1/workspaces/:id/diff` has a separate 250 KB HTTP preview cap. Automatically collapse known lockfiles (`pnpm-lock.yaml`, `package-lock.json`, `Cargo.lock`) before applying the cap. Keep each file visible in the review list and bind `snapshot_id` to the workspace, HEAD, complete reviewed file list and full content hashes, including collapsed files. Collapsing lockfile hunks alone does not prevent shipping. Incomplete or stale reviews cannot ship. See `docs/API.md` §3.3.

### VPS Filesystem / SSD Permission Modes
Selectable directly in the bottom composer:
1. **Workspace Jail (Default / Recommended):** Read/write restricted strictly to `/workspaces/<slug>`.
2. **Read-Only SSD (Audit Mode):** Disables `write_file` and blocks `run_command` entirely, including commands that would only read.
3. **Extended VPS Path:** Allows a configured mounted path with explicit confirmation on writes.
4. **Full VPS SSD (Warning):** Approval-gated access across the host filesystem, subject to non-root permissions and the mandatory protections above. The default application volumes provide no host-wide access. Keep this mode unavailable unless the operator has explicitly provisioned host access and can enforce all protections. Container access alone does not qualify.

Never expose the application database, credentials or private service data to tools. Block changes to `.git/` and `.env` through both file and shell tools. Extended Path requires approval for writes and shell calls. Full SSD requires approval for every call. See `docs/AUTH_SECURITY.md` §3 and `docs/API.md` §3.6 for the approval contract.

---

## 5. Locked UI/UX Design & Layout

### Color & Visual Tokens
* **Base Background:** Matte Dark Charcoal (`#0a0b0d`)
* **Sidebar / Elevated Surfaces:** `#111215`, `#16181d`, `#1c1f26` with subtle `1px` borders (`#23262e`)
* **Primary Accent:** Cherry Royal Dark Red (`#8e132d`, hover `#a81837`, text `#e85a76`)
* **Secondary Royal Accents:** Royal Dark Blue (`#15233d` / `#254173` / `#7ba7f0`) for tool badges, permissions, and `/next` tags; muted emerald (`#0f2920` / `#34d399`) for passing checks and live speed; muted amber (`#2b1e0a` / `#f59e0b`) for file edits.

### 5 Layout Zones
1. **Top Horizontal Workspace Tab Bar:** Multi-workspace tabs (each mapped to a cloned repo on the VPS), `+ Clone Repo` button, VPS SSD status indicator, and live `tok/s` pill. Chat Mode quietly shows a `Chat Mode · no repo` indicator instead of repo tabs while keeping `+ Clone Repo` pinned.
2. **Left Collapsible Sidebar (`240px`):** Home, live session search, `Automations / PLAN.md`, a **Code Mode / Chat Mode** switcher directly below Automations, `New session` + `VPS Projects` tree in Code Mode (filtered to Code sessions), or `+ New chat` + flat `Chat Sessions` list in Chat Mode (works with zero cloned repositories; relative timestamps and compact model badge).
3. **Full-Width Agent Execution Canvas:** Centered streaming feed showing live `Read File`, `Search Code`, `Shell` (collapsible stdout/stderr), `Edit File`, structured summaries, and collapsible `Changed files` unified diff cards with a **Commit & Open PR** button in Code Mode. Chat Mode shows the unlocked repo-free `ChatWelcome` / streaming chat with no `DiffViewerCard`, plus a docked **Document Canvas** drawer (`Preview` / `Edit`, presets `PLAN.md`, `AGENTS.md`, `README.md`, `NOTES.md`, `Copy`, `Export .md`, `Clear`) and `Send to Document` on assistant replies and Markdown code blocks.
4. **On-Demand Slide-Over Right Drawers:**
   * **Context & Telemetry Inspector:** Circular token usage ring, context %, provider/model, cache tokens, session cost, raw message log, and JSON export.
   * **VPS Files & `PLAN.md` Drawer:** Changed files list and `/next` slice queue trigger (Code Mode).
   * **Document Canvas (`440px` docked on `lg+`):** Markdown preview/edit workspace with safe `.md` filename presets and download.
5. **Floating Bottom Composer:**
   * Context chips bar (`@file`, `#skill`, `/command`) in Code Mode; attachment chips in both modes.
   * Prompt textarea supporting `/` commands, `@` context files, `#` skills, and `!` shell commands in Code Mode. Chat Mode hides coding modes/permissions, disables `@`/`#`/`!`, offers only `/compact` and `/clear`, and uses `Message the model…` with `/ commands · attach files or images`.
   * Bottom toolbar: `+` quick-action menu, Mode selector (`Build`, `Plan`, `Run /next`, `Ask`), searchable **Provider & Model + Reasoning Effort** modal, **VPS SSD Permission** selector, and Cherry Red Send/Stop button. Chat Mode keeps Attach files, Provider/Model/Reasoning trigger and Send/Stop while hiding the coding mode dropdown and Permission selector.

---

## 6. VPS Deployment Specification

* **Container Hardening:** `cap_drop: [ALL]`, `no-new-privileges:true`, read-only rootfs, non-root Node 22 user, `git`, `ripgrep` and `bubblewrap` preinstalled. The C2 `runner` sidecar has the same hardening and no host ports.
* **Persistent Volumes:**
  * `mothership_data:/app/data` (SQLite database — **app only, never mounted in runner**)
  * `mothership_workspaces:/workspaces` (Cloned GitHub repositories — shared with runner)
  * `mothership_cache:/cache` (Toolchain caches — shared with runner)
  * `caddy_data` & `caddy_config` (SSL certificates)
* **Required on the VPS:** `MOTHERSHIP_DOMAIN`, `MOTHERSHIP_ADMIN_PASSWORD`, `MOTHERSHIP_ENCRYPTION_KEY`, `MOTHERSHIP_JWT_SECRET`; add `RUNNER_SHARED_SECRET` (32+ chars, `openssl rand -hex 32`) when enabling C2 shell execution.
* **Optional overrides:** `PORT`, `DATA_DIR`, `WORKSPACES_DIR`, `DEFAULT_PROVIDER_URL`, `DEFAULT_MODEL`, `RUN_COMMAND_ENABLED` (default `false`), `RUNNER_URL` (Compose sets `http://runner:3001`), `RUNNER_SANDBOX` (`off` | `bwrap`, default `off`). See `ARCHITECTURE.md` §5.2 for defaults and key formats.

---

## 7. Buildathon Execution Schedule (Dec 14–20, 2026)

| Day | Milestone |
| :--- | :--- |
| **Mon, Dec 14** | Redeem Nexus coupon, initialize `pnpm` monorepo (`mother-ship-code`), SQLite + Auth, and Git workspace cloning. |
| **Tue, Dec 15** | Implement the 6 sandboxed workspace agent tools + unit tests and wire `POST /api/v1/chat` with `@ai-sdk/openai-compatible` (read-only `web_fetch` added as the 7th tool in G10). |
| **Wed, Dec 16** | Build the locked dark-charcoal UI (horizontal workspace tabs, sidebar, live agent canvas, drawers, and floating composer). |
| **Thu, Dec 17** | Rest day / light bug triage & edge-case handling. |
| **Fri, Dec 18** | Production `Dockerfile` + `docker-compose.yml`, live VPS deploy under HTTPS, and end-to-end PR test. |
| **Sat–Sun, Dec 19–20** | Polish README, record 90-second demo video, and submit on HackerSquad before **Mon, Dec 21, 2026 at 07:59 UTC (1:29 PM IST)**. |
