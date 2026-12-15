# Mothership Code — Project Overview

* **Repository:** [https://github.com/climin-ai/mother-ship-code](https://github.com/climin-ai/mother-ship-code)
* **Event:** Fireworks Ultra-fast Buildathon (Startup Track — Nexus Auto: Open & Closed Weights)
* **Build Window:** Monday, Dec 14 – Sunday, Dec 20, 2026 (Deadline: Mon, Dec 21 at 07:59 UTC / 1:29 PM IST)
* **Deployment Target:** Self-hosted Linux VPS (Docker Compose + Caddy Auto-HTTPS)

---

## 1. What We Are Building

**Mothership Code** is a self-hosted, browser-based AI coding agent that runs directly on your own Linux VPS.

Instead of relying on a local development machine, a developer deploys Mothership Code once on any VPS (`docker compose up -d`), opens it in any browser, connects any OpenAI-compatible API (**Fireworks Nexus**, **Climin AI Gateway**, or a custom endpoint), and lets the agent **clone GitHub repos, read/edit files, run shell commands, inspect diffs, and open real Pull Requests**—all from the browser.

### Why It Stands Out
* **Zero Local Machine Needed:** Code, test, and ship PRs from any device using your VPS compute and SSD.
* **Built for Ultra-Fast Inference:** Designed around Fireworks Nexus (1,200+ tok/s) with live `tok/s`, context usage, and cost telemetry.
* **Built-in `/next` Mode:** Automatically reads `PLAN.md` in cloned repos and executes the next unchecked task slice end-to-end.
* **Real VPS Security:** Non-root Docker container, canonical path-jail inside `/workspaces/<slug>`, AES-256-GCM encrypted API keys/PATs, and 4-tier VPS SSD permission controls.

---

## 2. Core v1.0 MVP Features

1. **One-Command VPS Deploy:** Two-service Docker Compose stack (Caddy Auto-HTTPS + Node.js app).
2. **GitHub Workspace Manager:** Clone public or private repos (via encrypted GitHub PAT) into isolated `/workspaces/<slug>` folders.
3. **Autonomous 6-Tool Agent Loop:** Strictly scoped to 6 sandboxed tools (`list_files`, `read_file`, `write_file`, `search_code`, `run_command`, `git_diff`) with timeouts and output caps.
4. **OpenCode-Inspired Web UI:**
   * Top horizontal workspace tabs (one per cloned repo).
   * Collapsible left sidebar with projects and nested chat sessions.
   * Full-width live agent execution canvas (streaming shell output, file reads/edits, and inline unified `git diff`).
   * On-demand slide-over drawers for **Context & Telemetry** and **VPS Files / `PLAN.md`**.
   * Floating bottom composer with `/` commands, `@` files, `#` skills, provider/model/effort picker, and **VPS SSD Permission** selector.
5. **Diff & PR Shipper:** One-click branch creation, commit, push, and GitHub PR creation directly from the browser.
6. **Single-Admin Auth:** Password login with `HttpOnly` JWT session cookie.

---

## 3. Locked Tech Stack (100% TypeScript)

We are keeping the stack lean, popular, and single-language so we can ship fast in 7 days:

* **Monorepo:** `pnpm` Workspaces + strict TypeScript + shared Zod schemas (`packages/shared`)
* **Frontend (`apps/web`):** React + Vite + Tailwind CSS + shadcn/ui + `@ai-sdk/react`
* **Backend (`apps/server`):** Node.js 22 + Hono + `@ai-sdk/openai-compatible`
* **Database:** Embedded SQLite (`better-sqlite3`, WAL mode) — zero external DB container
* **Host Binaries:** `git` CLI + `ripgrep` (`rg`)
* **Hosting & SSL:** Docker Compose + Caddy 2 (`caddy:2-alpine`)

### Visual & UI Direction
* **Theme:** Solid matte dark charcoal (`#0A0B0D` / `#111215` / `#16181D`), Cherry Royal Dark Red primary accents (`#8E132D`), and Royal Dark Blue secondary accents (`#15233D` / `#7BA7F0`).
* **Strict Rule:** Solid colors only—no neon glows and no glassmorphism. Full tokens and 6-state component specs are locked in `DESIGN.md`.

---

## 4. 7-Day Buildathon Roadmap

| Days | Phase | Goal |
| :--- | :--- | :--- |
| **Mon, Dec 14** | Phase 1: Foundation & Auth | Monorepo setup, SQLite migrations, Single-Admin Login, GitHub repo clone + horizontal tabs. |
| **Tue, Dec 15** | Phase 2: Core Agent Loop | Providers/Sessions CRUD, 6 sandboxed tools + unit tests, streaming `POST /api/v1/chat` + live canvas. |
| **Wed, Dec 16** | Phase 3: Integrations | Inline `git diff` + one-click GitHub PRs, `/next` `PLAN.md` parser, Telemetry & VPS Files drawers. |
| **Thu, Dec 17** | Phase 4: Rest Day | Official Buildathon rest day (optional light edge-case & accessibility triage). |
| **Fri, Dec 18** | Phase 5: VPS Deploy | Hardened multi-stage `Dockerfile`, `docker-compose.yml`, live HTTPS deploy on Linux VPS. |
| **Sat–Sun, Dec 19–20** | Phase 6: Polish & Launch | Final `README.md`, 90-second demo video, and HackerSquad Startup Track submission. |

---

## 5. How You Can Collaborate

Because the architecture is cleanly split into vertical slices, a collaborator can immediately own one of these tracks without stepping on toes:

* **Frontend & UI Track (`apps/web`):** Building the OpenCode-inspired 5-zone workspace, `useChat()` streaming tool cards, unified diff viewer, slide-over drawers, and modals strictly following `DESIGN.md`.
* **Backend & Sandbox Track (`apps/server`):** Building the Hono `/api/v1` routes, SQLite queries, AES-256-GCM encryption, the 6 sandboxed tools (`sandbox.ts`), `git.service.ts` (clone/diff/PR), and `POST /api/v1/chat` streaming orchestrator.
* **DevOps, Testing & Demo Track:** Writing sandbox security tests, hardening the multi-stage Docker + Caddy VPS stack, and preparing demo repos and the 90-second submission video.

---

## 6. Source-of-Truth Docs (Read Before Coding)

Use these repository-relative paths for implementation. The first five documents are in priority order.

1. `PRD.md` — Product scope, features, and 6-tool rules
2. `DESIGN.md` — Strict solid-color UI design system and component states
3. `ARCHITECTURE.md` — Tech stack, folder tree, data flows, and conventions
4. `docs/DATABASE.md` — SQLite schema, ER diagram, indexes, and seed data
5. `docs/API.md` — Versioned `/api/v1` REST & streaming endpoint specs
6. `PLAN.md` — Step-by-step vertical-slice checklist
7. `AGENTS.md` — Rulebook for AI coding assistants working in this repo
