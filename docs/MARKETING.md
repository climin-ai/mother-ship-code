# MARKETING.md — HackerSquad Startup Track Submission & Demo Plan

> Live product: <https://mothership.zvirox.in>
> Source: <https://github.com/climin-ai/mother-ship-code>
> Verified live deployment: commit `5ef3bb1` (R2 acceptance, 16 Dec 2026)

---

## 1. HackerSquad Startup Track submission copy

### Project title

**Mothership Code**

### One-line tagline

**A self-hosted AI coding agent for your own VPS: clone a repo, run `/next`, review the diff, and open the pull request from the browser.**

### Short pitch

Mothership Code turns a single Linux VPS into a private, browser-based AI coding
workspace. Deploy it with Docker Compose and Caddy Auto-HTTPS, connect Fireworks
Nexus (`auto`) or any OpenAI-compatible provider, clone a GitHub repository, and
let the agent execute the next `PLAN.md` slice, edit files, review a
snapshot-bound diff, and open a real pull request. No local IDE, no shared
control plane, no external database — just TypeScript, SQLite WAL, encrypted
secrets, and a fast streaming canvas at <https://mothership.zvirox.in>.

### Detailed submission write-up

**What it is.** Mothership Code is a self-hosted, single-admin Linux VPS AI
coding agent. A two-service Docker Compose stack runs a hardened Node 22/Hono
server (`app`) behind Caddy 2 (`caddy`), which provisions automatic HTTPS and is
the only ingress. The app runs as non-root `uid=10001` with a read-only root
filesystem, all capabilities dropped, and `no-new-privileges`; repositories,
SQLite WAL data, and toolchain caches live on named volumes. The stack is a
100% TypeScript `pnpm` monorepo: React 19 + Vite + Tailwind 4 + shadcn/ui on the
frontend, Hono + `@ai-sdk/openai-compatible` + `better-sqlite3` on the server,
and shared Zod schemas in `packages/shared`. Provider API keys and GitHub PATs
are encrypted at rest with AES-256-GCM; the admin session is an HTTP-only,
`Secure`, `SameSite=Strict` JWT cookie. There is no local IDE dependency — the
entire workflow runs in the browser against your VPS.

**Ultra-fast streaming with Fireworks Nexus.** On the live deployment, Fireworks
Nexus is configured with the `auto` (Nexus Auto) model. Streaming inference was
measured at up to **1,036 tok/s** on `https://mothership.zvirox.in` (throughput
excluding tool time). Tokens, tool calls, usage, and context telemetry stream
into the canvas in real time.

**Built-in `/next` plan execution.** A cloned repository with a `PLAN.md`
containing `- [ ] **Title**` tasks can be driven with the exact message `/next`.
The server parses the next unchecked slice, injects it as the task, and the
agent works through it with the workspace file tools. The Files drawer shows
the plan queue and the sidebar marks runnable plans.

**Review before you ship.** Every diff is bound to a snapshot (paths and content
hashes). The operator reviews the live diff, then clicks **Commit & Open PR**;
the server re-validates the snapshot, creates the branch and commit, pushes, and
opens a real GitHub pull request. A stale or incomplete review is refused.

**Persistent chat attachments.** Text/code files and PNG/JPEG/WebP images can be
attached in the composer (picker, drag-drop, or paste). Text is sent as bounded
context; images are normalized (≤1568 px, metadata stripped) and sent as
previews only when the selected model supports vision. Cards persist in the
conversation with authorized previews and downloads. With `Nexus Auto` selected,
the vision-disabled fallback is honest: the image is stored and previewed, and
the model is told the image was skipped rather than sending bytes it cannot use.

**Dark/Light themes.** The interface ships a matte charcoal default with a
Cherry Royal Red and Royal Dark Blue accent system, plus a Light theme. Token
contrast is verified numerically against WCAG AA in the theme tests, and the
appearance choice persists across reloads via **Settings → Appearance**.

**Honest D2.1 production security posture.** The live VPS runs with
`RUN_COMMAND_ENABLED=false`. In production this disables shell execution:
`run_command` is refused by deployment policy before any process is spawned or
approval is requested. The UI shows a **Shell disabled** badge. The live demo
therefore never claims arbitrary shell commands or test suites ran on the VPS;
what runs live is the agent's workspace file toolset (`list_files`, `read_file`,
`search_code`, `write_file`, `git_diff`), `/next`, diff review, and the GitHub PR
flow. Elevated filesystem modes (`extended_path`, `full_ssd`) remain
unavailable unless explicitly provisioned. If a local development-only
`run_command` clip is ever shown, it must be explicitly labeled **local
development environment** — it is not the live VPS deployment. The residual
isolation limitation and deployment decision are documented in
[`SECURITY.md`](SECURITY.md) §3.7 and §4.2.

### Links

* **Live URL:** <https://mothership.zvirox.in>
* **GitHub repository:** <https://github.com/climin-ai/mother-ship-code>
* **Setup & operator guide:** [`docs/SETUP.md`](SETUP.md)
* **Troubleshooting:** [`docs/DEBUGGING.md`](DEBUGGING.md)

### Tech stack tags

`TypeScript` · `Node.js 22` · `React 19` · `Vite` · `Hono` · `Tailwind CSS 4` ·
`shadcn/ui` · `Vercel AI SDK` · `SQLite (WAL)` · `better-sqlite3` ·
`Docker Compose` · `Caddy 2 Auto-HTTPS` · `Fireworks Nexus` ·
`Climin AI Gateway` · `OpenAI-compatible` · `Self-hosted` · `Single-admin`

---

## 2. 90-second live-VPS demo script

**Recording target:** <https://mothership.zvirox.in>
**Demo repo:** one clean, disposable public repository containing a `PLAN.md`
with at least one unchecked `- [ ] **Title**` task (no private code or secrets).
**Pre-record state:** fresh session, Fireworks Nexus key configured, spending
limit active, temporary repository-scoped PAT ready.

| Time | Beat | What to show / say |
| :--- | :--- | :--- |
| **0:00–0:10** | **Open on the live product** | Start on `https://mothership.zvirox.in` in a clean browser window. Briefly show the secure sign-in/app shell and the matte dark canvas. Say: “This is Mothership Code, a self-hosted AI coding agent running on my own VPS behind Caddy HTTPS.” |
| **0:10–0:22** | **1. Clone a repo with `PLAN.md`** | Click **+ Clone Repo**, paste the disposable GitHub HTTPS repo URL, paste the short-lived scoped PAT (do not show any other secret), and clone. Open the VPS Files drawer to show `PLAN.md` and the plan queue. |
| **0:22–0:36** | **2. Attach notes + screenshot** | In the composer, attach a small `.md` notes/plan file and a screenshot. Show upload progress, the disclosure text (text as bounded context; images as normalized previews only when vision is supported), and the persistent attachment cards with preview/`Download`. Select **Fireworks Nexus → Nexus Auto**. If you send the image with `auto`, show the honest vision-disabled note/response (the image is previewed and stored; it is skipped for the text-only model rather than failing). |
| **0:36–0:57** | **3. Run `/next` on Nexus Auto** | Type exactly `/next` in Build mode and send. Show the streaming response and live `tok/s` readout, the supported workspace file tools (`list_files`, `read_file`, `search_code`, `write_file`, `git_diff`), and the **Shell disabled** badge. Say explicitly: “Shell execution is disabled by production policy on this deployment — no commands or test suites are running on the VPS; the agent is editing the workspace with the file tools.” |
| **0:57–1:18** | **4. Review diff → Commit & Open PR** | Open the inline **Changed files** diff card, show the snapshot-bound preview and file list, then click **Commit & Open PR**. Switch to GitHub and show the opened PR with the pushed commit and changed files matching the preview. Keep the PR link visible long enough to read; this is the real shipped result. |
| **1:18–1:30** | **5. Appearance switch + close** | Return to Mothership Code, open **Settings → Appearance**, and switch **Dark ↔ Light**. Show the same workspace re-render cleanly in the other theme. Close on the live URL: “Clone, `/next`, diff, PR, and a theme that works — self-hosted on one VPS.” |

**Truthfulness guardrails during recording:**

* Do not show `.env`, API keys, cookies, or PAT values on screen.
* Do not imply the live VPS ran shell commands or test suites while
  `RUN_COMMAND_ENABLED=false`; say the file tools and `/next` are what ran.
* If a local development-only `run_command` clip is ever added, label it clearly
  as a **local development environment**, not the live deployment.
* Close or note the demo PR/branch only after the recording is complete; never
  leave disposable credentials behind.

---

## 3. Pre-record & post-submit operator checklist

### Pre-record

- [ ] Clean, disposable public demo repository contains a valid `PLAN.md` with
  at least one `- [ ] **Title**` task (and optional `**Verify:**` line).
- [ ] Fresh Mothership Code session opened on <https://mothership.zvirox.in>;
  no leftover private workspaces, sessions, or attachments from other work.
- [ ] Fireworks Nexus is configured with `Nexus Auto` (`auto`) and a **spending
  limit is active** on the provider account; key rotation plan noted.
- [ ] Temporary GitHub PAT is **fine-grained and repository-scoped** to the demo
  repo only (`Contents: Read & write`, `Pull requests: Read & write`) with a
  short expiry; revoke it immediately after recording.
- [ ] Screen recording layout excludes browser devtools/network panels that
  could reveal cookies, tokens, or headers; never display `.env`, API keys,
  cookies, or PATs.
- [ ] Live VPS still shows `run_command_enabled: false` and the **Shell
  disabled** badge; `https://mothership.zvirox.in/healthz` returns `ok` and
  `/api/v1/health` returns `{"status":"ok"}`.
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
