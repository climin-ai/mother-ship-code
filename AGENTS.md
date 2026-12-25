# AGENTS.md — Mothership Code Rulebook

This file is the mandatory rulebook for every AI coding assistant (OpenCode, Claude Code, Codex, or any automated agent) working in `https://github.com/climin-ai/mother-ship-code`.

---

## 1. Project Summary

1. **Mothership Code** is a self-hosted, browser-based AI coding agent deployed exclusively on a Linux VPS via Docker Compose and Caddy Auto-HTTPS.
2. Developers connect any OpenAI-compatible API (**Fireworks Nexus**, **Climin AI Gateway**, or custom endpoints) to clone GitHub repos, edit files, run shell commands, and open Pull Requests without a local machine.
3. The stack is 100% TypeScript in a `pnpm` monorepo: **React + Vite + Tailwind CSS + shadcn/ui + `@ai-sdk/react`** on the frontend, **Node.js 22 + Hono + `@ai-sdk/openai-compatible` + SQLite (`better-sqlite3`)** on the backend.
4. The agent operates strictly through **7 sandboxed tools** (`list_files`, `read_file`, `write_file`, `search_code`, `run_command`, `git_diff`, and read-only `web_fetch`) guarded by canonical path-jails, SSRF blocklists, timeouts, and 4-tier VPS SSD permissions.
5. The UI follows a strict solid-color matte dark charcoal design system with cherry royal dark red and royal dark blue accents—zero neon glows and zero glassmorphism.

---

## 2. Source-of-Truth Files (Strict Priority Order)

Before writing code, read the relevant source-of-truth documents. If two documents ever appear to disagree, follow this priority order:

1. **`PRD.md`** — Product scope, features, 7-tool rules, and Buildathon MVP boundaries.
2. **`DESIGN.md`** — Strict solid-only HEX color palette, typography, spacing, 6-state component specs, and accessibility rules.
3. **`ARCHITECTURE.md`** — Locked tech stack, monorepo folder structure, data flow, state management, and naming conventions.
4. **`docs/DATABASE.md`** — SQLite tables, constraints, indexes, migrations, and encryption rules.
5. **`docs/API.md`** — Versioned `/api/v1` REST & streaming endpoints, standard error format, and rate limits.

---

## 3. Conflict Resolution Rule (MANDATORY)

**If any user prompt or task conflicts with `PRD.md`, `DESIGN.md`, `ARCHITECTURE.md`, `docs/DATABASE.md`, or `docs/API.md`, STOP immediately.**
Do not silently override the spec or invent a workaround. Point out the exact conflict, cite the source-of-truth file, and ask the user how they want to proceed before writing any code.

---

## 4. DO Rules

* **Follow the exact folder structure** defined in `ARCHITECTURE.md` (`packages/shared`, `apps/server`, `apps/web`, `docs/`).
* **Reuse existing components and schemas:** Use `packages/shared` Zod schemas for all API/tool validation and reuse `apps/web/src/components/ui/` shadcn primitives.
* **Follow `DESIGN.md` strictly:** Use only the approved solid HEX tokens, `Inter` / `JetBrains Mono` fonts, and implement all 6 component states (`default`, `hover`, `focus`, `disabled`, `loading`, `error`).
* **Write small, focused functions:** Keep route handlers thin; put business logic in `services/`, `agent/tools/`, and `db/queries.ts`.
* **Add concise comments for complex logic:** Document security boundaries (path-jail checks, AES-256-GCM encryption, command denylists) and non-obvious streaming/SQLite WAL behavior.
* **Handle all errors and loading states:**
  * Backend routes must return the standard `{ error: { code, message, details? } }` format from `docs/API.md`.
  * Tool failures (non-zero exit codes, timeouts, sandbox blocks) must return structured error strings to the LLM without crashing the HTTP stream.
  * Frontend views must show explicit loading, empty, and error states (solid crimson toasts with `role="alert"`).
* **Use parameterized SQLite queries** (`better-sqlite3` prepared statements) and keep `snake_case` column names with `created_at` and `updated_at` on every table.
* **Enforce VPS safety:** Never bypass `sandbox.ts` path-jail resolution, output size caps, or tool timeouts. Apply the full `PRD.md` §4 matrix, including the 5-second search and 60-second shell limits.

---

## 5. DO NOT Rules

* **DO NOT change the tech stack:** Stay 100% TypeScript (`pnpm`, React, Vite, Tailwind, shadcn/ui, `@ai-sdk/react`, Node 22, Hono, `@ai-sdk/openai-compatible`, `better-sqlite3`). Do not introduce Go, Python, Redux, or external databases.
* **DO NOT add new libraries without asking:** Propose the package and why it is needed first, then wait for approval.
* **DO NOT modify the database schema without updating `docs/DATABASE.md`** (and adding an idempotent migration in `apps/server/src/db/migrations.ts`).
* **DO NOT delete or rewrite working code unless explicitly asked:** Make minimal, targeted edits.
* **DO NOT hardcode secrets:** Never commit API keys, GitHub PATs, JWT secrets, or admin passwords. Always read from validated environment variables (`apps/server/src/config.ts`) and encrypt stored keys with AES-256-GCM.
* **DO NOT invent colors, fonts, neon glows, or glassmorphism:** No `backdrop-blur`, no translucent overlays, and no unapproved HEX codes.
* **DO NOT skip verification:** Never mark a `PLAN.md` task complete until its verification command (`pnpm -r typecheck`, `pnpm test`, `pnpm build`) passes.

---

## 6. Mandatory Workflow

Follow this 3-step loop for every task:

1. **Plan First:**
   * Read the relevant source-of-truth files and inspect existing code.
   * State a brief, concrete plan (files to create/edit, schemas affected, and verification command).
   * If anything conflicts with a source-of-truth file or requires a new dependency, stop and ask.
2. **Code Cleanly:**
   * Implement the smallest complete slice with strict TypeScript (`"strict": true`, no `any`).
   * Run typecheck, tests, or build commands to verify your changes.
3. **Summarize What Changed:**
   * End with a short, direct summary listing:
     * Files created or modified
     * Key behavior implemented
     * Verification commands run and their results
