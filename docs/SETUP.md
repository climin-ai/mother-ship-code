# SETUP.md — Deployment & Judge-Demo Setup Guide

* **Product:** Mothership Code (`https://github.com/climin-ai/mother-ship-code`)
* **Target:** One Linux VPS behind Caddy 2 Auto-HTTPS
* **Architecture:** `docker-compose.yml` runs three services on a private bridge network:
  * `app` — Node 22 + Hono + SQLite + the built SPA. It runs as non-root `uid=10001`,
    has a read-only root filesystem, drops every capability (`cap_drop: ALL`),
    sets `no-new-privileges`, and publishes **no host ports**. Only `/tmp` (tmpfs)
    and the named volumes `mothership_data` (`/app/data`), `mothership_workspaces`
    (`/workspaces`) and `mothership_cache` (`/cache`) are writable.
  * `runner` — the C2 isolated command sidecar (`node /app/dist/runner.js`),
    hardened the same way (`cap_drop: ALL`, `no-new-privileges:true`,
    `read_only: true`, non-root `10001:10001`, no host ports, internal network
    only). It mounts **only** `mothership_workspaces:/workspaces` and
    `mothership_cache:/cache` — never `mothership_data` — and receives no
    `MOTHERSHIP_*` secrets, provider keys or PATs. `/app` is an empty tmpfs so
    `/app/data` does not exist inside the runner.
  * `caddy` — `caddy:2-alpine`, the only ingress. It publishes `80:80` and
    `443:443` (TCP and UDP), obtains/renews Let's Encrypt certificates for
    `MOTHERSHIP_DOMAIN`, redirects HTTP to HTTPS, caps request bodies at
    **11 MB**, disables buffering for agent streaming, exposes `GET /healthz` →
    `ok`, and adds `Strict-Transport-Security`. `Caddyfile` is mounted read-only.

> **D2.1 + C2 boot rule:** standalone production with
> `RUN_COMMAND_ENABLED=true` (without `RUNNER_URL` and `RUNNER_SHARED_SECRET`)
> still refuses to boot. `RUN_COMMAND_ENABLED` defaults to `false`; enable it in
> production only when the isolated runner is configured with both values.
> `RUNNER_SANDBOX` defaults to `off` because `bwrap` cannot create namespaces
> under the hardened container on this kernel (see `docs/SECURITY.md` §3.1).

---

## 1. VPS prerequisites

* Linux VPS (Ubuntu 24.04 or Debian 12 recommended): 2 vCPU, 4 GB RAM, 20+ GB
  SSD. See [`HOSTING.md`](HOSTING.md) for free/trial provider options.
* Docker Engine + Docker Compose plugin and `git`.
* Public IPv4 address with **ports 80 and 443** open in both the cloud firewall
  (security group / VCN list) and the host firewall.
* DNS **A record** for `mothership.zvirox.in` pointing at the VPS IPv4.
  If Cloudflare is used, start with **DNS Only** (grey cloud) so Caddy's
  automatic certificate issuance and renewal are not blocked by the proxy.
* SSH access to the VPS. Do not deploy from a workstation that stores production
  credentials; use a disposable/demo VPS for the Buildathon.

Install Docker and Git on the VPS if needed:

```bash
sudo apt-get update && sudo apt-get install -y git curl ca-certificates
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker "$USER" && newgrp docker
```

Verify DNS and ports before starting:

```bash
getent hosts mothership.zvirox.in          # must return the VPS IPv4
sudo ss -ltnp | grep -E ':80 |:443 '       # nothing else should own 80/443
```

---

## 2. Production `.env`

Clone the repository and create the untracked `.env` from `.env.example`:

```bash
git clone https://github.com/climin-ai/mother-ship-code.git
cd mother-ship-code
cp .env.example .env
chmod 600 .env
```

Generate the independent keys (the first two are 64 hex characters; the runner
secret is 32+ characters):

```bash
openssl rand -hex 32   # → MOTHERSHIP_ENCRYPTION_KEY
openssl rand -hex 32   # → MOTHERSHIP_JWT_SECRET
openssl rand -hex 32   # → RUNNER_SHARED_SECRET (required when enabling C2 shell)
```

Fill in `.env` (never commit it, never paste it into chat, logs, or screenshots):

```bash
MOTHERSHIP_DOMAIN=mothership.zvirox.in
MOTHERSHIP_ADMIN_PASSWORD=<strong unique admin password, at least 8 chars>
MOTHERSHIP_ENCRYPTION_KEY=<first 64-char hex output>
MOTHERSHIP_JWT_SECRET=<second 64-char hex output>

# D2.1 + C2 — defaults false. Production accepts true only with the runner
# configured (RUNNER_URL + RUNNER_SHARED_SECRET).
RUN_COMMAND_ENABLED=false
RUNNER_SHARED_SECRET=<third 64-char hex output>
# Compose wires the app to the runner internally; override only for local dev.
# RUNNER_URL=http://runner:3001
RUNNER_SANDBOX=off

# Optional defaults (shown with their defaults)
PORT=3000
DATA_DIR=/app/data
WORKSPACES_DIR=/workspaces
RUN_COMMAND_TIMEOUT_SECONDS=60
DEFAULT_PROVIDER_URL=https://api.fireworks.ai/inference/v1
DEFAULT_MODEL=auto
```

Rules enforced by `apps/server/src/config.ts`:

* `MOTHERSHIP_ADMIN_PASSWORD` is required and must be at least 8 characters.
* `MOTHERSHIP_ENCRYPTION_KEY` and `MOTHERSHIP_JWT_SECRET` are each required to
  be exactly 64 hex characters (32 random bytes), and must be different values.
* `RUN_COMMAND_ENABLED` accepts only the literals `true` or `false`; the default
  is `false`. In production, `true` is accepted **only** when `RUNNER_URL` and
  `RUNNER_SHARED_SECRET` are both configured; standalone production with `true`
  is still a boot-time refusal.
* `RUNNER_URL` and `RUNNER_SHARED_SECRET` must be configured together;
  `RUNNER_SHARED_SECRET` must be at least 32 characters and is deleted from
  `process.env` after boot. Compose sets `RUNNER_URL=http://runner:3001` and
  defaults `RUN_COMMAND_ENABLED` to `false`.
* The runner sidecar reads only `RUNNER_PORT`, `RUNNER_SHARED_SECRET`,
  `WORKSPACES_DIR` and `RUNNER_SANDBOX`; it has no `mothership_data` volume and
  no `MOTHERSHIP_*` env.
* `MOTHERSHIP_ENCRYPTION_KEY` encrypts provider API keys and GitHub PATs with
  AES-256-GCM. Rotating it makes existing stored secrets undecryptable — re-enter
  provider keys and workspace PATs after a rotation. Rotating
  `MOTHERSHIP_JWT_SECRET` revokes all issued admin sessions immediately.
* The app container gets the same four values from Compose's `${...}` expansion;
  keep `.env` readable only by the deploy user (`chmod 600`).

---

## 3. Start and verify the stack

```bash
git pull --ff-only
docker compose build
docker compose up -d
docker compose ps                 # app should be healthy; caddy up
docker compose logs -f app caddy  # Ctrl-C to stop following
```

Verify from outside the VPS (or from the VPS against the public hostname):

```bash
curl -fsS https://mothership.zvirox.in/healthz
# ok

curl -fsS https://mothership.zvirox.in/api/v1/health
# {"status":"ok"}
```

Then open `https://mothership.zvirox.in` in an **incognito** browser, sign in
with `MOTHERSHIP_ADMIN_PASSWORD`, and check the deployment policy:

```bash
# Replace the cookie value with the one your browser received; do not print it.
curl -fsS -b 'mothership_session=<admin-cookie>' \
  https://mothership.zvirox.in/api/v1/system
# {"hostname":"...","run_command_enabled":false,"ssd":{...}}
```

Expected results:

* `docker compose ps` shows `app` and `runner` as healthy and only `caddy`
  publishes `80`/`443`; neither `app` nor `runner` publishes a host port.
* The browser session cookie `mothership_session` is `HttpOnly`, `Secure`,
  `SameSite=Strict`, `Path=/`.
* `GET /api/v1/workspaces` without a cookie returns `401`.
* `GET /api/v1/system` (authenticated) returns `"run_command_enabled": false`
  with the default `.env`, or `true` only when `RUN_COMMAND_ENABLED=true` and
  the runner is configured.
* `GET /api/v1/health` returns only `{"status":"ok"}` without host metadata.

State survives restarts and rebuilds in the named volumes:
`mothership_data` (SQLite), `mothership_workspaces` (clones) and
`mothership_cache` (toolchain caches). `caddy_data` holds the certificates —
keep it to avoid hitting Let's Encrypt rate limits. Back up by stopping the stack
and snapshotting/copying the volumes; never copy `.env` into a backup that is
shared or committed.

Updates:

```bash
git pull --ff-only
docker compose build
docker compose up -d
```

`docker compose restart app` restarts the process but does **not** reload
changed `.env` values; use `docker compose up -d` to recreate the container.

---

## 4. Configure Fireworks Nexus and Climin AI Gateway

First boot seeds three providers in SQLite (`providers` table, keys encrypted):

| Provider | Base URL | Default model |
| :--- | :--- | :--- |
| Fireworks Nexus (`prov_fireworks`) | `https://api.fireworks.ai/inference/v1` | `auto` (Nexus Auto, or `DEFAULT_MODEL`) |
| Climin AI Gateway (`prov_climin`) | `https://api.climin.ai/v1` | `climin/auto-fast` |
| Custom OpenAI API (`prov_custom`) | `https://api.openai.com/v1` | `gpt-4o` |

In the UI:

1. Open the composer's provider/model selector (**Provider & Model** modal).
2. Select **Fireworks Nexus**, choose a model from the catalog (e.g. DeepSeek
   V3.1, Kimi K2 Instruct, Qwen3 Coder, Llama 3.3, or Nexus Auto), paste the
   provider API key into the key field, and click **Save**.
3. Repeat for **Climin AI Gateway** (`climin/auto-fast` or `climin/auto-smart`).
   You can switch providers per session in the composer.
4. Custom endpoints can be added through `POST /api/v1/providers` (name, slug,
   base URL, optional key, default model) and updated with
   `PATCH /api/v1/providers/:id`; preset model IDs must match the static catalog
   in `packages/shared/src/provider.schema.ts`, while custom endpoints accept any
   trimmed non-empty model ID.

The API key is encrypted with AES-256-GCM before storage. `GET /api/v1/providers`
never returns it (only `has_api_key`), and the composer shows `configured` vs
`not configured`.

**Spending limits and rotation (required for the demo):**

* Set strict spending/budget limits on both provider accounts before pasting
  keys. Use a disposable demo key, not a personal or production key.
* Rotate keys on a schedule: create a new key in the provider console, paste it
  into the same provider and **Save** (this replaces the stored ciphertext), then
  revoke the old key in the provider console.
* To clear a stored key, `PATCH /api/v1/providers/:id` with `{"api_key": null}`.
* Never commit, log, screenshot, or paste keys into chat. The server redacts
  image payloads and absolute paths from error logs; it never logs key values.

**Vision note:** image input is opt-in per catalog entry (`supportsVision: true`).
No built-in catalog entry sets it today, so image attachments are normalized and
previewed locally but are skipped with a note to the model unless a catalog entry
is explicitly configured. Text attachments are sent as bounded context.

---

## 5. Preload two clean demonstration repositories

Use **two disposable, trusted public repositories** (not production repos) that
each contain a `PLAN.md` at the repository root. Prefer read-only walkthroughs
and keep all demo data disposable.

`PLAN.md` must use the parser's format so `/next` can find a slice:

```markdown
## Phase 1 — Demo tasks

- [ ] **Add a greeting helper**
  * **Verify:** `pnpm test`

- [ ] **Update the README**
  * **Verify:** `pnpm test`
```

Rules: one `- [ ] **Title**` (or `- [x] **Title**`) per task under a `## Phase`
heading; the first unchecked task is `next_slice`; an optional `**Verify:**`
line supplies the verification command. `/next` is read from the repository
root only and is sent as the exact message `/next` in Build mode (Ask/Plan modes
refuse to execute it).

Clone each repository in the UI:

1. Click **Clone Repo** in the workspace sidebar/top bar.
2. Enter the HTTPS URL `https://github.com/<owner>/<demo-repo>` (the server only
   accepts `github.com` HTTPS URLs; the slug is derived from the repository name
   and must match `^[a-z0-9_-]+$`). Slugs stay reserved even after a workspace is
   soft-deleted, so choose distinct repository names.
3. For public repositories a PAT is optional for cloning; to ship a PR, provide
   a **fine-grained GitHub PAT** scoped to that single demo repository with:
   * **Contents: Read and write**
   * **Pull requests: Read and write**
   * Short expiry covering only the demo/judging window.
4. The PAT is stored encrypted in `workspaces.github_pat_encrypted`; it is never
   returned by the API. Revoke it in GitHub after the demo.
5. After cloning, verify the Files drawer shows `PLAN.md` and the
   `PLAN.md Queue` panel shows the next slice (or
   `GET /api/v1/workspaces/:id/plan` returns a `next_slice`).

Use two repositories so the demo can show one Build flow and one separate clean
checkout; keep both public and disposable, with no secrets, private code, or
production data.

---

## 6. Attachments, D2.1 and C2 operational boundaries

### Attachment verification

| Limit | Value |
| :--- | ---: |
| Text/code file | 2 MB |
| Image file | 10 MB |
| Files per message | 10 |
| Combined upload per message | 25 MB |
| Session storage | 100 MB |
| Normalized image longest side | 1568 px |
| Images sent per turn | 3 |

Accepted text/code extensions: `.md`, `.txt`, `.log`, `.ts`, `.tsx`, `.js`,
`.py`, `.css`, `.json`, `.yaml`, `.yml`, `.xml`, `.csv`. Accepted images:
`.png`, `.jpg`, `.jpeg`, `.webp`.

C2 runner checks (when shell execution is enabled): `docker compose ps` shows the
hardened `runner` healthy with only `/workspaces` and `/cache` mounted, no
`mothership_data`, no `MOTHERSHIP_*` env and no published ports. Inside the
runner, `ls /app/data` fails (`No such file or directory`), `env` contains no
`MOTHERSHIP_*` or `RUNNER_*`, and `/proc/1/environ` contains no `MOTHERSHIP_*`
secrets. `RUNNER_SANDBOX=off` is expected because `bwrap` namespaces are blocked
under the hardened container on this kernel; see `docs/SECURITY.md` §3.1/§3.7.

What to verify on the deployed instance:

1. Upload a small `.md`/`.txt` file and a JPEG/PNG with EXIF metadata through the
   composer (paperclip, drag-drop, or paste). Both uploads return `201`; the
   image becomes a normalized PNG no larger than 1568 px with EXIF stripped.
2. The composer disclosure states that attachments are sent to the configured AI
   provider: text as bounded context, images as normalized previews only when the
   selected model supports vision. Text files over 100,000 characters are
   truncated with a visible note.
3. `GET /api/v1/attachments/:id/raw` returns `X-Content-Type-Options: nosniff`
   and `Content-Security-Policy: default-src 'none'; sandbox`.
4. Caddy caps a request body at **11 MB** (`Caddyfile` `request_body`); a larger
   upload is rejected with `413` before it reaches the app, and the server also
   enforces the same bound incrementally. An image over 10 MB is refused with
   `413`/`PAYLOAD_TOO_LARGE`; a corrupt image, wrong magic bytes, SVG/HTML, or a
   binary disguised as text is refused with `400 VALIDATION_ERROR`.
5. Deleting a session (or workspace) removes its attachment rows and
   `${DATA_DIR}/attachments/<session_id>/` tree. On boot, interrupted
   `processing` rows become `failed` with partial files removed; the hourly sweep
   clears timed-out processing rows, unreferenced ready uploads older than 24
   hours, and orphan directories, while preserving attachments referenced by
   persisted messages.
6. The VPS Files drawer has a separate **Attachments** section; deleted/missing
   attachments remain in the conversation as **Attachment unavailable** without a
   broken preview.

### D2.1 — shell execution disabled

* The deployed instance reports `"run_command_enabled": false` from
  `GET /api/v1/system`; the composer UI reflects the disabled capability.
* A `run_command` request is refused by deployment policy **before** any
  approval or process spawn. No shell process starts. The refusal is a
  structured tool result; the agent continues or reports it without crashing the
  stream.
* `read_only`, Ask and Plan remain read-only; `/next` and the workspace file
  tools (`list_files`, `read_file`, `write_file`, `search_code`, `git_diff`)
  continue to work inside the workspace jail.
* Elevated filesystem modes (`extended_path`, `full_ssd`) stay unavailable unless
  explicitly provisioned by the operator and are otherwise refused with
  `403 SANDBOX_VIOLATION`. Do not provision them for the Buildathon deployment.
* Residual limitation: the agent and server share `uid=10001`; while the shell is
  disabled no agent command runs, which is the approved interim deployment
  restriction. Read [`SECURITY.md`](SECURITY.md) §3.7 and §4.2 and the operator
  checklist before exposing the instance. One tenant per deployment.

---

## 7. R2 live-VPS acceptance checklist

Run these against `https://mothership.zvirox.in` with disposable data and trusted
demo repositories only. Record URLs, PR numbers/commit SHAs, and screenshots —
never secrets, cookies, or API keys.

- [ ] **Incognito sign-in:** fresh incognito window → `https://mothership.zvirox.in`
  redirects to sign-in; login sets an `HttpOnly; Secure; SameSite=Strict` cookie;
  reload stays signed in; unauthenticated `/api/v1/workspaces` returns `401`.
- [ ] **HTTPS stability:** `/healthz` returns `ok`, `/api/v1/health` returns
  `{"status":"ok"}`, Caddy serves a valid certificate (no warning), HSTS and
  strict CSP headers are present on `/`.
- [ ] **Provider configuration:** Fireworks Nexus and Climin AI Gateway each have
  an encrypted key saved, spending limits set, and rotation noted.
- [ ] **Preloaded repos:** two clean public demo repos with `PLAN.md` appear in
  the sidebar/Files drawer; `GET /api/v1/workspaces/:id/plan` returns the
  expected `next_slice`.
- [ ] **`/next` on a preloaded repo:** send the exact message `/next` in Build
  mode; the agent executes the next slice, streaming text/tool events, and the
  run/messages are persisted.
- [ ] **Streaming speed:** observe streaming tokens/tool events and the
  throughput/context readouts in the UI; confirm Caddy is not buffering the
  stream.
- [ ] **Live diff review:** make a small change through the agent, open the diff
  viewer, verify the snapshot/paths/hashes are shown and a stale review is
  refused with `409`.
- [ ] **Commit & Open PR:** submit the reviewed snapshot; verify the branch push,
  the GitHub PR exists, the pushed commit matches the reviewed preview/commit
  SHA, and `pull_requests` has a row (`GET /api/v1/workspaces/:id/prs`). Close the
  demo PR and revoke the temporary PAT afterward.
- [ ] **Attachment upload & chat:** upload a text file and an EXIF image; verify
  normalization/preview, the composer disclosure, text sent as bounded context,
  `/raw` headers, and the 11 MB Caddy limit rejection.
- [ ] **D2.1:** `/api/v1/system` shows `run_command_enabled: false`; a
  `run_command` request is refused without spawning a process; app data is not
  reachable through the disabled tool; file tools and `/next` still work;
  `extended_path`/`full_ssd` are unavailable; operator has read the residual
  limitations in `SECURITY.md` §3.7/§4.2.
- [ ] **Cleanup:** revoke temporary GitHub PATs/provider keys if disposable,
  remove demo workspaces/sessions with `purge_files=true` if desired, and keep
  `.env` and cookies out of all shared evidence.
