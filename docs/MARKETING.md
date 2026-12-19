# MARKETING.md — HackerSquad Startup Track Submission & Demo Plan

> Live product: <https://mothership.zvirox.in>
> Source: <https://github.com/climin-ai/mother-ship-code>
> Submission status: Submitted on the HackerSquad Startup Track on Sat, 19 Dec 2026 at 05:42:11 GMT. Submission ID: `8d69ec12-41dd-4d15-a562-7666ba080c34`. Entry is locked.
> Current production application release: commit `51ca00b` (Option B active-only workspace uniqueness/re-cloning: partial unique indexes `idx_workspaces_active_slug`/`idx_workspaces_active_path` `WHERE deleted_at IS NULL`, FK-checked migration `014_workspaces_partial_unique_active`, historical soft-deleted rows preserved, live UI purge + re-clone verified on 18 Dec 2026; built on `df31feb` Blocker 1 vision-bundle fix: inline data-URL decoding and fail-closed `experimental_download` guard, itself built on `b89eab5` with Phase G G1–G9 + C2, self-hosted Geist typography, R1–R42 UI polish, R3.3 Settings/Tour disclosure and keyboard-focus corrections, Slice G9 Code/Chat dual mode + docked Document Canvas + Markdown export, and Security A–B4 hardening plus dependency maintenance, 18 Dec 2026; previous production release `df31feb`, docs commit `b7a27b7`)

---

## 1. HackerSquad Startup Track submission copy

### Project title

**Mothership Code**

### One-line tagline

**A self-hosted AI coding agent for your own VPS: clone a repo, run `/next`, review the diff, discard or ship the PR, and work from the browser.**

### Short pitch

Mothership Code turns a single Linux VPS into a private, browser-based AI coding
workspace. Deploy the hardened three-service Compose stack — a hardened Node
22/Hono `app`, an isolated `runner` C2 sidecar for shell execution, and `caddy`
Auto-HTTPS — connect Fireworks Nexus (`auto`) or any OpenAI-compatible provider,
clone a GitHub repository, and let the agent execute the next `PLAN.md` slice,
edit files, run commands inside the isolated runner, review a snapshot-bound
diff, discard changes safely, and open a real pull request. No local IDE, no
shared control plane, no external database — just TypeScript, SQLite WAL,
encrypted secrets, and a fast streaming canvas at
<https://mothership.zvirox.in>.

### Detailed submission write-up

**What it is.** Mothership Code is a self-hosted, single-admin Linux VPS AI
coding agent. A hardened three-service Docker Compose stack runs:

* **`app`** — Node 22 + Hono + SQLite + the built SPA, non-root `uid=10001` with
  a read-only root filesystem, `cap_drop: [ALL]`, and `no-new-privileges`.
  SQLite WAL data, cloned repositories, and toolchain caches live on named
  volumes.
* **`runner`** — the Phase C2 isolated command sidecar (`node
  /app/dist/runner.js`), hardened the same way with `cap_drop: [ALL]`,
  `no-new-privileges:true`, `read_only: true`, non-root `10001:10001`, and no
  host ports. It shares only `mothership_workspaces:/workspaces` and
  `mothership_cache:/cache` — **zero `/app/data`, zero SQLite, and zero
  `MOTHERSHIP_*` secrets, provider keys, or GitHub PATs**. `/app` is an empty
  tmpfs inside the runner so `/app/data` does not exist there.
* **`caddy`** — Caddy 2 with automatic Let's Encrypt HTTPS, configured in
  `docker-compose.yml` as the only ingress (ports 80/443); neither `app` nor
  `runner` publishes a host port.

The stack is a 100% TypeScript `pnpm` monorepo: React 19 + Vite + Tailwind 4 +
shadcn/ui on the frontend, Hono + `@ai-sdk/openai-compatible` +
`better-sqlite3` on the server, and shared Zod schemas in `packages/shared`.
Provider API keys and GitHub PATs are encrypted at rest with AES-256-GCM; the
admin session is an HTTP-only, `Secure`, `SameSite=Strict` JWT cookie. There is
no local IDE dependency — the entire workflow runs in the browser against your
VPS.

**Ultra-fast streaming with Fireworks Nexus.** On the live deployment, Fireworks
Nexus is configured with the `auto` (Nexus Auto) model. Streaming inference was
historically measured at up to **1,036 tok/s** on `https://mothership.zvirox.in`
(throughput excluding tool time) during earlier live verification. Actual Nexus
Auto inference on the current `51ca00b` release (verified live on `df31feb`; inference code unchanged) was re-verified on 18 Dec 2026 at **582.35 tok/s** (run `completed`, 7,793 output tokens). Tokens, tool calls, usage, and context telemetry stream into the canvas
in real time.

**Launch features shipped in Phase G (G1–G8 + C2) and the R1–R42 correction cycle.**

* **Welcome Tour:** five-card first-login tour with persisted dismissal,
  replay from Settings → About / WorkspaceDetails, accurate provider-data and
  capability-neutral shell disclosures, and keyboard focus restoration to the
  surviving opener after Skip, Close or Escape (R3.3).
* **Providers & models:** `+ Add Provider` with popular presets, live `/models`
  discovery, search, and `All / Free / Paid` filters with pricing, context, and
  `Vision` badges.
* **Composer & planning:** `@file` mention and `/` command palettes, exact
  `/next` plan-slice execution, and `/compact` continuation handoff.
* **Smart agent loop:** auto-loaded bounded root `AGENTS.md` treated as
  untrusted repository guidance, static/dynamic prompt-cache split, model-only
  pruning of old read-only tool outputs (persisted history stays complete),
  3-strike `doom_loop` circuit breaker, and collapsed grouped batches of
  consecutive completed read-only tool calls.
* **IDE workflow:** `VPS Files` collapsible tree with line-numbered,
  syntax-tinted read-only preview; **Discard changes** snapshot-bound Git undo;
  **Commit & Open PR** with Shipped PR history; full-pane Settings & About;
  Dark / Light / System appearance.
* **C2 isolated runner:** `run_command` executes inside the hardened `runner`
  sidecar behind Bearer-authenticated `/exec`, with strict request validation,
  canonical workspace path-jail, command denylist, 20 KB output cap, timeout and
  client-abort process-tree kill, and a safe child environment allowlist.
* **G9 dual-mode Code/Chat workspace:** a sidebar Code Mode / Chat Mode switcher, repo-free Chat Mode sessions with a toolless system prompt, per-session docked **Document Canvas** (Preview/Edit, presets, Copy, `Export .md`), transcript **Export .md**, and responsive desktop/mobile Dark/Light rendering.
* **Security A–B4 hardening:** Git trust boundary/canonical repository identity/argv-free askpass credential transport (Security A), write-path containment (B1), read-path containment (B2), proxy-aware rate limiting/sliding JWT rotation/header and error sanitization/SSRF guard/Git revert containment/PR URL UI check (B3 batches 1–2), and dependency upgrades (`zod@4.6.7`, `@hono/node-server@2.1.13`, `vitest@4.1.12`, `vite@6.4.6`, `esbuild@0.25.12`) reducing `pnpm audit` from 36 to 18 advisories with 0 critical (remaining transitive `undici@5.29.0`/`@fastify/busboy` documented in `SECURITY.md` §3.13).
* **Blocker 1 vision-bundle fix:** `orchestrator.ts` decodes inline base64 data URLs to `Uint8Array` before `streamText` and supplies a fail-closed `experimental_download` guard (`safeInlineMediaDownload`) that decodes data URLs in-process and refuses external media URLs. This prevents the bundled production server from dynamically resolving `undici` for inline vision attachments; unit and bundled-server regression tests cover the exact `/app/dist/index.js` layout.
* **G8 workspace & visual polish:** responsive tabbed workspace shell with a
  resizable 180–380px sidebar, container-aware sub-header/composer/diff layout,
  docked/overlay `VPS Files` drawer and mobile-safe shell, Option A responsive
  split login with an interactive silver-white globe with cherry markers, crisp
  `Code` wordmark, and theme-aware `MothershipMark` logo (with Dark and Light
  appearance support), smart sticky auto-scroll with **Jump to latest**, and
  self-hosted **Geist Sans + Geist Mono** typography.
* **R1–R42 UI correction cycle:** unified composer focus surface, completed
  mention reconciliation (including independently completed identical
  mentions), `/next` completion lifecycle, `Shift+Enter` multiline handling in
  palettes, prioritized Escape/focus restoration, workspace-validated diff and
  shipping recovery states, request-bound recovery outcomes, single-owner
  announcements, and responsive/keyboard/accessibility hardening across Dark,
  Light, desktop and mobile layouts.

**Built-in `/next` plan execution.** A cloned repository with a `PLAN.md`
containing `- [ ] **Title**` tasks can be driven with the exact message `/next`.
The server parses the next unchecked slice, injects it as the task, and the
agent works through it with the workspace tools. The VPS Files drawer shows the
file tree, line-numbered preview, and plan queue; the sidebar marks runnable
plans.

**Review, undo, and ship.** Every diff is bound to a snapshot (paths and content
hashes). The operator can review the live diff, use **Discard changes** to
revert reviewed tracked edits, staged-only new files, and untracked files back
to HEAD after confirmation, or click **Commit & Open PR**. The server
re-validates the snapshot, creates the branch and commit, pushes, and opens a
real GitHub pull request; stale or incomplete reviews are refused and shipped
PRs appear in Shipped PR history.

**Persistent chat attachments with Nexus Auto vision.**
Text/code files and PNG/JPEG/WebP images can be attached in the composer
(picker, drag-drop, or paste). Text is sent as bounded context; images are
normalized (≤1568 px, EXIF/metadata stripped) and sent as previews only when the
selected model supports vision. `fireworks/auto` (**Nexus Auto**) was
live-verified with image input during G2 on 16 December 2026, and end-to-end
screenshot vision was re-verified live on `df31feb` on 18 December 2026 with
`design-notes.md` + `status-reference.png` (run `completed` at 582.35 tok/s, no
`AI_DownloadError`/`undici` failure). Custom/unknown models fall back safely
with an honest text notice rather than sending bytes they cannot use. Cards
persist in the conversation with authorized previews and downloads.

**Dark/Light themes.** The interface ships a matte charcoal default with a
Cherry Royal Red and Royal Dark Blue accent system, plus a Light theme and
System mode. Token contrast is verified numerically against WCAG AA in the
theme tests, and the appearance choice persists across reloads via **Settings →
Appearance**.

**Honest C2 production security posture.** The C2 isolation was originally
live-verified on commit `c080af0` (16 Dec 2026): `run_command` executes inside
the isolated C2 `runner` sidecar — never in the app container. Historical
verification confirmed the runner has no `/app/data`, no SQLite, no
`MOTHERSHIP_ENCRYPTION_KEY` / `MOTHERSHIP_JWT_SECRET` / admin password, and no
provider keys or PATs, and that its child `env` contains zero `MOTHERSHIP_*` or
`RUNNER_*` values. The current `51ca00b` production deployment (rebuilt 18 Dec
2026 on the `df31feb` Blocker 1 build; Stage 2A hardening posture first verified
on `b89eab5` and Stage 2B on `df31feb`) directly re-verified the hardened
Compose posture: `app` and `runner`
both run as `10001:10001` with `read_only: true`, `cap_drop: [ALL]` and
`no-new-privileges:true`; only `caddy` publishes host ports (80/443 TCP and
443 UDP) while `app` and `runner` have empty `PortBindings` and expose no host
ports. The runner's actual mounts were enumerated: only
`mothership_workspaces:/workspaces` and `mothership_cache:/cache` plus tmpfs
`/app` (mode 1777) and `/tmp` (mode 1777); `mothership_data` is not mounted,
`/app/data` is absent, and zero `MOTHERSHIP_*` environment key names exist in
the runner's configuration or `/proc/1/environ`. A single non-destructive
`bwrap` probe inside the running runner exited 1 with `bwrap: No permissions to
create new namespace, likely because the kernel does not allow non-privileged
user namespaces.`; `RUNNER_SANDBOX=off` remains the verified setting, so
bubblewrap namespaces are unavailable under the hardened container on this
kernel and sibling-workspace reads on the shared `/workspaces` volume remain
possible when `off` (writes to siblings are blocked by the denylist), documented
honestly in [`SECURITY.md`](SECURITY.md) §3.1/§3.7. `RUNNER_URL` and
`RUNNER_SHARED_SECRET` are required together; standalone production with
`RUN_COMMAND_ENABLED=true` still refuses to boot, and the deployed app reports
`run_command_enabled: true` because the isolated runner is configured. Elevated
filesystem modes (`extended_path`, `full_ssd`) remain unavailable unless
explicitly provisioned. Authenticated `GET /api/v1/system` returned HTTP 200
with `run_command_enabled: true` on both `b89eab5` and `df31feb`; the `df31feb`
deployment also re-verified container hardening, mounts, ports, compiled guard
strings and public endpoints, and the current `51ca00b` rebuild re-verified
container hardening, mounts/tmpfs, zero `MOTHERSHIP_*` env keys, HTTPS
endpoints/headers, Caddyfile parity and local asset parity. That boolean
confirms advertised availability, not successful runner command execution; the
actual C2 **Shell** tool-card execution was verified live on `df31feb` (`node
scripts/verify.mjs`, `EXIT 0`, `PASS verification complete`). The demo never
claims host-level access;
shell commands run only inside the C2 runner sidecar.

### Links

* **Live URL:** <https://mothership.zvirox.in>
* **GitHub repository:** <https://github.com/climin-ai/mother-ship-code>
* **Setup & operator guide:** [`docs/SETUP.md`](SETUP.md)
* **Security & trust model:** [`docs/SECURITY.md`](SECURITY.md)
* **Troubleshooting:** [`docs/DEBUGGING.md`](DEBUGGING.md)

### Tech stack tags

`TypeScript` · `Node.js 22` · `React 19` · `Vite` · `Hono` · `Tailwind CSS 4` ·
`shadcn/ui` · `Vercel AI SDK` · `SQLite (WAL)` · `better-sqlite3` ·
`Docker Compose` · `Caddy 2 Auto-HTTPS` · `Isolated C2 runner` ·
`Fireworks Nexus` · `Climin AI Gateway` · `OpenAI-compatible` · `Self-hosted` ·
`Single-admin`

---

## 2. 90-second live-VPS demo script

**Recording target:** <https://mothership.zvirox.in> (current application release `51ca00b`; previous production release `df31feb`; reviewed Stage 2A documentation commit `b7a27b7`; prior documentation reconciliation `29405aa`)
**Release verification status (18 Dec 2026):**

**Current release `51ca00b` — Option B live verification (18 Dec 2026):**

* **Push, VPS rebuild and migration `014` verified:** normal fast-forward push `df31feb..51ca00b` (including `33abd18`); local `HEAD`, `origin/main` and `git ls-remote origin refs/heads/main` all match `51ca00b`; VPS checkout fast-forwarded cleanly to `51ca00b`; temporary pre-migration SQLite consistency backup was taken and deleted after verification; `docker compose build` and `docker compose up -d` recreated `app` and `runner` healthy while `caddy` stayed running; live `PRAGMA index_list(workspaces)` confirmed `idx_workspaces_active_slug` and `idx_workspaces_active_path` (`unique=1`, `partial=1`, `origin='c'`, `WHERE deleted_at IS NULL`), zero `origin='u'` constraints, `pk` preserved, and `PRAGMA foreign_key_check` returned `0` violations.
* **Live UI purge + re-clone verified:** fresh isolated browser login; `GET /api/v1/workspaces` and `/api/v1/sessions` `total: 0`; UI clone of public `https://github.com/climin-ai/orbit-status-demo` returned HTTP `201` (`id_1` `7b0b6834-8078-4cc1-ab0a-ab35676df8d3`) and opened with `PLAN.md detected`; **Remove Repo** with **Also delete repository files from `/workspaces`** returned HTTP `200` `files_purged: true` and returned to the empty state; immediate UI re-clone returned HTTP `201` with a new ID (`id_2` `fa5c8730-a43c-4662-9e99-617dbedfcbe0`, `id_2 !== id_1`) and no 409 conflict copy. Cleanup removed `id_2` with `?purge_files=true` (`files_purged: true`), deleted no sessions (none created), logged out HTTP `200` `{authenticated:false}`, cleared cookies/storage, removed the temporary profile, and left `GET /api/v1/workspaces` and `/api/v1/sessions` `total: 0`, `/workspaces/orbit-status-demo` absent, `/app/data/attachments` empty, `GIT_AUTH_HELPERS=0`, and both historical soft-deleted rows intact under their old IDs. Hardening, runner mounts/tmpfs, zero `MOTHERSHIP_*` env keys, Caddyfile parity, HTTPS endpoints/headers and local asset parity were re-verified on `51ca00b`.

**Stage 2B live R3.4 rehearsal status — VERIFIED on `df31feb` (18 Dec 2026; retained as base-build evidence included in current `51ca00b`):**

* **Previous deployed build `df31feb` runtime deployment verified (18 Dec 2026):** normal fast-forward push `b7a27b7..df31feb`; VPS checkout fast-forwarded to `df31feb`; `docker compose build` and `docker compose up -d` recreated `app` and `runner` healthy while `caddy` stayed running; port bindings, `10001:10001` read-only/no-cap/no-new-privileges hardening, runner mounts/tmpfs, zero `MOTHERSHIP_*` env keys, compiled Blocker 1 guard strings, HTTPS endpoints/headers, Caddyfile parity and local asset parity all verified.
* **Live Stage 2B re-verification on `df31feb` (verified):** fresh isolated login; cloned `orbit-status-demo` with the write-capable scoped PAT; `PLAN.md Queue` `0/1 slices complete` / `verify: node scripts/verify.mjs`; Fireworks Nexus → Nexus Auto (`auto`), **Build**, **Workspace Jail**; uploaded `design-notes.md` + `status-reference.png` in the same turn (HTTP `201` each; normalized preview `1265x1358`, no EXIF/text chunks); exact `/next` SSE completed (`status: completed`) with **582.35 tok/s**, `220,558` input / `7,793` output tokens, `174,716` cache-read tokens, `23,794` context tokens, zero `AI_DownloadError`/`Cannot find module 'undici'`, grouped read-only batches, and an actual C2 runner **Shell** card running `node scripts/verify.mjs` (`EXIT 0`, `PASS verification complete`). Diff was limited to `index.html` (+4) and `styles.css` (+28) implementing the header badge from the reference screenshot. **Changed files** snapshot diff verified; **Discard changes** → **Cancel** preserved the diff; **Commit & Open PR** opened **PR #1** (`feat/status-badge` → `main`, https://github.com/climin-ai/orbit-status-demo/pull/1) in 3.5 s, and **Shipped PR history** displayed `PR #1 · Add service status badge to dashboard header` with `Open PR`. Desktop `1440` and mobile `390` checks (sidebar/drawer, composer, Dark/Light) had `0` console errors, `0` CSP violations, and `0` horizontal overflow. Cleanup closed PR #1, deleted `feat/status-badge`, removed the workspace/session/tombstone, and left `main` at `d3a1b28...` with `0` open PRs and only `main`.
* **Stage 2A docs commit/push verified:** `b7a27b776f5d5f2fd1fe8a945fcd37e61301494fa2a0dc7d94ad05f1751421ad` (`docs(release): reconcile b89eab5 production verification and recording target`) fast-forwarded `origin/main`; VPS checkout fast-forwarded to `b7a27b7` without rebuilding `app`/`runner` images. `app` and `runner` remain healthy and `caddy` running on the `b89eab5` application build.
* **Verified live on `b89eab5` in Stage 2B:** fresh isolated login; Fireworks Nexus configured default with `auto` (Nexus Auto); live `/models` discovery (`source: "live"`, 66 models) and `All / Free / Paid` filters (`All (66)`, `Free (0)`, `Paid (0)` with honest empty states); `+ Add Provider` toggle in Provider & Model; Welcome Tour five cards and **Settings → About → Replay Welcome Tour** focus restoration to the Settings button; UI clone of `https://github.com/climin-ai/orbit-status-demo` with the read-capable PAT; workspace tab and active identity; sidebar `plan` badge; `VPS Files` tree (`scripts/verify.mjs`, `AGENTS.md`, `index.html`, `PLAN.md`, `README.md`, `styles.css`), line-numbered `PLAN.md` preview, and `PLAN.md Queue` (`0/1 slices complete`, `verify: node scripts/verify.mjs`).
* **Verified composer/attachments/telemetry on `b89eab5`:** unified composer focus surface (`2px` outer ring, inner textarea border `0px`, `box-shadow: none`, transparent background, no inner pill); `Shift+Enter` multiline (`line one\nline two`, no send); `@file` palette open/dismiss/select (`@index.html`); `/` palette open/dismiss/select (`/next`); `design-notes.md` and `status-reference.png` uploads returned HTTP `201`; text metadata (`615 B`, 613 characters) and image normalized PNG preview (`1265x1358`, 118,705 bytes, PNG chunks `IHDR/pHYs/IDAT/IEND`, no `eXIf`/`tEXt`/`iTXt`/`zTXt`); `Download` links in `VPS Files` and persistent attachment cards; composer disclosure text verified.
* **Verified live Nexus Auto inference and C2 runner (text-only fallback session):** because the combined image + `/next` run was blocked before any provider request (see blockers), a separate fresh session with only `design-notes.md` and exact `/next` in **Build** + **Workspace Jail** completed on **Fireworks Nexus → Nexus Auto** at **841.17 tok/s** (`97,832` input / `6,641` output tokens, `68,996` cache-read tokens, `21,314` context tokens; run `completed`). The feed showed grouped read-only tool batches (`Explored 2 files & searches. · PLAN.md`, `Read 2 files index.html · styles.css`) and an actual C2 runner **Shell** card executing `node scripts/verify.mjs` with `EXIT 0` and `PASS verification complete`. Only `index.html` (+4) and `styles.css` (+29) changed (snapshot `ff8f03c2...`), adding the exact `All systems operational` `role="status"` badge with `aria-hidden` status dot and matching CSS. The model explicitly noted that no image was included, so this is **not** vision verification.
* **Verified Context `/compact` and diff review:** Context & Telemetry showed Session `/next`, Messages `2`, Provider `Fireworks Nexus`, Model `auto`, Context Limit `unavailable`, Total Tokens `104,473`, Cache Tokens `68,996`, Total Cost `unavailable`, Raw Message Log rows `2`, Context Ring `Context usage unavailable`; **Compact** created continuation session `Compact: /next` in ~2.1 s with `## Goal`, `## Completed Work`, `## Files Changed`, `## Remaining Next Steps`. The inline **Changed files** card showed the snapshot-bound `2`-file `+33` diff; **Discard changes** opened the confirmation dialog and **Cancel** preserved the diff.
* **Verified appearance:** **Settings → Appearance** defaulted to Dark; switching to Light re-rendered the active workspace in Light at desktop `1440` and mobile `390` with no horizontal overflow, then switching back to Dark restored the default. Zero unexpected console/network errors and zero CSP violations were observed across Stage 2B checks.
* **Historical Blocker 1 — live Nexus Auto screenshot vision failed on `b89eab5`:** with `design-notes.md` + `status-reference.png` attached, `/next` failed before any provider call with `UPSTREAM_ERROR` (`duration_ms: 23`, `0` tokens, no edits). Server log: `[agent] upstream error AI_DownloadError: Failed to download data:image/…[redacted]: Error: Cannot find module 'undici'`; `Require stack: - /app/dist/index.js`. **Resolved on `df31feb`:** `orchestrator.ts` now decodes inline data URLs to `Uint8Array` before `streamText` and supplies a fail-closed `experimental_download` guard; the bundled regression test passes with no resolvable `undici`, `/app/dist/index.js` contains the guard strings, and live screenshot vision was re-verified on `df31feb` (see Stage 2B re-verification bullet).
* **Historical Blocker 2 — read-only PAT could not push:** the earlier PAT could read/clone `climin-ai/orbit-status-demo` but `git push --dry-run` returned HTTP `403` `Permission to climin-ai/orbit-status-demo.git denied to zvirox`, and **Commit & Open PR** rolled back. **Resolved for rehearsal on `df31feb`:** the write-capable scoped PAT succeeded (`git push --dry-run` exit 0) and opened PR #1; the PR was closed and `feat/status-badge` deleted during cleanup. Rotate/replace the temporary PAT for the actual recording and revoke it afterward.
* **Cleanup verified:** rehearsal workspace deleted with `?purge_files=true` (`files_purged: true`); all rehearsal/test sessions deleted; logout HTTP `200`; cookies/localStorage/sessionStorage cleared; temporary browser profile removed. `GET /api/v1/workspaces` and `/api/v1/sessions` returned `total: 0`; `/workspaces/orbit-status-demo` is absent; `/app/data/attachments` is empty; no `.git-auth-*` helpers remain; `climin-ai/orbit-status-demo` remains at baseline `d3a1b2847d7be257cdcb0ac79392e803b07854ce` with no PRs or extra branches.

**Verified on `b89eab5` in Stage 2A:**
* Normal fast-forward push to `origin/main`; local `HEAD`, `origin/main`, and `git ls-remote origin refs/heads/main` match `b89eab5654cd2547a0369cee0a54040a2469bf6f7268e3ddf178005378618143`.
* VPS checkout fast-forwarded cleanly to `b89eab5`; `docker compose build` and `docker compose up -d` completed with `app` healthy, `runner` healthy, and `caddy` running. Only `caddy` publishes host ports (80/443 TCP, 443 UDP); `app` and `runner` have empty `PortBindings` and expose no host ports.
* `app` and `runner` run as `10001:10001` with `read_only: true`, `cap_drop: [ALL]`, and `no-new-privileges:true`. Runner mounts are only `mothership_workspaces:/workspaces` and `mothership_cache:/cache` plus tmpfs `/app` and `/tmp`; no `mothership_data`, `/app/data` absent, and zero `MOTHERSHIP_*` env key names in runner config or `/proc/1/environ`.
* Non-destructive `bwrap` probe inside runner exited 1 (`No permissions to create new namespace`); `RUNNER_SANDBOX=off` remains verified and unchanged.
* Public HTTPS `/healthz` (`ok`), `/api/v1/health` (`{"status":"ok"}`), security headers (HSTS, strict CSP, nosniff, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`), and live Caddyfile match local `header_up X-Forwarded-For` / `X-Real-IP` overwrite configuration.
* Production asset fingerprints match the local `b89eab5` build for `index.html`, `theme.js`, `csp-eval-guard.js`, primary JS/CSS chunks, and self-hosted Geist fonts.
* Public desktop 1440 and mobile 390 Dark/Light login render with Geist Sans/Mono loaded, no horizontal overflow, and 0 unexpected console/CSP/network errors (only expected anonymous `GET /api/v1/auth/me` 401).
* Fresh isolated browser login succeeded once (no failed attempts and no brute-force triggering): `mothership_session` is `HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/`; `GET /api/v1/system` returned HTTP 200 with `run_command_enabled: true`; G9 Code/Chat toggle, Chat Mode, docked Document Canvas (Preview/Edit/Export `.md`), and Dark/Light workspace shell rendered without errors or overflow; logged out and cleared temporary browser state without creating permanent workspaces.

**Still pending before recording (operator-only pre-record items):**
* Confirm the Fireworks Nexus account spending limit is active (provider key and live `/models` are configured; spending-limit state was not independently verified via API).
* Rotate/replace the temporary write-capable PAT for the actual recording, then revoke it immediately after recording.
* Screen recording layout excludes browser devtools/network panels that could reveal cookies, tokens, headers, `.env`, API keys, PATs, or `RUNNER_SHARED_SECRET`.
* Dry-run the 90-second beats once in a fresh recording session.

The live runner shell check and live screenshot-vision `/next` are verified on `df31feb` (and retained in current `51ca00b`) through actual Mothership C2 **Shell** tool cards (`node scripts/verify.mjs`, `PASS verification complete`) and a completed Nexus Auto run at 582.35 tok/s; PR #1 and Shipped PR history were verified and cleaned up. Option B purged deletion + immediate re-cloning was additionally verified live on `51ca00b`.

**Subsequent recording and submission sequence:**
1. Complete R3.4 live verification and rehearsal.
2. Record the final 90-second demonstration.
3. Upload the video and submit the HackerSquad Startup Track entry with the live URL and GitHub repository.
4. Confirm successful submission before marking R3 complete.

**Submission confirmed (19 Dec 2026):** The HackerSquad Startup Track entry for `mother-ship-code` was submitted on Sat, 19 Dec 2026 at 05:42:11 GMT and is locked. Submission ID: `8d69ec12-41dd-4d15-a562-7666ba080c34`. The read-only entry shows the demo video (`Watch demo`), live URL (<https://mothership.zvirox.in>), public GitHub repository (<https://github.com/climin-ai/mother-ship-code>), and the judge demo password field. The password is intentionally omitted from repository documentation. **R3 is marked complete in `PLAN.md` and the submission evidence is recorded in `VERIFICATION.md` §86.**

**Demo repo:** one clean, disposable public repository containing a `PLAN.md`
with at least one unchecked `- [ ] **Title**` task (no private code or secrets).
**Pre-record state:** fresh session with Welcome Tour available or reset via
Settings → About; Fireworks Nexus `auto` configured with spending limit active;
a write-capable temporary repository-scoped PAT ready; C2 runner healthy and its
actual mounts verified per the R3.4 pre-record checklist below. **Current
blockers:** no live rehearsal blockers remain; operator-only pre-record items
are spending-limit confirmation, rotating/replacing the temporary PAT for the
actual recording, screen-capture hygiene, and the 90-second dry-run.

| Time | Beat | What to show / say |
| :--- | :--- | :--- |
| **0:00–0:08** | **Open on the live product** | Start on `https://mothership.zvirox.in` in a clean browser window. Show the sign-in/app shell, matte dark canvas, and (optionally) the Welcome Tour. Say: “This is Mothership Code, a self-hosted AI coding agent running on my own VPS in a hardened three-service stack — app, isolated C2 runner, and Caddy HTTPS.” |
| **0:08–0:18** | **1. Clone a repo with `PLAN.md`** | Click **+ Clone Repo**, paste the disposable GitHub HTTPS repo URL and the short-lived scoped PAT (masked), and clone. Open the **VPS Files** drawer to show the collapsible tree, line-numbered syntax-tinted preview, `PLAN.md` queue, and sidebar `plan` badge. |
| **0:18–0:30** | **2. Attach notes + screenshot (Nexus Auto vision)** | After the R3.4 screenshot-vision verification succeeds, demonstrate the actual workflow in the composer: attach a small `.md` notes/plan file and a screenshot, then show upload progress, the disclosure text, EXIF-stripped preview cards, `Download`, and the selected **Fireworks Nexus → Nexus Auto** model. Mention that Nexus Auto was live-verified with image input during G2 on 16 December 2026 and that custom/unknown models fall back safely with an honest text notice. Do not narrate pending verification tasks during the final recording. |
| **0:30–0:52** | **3. Run `/next` on Nexus Auto** | Type exactly `/next` in Build mode and send. Show streaming text, live `tok/s`, a grouped read-only tool batch (`Explored …`), and a C2 runner **Shell** card executing a real check (e.g. `node -v && pnpm --version` or the slice verify command) inside the isolated `runner` sidecar. Mention auto-loaded bounded `AGENTS.md` guidance, prompt caching, old-tool-output pruning, the 3-strike `doom_loop` breaker, and `@file` / `/` composer palettes. |
| **0:52–1:12** | **4. Review diff → Discard changes / Commit & Open PR** | Open the inline **Changed files** diff card, show the snapshot-bound preview and file list, and open the **Discard changes** confirmation dialog (show it, then Cancel — or demonstrate on a scratch change). Click **Commit & Open PR**, switch to GitHub, and show the opened PR with the pushed commit and matching files. Mention Shipped PR history and that stale snapshots are refused. |
| **1:12–1:22** | **5. Launch controls, G9 & `/compact`** | Briefly open full-pane **Settings → Providers** and **Models** to show `+ Add Provider`, live `/models`, and `All / Free / Paid` filters; show **About** and Welcome Tour replay. Switch to **Chat Mode** briefly to show the G9 dual-mode workspace and docked **Document Canvas** with Markdown export, and open the Context drawer to show the **Compact** `/compact` continuation handoff action. |
| **1:22–1:30** | **6. Appearance switch + close** | Return to **Settings → Appearance** and switch **Dark ↔ Light**. Show the workspace re-render cleanly in the other theme. Close on the live URL: “Clone, `/next`, isolated runner shell, diff undo, PR, and Dark/Light — self-hosted on one VPS.” |

**Truthfulness guardrails during recording:**

* Do not show `.env`, API keys, cookies, PAT values, `RUNNER_SHARED_SECRET`, or
  auth headers on screen.
* Shell commands run only inside the isolated C2 `runner` sidecar; never imply
  host-level, root, Docker-socket, or other-tenant access. Be precise if asked:
  the C2 isolation design and historical verification confirm the runner has no
  `/app/data` or `MOTHERSHIP_*` secrets; re-verify actual runner mounts before
  recording per the R3.4 checklist. Sibling-workspace reads on the shared
  `/workspaces` volume remain possible with `RUNNER_SANDBOX=off` (documented in
  [`SECURITY.md`](SECURITY.md)).
* Do not claim vision works for custom/unknown models; only Nexus Auto was
  live-verified with image input during G2 on 16 December 2026 and re-verified
  end-to-end on `df31feb` on 18 December 2026, while others show the honest
  text fallback. Do not narrate pending internal verification tasks during the
  final recording.
* Close or note the demo PR/branch only after recording; never leave disposable
  credentials behind.

---

## 3. Pre-record & post-submit operator checklist

### Pre-record

- [x] Clean, disposable public demo repository contains a valid `PLAN.md` with
  at least one `- [ ] **Title**` task (and optional `**Verify:**` line).
  Verified in Stage 2B: `climin-ai/orbit-status-demo` baseline
  `d3a1b2847d7be257cdcb0ac79392e803b07854ce` contains a valid `PLAN.md` and was
  restored to that clean baseline after cleanup.
- [x] Fresh Mothership Code session opened on <https://mothership.zvirox.in>;
  no leftover private workspaces, sessions, or attachments from other work.
  Verified after Stage 2B cleanup and again after Option B live verification on
  `51ca00b`: `GET /api/v1/workspaces` and `GET /api/v1/sessions` both returned
  `total: 0`; `/workspaces/orbit-status-demo` is absent; `/app/data/attachments`
  is empty; `GIT_AUTH_HELPERS=0`. Re-check in the fresh recording window.
- [x] Welcome Tour is available (or reset via **Settings → About**), and
  full-pane **Settings & About** is ready to show. Verified in Stage 2B: five
  tour cards rendered; **Settings → About → Replay Welcome Tour** opened the tour
  and returned focus to the Settings button after dismissal.
- [ ] Fireworks Nexus is configured with `Nexus Auto` (`auto`) and a **spending
  limit is active** on the provider account; key rotation plan noted. Verified
  configured default `auto` with a stored key and live `/models` (`source:
  live`, 66 models); spending-limit state still requires operator confirmation.
- [x] Live vision is verified with a screenshot + `.md` attachment on Nexus Auto;
  custom/unknown-model fallback notice is understood. **Verified on `df31feb`
  (18 Dec 2026):** `design-notes.md` + `status-reference.png` uploaded HTTP
  `201`; exact `/next` completed on Nexus Auto at **582.35 tok/s**
  (`220,558` input / `7,793` output tokens, `174,716` cache-read, `23,794`
  context) with zero `AI_DownloadError`/`undici`, implementing the badge from
  the reference screenshot in `index.html` and `styles.css`.
- [ ] Temporary GitHub PAT is **fine-grained and repository-scoped** to the demo
  repo only (`Contents: Read & write`, `Pull requests: Read & write`) with a
  short expiry; revoke it immediately after recording. **Rehearsal verified:**
  the write-capable scoped PAT passed `git push --dry-run` and opened PR #1 on
  `df31feb`; PR #1 was closed and `feat/status-badge` deleted during cleanup.
  Rotate/replace the temporary PAT for the actual recording and revoke it
  afterward.
- [ ] Screen recording layout excludes browser devtools/network panels that
  could reveal cookies, tokens, headers, `.env`, API keys, PATs, or
  `RUNNER_SHARED_SECRET`.
- [x] Live VPS at commit `51ca00b` is healthy and reachable:
  `docker compose ps` shows `app` healthy, `runner` healthy, and `caddy` running.
  Stage 2A verified on 18 Dec 2026, the `df31feb` deployment re-verified the
  hardened posture and compiled guard strings, and the `51ca00b` rebuild
  re-verified: only `caddy` publishes host ports (80/443 TCP and 443 UDP);
  `app` and `runner` have empty `PortBindings` and no host ports;
  `app`/`runner` run as `10001:10001` with `read_only: true`, `cap_drop: [ALL]`,
  and `no-new-privileges:true`; runner mounts are only
  `mothership_workspaces:/workspaces` and `mothership_cache:/cache` plus tmpfs
  `/app` and `/tmp`, with no `mothership_data`, `/app/data` absent, and zero
  `MOTHERSHIP_*` env key names. `RUNNER_SANDBOX=off` and the `bwrap` probe
  (`No permissions to create new namespace`) remain accurately documented.
  HTTPS certificate validation succeeds for `https://mothership.zvirox.in`,
  `GET /healthz` returns `ok`, and `GET /api/v1/health` returns
  `{"status":"ok"}`. `51ca00b` was pushed and rebuilt on the VPS checkout;
  `app`/`runner` are healthy on the `51ca00b` image, Caddyfile and local asset
  parity were verified, and live migration `014` plus UI purge/re-clone passed.
- [x] Authenticated production smoke test on `51ca00b` (and historical `df31feb`/`b89eab5` checks): fresh isolated login succeeded once on `51ca00b`; on `df31feb`, session cookie flags were verified and `/api/v1/system` returned HTTP 200 with `run_command_enabled: true`. Live `51ca00b` verification confirmed UI clone `201`, purge `200` `files_purged: true`, immediate re-clone `201` with a new ID, logout `200`, and cleanup `total: 0` for workspaces and sessions with historical soft-deleted rows preserved. Live `df31feb` Stage 2B rehearsal verified clone/workspace tab/active identity, sidebar `plan` badge, `PLAN.md Queue` (`0/1 slices complete`, `verify: node scripts/verify.mjs`), attachments upload `201` with EXIF-stripped preview and disclosure, live screenshot vision `/next`, C2 runner shell, snapshot-bound **Changed files** diff, **Discard changes** → **Cancel**, **Commit & Open PR** PR #1, **Shipped PR history** (`PR #1 · Add service status badge to dashboard header · Open PR`), and responsive desktop `1440` / mobile `390` navigation/drawer/composer/Dark-Light checks with 0 console errors, 0 CSP violations, and 0 horizontal overflow. Cleanup restored the clean baseline.
- [x] R3.4 pre-record isolated runner and shell verification on `df31feb`:
  Stage 2A/2B verified the runner's actual mounts (`mothership_workspaces` ->
  `/workspaces`, `mothership_cache` -> `/cache`, tmpfs `/app` and `/tmp`; no
  `mothership_data`), `/app/data` absent, zero `MOTHERSHIP_*` env keys, and
  `bwrap` namespace refusal with `RUNNER_SANDBOX=off`. Live `df31feb` rehearsal
  verified an actual C2 runner **Shell** card executing `node scripts/verify.mjs`
  inside the isolated runner with `EXIT 0` and `PASS verification complete`
  during the vision `/next` run. The documented sibling-workspace read
  limitation under `RUNNER_SANDBOX=off` remains disclosed accurately from
  [`SECURITY.md`](SECURITY.md) §3.1/§3.7.
- [ ] Dry-run launch features in a fresh session: `+ Add Provider` / live
  `/models` + `All / Free / Paid`, `@file` / `/` palettes, `/next`, `/compact`,
  bounded `AGENTS.md` + prompt caching + output pruning + `doom_loop` breaker,
  grouped read-only batches, `VPS Files` tree + preview, **Discard changes**
  confirmation (Cancel/confirm on scratch), **Commit & Open PR** + Shipped PR
  history, full-pane Settings & About, and Dark/Light. Verified on `df31feb`:
  Provider & Model modal (`+ Add Provider`, `All/Free/Paid` filters), `/next`,
  grouped batches, `VPS Files`, Discard Cancel, Commit & Open PR + Shipped PR
  history, Settings/About and Dark/Light; remaining: fresh-session `@file` and
  `/compact` re-checks on `df31feb` (historically verified on `b89eab5`) and the
  90-second beats dry-run.
- [ ] Dry-run the 90-second beats once in a fresh session so the final recording
  is clean and under time. Live rehearsal blockers are resolved; the beats
  dry-run waits only on operator spending-limit confirmation, final PAT rotation
  for recording, and clean screen-capture setup.

### Post-submit

- [ ] Revoke the temporary demo PAT and remove/close the disposable demo PR or
  branch if appropriate; rotate any temporary provider key.
- [x] Confirm the recorded video is uploaded and the HackerSquad Startup Track
  submission is submitted with the live URL
  (<https://mothership.zvirox.in>) and GitHub repo
  (<https://github.com/climin-ai/mother-ship-code>).
- [x] Confirm video, live URL, and submission are all complete **before
  Mon, Dec 21, 2026 at 07:59 UTC (1:29 PM IST)**.
- [x] Only after that confirmation, mark **R3** complete in `PLAN.md` and record
  the submission/video evidence in `VERIFICATION.md` (without secrets).
