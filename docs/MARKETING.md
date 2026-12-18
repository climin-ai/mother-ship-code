# MARKETING.md — HackerSquad Startup Track Submission & Demo Plan

> Live product: <https://mothership.zvirox.in>
> Source: <https://github.com/climin-ai/mother-ship-code>
> Current production application release: commit `b89eab5` (Phase G G1–G9 + C2, self-hosted Geist typography, R1–R42 UI polish, R3.3 Settings/Tour disclosure and keyboard-focus corrections, Slice G9 Code/Chat dual mode + docked Document Canvas + Markdown export, Security A–B4 hardening, and dependency maintenance, 18 Dec 2026; previous production release `cbf45c5`)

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
Auto inference on the current `b89eab5` release remains an R3.4 (Stage 2B)
pre-record check. Tokens, tool calls, usage, and context telemetry stream into the canvas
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
live-verified with image input during G2 on 16 December 2026. End-to-end
screenshot vision on the current application release `b89eab5` remains an R3.4
(Stage 2B) pre-record verification requirement. Custom/unknown models fall back safely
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
`RUNNER_*` values. The current `b89eab5` release Stage 2A deployment (18 Dec
2026) directly re-verified the hardened Compose posture: `app` and `runner`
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
with `run_command_enabled: true` on `b89eab5`; that boolean confirms advertised
availability, not successful runner command execution. Actual C2 **Shell**
tool-card command execution and the remaining workspace/demo workflows are
R3.4 (Stage 2B) pre-record checks below. The demo never claims host-level access;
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

**Recording target:** <https://mothership.zvirox.in> (current application release `b89eab5`; previous production release `cbf45c5`; prior documentation reconciliation `29405aa`)
**Release verification status (18 Dec 2026):**

**Verified on `b89eab5`:**
* Normal fast-forward push to `origin/main`; local `HEAD`, `origin/main`, and `git ls-remote origin refs/heads/main` match `b89eab5654cd2547a0369cee0a54040a2469bf6f7268e3ddf178005378618143`.
* VPS checkout fast-forwarded cleanly to `b89eab5`; `docker compose build` and `docker compose up -d` completed with `app` healthy, `runner` healthy, and `caddy` running. Only `caddy` publishes host ports (80/443 TCP, 443 UDP); `app` and `runner` have empty `PortBindings` and expose no host ports.
* `app` and `runner` run as `10001:10001` with `read_only: true`, `cap_drop: [ALL]`, and `no-new-privileges:true`. Runner mounts are only `mothership_workspaces:/workspaces` and `mothership_cache:/cache` plus tmpfs `/app` and `/tmp`; no `mothership_data`, `/app/data` absent, and zero `MOTHERSHIP_*` env key names in runner config or `/proc/1/environ`.
* Non-destructive `bwrap` probe inside runner exited 1 (`No permissions to create new namespace`); `RUNNER_SANDBOX=off` remains verified and unchanged.
* Public HTTPS `/healthz` (`ok`), `/api/v1/health` (`{"status":"ok"}`), security headers (HSTS, strict CSP, nosniff, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`), and live Caddyfile match local `header_up X-Forwarded-For` / `X-Real-IP` overwrite configuration.
* Production asset fingerprints match the local `b89eab5` build for `index.html`, `theme.js`, `csp-eval-guard.js`, primary JS/CSS chunks, and self-hosted Geist fonts.
* Public desktop 1440 and mobile 390 Dark/Light login render with Geist Sans/Mono loaded, no horizontal overflow, and 0 unexpected console/CSP/network errors (only expected anonymous `GET /api/v1/auth/me` 401).
* Fresh isolated browser login succeeded once (no failed attempts and no brute-force triggering): `mothership_session` is `HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/`; `GET /api/v1/system` returned HTTP 200 with `run_command_enabled: true`; G9 Code/Chat toggle, Chat Mode, docked Document Canvas (Preview/Edit/Export `.md`), and Dark/Light workspace shell rendered without errors or overflow; logged out and cleared temporary browser state without creating permanent workspaces.

**Still pending before recording (R3.4 / Stage 2B pre-record checks):**
* Authenticated workspace/session workflows (clone/create/select, workspace tabs/active identity).
* Composer focus, multiline input, attachments, `@file` and slash-command palettes.
* File tree, previews, and Context telemetry.
* Actual C2 runner shell command execution through a Mothership **Shell** tool card (for example `node -v && pnpm --version`).
* Actual Nexus Auto inference and end-to-end screenshot vision on `b89eab5`.
* Complete `/next` workflow, reviewed diff, disposable GitHub PR, and shipped history.

The enabled capability boolean confirms advertised availability. It does not establish successful runner command execution. The current application release has not completed a live runner command or end-to-end screenshot-vision verification; those remain R3.4 (Stage 2B) pre-record checks below.

**Subsequent recording and submission sequence:**
1. Complete R3.4 live verification and rehearsal.
2. Record the final 90-second demonstration.
3. Upload the video and submit the HackerSquad Startup Track entry with the live URL and GitHub repository.
4. Confirm successful submission before marking R3 complete.

**Demo repo:** one clean, disposable public repository containing a `PLAN.md`
with at least one unchecked `- [ ] **Title**` task (no private code or secrets).
**Pre-record state:** fresh session with Welcome Tour available or reset via
Settings → About; Fireworks Nexus `auto` configured with spending limit active;
temporary repository-scoped PAT ready; C2 runner healthy and its actual mounts
verified per the R3.4 pre-record checklist below.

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
  live-verified with image input during G2 on 16 December 2026, while others
  show the honest text fallback. Complete the R3.4 (Stage 2B) end-to-end
  screenshot-vision verification on `b89eab5` before recording; do not narrate pending internal
  verification tasks during the final recording.
* Close or note the demo PR/branch only after recording; never leave disposable
  credentials behind.

---

## 3. Pre-record & post-submit operator checklist

### Pre-record

- [ ] Clean, disposable public demo repository contains a valid `PLAN.md` with
  at least one `- [ ] **Title**` task (and optional `**Verify:**` line).
- [ ] Fresh Mothership Code session opened on <https://mothership.zvirox.in>;
  no leftover private workspaces, sessions, or attachments from other work.
- [ ] Welcome Tour is available (or reset via **Settings → About**), and
  full-pane **Settings & About** is ready to show.
- [ ] Fireworks Nexus is configured with `Nexus Auto` (`auto`) and a **spending
  limit is active** on the provider account; key rotation plan noted.
- [ ] Live vision is verified with a screenshot + `.md` attachment on Nexus Auto;
  custom/unknown-model fallback notice is understood.
- [ ] Temporary GitHub PAT is **fine-grained and repository-scoped** to the demo
  repo only (`Contents: Read & write`, `Pull requests: Read & write`) with a
  short expiry; revoke it immediately after recording.
- [ ] Screen recording layout excludes browser devtools/network panels that
  could reveal cookies, tokens, headers, `.env`, API keys, PATs, or
  `RUNNER_SHARED_SECRET`.
- [ ] Live VPS at commit `b89eab5` is healthy and reachable:
  `docker compose ps` shows `app` healthy, `runner` healthy, and `caddy` running.
  Verified on 18 Dec 2026: only `caddy` publishes host ports (80/443 TCP and
  443 UDP); `app` and `runner` have empty `PortBindings` and no host ports;
  `app`/`runner` run as `10001:10001` with `read_only: true`,
  `cap_drop: [ALL]`, and `no-new-privileges:true`; runner mounts are only
  `mothership_workspaces:/workspaces` and `mothership_cache:/cache` plus tmpfs
  `/app` and `/tmp`, with no `mothership_data`, `/app/data` absent, and zero
  `MOTHERSHIP_*` env key names. `RUNNER_SANDBOX=off` and the `bwrap` probe
  (`No permissions to create new namespace`) remain accurately documented.
  HTTPS certificate validation succeeds for `https://mothership.zvirox.in`,
  `GET /healthz` returns `ok`, and `GET /api/v1/health` returns
  `{"status":"ok"}`.
- [ ] Authenticated production smoke test on `b89eab5`: fresh isolated login
  succeeded once (no failed attempts), session cookie flags verified, and
  `/api/v1/system` returned HTTP 200 with `run_command_enabled: true`. G9
  Code/Chat toggle, Chat Mode, Document Canvas (Preview/Edit/Export `.md`),
  and Dark/Light workspace shell rendered without errors or overflow; temporary
  browser state was logged out and cleared without creating permanent
  workspaces. **Stage 2B pending checks:** authenticated workspace/session
  workflows, workspace tabs/active identity, composer focus/multiline input,
  attachments, `@file` and `/` palettes, file tree/previews/Context telemetry,
  and full desktop/mobile interaction rehearsal.
- [ ] R3.4 pre-record isolated runner and shell verification on `b89eab5`:
  Stage 2A verified the runner's actual mounts (`mothership_workspaces` ->
  `/workspaces`, `mothership_cache` -> `/cache`, tmpfs `/app` and `/tmp`; no
  `mothership_data`), `/app/data` absent, zero `MOTHERSHIP_*` env keys, and
  `bwrap` namespace refusal with `RUNNER_SANDBOX=off`. **Stage 2B pending
  check:** a harmless shell command (for example `node -v && pnpm --version`)
  must still complete through an actual Mothership C2 **Shell** tool card, and
  the documented sibling-workspace read limitation under `RUNNER_SANDBOX=off`
  remains disclosed accurately from [`SECURITY.md`](SECURITY.md) §3.1/§3.7.
- [ ] Dry-run launch features in a fresh session: `+ Add Provider` / live
  `/models` + `All / Free / Paid`, `@file` / `/` palettes, `/next`, `/compact`,
  bounded `AGENTS.md` + prompt caching + output pruning + `doom_loop` breaker,
  grouped read-only batches, `VPS Files` tree + preview, **Discard changes**
  confirmation (Cancel/confirm on scratch), **Commit & Open PR** + Shipped PR
  history, full-pane Settings & About, and Dark/Light.
- [ ] Dry-run the 90-second beats once in a fresh session so the final recording
  is clean and under time.

### Post-submit

- [ ] Revoke the temporary demo PAT and remove/close the disposable demo PR or
  branch if appropriate; rotate any temporary provider key.
- [ ] Confirm the recorded video is uploaded and the HackerSquad Startup Track
  submission is submitted with the live URL
  (<https://mothership.zvirox.in>) and GitHub repo
  (<https://github.com/climin-ai/mother-ship-code>).
- [ ] Confirm video, live URL, and submission are all complete **before
  Mon, Dec 21, 2026 at 07:59 UTC (1:29 PM IST)**.
- [ ] Only after that confirmation, mark **R3** complete in `PLAN.md` and record
  the submission/video evidence in `VERIFICATION.md` (without secrets).
