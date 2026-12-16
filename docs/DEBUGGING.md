# DEBUGGING.md — Production Troubleshooting Guide

Operational diagnostics for the Docker Compose + Caddy deployment. Run commands
from the repository checkout on the VPS. Never paste `.env` values, cookies,
API keys, PATs, or attachment contents into chat, logs, issues, or screenshots.

---

## 1. Container startup failures and the D2.1 refusal

**Symptoms:** `docker compose ps` shows `app` restarting or exited; `caddy` never
becomes healthy (it waits for `app` health); `https://<domain>` is unreachable.

```bash
docker compose ps
docker compose logs --tail=200 app
docker compose logs --tail=100 caddy
```

Common causes and fixes:

* **Missing or weak environment:** the server exits 1 with
  `Mothership Code cannot start — Invalid environment.` followed by the offending
  key, e.g. `MOTHERSHIP_ADMIN_PASSWORD must be at least 8 characters`,
  `MOTHERSHIP_ENCRYPTION_KEY must be 32 random bytes encoded as 64 hex characters`
  or `MOTHERSHIP_JWT_SECRET ...`. Compose also reports `${VAR:? ... is required}`
  for a missing required variable. Check that `.env` exists, is readable by the
  deploy user (`chmod 600 .env`), and has all four required values. Do not print
  `.env`; edit it with a restricted editor. `docker compose config -q` validates
  the Compose file without dumping values.
* **D2.1 policy refusal:** with `NODE_ENV=production` and
  `RUN_COMMAND_ENABLED=true`, startup fails with:
  `RUN_COMMAND_ENABLED: command execution cannot be enabled in production until Phase C2 isolates it`.
  `docker-compose.yml` hard-codes `RUN_COMMAND_ENABLED: 'false'` for the `app`
  service, so this usually means a manual override was added. Set
  `RUN_COMMAND_ENABLED=false` in `.env`/Compose and recreate the container; never
  enable the shell on the deployed VPS. Shell-enabled testing belongs on an
  isolated development/test host.
* **Invalid boolean:** only the exact strings `true` and `false` are accepted for
  `RUN_COMMAND_ENABLED`; values like `1`, `yes`, or `FALSE` fail validation.
* **Read-only rootfs / volume permission errors:** the container runs as
  `uid=10001` with a read-only root filesystem. Writable paths are only the named
  volumes `/app/data`, `/workspaces`, `/cache` and the `/tmp` tmpfs. Boot-time
  `EACCES`/`EROFS` errors usually mean a bind mount or host directory is owned by
  root. Prefer the named volumes from `docker-compose.yml`; if replacing them,
  ensure ownership `10001:10001`. Do not run the app as root or disable
  `read_only`.
* **Port conflict:** if `docker compose up` cannot bind `80`/`443`, another web
  server is running. `sudo ss -ltnp | grep -E ':80 |:443 '` identifies it; stop
  it or move it. Never publish the `app` port publicly.

For a clean restart after fixing `.env`, use `docker compose up -d` (recreates
the container with new env). `docker compose restart app` does not reload `.env`.

---

## 2. Caddy HTTPS / Let's Encrypt and the 413 upload limit

**HTTPS / certificate problems:**

```bash
docker compose logs --tail=200 caddy
getent hosts mothership.zvirox.in
curl -I http://mothership.zvirox.in
curl -I https://mothership.zvirox.in
sudo ss -ltnp | grep -E ':80 |:443 '
```

* Confirm the DNS `A` record points at the VPS and the host/cloud firewall allows
  inbound `80` and `443` (both TCP; `443/udp` is also published for HTTP/3).
* If Cloudflare proxying is enabled (orange cloud), ACME validation can fail;
  switch to DNS-only/grey cloud while Caddy obtains the certificate.
* Caddy keeps certificates in the `caddy_data` volume. Do not delete that volume
  casually; Let's Encrypt allows 50 certificates per registered domain per week.
* `MOTHERSHIP_DOMAIN=localhost` uses Caddy's local CA and a self-signed browser
  warning; that is expected only for local rehearsals. Use the real domain for
  VPS sign-in and never send credentials over plain HTTP.
* Caddy's admin API is disabled (`admin off`); there is no local admin port to
  debug. Use structured logs from `docker compose logs caddy`.

**413 Request Entity Too Large:**

* Caddy enforces `request_body { max_size 11MB }` and the server enforces the
  same outer bound incrementally. The 11 MB ceiling is sized for a 10 MB image
  plus multipart framing; text files are limited to 2 MB by the server.
* A `413` from Caddy occurs before the app sees the request. A `413` with the
  standard JSON error envelope (`PAYLOAD_TOO_LARGE`) comes from the app. Check
  whether another proxy (e.g. Cloudflare) has its own smaller body limit.
* Do not raise the Caddy limit without updating the server's matching limits and
  attachment tests; compress or split oversized demo assets instead.

---

## 3. Auth, CSRF, and cookie failures

**Login succeeds but API calls return `401`:**

* The `mothership_session` cookie is `HttpOnly; Secure; SameSite=Strict; Path=/`
  with a 24-hour lifetime. `Secure` means the browser only sends it over HTTPS.
  Make sure you are on `https://mothership.zvirox.in`, not an IP address or
  `http://` URL.
* Check `/api/v1/auth/me` in the browser Network panel and the cookie in DevTools.
* Rotating `MOTHERSHIP_JWT_SECRET` immediately invalidates every issued cookie;
  sign in again. Changing `MOTHERSHIP_ADMIN_PASSWORD` does not by itself revoke
  cookies unless you also rotate the JWT secret.
* `401` on `/api/v1/workspaces` without a cookie is expected; `401` after login
  suggests a cookie/domain/HTTPS mismatch or an expired token.

**Too many login attempts:** `POST /api/v1/auth/login` is limited to **5 requests
per 15 minutes per client IP**; the sixth returns `429 RATE_LIMITED` with
`Retry-After`. Wait for the window or restart the app only if you control the
deployment and accept resetting in-memory limits. Verify rate-limit behavior
behind the proxy with `X-Forwarded-For` intact.

**CSRF / cross-origin `403 SANDBOX_VIOLATION`:** all state-mutating API requests
with an `Origin` header must match the request `Host`. This fails when you mix
hostnames (e.g. `https://www...` vs apex, IP vs domain), when a proxy rewrites
`Host`, or when the SPA origin and API host differ. Use one canonical HTTPS
origin (`https://mothership.zvirox.in`) and keep the reverse proxy's Host header
intact. `SameSite=Strict` is an additional layer. Non-browser `curl` requests
without an `Origin` header pass the origin check, but still need the admin cookie
for protected routes.

**Password reset / rotation (out of band):**

1. Edit `.env` on the VPS: set a new `MOTHERSHIP_ADMIN_PASSWORD`.
2. Rotate `MOTHERSHIP_JWT_SECRET` if you want to revoke all active sessions.
3. Run `docker compose up -d` (recreates `app`).
4. Do **not** rotate `MOTHERSHIP_ENCRYPTION_KEY` casually: existing encrypted
   provider API keys and workspace PATs become undecryptable. Re-enter and save
   those secrets after rotating the key, then revoke the old ones at the
   provider/GitHub.

---

## 4. Provider connection, streaming, and vision issues

**Upstream `502 UPSTREAM_ERROR`:** the server caught an error from the configured
OpenAI-compatible provider. Check:

```bash
docker compose logs --tail=200 app | grep -i "upstream\|error" || true
```

The log line `[agent] upstream error ...` is redacted (no API keys, attachment
contents, base64 image payloads, or absolute data paths). Check:

* Provider base URL and model ID: Fireworks Nexus defaults to
  `https://api.fireworks.ai/inference/v1`; Climin AI Gateway to
  `https://api.climin.ai/v1`. Preset model IDs must match the static catalog in
  `packages/shared/src/provider.schema.ts`; custom endpoints accept any trimmed
  non-empty ID.
* Key state: in the composer's Provider & Model modal, the provider must show
  `configured` (`GET /api/v1/providers` returns `has_api_key: true`). Re-paste and
  Save a valid key if the provider returns `401`/`403`; check the provider
  dashboard for spending-limit blocks or `429` rate limits.
* Network egress/DNS from the container: `docker compose exec app getent hosts
  api.fireworks.ai` (or the Climin host). Do not paste keys into shell commands.
* Local chat rate limit is 30 requests/minute; repeated retries can hit `429`
  independently of the provider.
* Streaming: Caddy is configured with `flush_interval -1` so SSE is not buffered.
  If responses arrive all at once, check for another proxy in front of Caddy and
  confirm `docker compose logs caddy` shows the request; do not remove the
  streaming transport timeouts.

**Vision issues:** image input is opt-in per catalog entry
(`supportsVision: true`). No built-in catalog entry currently enables it, and
unknown/custom models default to disabled. An attached image is still validated,
normalized and previewed, but it is skipped with a note to the model rather than
sent as image bytes. This is expected behavior, not a provider failure. The
composer disclosure explains what is sent (text as bounded context; images only
when vision is supported).

---

## 5. Attachment normalization, `sharp`, and `DATA_DIR` permissions

**Storage layout and permissions:** attachments live outside the workspace at
`${DATA_DIR}/attachments/<session_id>/<attachment_id>/` (default `/app/data`,
named volume `mothership_data`). The container runs as `uid=10001` with a
read-only root filesystem; `sharp` is loaded from the deployed
`node_modules` (externalized from the esbuild bundle as `--external:sharp`, with
`@img/sharp-*` prebuilt binaries in the image). If uploads fail with permission
errors, inspect volume ownership and free space:

```bash
docker compose exec app id                  # uid=10001(mothership)
docker compose exec app df -h /app/data /workspaces
docker compose logs --tail=200 app
```

Do not chown the volumes to root or remove the read-only hardening.

**Upload failures:**

| Symptom | Likely cause / check |
| :--- | :--- |
| `413 PAYLOAD_TOO_LARGE` | Text > 2 MB, image > 10 MB, or request > 11 MB (Caddy/server bound) |
| `400 VALIDATION_ERROR` | Unsupported extension/MIME, extension+declared type+magic bytes disagree, binary disguised as text, invalid UTF-8/NUL, SVG/HTML refused, corrupt/unsupported image format, or image over 24,000,000 pixels |
| `409 CONFLICT` | Quota exceeded (message 25 MB / session 100 MB / 10 files), image processing exceeded the 15 s timeout, or image not ready |
| `404 NOT_FOUND` | Missing attachment, or attachment belongs to another session/workspace (never distinguished) |
| Image has no EXIF | Expected: normalization auto-orients, downscales to ≤1568 px without upscaling, and re-encodes PNG without metadata |

**Processing recovery and sweeps:**

* On boot, any row left `processing` from the previous process is marked
  `failed`, `derived_json` is cleared, and its partial directory is removed. A
  startup log line `closed N interrupted attachment(s)` confirms recovery.
* An hourly timer marks `processing` rows older than the 15 s processing timeout
  `failed`, removes unreferenced `ready` uploads older than 24 hours, and removes
  orphan directories under `${DATA_DIR}/attachments/` that have no active row
  (including deleted sessions/workspaces and failed pre-send deletes). Directory
  names are validated against the safe-id rule and containment under the
  attachment root before removal.
* A `ready` attachment referenced by a persisted `messages.parts_json` entry is
  **never** swept, regardless of age. Deleting a session or workspace removes
  its attachment rows and directory tree immediately.
* If a conversation card shows **Attachment unavailable**, the attachment is
  missing, `failed`, still `processing`, or deleted. Check
  `GET /api/v1/sessions/:id` (its `attachments` list) or
  `GET /api/v1/attachments/:id` (metadata/status; `404` if deleted/foreign). Do
  not hand-edit SQLite; re-upload the file or start a fresh session.
* If `/app/data` fills up, check `docker system df`/volume usage, delete unused
  sessions/workspaces (`DELETE /api/v1/sessions/:id` or
  `DELETE /api/v1/workspaces/:id?purge_files=true`), and allow the hourly sweep
  to clean abandoned uploads/orphans.

`GET /api/v1/attachments/:id/raw` serves bytes with
`X-Content-Type-Options: nosniff` and
`Content-Security-Policy: default-src 'none'; sandbox`. Never proxy `/raw` as
active content; SVG/HTML uploads are refused.

---

## 6. Git clone, `Commit & Open PR`, and D5 recovery states

**Clone failures:**

* `400 VALIDATION_ERROR` — `repo_url` must be a GitHub HTTPS URL of the form
  `https://github.com/<owner>/<repo>` (optional `.git`). The slug is derived from
  the repository name and must match `^[a-z0-9_-]+$`.
* `409 CONFLICT` — a workspace with that slug/path already exists. Slugs and paths
  stay reserved even after soft deletion; clone a differently named demo repo or
  accept that the old slug cannot be reused.
* `502 UPSTREAM_ERROR` — `git clone` failed. For private repos, confirm the PAT is
  valid and has Contents read access; check outbound access to `github.com`.
* `403 SANDBOX_VIOLATION` — missing PAT when shipping a PR. Add a fine-grained PAT
  scoped to the demo repository with **Contents: Read and write** and
  **Pull requests: Read and write**. PATs are encrypted at rest, never returned
  by the API, and are passed to git via in-memory askpass/headers rather than
  embedded in `.git/config`. Revoke temporary PATs after the demo.

**Ship / PR failures (D5 contract):** `POST /api/v1/workspaces/:id/pr` requires
the reviewed `snapshot_id`; it rechecks HEAD, the reviewed path set, content
hashes and index state before staging. Error `details` include a `stage`
(`validate`, `prepare`, `stage`, `commit`, `push`, `pull_request`, `record`),
`branch_name`, `commit_sha` (when a commit exists), `snapshot_id`, `retryable`,
and optionally `pr_url` or `rollback: "incomplete"`.

* **`409 CONFLICT` (non-retryable):** stale/incomplete review, nothing to ship,
  unrelated staged paths, a concurrent ship for the same workspace, a remote
  branch that moved to a different commit, or an open PR for a different commit.
  Refresh the diff, review again, and ship a fresh snapshot. If `rollback:
  "incomplete"` is reported, inspect the checkout in `/workspaces/<slug>`
  (`git status`, `git branch`, `git log`) before retrying.
* **Unknown push outcome (retryable):** the remote could not be reached to
  confirm the branch, or the push outcome was unconfirmed. The branch and commit
  are preserved; retry the same `snapshot_id` when the remote is reachable. A
  retry re-checks the remote and does not commit again if the commit matches.
* **Confirmed push, PR failed (`stage: pull_request` or `record`):** the
  `pull_requests` row is written when the push succeeds (`pr_number`/`pr_url`
  may be NULL until the PR exists). Retry the same `snapshot_id` to finish or
  reconcile the PR without committing or pushing again, provided the remote
  branch still points at the recorded commit. If the remote branch was deleted
  after a confirmed push, the server refuses to recreate it (`409`, non-retryable).
* **Existing PR reconciliation:** if an open PR from the same branch to the
  workspace default branch already points at the same commit, the response is
  `200` with `reconciled: true`; a different commit is `409` with
  `retryable: false`.
* **Pre-push failures** restore the original branch and exact index; the working
  tree changes remain for review. **Post-push failures** keep the branch and
  return the recovery fields above. Credentials, authorization headers, and
  server paths are never included in recovery details.
* Inspect history with `GET /api/v1/workspaces/:id/prs` (newest first) and verify
  the PR URL/commit SHA in GitHub. A missing PR record after a successful push
  is a `record`-stage recovery case; retry with the same snapshot.

---

## 7. CSP notes

* Application pages and the SPA use a strict CSP from Hono:
  `default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline';
  font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self';
  form-action 'self'`.
  Fonts are same-origin (`@fontsource`); the build sets
  `assetsInlineLimit: 0` so no font is inlined as a `data:` URI. `/theme.js` is a
  same-origin classic script loaded before paint.
* Attachment bytes use a stricter policy on `/api/v1/attachments/:id/raw`:
  `default-src 'none'; sandbox`, plus `nosniff` and a safe `Content-Disposition`.
* Caddy adds `Strict-Transport-Security: max-age=31536000; includeSubDomains` and
  removes the `Server` header; Hono adds `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: DENY`, and `Referrer-Policy: no-referrer`.
* **Known benign console entry:** on every SPA load, Zod v4 inside the AI SDK
  performs a caught `new Function("")` feature-detection probe. Under the strict
  CSP the browser blocks it and logs a security entry (typically
  `Note that 'script-src' was not explicitly set, so 'default-src' is used as a
  fallback.` from `/assets/ai-*.js`). Zod catches the failure and continues. This
  proves `default-src 'self'` is blocking `eval`; **do not add `'unsafe-eval'`
  or weaken the CSP**. If you see a real page failure, distinguish this known
  entry from errors from your own code or browser extensions using the browser
  console's source/URL column.
