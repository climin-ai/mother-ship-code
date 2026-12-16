# AUTH_SECURITY.md — Mothership Code

* **Product:** Mothership Code (`https://github.com/climin-ai/mother-ship-code`)
* **Source of Truth:** `PRD.md`, `ARCHITECTURE.md`, `docs/DATABASE.md`, `docs/API.md`
* **Security Posture:** Single-admin, self-hosted Linux VPS (OWASP Top 10 aligned; zero plaintext secrets in code or DB)

---

## 1. Authentication Methods & Flows

### Chosen Method: Single-Admin Password Login (No Clerk / No OAuth / No Signup)
* **Why Single-Admin Password:** Keeps a self-hosted VPS deployment 100% independent with zero external SaaS auth dependencies (no Clerk, no OAuth app setup, no email/SMS provider required).
* **Why No Signup / Magic Link:** `PRD.md` §2 explicitly scopes v1.0 to a single VPS owner (`admin`); disabling public signup eliminates account-creation abuse.

### Full Auth Flows
1. **Login Flow (`POST /api/v1/auth/login`):**
   * User submits admin password on `/login` over HTTPS (Caddy).
   * Server enforces IP rate limit (5 req / 15 min), validates payload with Zod, and verifies the password using a timing-safe hash comparison against `MOTHERSHIP_ADMIN_PASSWORD`.
   * On success, server issues a signed JWT inside an `HttpOnly`, `Secure`, `SameSite=Strict` cookie (`mothership_session`) and returns `{ "authenticated": true, "role": "admin" }`.
2. **Session Verification Flow (`GET /api/v1/auth/me`):**
   * On SPA boot (`App.tsx`), the browser sends the `mothership_session` cookie; valid JWTs load the workspace, while missing/expired tokens return `401 UNAUTHORIZED` and redirect to `/login`.
3. **Logout Flow (`POST /api/v1/auth/logout`):**
   * Server clears `mothership_session` (`Max-Age=0`, `Path=/`) and immediately invalidates the browser session.
4. **Password Reset Flow (VPS Admin Out-of-Band):**
   * Because there is no email/SMS server, the VPS owner resets the password via SSH by updating `MOTHERSHIP_ADMIN_PASSWORD` (and rotating `MOTHERSHIP_JWT_SECRET` to revoke all active cookies) in `.env`, then running `docker compose up -d`.

---

## 2. JWT Design

* **Algorithm:** `HS256` (HMAC-SHA256) signed with a 256-bit `MOTHERSHIP_JWT_SECRET` — fast, symmetric, and ideal for a single-server VPS architecture.
* **Token Structure (Access + Refresh Strategy):**
  * **Access Token (`mothership_session` cookie):** Short-lived (`24h` expiry) containing minimal claims: `{ sub: "admin", role: "admin", iat, exp }`.
  * **Refresh / Rotation:** Sliding rotation on `GET /api/v1/auth/me` and active API calls when less than `6h` remain; rotating `MOTHERSHIP_JWT_SECRET` in `.env` instantly revokes all issued tokens across every device.
* **Storage Location:** Strictly `HttpOnly; Secure; SameSite=Strict; Path=/` cookie — completely inaccessible to `document.cookie` / JavaScript to prevent XSS token theft.
* **Never Use `localStorage`:** Storing JWTs in `localStorage` or `sessionStorage` is forbidden because any XSS payload could exfiltrate the token.

---

## 3. Roles & Permissions Matrix

### Application Roles
| Resource / Action | Unauthenticated | `admin` (Authenticated) |
| :--- | :---: | :---: |
| `POST /api/v1/auth/login` | Allow (Rate-limited) | Allow |
| `GET /api/v1/health` | Allow | Allow |
| `GET /api/v1/system` | Deny (`401`) | Read VPS hostname and SSD usage |
| `GET /api/v1/auth/me`, `POST /api/v1/auth/logout` | Deny (`401`) | Allow |
| Providers CRUD (`/api/v1/providers*`) | Deny (`401`) | Full CRUD (keys masked) |
| Workspaces (clone, list, PAT update, delete), Diff, Files, Plan, PR (`/api/v1/workspaces*`) | Deny (`401`) | Full CRUD |
| `GET /api/v1/workspaces/:id/prs` | Deny (`401`) | Read paginated workspace PR history |
| Sessions CRUD & Export (`/api/v1/sessions*`) | Deny (`401`) | Full CRUD |
| Streaming Agent Execution (`POST /api/v1/chat`) | Deny (`401`) | Allow (Scoped by VPS Mode) |
| Attachment upload (`POST /api/v1/sessions/:id/attachments`) | Deny (`401`) | Allow for an owned session, same-origin CSRF check, quotas enforced |
| Attachment metadata, raw content, delete (`/api/v1/attachments/:id*`) | Deny (`401`) | Owning session only; a foreign id answers `404`, never `403` |
| Tool approvals (`POST /api/v1/runs/:id/approvals`) | Deny (`401`) | Initiating session only |

### VPS Filesystem / SSD Permission Modes (Enforced Server-Side in `sandbox.ts`)
| Permission Mode | `list_files` / `read_file` / `search_code` / `git_diff` | `write_file` | `run_command` |
| :--- | :--- | :--- | :--- |
| **`workspace_jail`** *(Default)* | Inside `/workspaces/<slug>` only | Inside `/workspaces/<slug>` (blocks `.git`, `.env`) | Inside `/workspaces/<slug>`, operator-set timeout (default 60s, max 600s), denylist active |
| **`read_only`** *(Audit)* | Inside `/workspaces/<slug>` only | **Blocked** | **Blocked entirely** — `run_command` is not one of the read-only tools, so no shell command runs, read-only or otherwise |
| **`extended_path`** | Workspace plus one operator-configured mounted root | Requires explicit UI confirmation | Requires explicit UI confirmation |
| **`full_ssd`** *(Warning)* | Host scope, per-call approval | Per-call approval | Per-call approval, non-root |

**Deployment policy outranks every mode (D2.1).** `RUN_COMMAND_ENABLED=false` disables `run_command` before the permission matrix and before any approval request. No permission mode, session preference or API request can re-enable it, and `read_only`, Ask and Plan remain blocked whether or not the shell is enabled. Enabling the shell never widens the sandbox; it only restores the existing restrictions.

**Scope and confirmation.** The default deployment provides only the workspace modes. An operator may provision a specific extra mount and register its canonical root in the server's deployment configuration before enabling Extended Path. Never accept a client-supplied mount or filesystem root. Full SSD requires explicitly provisioned host access. Container-wide access does not qualify. Disable unavailable modes and reject requests for them with `403 SANDBOX_VIOLATION`.

Require the one-time confirmation flow in `docs/API.md` §3.6 for each indicated operation. Never treat a stored preference or a chat message as confirmation. Enforce the same protections on every tool and its subprocesses. Keep application data, credentials and secrets inaccessible and block changes to `.git/` and `.env`. Preserve non-root execution, the denylist, limits and timeouts. If the requested scope cannot enforce these rules, refuse it. Within an active stream, report blocked operations as `blocked` tool results.

---

## 4. OWASP Web Protections

* **Password Hashing & Verification:** Derive/compare `MOTHERSHIP_ADMIN_PASSWORD` using Node.js built-in `crypto.scryptSync` + `crypto.timingSafeEqual` — prevents timing side-channel attacks with zero native C++ dependency overhead.
* **Rate limiting:** Per IP, allow 5 requests per 15 minutes for `POST /api/v1/auth/login`, 30 per minute for `POST /api/v1/chat`, and 10 per minute for `POST /api/v1/workspaces` and `POST /api/v1/workspaces/:id/pr`. All other endpoints allow 120 per minute. See `docs/API.md` §1.4.
* **CORS:** Disabled in production (single-origin serving of `apps/web/dist` behind Caddy) and restricted strictly to `https://localhost:5173` with `credentials: true` in local dev — blocks cross-origin credentialed requests.
* **CSRF Protection:** Enforced via `SameSite=Strict` cookies plus server-side `Origin` / `Host` header verification on all state-mutating (`POST`, `PATCH`, `DELETE`) requests — stops cross-site form and fetch forgery.
* **XSS Protection:** React auto-escapes all rendered text/diffs (no `dangerouslySetInnerHTML`), `HttpOnly` cookies protect tokens, and Caddy/Hono sets strict headers (`Content-Security-Policy: default-src 'self'`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`).
* **Local fonts:** Bundle `@fontsource/inter` and `@fontsource/jetbrains-mono` in `apps/web` through `apps/web/src/main.tsx`. Serve both from the same origin. Keep `Content-Security-Policy: default-src 'self'` without external font or stylesheet exceptions.
* **Attachment serving (F0):** `GET /api/v1/attachments/:id/raw` streams bytes with `X-Content-Type-Options: nosniff`, a strict `Content-Security-Policy: default-src 'none'; sandbox`, and a safe `Content-Disposition`. Uploaded SVG, HTML or script content is refused at upload; nothing is ever served as active content on the application origin.
* **Attachment ownership (F0):** Every attachment endpoint resolves the attachment through its session and workspace. A reference to another session's attachment is rejected — at the API as `404`, and in `POST /api/v1/chat` as `400 VALIDATION_ERROR`. No `${DATA_DIR}` absolute path appears in any response, message part or log line.

---

## 5. Input Validation & Sanitization Rules

* **Strict Schema Validation:** Every request body, query param, and agent tool call is validated at runtime against `packages/shared` Zod schemas — rejects unexpected fields and malformed types with `400 VALIDATION_ERROR`.
* **Path validation:** Resolve canonical paths against the server-authorized roots for the current mode. For new files, validate the existing parent and final destination. Compare directory boundaries, reject traversal or symlink escapes and recheck after confirmation. Workspace Jail and Read-Only use only `${WORKSPACES_DIR}/<slug>`.
* **Slugs and branches:** Require a workspace slug to match `^[a-z0-9_-]+$` as one directory segment. Independently validate branch names with Git's branch naming rules. Pass Git arguments as arrays to `execFile` or `spawn`.
* **SQL Injection Prevention:** 100% parameterized `better-sqlite3` prepared statements in `apps/server/src/db/queries.ts` — user input is never concatenated into SQL strings.
* **Output & Memory Caps:** Hard limits on `read_file` (500 lines / 50 KB), `search_code` (50 hits, 5s timeout), `run_command` (20 KB stdout/stderr, operator-set timeout defaulting to 60s), and `git_diff` (50 KB) — prevents DoS and context-window overflow.

---

## 6. Secrets Management & Environment Variables

* **Zero Secrets in Code or Git:** `.env` is strictly `.gitignore`d; only `.env.example` with placeholder values is committed to `https://github.com/climin-ai/mother-ship-code`.
* **Fail-Fast Boot Validation:** `apps/server/src/config.ts` validates all required env vars (`MOTHERSHIP_ADMIN_PASSWORD`, `MOTHERSHIP_ENCRYPTION_KEY`, `MOTHERSHIP_JWT_SECRET`) with Zod on startup and exits immediately if any are missing or weak.
* **Deployment:** Require `MOTHERSHIP_DOMAIN` for VPS HTTPS. `PORT`, `DATA_DIR`, `WORKSPACES_DIR`, `DEFAULT_PROVIDER_URL` and `DEFAULT_MODEL` are optional overrides. Use the complete table in `ARCHITECTURE.md` §5.2.
* **Encryption at Rest (AES-256-GCM):** Provider API keys (`providers.api_key_encrypted`) and GitHub PATs (`workspaces.github_pat_encrypted`) are encrypted with a unique random 12-byte IV per record using `MOTHERSHIP_ENCRYPTION_KEY` before saving to SQLite.
* **Write-Only Secret APIs:** Decrypted API keys and PATs are only held in memory during outbound LLM/GitHub requests, are never logged, and are never returned by any `GET` endpoint (only boolean `has_api_key` / `has_github_pat` flags).

---

## 7. Pre-Launch Security Checklist

- [ ] `MOTHERSHIP_ADMIN_PASSWORD`, `MOTHERSHIP_ENCRYPTION_KEY` (32 random bytes as 64 hex characters), and `MOTHERSHIP_JWT_SECRET` (a separate 32 random bytes as 64 hex characters) are freshly generated on the VPS and not committed to Git.
- [ ] Caddy Auto-HTTPS is active on `MOTHERSHIP_DOMAIN` with automatic HTTP → HTTPS redirect.
- [ ] `mothership_session` cookie is verified in browser DevTools to have `HttpOnly`, `Secure`, and `SameSite=Strict` flags.
- [ ] Unauthenticated `curl` to `GET /api/v1/workspaces`, `GET /api/v1/providers`, and `POST /api/v1/chat` returns `401 UNAUTHORIZED`. Verify `GET /api/v1/health` returns only `{"status":"ok"}` without authentication, while `GET /api/v1/system` and `GET /api/v1/workspaces/:id/prs` require the admin cookie.
- [ ] 6th failed login attempt to `/api/v1/auth/login` within 15 minutes returns `429 RATE_LIMITED`.
- [ ] Sandbox unit tests pass for `../etc/passwd` traversal, symlink escape, `.env` write block, `read_only` mode, and all remaining cases in `docs/FEATURES.md` Feature 4, including elevated approval and refusal.
- [ ] Docker container runs as a non-root user with `cap_drop: [ALL]` and `no-new-privileges:true`.
- [ ] SQLite database (`${DATA_DIR}/mothership.db`) is verified unreachable by tools in every permission mode.
