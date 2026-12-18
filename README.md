<p align="center">
  <img src="apps/web/public/mothership-logo.png" alt="Mothership Code" width="112" />
</p>

<h1 align="center">Mothership Code</h1>

<p align="center">
  <strong>A self-hosted, browser-based AI coding agent for your own VPS.</strong><br />
  Clone a GitHub repo, let the agent read, edit and test it, review the diff, open the pull request.
</p>

![Mothership Code sign-in screen in dark mode](docs/images/login-dark.png)

Mothership Code runs on one Linux box behind Caddy with automatic HTTPS. It is a
single-admin appliance: no signups, no multi-tenant control plane, no external
database. Your code stays on your disk, and every key is encrypted with a secret
that only lives in your `.env`.

## What it does

| | |
| :--- | :--- |
| **Six sandboxed tools** | `list_files`, `read_file`, `write_file`, `search_code`, `run_command`, `git_diff` — each fenced by a canonical path-jail, output caps, timeouts and a destructive-command denylist |
| **Four modes, enforced server-side** | `build` implements, `plan` and `ask` run read-only at the tool layer, `/next` executes the next `PLAN.md` slice read from the repository |
| **Streaming with real numbers** | SSE token stream; token totals summed across every step, throughput excluding tool time, context ring showing the current window |
| **Audited, not inferred** | every run, tool call, message and pull request is a row in SQLite — with its exit code, duration and output preview |
| **Review before you ship** | the diff is bound to a snapshot (paths + hashes); a stale or incomplete review cannot be pushed |
| **Any OpenAI-compatible provider** | Fireworks Nexus, Climin AI Gateway, or your own endpoint — same adapter, switch in the composer |

## Screenshot library

| | |
| :---: | :---: |
| ![Mothership Code sign-in screen in light mode](docs/images/login-light.png)<br>**Sign-in · Light** | ![Welcome Tour with animated card graphic](docs/images/welcome-tour.png)<br>**Welcome Tour** |
| ![Mothership Code workspace with Server Files drawer](docs/images/agent-workspace.png)<br>**Workspace · Server Files** | ![Mothership Code Settings and About screen](docs/images/settings.png)<br>**Settings · About** |

## Quickstart on a VPS

**Requirements:** Ubuntu 24.04 or Debian 12, 2 vCPU / 4 GB RAM / 20 GB SSD, ports
80 and 443 open, and an `A` record for your domain pointing at the box.

```bash
# 1. Docker
sudo apt-get update && sudo apt-get install -y git curl ca-certificates
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker "$USER" && newgrp docker

# 2. The app
git clone https://github.com/climin-ai/mother-ship-code.git
cd mother-ship-code

# 3. Secrets
cp .env.example .env
openssl rand -hex 32   # → MOTHERSHIP_ENCRYPTION_KEY
openssl rand -hex 32   # → MOTHERSHIP_JWT_SECRET
$EDITOR .env

# 4. Launch
docker compose up --build -d
```

Four values are required in `.env`; the app refuses to boot without them and
names the offending key:

```bash
MOTHERSHIP_DOMAIN=mothership.example.com
MOTHERSHIP_ADMIN_PASSWORD=a-long-admin-password
MOTHERSHIP_ENCRYPTION_KEY=<first openssl output>
MOTHERSHIP_JWT_SECRET=<second openssl output>
```

`RUN_COMMAND_ENABLED` stays `false` on the deployed instance: until Phase C2 isolates command
execution, the agent shares the application's user, so shell execution is withheld by policy. The
server refuses to boot with it enabled under `NODE_ENV=production`. Enable it only on an isolated
development or test host.

Then open `https://mothership.example.com`, sign in, and paste your provider API
key into the composer's provider selector. The key is encrypted with AES-256-GCM
before it reaches SQLite.

```bash
docker compose ps                    # app should be healthy, caddy up
curl -s https://mothership.example.com/api/v1/health   # {"status":"ok"}
```

State lives in three named volumes: `mothership_data` (SQLite), `mothership_workspaces`
(checkouts) and `mothership_cache` (pnpm/npm/pip caches). The app container
publishes no ports; Caddy is the only ingress.

## Local development

```bash
cp .env.example .env      # set the same four values; MOTHERSHIP_DOMAIN=localhost
pnpm install
pnpm dev
```

Open `https://localhost:5173`. Vite serves the SPA with a trusted local
certificate (via `vite-plugin-mkcert`) and proxies `/api/v1` to the API on
`http://127.0.0.1:3000`.

## Providers

The first boot seeds three rows; pick one in the composer and supply a key.

| Provider | Base URL | Notes |
| :--- | :--- | :--- |
| **Fireworks Nexus** | `https://api.fireworks.ai/inference/v1` | Default. Fast open-weight models; the tok/s readout is the point |
| **Climin AI Gateway** | `https://api.climin.ai/v1` | Router/BYOK; same OpenAI-compatible surface |
| **Custom** | your endpoint | Any OpenAI-compatible `/chat/completions` |

`DEFAULT_PROVIDER_URL` and `DEFAULT_MODEL` in `.env` only choose what the UI
preselects; the key itself is entered in the browser and never committed.

## Architecture

```text
apps/web      React 19 + Vite + Tailwind 4 + shadcn/ui (UI SDK) + @ai-sdk/react
apps/server   Node 22 + Hono + @ai-sdk/openai-compatible + better-sqlite3 (WAL)
packages/shared   Zod schemas shared by both — the API contract
```

A turn is: `POST /api/v1/chat` → `streamText` with the six tools → tool calls
executed inside the workspace jail → tokens and tool results streamed to the
browser → one `runs` row, one `tool_calls` row per call, and the assistant message
with its full parts. Stop aborts the run, kills the process tree and settles the
row; nothing is left `running`.

## Security posture

- **Non-root, read-only rootfs**, all capabilities dropped, `no-new-privileges`.
- **Path-jail in one place** — every tool resolves through `sandbox.ts`; nothing
  else touches the filesystem. This governs the file tools; an enabled shell is
  not chrooted.
- **Secrets are not inherited by the agent's shell.** Child processes get an
  allowlist (`PATH`, `HOME`, `LANG`, locale, `TERM`, `TZ`, `CI`) plus package
  caches, and the encryption key and JWT secret are removed from `process.env`
  after config loads. That prevents inheritance, not isolation: a same-user
  process can still reach the server's start-time environment, which is why the
  deployed instance disables shell execution until Phase C2.
- **Encrypted at rest** — provider keys and GitHub PATs are AES-256-GCM.
- **One-time approvals** bound to run, session, mode, tool and arguments; a
  timeout counts as a rejection, and a replay is a conflict.

Full detail, including what this does *not* protect against, is in
[`docs/SECURITY.md`](docs/SECURITY.md) and [`docs/AUTH_SECURITY.md`](docs/AUTH_SECURITY.md).

## Quality gates

```bash
pnpm lint
pnpm format:check
pnpm -r typecheck
pnpm test                                     # 182 server + 28 web unit tests
pnpm --filter @mothership/server test:e2e     # 31 end-to-end tests, offline
pnpm build
```

The end-to-end suite boots the real app against a scripted OpenAI-compatible
provider — real SQLite, real tools, real streaming, no network and no API key. It
runs inside `unshare -rn` with only loopback up. See
[`docs/TESTING.md`](docs/TESTING.md).

## Documentation

| File | What it holds |
| :--- | :--- |
| [`PRD.md`](PRD.md) | Product scope, the six-tool rules, Buildathon boundaries |
| [`DESIGN.md`](DESIGN.md) | Colour tokens, typography, component states, RTL rules |
| [`ARCHITECTURE.md`](ARCHITECTURE.md) | Stack, monorepo layout, data flow, naming |
| [`PLAN.md`](PLAN.md) | Build phases and the audit backlog, task by task |
| [`docs/API.md`](docs/API.md) | Every `/api/v1` endpoint, error envelope, limits |
| [`docs/DATABASE.md`](docs/DATABASE.md) | Tables, constraints, indexes, migrations |
| [`docs/FEATURES.md`](docs/FEATURES.md) | Feature acceptance criteria |
| [`docs/HOSTING.md`](docs/HOSTING.md) | Free/trial VPS options and deployment steps |
| [`docs/INTEGRATIONS.md`](docs/INTEGRATIONS.md) | Provider adapters, retries, error mapping |
| [`docs/SECURITY.md`](docs/SECURITY.md) | Threat model and the boundaries that hold |
| [`docs/TESTING.md`](docs/TESTING.md) | What is tested, how, and what is not |

## License

See [`LICENSE`](LICENSE).
