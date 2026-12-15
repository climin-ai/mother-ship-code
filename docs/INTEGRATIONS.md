# INTEGRATIONS.md — Third-Party Services & Adapters

* **Product:** Mothership Code (`https://github.com/climin-ai/mother-ship-code`)
* **Source of Truth:** `PRD.md`, `ARCHITECTURE.md`, `docs/API.md`
* **Architectural Rule:** Every external service is encapsulated behind a thin server-side adapter inside `apps/server/src/`. **The React frontend (`apps/web`) MUST NEVER call any third-party API directly or persist plaintext API keys/PATs. Accept secrets only for immediate submission to the authenticated server and clear the inputs afterward.**

---

## 1. Integration Scope Overview (`PRD.md` Alignment)

Mothership Code is intentionally designed as a self-contained, single-admin VPS appliance:

| Category | Chosen Service / Adapter | Status in v1.0 | Rationale |
| :--- | :--- | :--- | :--- |
| **AI Inference (Primary)** | **Fireworks AI / Nexus** (`@ai-sdk/openai-compatible`) | **Active** | Ultra-fast (1,200+ tok/s) open & closed weight models for the Buildathon Startup Track. |
| **AI Inference (Router / BYOK)** | **Climin AI Gateway** & Custom OpenAI-Compatible APIs | **Active** | Multi-model routing, cost tracking, and BYOK endpoints via the exact same OpenAI-compatible interface. |
| **Source Control & PRs** | **GitHub (`git` CLI + GitHub REST API v3)** | **Active** | Repository cloning (`/workspaces/<slug>`), branch pushing, and automated Pull Request creation. |
| **TLS & Domain Proxy** | **Caddy 2 + Let's Encrypt ACME** | **Active** | Automatic zero-config HTTPS certificates for `MOTHERSHIP_DOMAIN` on the VPS. |
| **File Storage (S3 / Supabase)** | **Not Used — Local VPS SSD (`/workspaces` & `/app/data`)** | **Excluded** | Per `PRD.md` §1 & §6, repos and SQLite live directly on persistent VPS Docker volumes for local shell/git speed. |
| **Email (Resend / SMTP)** | **Not Used — Single-Admin Password Auth** | **Excluded** | Per `PRD.md` §2.6, v1.0 has no public signup or email password reset; resets happen via VPS `.env`. |

Use `ARCHITECTURE.md` §5.2 for the complete deployment contract. VPS deployments require `MOTHERSHIP_DOMAIN`, `MOTHERSHIP_ADMIN_PASSWORD`, `MOTHERSHIP_ENCRYPTION_KEY` and `MOTHERSHIP_JWT_SECRET`. `PORT`, `DATA_DIR`, `WORKSPACES_DIR`, `DEFAULT_PROVIDER_URL` and `DEFAULT_MODEL` are optional overrides.

---

## 2. Fireworks AI / Fireworks Nexus (Primary AI Inference)

### 2.1 Why We Use It
Powers the autonomous 6-tool coding loop (`POST /api/v1/chat`) with ultra-fast token generation (`1,200+ tok/s`) and streaming usage telemetry (`tok/s`, input/output/cache tokens).

### 2.2 Optional first-boot defaults & SDK
* **Env Variables (`.env`):**
  * `DEFAULT_PROVIDER_URL=https://api.fireworks.ai/inference/v1`
  * `DEFAULT_MODEL=accounts/fireworks/models/deepseek-v3p1`
  * *(API key is entered in the UI Model/Provider modal and stored encrypted in SQLite `providers.api_key_encrypted`.)*
* **SDK / Package:** `@ai-sdk/openai-compatible` + `ai` (Vercel AI SDK Core)

### 2.3 Step-by-Step Setup
1. Sign in to Fireworks AI / Fireworks Nexus (`zvirox@proton.me`) and generate an API key (`fw_...`).
2. Start Mothership Code; `migrations.ts` automatically seeds the `prov_fireworks` provider row.
3. Open the **Provider & Model Selector Modal** in the bottom composer, paste the Fireworks API key, and click Save (encrypted via AES-256-GCM).

### 2.4 Backend Wrapper Files (Never Call from Frontend)
* `apps/server/src/agent/orchestrator.ts` — Instantiates `createOpenAICompatible({ name: provider.slug, baseURL: provider.base_url, apiKey: decryptedKey, includeUsage: true })` and runs `streamText()`.
* `apps/server/src/routes/providers.routes.ts` — Handles CRUD and encryption for provider credentials.

### 2.5 Webhooks, Retries, Idempotency & Error Handling
* **Webhooks:** None (synchronous HTTP SSE streaming over `POST /api/v1/chat`).
* **Retries & Idempotency:** Each chat turn generates a unique `run_id` in SQLite. User-initiated retries create a new `run_id`; no automatic blind retries on mutating tool turns to prevent duplicate file writes or shell commands.
* **Error Handling:** HTTP `401`/`403` (bad key), `429` (rate limit), or `5xx` from Fireworks are caught in `orchestrator.ts`, persisted to `runs.error_code`, and mapped to `502 UPSTREAM_ERROR` or `429 RATE_LIMITED` in the standard JSON error format.

### 2.6 Cost, Rate Limits & Fallback Plan
* **Cost & Rate Limits:** Tracked per run in `runs.cost_usd` and `sessions.total_cost_usd` using `includeUsage: true` token counts.
* **Fallback Plan:** Because `orchestrator.ts` uses the generic `@ai-sdk/openai-compatible` adapter, if Fireworks experiences downtime or rate limits, the user switches the active provider dropdown in the composer to **Climin AI Gateway** or **Custom OpenAI API** with zero code changes.

### 2.7 Testing in Sandbox / Test Mode
1. Configure a valid Fireworks API key in `providers`.
2. Send a read-only prompt (`Mode: Ask`, `Permission: read_only`): `"List files in this repo and summarize README.md"`.
3. Verify `runs` row in SQLite records `status = 'completed'`, `tokens_per_sec > 0`, and `input_tokens > 0`.

---

## 3. Climin AI Gateway & Custom OpenAI-Compatible Endpoints

### 3.1 Why We Use It
Allows developers to route requests through **Climin AI Gateway** (multi-provider fallback, INR/USD cost tracking) or self-hosted endpoints (vLLM, Ollama, LiteLLM) using the same OpenAI-compatible wire format.

### 3.2 Required Environment Variables & SDK
* **Env Variables:** None required at boot; configured dynamically per provider in SQLite (`providers` table).
* **SDK / Package:** `@ai-sdk/openai-compatible` (shared adapter with Fireworks).

### 3.3 Step-by-Step Setup
1. Select **Climin AI Gateway** (`https://api.climin.ai/v1`) or click **Add Custom Provider** in `ModelProviderModal.tsx`.
2. Enter `name`, `base_url`, `default_model`, and optional `api_key` (optional for local vLLM).

### 3.4 Backend Wrapper Files
* `apps/server/src/routes/sessions.routes.ts` resolves the selected provider for `POST /api/v1/sessions` and `PATCH /api/v1/sessions/:id`. Trim `model_id` and reject empty or non-string values. When creating a session or changing `provider_id` without `model_id`, use `provider.default_model`. If neither changes, retain the current model.
* `packages/shared/src/provider.schema.ts` validates HTTP(S) base URLs and checks model IDs against the static built-in preset catalog where applicable. Custom and BYOK endpoints accept any trimmed, non-empty ID. SQLite stores the provider default only.
* `apps/server/src/agent/orchestrator.ts` uses the resolved provider credentials and session model for inference.

### 3.5 Webhooks, Retries, Idempotency & Error Handling
* **Webhooks:** None.
* **Error Handling:** Connection timeouts (15s TTFB timeout) or invalid JSON responses from custom endpoints return `502 UPSTREAM_ERROR` with the upstream status message.

### 3.6 Cost, Rate Limits & Fallback Plan
* **Fallback Plan:** Users can maintain multiple active provider rows in SQLite and switch between Fireworks Nexus, Climin AI, and local vLLM per session.

### 3.7 Testing in Sandbox / Test Mode
* Point a custom provider to a local mock OpenAI server or Climin AI test key, send `"Reply with OK"`, and verify `200 OK` streaming response.

---

## 4. GitHub (`git` CLI + GitHub REST API v3)

### 4.1 Why We Use It
Enables cloning public/private repositories onto the VPS SSD (`/workspaces/<slug>`) and shipping feature branches, commits, and Pull Requests directly from the browser (`POST /api/v1/workspaces/:id/pr`).

### 4.2 Optional configuration & SDK
* **Env Variables:**
  * `WORKSPACES_DIR=/workspaces`
  * *(Optional per-workspace GitHub Personal Access Token is entered in `CloneRepoModal.tsx` or updated via `PATCH /api/v1/workspaces/:id` and encrypted in `workspaces.github_pat_encrypted`.)*
* **SDK / Package:** Native `git` CLI (`child_process.execFile`) + Node.js 22 built-in `fetch` against `https://api.github.com`.

### 4.3 Step-by-Step Setup
1. Ensure `git` is installed in the Docker container (`Dockerfile` installs `git` and `ripgrep`).
2. For public repos: paste `https://github.com/<owner>/<repo>` in **Clone Repo**.
3. For private repos or **Commit & Open PR**: generate a fine-grained GitHub PAT with `Contents: Read & Write` and `Pull Requests: Read & Write` scoped to the target repo, and paste it into the clone modal.

### 4.4 Backend Wrapper Files (Never Call from Frontend)
* `apps/server/src/services/git.service.ts` — Wraps `git clone`, revalidation of the reviewed `snapshot_id`, `git checkout -b`, staging only the reviewed contents, `git commit`, `git push`, and `POST https://api.github.com/repos/{owner}/{repo}/pulls`.
* `apps/server/src/routes/workspaces.routes.ts` — Exposes `POST /api/v1/workspaces`, `PATCH /api/v1/workspaces/:id`, `GET /api/v1/workspaces/:id/diff` `POST /api/v1/workspaces/:id/pr` and `GET /api/v1/workspaces/:id/prs` (local PR history).

### 4.5 Webhooks, Retries, Idempotency & Error Handling
* **Webhooks:** None in v1.0 (PR status is returned immediately upon creation and stored in `pull_requests`).
* **Idempotency & Security:**
  * `git.service.ts` passes credentials via temporary `GIT_ASKPASS` / `Authorization: Bearer` header in memory—**never embedding the PAT in `.git/config` remote URLs on disk**.
  * All `git` arguments are passed as string arrays to `execFile` (never shell-interpolated).
  * Duplicate workspace slugs return `409 CONFLICT`; missing PAT on PR creation returns `403 SANDBOX_VIOLATION`; GitHub API errors return `502 UPSTREAM_ERROR`.

### 4.6 Cost, Rate Limits & Fallback Plan
* **Cost & Rate Limits:** Free on GitHub; authenticated REST API allows 5,000 requests/hour. `POST /api/v1/workspaces` and `POST /api/v1/workspaces/:id/pr` are rate-limited locally to `10 req/min`.
* **Fallback Plan:** If GitHub's PR REST API is unreachable, `git.service.ts` still commits changes locally inside `/workspaces/<slug>` so the user can inspect the diff and push manually once GitHub recovers.

### 4.7 Testing in Sandbox / Test Mode
1. Clone a dedicated test repository (`https://github.com/climin-ai/mother-ship-code` or a sandbox test repo) into `/workspaces`.
2. Make a small edit to `README.md`, review the combined `GET /api/v1/workspaces/:id/diff` preview, then submit its `snapshot_id` to `POST /api/v1/workspaces/:id/pr` with branch `test/integration-check`, verify PR creation on GitHub, then close the test PR and delete the test branch.

---

## 5. Caddy 2 & Let's Encrypt ACME (VPS Reverse Proxy & TLS)

### 5.1 Why We Use It
Provides automatic HTTPS certificate issuance, renewal, and reverse proxying to the internal Hono container (`PORT`, default `3000`) on any Linux VPS with zero manual Certbot cron jobs.

### 5.2 Required Environment Variables & Package
* **Env Variables:** `MOTHERSHIP_DOMAIN=mothership.zvirox.in`
* **Container Image:** `caddy:2-alpine` (configured via `docker-compose.yml` and `Caddyfile`).

### 5.3 Step-by-Step Setup
1. Point an `A` DNS record for `MOTHERSHIP_DOMAIN` to your Linux VPS public IPv4 address.
2. Open ports `80` and `443` on the VPS firewall (`ufw allow 80,443/tcp`).
3. Run `docker compose up -d`; Caddy automatically provisions TLS certificates into the `caddy_data` volume.

### 5.4 Backend / Infra Wrapper Files
* `docker-compose.yml` & `Caddyfile` (no application code depends on Caddy internals).

### 5.5 Error Handling & Fallback Plan
* **Rate Limits:** Let's Encrypt allows 50 certificates per registered domain per week; persisting `caddy_data` across container restarts avoids hitting limits.
* **Testing:** Use HTTPS on the configured domain for VPS sign-in. For local Compose tests, use `https://localhost` with a trusted local Caddy certificate. Keep `Secure` enabled. Do not send credentials over an HTTP-only IP address.
