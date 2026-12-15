<p align="center">
  <img src="apps/web/public/mothership-logo.png" alt="Mothership Code" width="120" />
</p>

# Mothership Code

**Self-hosted, browser-based AI coding agent that clones GitHub repositories, edits code, runs commands and opens pull requests on your own VPS.**

Mothership Code connects any OpenAI-compatible provider — Fireworks Nexus, Climin AI Gateway or a custom endpoint — to a sandboxed six-tool agent with a single-admin web workspace.

## Development

```bash
cp .env.example .env
# Generate the two required 64-hex secrets and set the admin password in .env.
pnpm install
pnpm dev
```

Open `https://localhost:5173`. The API listens on `http://localhost:3000`; Vite proxies `/api/v1` to it.

## Quality gates

```bash
pnpm -r typecheck
pnpm test
pnpm build
pnpm lint
```

See `PRD.md`, `DESIGN.md`, `ARCHITECTURE.md`, `PLAN.md` and `docs/` for the source of truth.
