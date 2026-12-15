# syntax=docker/dockerfile:1.7
#
# Mothership Code — multi-stage production image (PLAN.md §5.1).
#
# The runtime image contains only what the server needs at run time: Node 22,
# git and ripgrep for the agent tools, the bundled server, the built SPA, and
# production dependencies. Compilers live in the deps stage and are discarded.
#
# It runs as a non-root user with a read-only root filesystem; only the two
# named volumes and /tmp are writable.

ARG NODE_VERSION=22-bookworm-slim

# ── base: pnpm available for every stage ──────────────────────────────────────
FROM node:${NODE_VERSION} AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=true
RUN corepack enable && corepack prepare pnpm@12.28.0 --activate
WORKDIR /repo

# ── deps: install the whole workspace once, with a warm store cache ───────────
FROM base AS deps
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
 && rm -rf /var/lib/apt/lists/*

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/

# BuildKit's `--mount=type=cache` would speed repeat installs up, but this host
# runs the legacy builder without the buildx plugin. A plain install keeps the
# image buildable everywhere; layer caching still skips this step when the
# manifests above are unchanged.
RUN pnpm install --frozen-lockfile

# ── build: compile the SPA and bundle the server ──────────────────────────────
FROM deps AS build
COPY . .

RUN pnpm --filter @mothership/web build \
 && pnpm --filter @mothership/server build

# A self-contained production tree for the server: package.json + dist +
# node_modules with only runtime dependencies (better-sqlite3 is the only
# external in the esbuild bundle, and its native binding is already compiled).
RUN pnpm deploy --filter @mothership/server --prod /out/server \
 && rm -rf /out/server/src /out/server/tsconfig.json /out/server/vitest.config.ts

# ── runtime: minimal, non-root, read-only ─────────────────────────────────────
FROM node:${NODE_VERSION} AS runtime

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      git \
      ripgrep \
      ca-certificates \
      tini \
 && rm -rf /var/lib/apt/lists/* /var/lib/apt/lists/*

# A fixed UID makes volume permissions predictable on the host.
RUN groupadd --gid 10001 mothership \
 && useradd --uid 10001 --gid 10001 --create-home \
      --shell /usr/sbin/nologin mothership

COPY --from=build /out/server /app
COPY --from=build /repo/apps/web/dist /app/web

RUN mkdir -p /app/data /workspaces \
 && chown -R 10001:10001 /app/data /workspaces

ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/app/data \
    WORKSPACES_DIR=/workspaces \
    WEB_DIST_DIR=/app/web \
    HOME=/tmp

USER 10001:10001
EXPOSE 3000

# Liveness only — no SQLite query, no host metadata (docs/API.md §3.7).
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "/app/dist/index.js"]
