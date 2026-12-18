<div align="center">
  <a id="top"></a>
  <p>
    <img src="apps/web/public/mothership-logo.png" alt="Mothership Code logo" width="112" />
  </p>

  <h1>Mothership Code</h1>
  <h3>Made with ❤️ in 🇮🇳 for Fireworks Ultra-fast Buildathon</h3>

  <p>
    <strong>A self-hosted, browser-based AI coding agent for your own VPS.</strong><br />
    Clone a GitHub repo, let the agent read, edit, and test it, review the diff, and open the pull request.
  </p>

  <p>
    <a href="#what-is-mothership-code">Overview</a> ·
    <a href="#screenshot-library">Screenshots</a> ·
    <a href="#quickstart-on-a-vps">VPS Setup</a> ·
    <a href="#environment-variables">Environment</a> ·
    <a href="#local-development">Local Dev</a> ·
    <a href="#maintainer-and-ecosystem">Maintainer</a>
  </p>

  <p>
    <a href="LICENSE">
      <img src="https://img.shields.io/badge/license-MIT-10b981?style=flat-square&labelColor=17171c" alt="License: MIT" />
    </a>
    <img src="https://img.shields.io/badge/stack-TypeScript_%C2%B7_Node_22_%C2%B7_React_19-6366f1?style=flat-square&labelColor=17171c" alt="Stack: TypeScript, Node 22, React 19" />
    <img src="https://img.shields.io/badge/deploy-Linux_VPS_%C2%B7_Docker_Compose_%C2%B7_Caddy-f97316?style=flat-square&labelColor=17171c" alt="Deployment: Linux VPS, Docker Compose, Caddy" />
  </p>

  <table>
    <tr>
      <td align="right"><b>Start</b></td>
      <td align="center"><a href="#what-is-mothership-code">Overview</a></td>
      <td align="center"><a href="#screenshot-library">Screenshots</a></td>
      <td align="center"><a href="#quickstart-on-a-vps">VPS Setup</a></td>
    </tr>
    <tr>
      <td align="right"><b>Reference</b></td>
      <td align="center"><a href="#key-features">Features</a></td>
      <td align="center"><a href="#environment-variables">Environment</a></td>
      <td align="center"><a href="#providers">Providers</a></td>
    </tr>
    <tr>
      <td align="right"><b>Operations</b></td>
      <td align="center"><a href="#local-development">Local Dev</a></td>
      <td align="center"><a href="#security-posture">Security</a></td>
      <td align="center"><a href="#maintainer-and-ecosystem">Maintainer</a></td>
    </tr>
  </table>
</div>

<br />

<p align="center">
  <img src="docs/images/login-dark.png" alt="Mothership Code sign-in screen in dark mode" width="100%" />
  <br />
  <sub><b>Dark sign-in.</b> Single-admin login with the interactive globe and secure session cookie.</sub>
</p>

---

## What is Mothership Code?

Mothership Code runs on one Linux VPS behind Caddy with automatic HTTPS. It is a single-admin appliance with no signups, no multi-tenant control plane, and no external database. Your repositories stay on your server, and provider keys and GitHub tokens are encrypted with secrets that live only in your `.env`.

The agent works inside a cloned repository with seven sandboxed tools. You can review the diff before anything ships, discard changes, commit the exact reviewed snapshot, and open a GitHub pull request from the browser. Code Mode works with a repository, while Chat Mode gives you a repo-free chat surface with a Markdown Document Canvas.

---

## Screenshot Library

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/login-light.png" alt="Mothership Code sign-in screen in light mode" width="100%" /><br />
      <strong>Sign-in · Light</strong><br />
      The same single-admin login in the light theme.
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/welcome-tour.png" alt="Welcome Tour card with animated server and shield graphic" width="100%" /><br />
      <strong>Welcome Tour</strong><br />
      Five short cards with animated SVG graphics on first login.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/agent-workspace.png" alt="Mothership Code workspace with Server Files drawer" width="100%" /><br />
      <strong>Workspace · Server Files</strong><br />
      Project sidebar, Code Mode and Chat Mode, and the Server Files drawer.
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/settings.png" alt="Mothership Code Settings and About screen" width="100%" /><br />
      <strong>Settings · About</strong><br />
      Full-pane settings with provider, model, project, server, and maintainer details.
    </td>
  </tr>
</table>

---

## Key Features

| Feature | What it does |
| :--- | :--- |
| **Seven sandboxed tools** | `list_files`, `read_file`, `write_file`, `search_code`, `run_command`, `git_diff`, and read-only `web_fetch`. File tools use a canonical path jail, protected `.git` and `.env` paths, output caps, and timeouts. |
| **Four coding modes** | `build` implements, `plan` and `ask` stay read-only at the tool layer, and `/next` runs the next unchecked task from the repository `PLAN.md`. |
| **Code Mode and Chat Mode** | Code Mode keeps the cloned repository, diff review, and PR flow. Chat Mode works without a repository, attaches only `web_fetch`, and includes the docked Markdown Document Canvas. |
| **Streaming with real numbers** | SSE token streaming, token totals across steps, throughput readout, context ring, and per-session reasoning level. |
| **Review before shipping** | The diff is bound to a snapshot of paths and hashes. A stale or incomplete review cannot ship. Discard changes, commit, and open a PR from the diff card. |
| **Attachments** | Text and image uploads with size limits. Images are sent only when the selected model supports image input. |
| **Provider and model picker** | Fireworks Nexus, Climin AI Gateway, or a custom OpenAI-compatible API. Keys are encrypted at rest and never returned by the API. |
| **Single-admin security** | Password login with an `HttpOnly`, `Secure`, `SameSite=Strict` cookie, AES-256-GCM encrypted keys and tokens, and an isolated command runner sidecar. |
| **Solid matte UI** | Dark, Light, and System themes with accessible contrast, visible keyboard focus, reduced-motion support, and no glassmorphism or neon effects. |

---

## Quickstart on a VPS

### 1. Prerequisites

- Ubuntu 24.04 or Debian 12 recommended.
- 2 vCPU, 4 GB RAM, 20+ GB SSD.
- Docker Engine with the Compose plugin, plus `git`.
- Public IPv4 address with ports `80` and `443` open in the cloud firewall and the host firewall.
- DNS `A` record for your domain pointing at the VPS IPv4 address. If you use Cloudflare, start with **DNS Only** (grey cloud) so Caddy can issue and renew Let's Encrypt certificates.

### 2. Install Docker and Git

```bash
sudo apt-get update && sudo apt-get install -y git curl ca-certificates
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker "$USER" && newgrp docker
```

Check that DNS and ports are ready before starting:

```bash
getent hosts mothership.example.com       # should return your VPS IPv4
sudo ss -ltnp | grep -E ':80 |:443 '      # nothing else should own 80 or 443
```

### 3. Clone the repository and create `.env`

```bash
git clone https://github.com/climin-ai/mother-ship-code.git
cd mother-ship-code
cp .env.example .env
chmod 600 .env
```

Generate two independent 64-character hex keys:

```bash
openssl rand -hex 32   # MOTHERSHIP_ENCRYPTION_KEY
openssl rand -hex 32   # MOTHERSHIP_JWT_SECRET
```

Edit `.env` and set the required values. Never commit this file or paste its contents into chat, logs, or screenshots.

```bash
MOTHERSHIP_DOMAIN=mothership.example.com
MOTHERSHIP_ADMIN_PASSWORD=<strong unique admin password, at least 8 characters>
MOTHERSHIP_ENCRYPTION_KEY=<first 64-character hex output>
MOTHERSHIP_JWT_SECRET=<second 64-character hex output>

# Shell execution is off by default.
RUN_COMMAND_ENABLED=false
```

The app refuses to boot when a required value is missing or malformed, and the error names the failing key. Rotating `MOTHERSHIP_ENCRYPTION_KEY` makes stored provider keys and GitHub tokens unreadable, so re-enter them after a rotation. Rotating `MOTHERSHIP_JWT_SECRET` signs out the current admin session immediately.

### 4. Start the stack

```bash
docker compose up -d --build
docker compose ps
docker compose logs -f app caddy
```

Compose starts three services on a private network:

- `app`: Node 22 API and built SPA, non-root, read-only root filesystem, no published ports.
- `runner`: isolated command sidecar with only `/workspaces` and `/cache` mounted, no database volume, and no application secrets.
- `caddy`: the only ingress, publishing ports `80` and `443` and handling automatic HTTPS.

### 5. Verify the deployment

```bash
curl -fsS https://mothership.example.com/healthz
# ok

curl -fsS https://mothership.example.com/api/v1/health
# {"status":"ok"}
```

Expected results:

- `docker compose ps` shows `app` and `runner` healthy, with `caddy` publishing `80` and `443`.
- `GET /api/v1/workspaces` without a session cookie returns `401`.
- `GET /api/v1/system` with an authenticated session reports `"run_command_enabled": false` with the default `.env`.
- State lives in named volumes: `mothership_data` for SQLite, `mothership_workspaces` for clones, and `mothership_cache` for package caches. Keep `caddy_data` so certificates survive restarts.

### 6. First-run setup in the browser

1. Open `https://mothership.example.com` and sign in with `MOTHERSHIP_ADMIN_PASSWORD`.
2. Open **Provider & Model** in the composer. Select **Fireworks Nexus**, **Climin AI Gateway**, or a custom provider, paste the API key, and save it. The key is encrypted before it reaches SQLite.
3. Click **Clone Repo** in the workspace and enter a GitHub HTTPS URL such as `https://github.com/owner/repository`.
4. For private repositories or pull requests, add a fine-grained GitHub token with **Contents: Read and write** and **Pull requests: Read and write** for that repository. The token is encrypted and never returned by the API.
5. To use `/next`, add a `PLAN.md` at the repository root with unchecked tasks under a phase heading:

```markdown
## Phase 1

- [ ] **Add a greeting helper**
  * **Verify:** `pnpm test`

- [ ] **Update the README**
  * **Verify:** `pnpm test`
```

`/next` reads the first unchecked `- [ ] **Title**` task and runs it in Build mode. Ask and Plan modes refuse to execute it.

### 7. Deploy updates

```bash
cd ~/mother-ship-code
git pull --ff-only
docker compose up -d --build
docker compose ps
```

`docker compose restart app` does not reload changed `.env` values. Use `docker compose up -d` to recreate the container with the new environment.

### Optional: enable the isolated command runner

Shell execution stays off by default. To enable it in production, generate a third secret, set both values in `.env`, and recreate the stack:

```bash
openssl rand -hex 32   # RUNNER_SHARED_SECRET
```

```bash
RUNNER_SHARED_SECRET=<third 64-character hex output>
RUN_COMMAND_ENABLED=true
```

Compose wires the app to the runner at `http://runner:3001` when `RUNNER_SHARED_SECRET` is present. The runner shares `/workspaces` and `/cache` with the app. It has no `/app/data`, no SQLite, and no `MOTHERSHIP_*` secrets. `RUNNER_SANDBOX` defaults to `off`. Read [`docs/SECURITY.md`](docs/SECURITY.md) before enabling shell execution, and run one tenant per deployment with trusted repositories.

---

## Environment Variables

Copy `.env.example` to `.env` and adjust only the values you need. The full template with comments lives in [`.env.example`](.env.example).

| Variable | Required | Default | Purpose |
| :--- | :---: | :--- | :--- |
| `MOTHERSHIP_DOMAIN` | Yes | `localhost` | Public domain served by Caddy with automatic HTTPS. |
| `MOTHERSHIP_ADMIN_PASSWORD` | Yes | none | Single-admin login password. Minimum 8 characters. |
| `MOTHERSHIP_ENCRYPTION_KEY` | Yes | none | 64 hex characters. Encrypts provider keys and GitHub tokens with AES-256-GCM. |
| `MOTHERSHIP_JWT_SECRET` | Yes | none | 64 hex characters. Signs the HTTP-only session cookie. |
| `RUN_COMMAND_ENABLED` | No | `false` | Enables shell commands in the runner. Production accepts `true` only when the runner secret is configured. |
| `RUNNER_SHARED_SECRET` | With runner | none | 32+ character secret shared by the app and runner. Required to enable shell execution. |
| `RUNNER_SANDBOX` | No | `off` | `off` uses the isolated sidecar only. `bwrap` is optional when the host supports it. |
| `RUN_COMMAND_TIMEOUT_SECONDS` | No | `60` | Shell command timeout in seconds. Maximum 600. |
| `PORT` | No | `3000` | Internal Hono listener port. Not published on the host. |
| `DATA_DIR` | No | `./.data` | SQLite directory. Compose sets `/app/data`. |
| `WORKSPACES_DIR` | No | `./workspaces` | Clone root directory. Compose sets `/workspaces`. |
| `DEFAULT_PROVIDER_URL` | No | `https://api.fireworks.ai/inference/v1` | Provider URL preselected on first boot. |
| `DEFAULT_MODEL` | No | `auto` | Model preselected on first boot. |

---

## Local Development

```bash
cp .env.example .env
# Set MOTHERSHIP_DOMAIN=localhost and the four required values.
pnpm install
pnpm dev
```

Open `https://localhost:5173`. Vite serves the SPA with a trusted local certificate from `vite-plugin-mkcert` and proxies `/api/v1` to `http://127.0.0.1:3000`. If a trusted certificate cannot be installed, run `DEV_HTTPS=false pnpm dev` and open `http://localhost:5173`.

The API stores local state under `.data/` and clones repositories under `workspaces/`. Both are ignored by git.

---

## Providers

First boot seeds three provider rows. Pick one in the composer, add its API key, and save. Keys are encrypted with AES-256-GCM before storage.

| Provider | Base URL | Default model |
| :--- | :--- | :--- |
| **Fireworks Nexus** | `https://api.fireworks.ai/inference/v1` | `auto` |
| **Climin AI Gateway** | `https://api.climin.ai/v1` | `climin/auto-fast` |
| **Custom OpenAI API** | `https://api.openai.com/v1` | `gpt-4o` |

You can add another OpenAI-compatible provider from the **Provider & Model** modal or update one through `/api/v1/providers`. `GET /api/v1/providers` returns only `has_api_key` and never returns the key itself.

---

## Architecture

```text
apps/web          React 19 + Vite + Tailwind CSS 4 + shadcn/ui + @ai-sdk/react
apps/server       Node 22 + Hono + @ai-sdk/openai-compatible + SQLite (better-sqlite3, WAL)
packages/shared   Zod schemas shared by the web app and API
```

Docker Compose runs the production stack as `app`, `runner`, and `caddy`. The app serves the built SPA and API, Caddy terminates HTTPS, and the runner handles shell commands when enabled.

A chat turn posts to `POST /api/v1/chat`, streams model output over SSE, runs tool calls inside the workspace jail, and records the run, tool calls, and assistant message in SQLite. Stop cancels the run and kills the process group, so no run stays marked as running.

---

## Security Posture

- **Single admin, single tenant.** One admin password protects the instance. Use one deployment per tenant.
- **Encrypted secrets.** Provider API keys and GitHub tokens are encrypted with AES-256-GCM. The API never returns stored keys.
- **Path-jailed file tools.** Every read, write, search, and diff resolves through the canonical sandbox. `.git` and `.env` are protected.
- **SSRF-hardened `web_fetch`.** Private, loopback, link-local, and cloud metadata targets are blocked. DNS is resolved and pinned before connecting, and redirects are revalidated.
- **Review-bound shipping.** Only reviewed paths and hashes can be committed. Stale or incomplete reviews cannot ship.
- **Isolated command runner.** The optional runner sidecar has no database volume and no application secrets. Read [`docs/SECURITY.md`](docs/SECURITY.md) for residual limits, including shared `/workspaces` reads when `RUNNER_SANDBOX=off`.
- **Hardened containers.** Non-root user, read-only root filesystem, dropped capabilities, and `no-new-privileges`.

Full details live in [`docs/SECURITY.md`](docs/SECURITY.md) and [`docs/AUTH_SECURITY.md`](docs/AUTH_SECURITY.md).

---

## Quality Gates

```bash
pnpm lint
pnpm format:check
pnpm -r typecheck
pnpm test
pnpm --filter @mothership/server test:e2e
pnpm build
```

The unit suites cover the web app and server. The end-to-end suite boots the real app against a scripted OpenAI-compatible provider with local SQLite, real tools, and real streaming, without network access or an API key. See [`docs/TESTING.md`](docs/TESTING.md).

---

## Documentation

| File | What it holds |
| :--- | :--- |
| [`PRD.md`](PRD.md) | Product scope, tool rules, and Buildathon boundaries |
| [`DESIGN.md`](DESIGN.md) | Color tokens, typography, component states, and accessibility rules |
| [`ARCHITECTURE.md`](ARCHITECTURE.md) | Stack, monorepo layout, data flow, and naming |
| [`PLAN.md`](PLAN.md) | Build phases and the audit backlog |
| [`docs/SETUP.md`](docs/SETUP.md) | Full VPS setup, verification, and demo checklist |
| [`docs/HOSTING.md`](docs/HOSTING.md) | VPS hosting options and deployment notes |
| [`docs/API.md`](docs/API.md) | Every `/api/v1` endpoint, error envelope, and limit |
| [`docs/DATABASE.md`](docs/DATABASE.md) | Tables, constraints, indexes, and migrations |
| [`docs/FEATURES.md`](docs/FEATURES.md) | Feature acceptance criteria |
| [`docs/INTEGRATIONS.md`](docs/INTEGRATIONS.md) | Provider adapters, retries, and error mapping |
| [`docs/SECURITY.md`](docs/SECURITY.md) | Threat model and security boundaries |
| [`docs/TESTING.md`](docs/TESTING.md) | Test coverage and verification steps |
| [`docs/MARKETING.md`](docs/MARKETING.md) | Positioning, demo script, and launch copy |

---

## Maintainer and Ecosystem

<p align="center">
  <a href="https://zvirox.in">
    <img src="apps/web/public/zvirox-logo.png" alt="Zvirox logo" width="200" />
  </a>
</p>

<p align="center">
  <strong>Prakashpuri Gauswami (<a href="https://github.com/zvirox">@zvirox</a>)</strong><br />
  Cybersecurity Analyst &amp; SOC Practitioner · Agentic AI Builder · Blue Team &amp; SIEM · Patan, Gujarat, India
</p>

<p align="center">
  <a href="https://github.com/zvirox">GitHub</a> ·
  <a href="https://www.zvirox.in">Website</a> ·
  <a href="mailto:info@zvirox.in">Email</a> ·
  <a href="https://github.com/sponsors/zvirox">GitHub Sponsors</a>
</p>

I build local-first open-source Linux and Android tools under **Zvirox**. Writing real software helps me study system boundaries and security architecture hands-on while giving creators and Linux users fast desktop tools free from subscriptions and telemetry.

Mothership Code is part of the Zvirox open-source ecosystem and ships with first-class support for **Climin AI Gateway**.

---

## License

Mothership Code is free and open-source software licensed under the [MIT License](LICENSE). Copyright (c) 2026 Climin AI.

<div align="center">
  <br />
  <a href="#top"><strong>Back to top</strong></a>
</div>
