# MARKETING.md — HackerSquad Startup Track Submission & Demo Plan

> Live product: <https://mothership.zvirox.in>
> Source: <https://github.com/climin-ai/mother-ship-code>
> Verified live deployment: commit `cbf45c5` (Phase G G1–G8 + C2, Geist typography, R1–R42 UI polish, 17 Dec 2026)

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
* **`caddy`** — Caddy 2 with automatic Let's Encrypt HTTPS, the only ingress
  (ports 80/443); neither `app` nor `runner` publishes a host port.

The stack is a 100% TypeScript `pnpm` monorepo: React 19 + Vite + Tailwind 4 +
shadcn/ui on the frontend, Hono + `@ai-sdk/openai-compatible` +
`better-sqlite3` on the server, and shared Zod schemas in `packages/shared`.
Provider API keys and GitHub PATs are encrypted at rest with AES-256-GCM; the
admin session is an HTTP-only, `Secure`, `SameSite=Strict` JWT cookie. There is
no local IDE dependency — the entire workflow runs in the browser against your
VPS.

**Ultra-fast streaming with Fireworks Nexus.** On the live deployment, Fireworks
Nexus is configured with the `auto` (Nexus Auto) model. Streaming inference was
measured at up to **1,036 tok/s** on `https://mothership.zvirox.in` (throughput
excluding tool time). Tokens, tool calls, usage, and context telemetry stream
into the canvas in real time.

**Launch features shipped in Phase G (G1–G8 + C2) and the R1–R42 correction cycle.**

* **Welcome Tour:** five-card first-login tour with persisted dismissal and
  replay from Settings → About / WorkspaceDetails.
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

**Persistent chat attachments with live-verified Nexus Auto vision.**
Text/code files and PNG/JPEG/WebP images can be attached in the composer
(picker, drag-drop, or paste). Text is sent as bounded context; images are
normalized (≤1568 px, EXIF/metadata stripped) and sent as previews only when the
selected model supports vision. `fireworks/auto` (**Nexus Auto**) supports
live-verified vision, so attaching screenshots alongside `.md`/code files works
end-to-end. Custom/unknown models fall back safely with an honest text notice
rather than sending bytes they cannot use. Cards persist in the conversation
with authorized previews and downloads.

**Dark/Light themes.** The interface ships a matte charcoal default with a
Cherry Royal Red and Royal Dark Blue accent system, plus a Light theme and
System mode. Token contrast is verified numerically against WCAG AA in the
theme tests, and the appearance choice persists across reloads via **Settings →
Appearance**.

**Honest C2 production security posture.** The C2 isolation was originally
live-verified on commit `c080af0` (16 Dec 2026): `run_command` executes inside
the isolated C2 `runner` sidecar — never in the app container. That historical
verification confirmed the runner has no `/app/data`, no SQLite, no
`MOTHERSHIP_ENCRYPTION_KEY` / `MOTHERSHIP_JWT_SECRET` / admin password, and no
provider keys or PATs, and that its child `env` contains zero `MOTHERSHIP_*` or
`RUNNER_*` values. The current `cbf45c5` release deployment check (17 Dec 2026)
re-confirmed the same hardened Compose posture: the `runner` mounts only
`mothership_workspaces` and `mothership_cache` (no `mothership_data`), carries
no `MOTHERSHIP_*` environment keys, and keeps `read_only: true`,
`cap_drop: [ALL]`, and `no-new-privileges:true`. `RUNNER_URL` and
`RUNNER_SHARED_SECRET` are required together; standalone production with
`RUN_COMMAND_ENABLED=true` still refuses to boot, and Compose defaults
`RUN_COMMAND_ENABLED=false` unless explicitly enabled with the runner
configured. `RUNNER_SANDBOX=off` is the verified default because bubblewrap
cannot create namespaces under the hardened Docker container on this kernel;
sibling-workspace reads on the shared `/workspaces` volume remain possible when
`off` (writes to siblings are blocked by the denylist), documented honestly in
[`SECURITY.md`](SECURITY.md) §3.1/§3.7. Elevated filesystem modes
(`extended_path`, `full_ssd`) remain unavailable unless explicitly provisioned.
Authenticated `/api/v1/system` and live runner-shell checks were not performed
during the 17 Dec 2026 release verification; they remain required operator
pre-record checks below. The demo never claims host-level access; shell
commands run only inside the C2 runner sidecar.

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

**Recording target:** <https://mothership.zvirox.in> (live commit `cbf45c5`)
**Release verification status:** public health and unauthenticated desktop/mobile Dark/Light login smoke checks passed on 17 Dec 2026; authenticated workspace, settings, drawer and runner-shell checks were **NOT RUN** during release verification and remain operator pre-record checks below.
**Demo repo:** one clean, disposable public repository containing a `PLAN.md`
with at least one unchecked `- [ ] **Title**` task (no private code or secrets).
**Pre-record state:** fresh session with Welcome Tour available or reset via
Settings → About; Fireworks Nexus `auto` configured with live-verified vision
and spending limit active; temporary repository-scoped PAT ready; C2 runner
healthy.

| Time | Beat | What to show / say |
| :--- | :--- | :--- |
| **0:00–0:08** | **Open on the live product** | Start on `https://mothership.zvirox.in` in a clean browser window. Show the sign-in/app shell, matte dark canvas, and (optionally) the Welcome Tour. Say: “This is Mothership Code, a self-hosted AI coding agent running on my own VPS in a hardened three-service stack — app, isolated C2 runner, and Caddy HTTPS.” |
| **0:08–0:18** | **1. Clone a repo with `PLAN.md`** | Click **+ Clone Repo**, paste the disposable GitHub HTTPS repo URL and the short-lived scoped PAT (masked), and clone. Open the **VPS Files** drawer to show the collapsible tree, line-numbered syntax-tinted preview, `PLAN.md` queue, and sidebar `plan` badge. |
| **0:18–0:30** | **2. Attach notes + screenshot (Nexus Auto vision)** | In the composer, attach a small `.md` notes/plan file and a screenshot. Show upload progress, the disclosure text, EXIF-stripped preview cards, and `Download`. Select **Fireworks Nexus → Nexus Auto** and note that live-verified vision sends the preview end-to-end; custom/unknown models fall back safely with an honest text notice. |
| **0:30–0:52** | **3. Run `/next` on Nexus Auto** | Type exactly `/next` in Build mode and send. Show streaming text, live `tok/s`, a grouped read-only tool batch (`Explored …`), and a C2 runner **Shell** card executing a real check (e.g. `node -v && pnpm --version` or the slice verify command) inside the isolated `runner` sidecar. Mention auto-loaded bounded `AGENTS.md` guidance, prompt caching, old-tool-output pruning, the 3-strike `doom_loop` breaker, and `@file` / `/` composer palettes. |
| **0:52–1:12** | **4. Review diff → Discard changes / Commit & Open PR** | Open the inline **Changed files** diff card, show the snapshot-bound preview and file list, and open the **Discard changes** confirmation dialog (show it, then Cancel — or demonstrate on a scratch change). Click **Commit & Open PR**, switch to GitHub, and show the opened PR with the pushed commit and matching files. Mention Shipped PR history and that stale snapshots are refused. |
| **1:12–1:22** | **5. Launch controls & `/compact`** | Briefly open full-pane **Settings → Providers** and **Models** to show `+ Add Provider`, live `/models`, and `All / Free / Paid` filters; show **About** and Welcome Tour replay. Open the Context drawer briefly to show the **Compact** `/compact` continuation handoff action. |
| **1:22–1:30** | **6. Appearance switch + close** | Return to **Settings → Appearance** and switch **Dark ↔ Light**. Show the workspace re-render cleanly in the other theme. Close on the live URL: “Clone, `/next`, isolated runner shell, diff undo, PR, and Dark/Light — self-hosted on one VPS.” |

**Truthfulness guardrails during recording:**

* Do not show `.env`, API keys, cookies, PAT values, `RUNNER_SHARED_SECRET`, or
  auth headers on screen.
* Shell commands run only inside the isolated C2 `runner` sidecar; never imply
  host-level, root, Docker-socket, or other-tenant access. Be precise if asked:
  the runner has no `/app/data` or `MOTHERSHIP_*` secrets; sibling-workspace
  reads on the shared `/workspaces` volume remain possible with
  `RUNNER_SANDBOX=off` (documented in [`SECURITY.md`](SECURITY.md)).
* Do not claim vision works for custom/unknown models; only Nexus Auto is
  live-verified, while others show the honest text fallback.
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
- [ ] Live VPS at commit `cbf45c5` is healthy and reachable:
  `docker compose ps` shows `app` running and healthy, `runner` running and
  healthy, and `caddy` running (Caddy has no Docker healthcheck; validate it
  externally). Only Caddy publishes the intended HTTP/HTTPS ports (80/443; no
  host ports on `app`/`runner`). HTTPS certificate validation succeeds for
  `https://mothership.zvirox.in`, `GET /healthz` returns `ok`, and
  `GET /api/v1/health` returns `{"status":"ok"}`. These unauthenticated checks
  were verified for the current `cbf45c5` release; historical C2 runner
  hardening was live-verified on `c080af0` and re-checked structurally on
  `cbf45c5`. Authenticated `GET /api/v1/system` capability verification
  (`run_command_enabled: true`) remains a pending pre-record operator check
  (authenticated production checks were NOT RUN during the 17 Dec 2026 release
  verification).
- [ ] Authenticated production smoke test on `cbf45c5`: sign in, verify
  workspace and sidebar render, composer focus has no inner pill, `@file` and
  `/` palettes open and dismiss, responsive Files/Context drawer behavior,
  Settings opens and closes, Dark/Light switch, no unexpected horizontal
  overflow, and no CSP or JavaScript errors.
- [ ] Isolated runner and shell availability verified: authenticated
  `/api/v1/system` reports `run_command_enabled: true`; in a fresh session run a
  harmless check (for example `node -v && pnpm --version`) and confirm a C2
  `runner` **Shell** card appears; re-confirm `runner` has no `mothership_data`
  volume, no `MOTHERSHIP_*` env keys, `/app/data` is absent, and the
  sibling-workspace read scope (`RUNNER_SANDBOX=off`) is noted from
  `SECURITY.md`.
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
