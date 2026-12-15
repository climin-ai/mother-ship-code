# DEPENDENCIES.md — Mothership Code

* **Product:** Mothership Code (`https://github.com/climin-ai/mother-ship-code`)
* **Rule:** `AGENTS.md` §5 requires a proposed package and its justification before it is added.
  This file is that register. It records every direct dependency, why it exists, which
  source-of-truth file justifies it, and what replacing it would cost.

Packages with no entry here should not be in a `package.json`. Anything listed as
**reserved** is installed but not yet imported, and names the slice that will use it.

---

## Root (workspace tooling, dev only)

| Package | Why | Justification | If removed |
| :--- | :--- | :--- | :--- |
| `typescript` | Strict type checking across all packages (`"strict": true`, no `any`). | `ARCHITECTURE.md` §5.1 | Not possible — the stack is locked to TypeScript. |
| `eslint`, `@eslint/js`, `typescript-eslint` | Lint gate for the `pnpm lint` script. | `ARCHITECTURE.md` §5.1 | Loses the lint gate; type checking alone misses unused code and unsafe patterns. |
| `eslint-config-prettier` | Stops ESLint and Prettier from fighting over formatting. | `ARCHITECTURE.md` §5.1 | Formatting rules would conflict with ESLint's stylistic rules. |
| `prettier` | Deterministic formatting: 2-space, single quotes, semicolons. | `ARCHITECTURE.md` §5.1 | Manual formatting drift across the monorepo. |

## `packages/shared`

| Package | Why | Justification | If removed |
| :--- | :--- | :--- | :--- |
| `zod` | Runtime validation for every request body, query param and agent tool call, plus the inferred types shared by server and web. | `ARCHITECTURE.md` §1 ("Validation & Crypto"), `docs/API.md` §1.3 | Hand-written validators in two apps that would drift apart — exactly the duplication the shared package exists to prevent. |

## `apps/server`

### Runtime

| Package | Why | Justification | If removed |
| :--- | :--- | :--- | :--- |
| `hono` | The HTTP framework. Web Standards `Request`/`Response` streaming is what the AI SDK needs. | `ARCHITECTURE.md` §1, `PRD.md` §3 | Would require Express/Fastify and hand-rolled streaming — a stack change. |
| `@hono/node-server` | Binds Hono to a Node listener. | `ARCHITECTURE.md` §1 | Hono has no Node server of its own. |
| `better-sqlite3` | Synchronous embedded SQLite with WAL mode. | `PRD.md` §3, `docs/DATABASE.md` §1 | Loses WAL, prepared-statement speed and the zero-container footprint on a 2–4 GB VPS. |
| `zod` | Server-side validation of the 6 tool arguments and request payloads. | `PRD.md` §4 | Same as above — duplicated validators. |
| `jose` | HS256 signing and verification for the `mothership_session` JWT cookie. | `docs/AUTH_SECURITY.md` §2 | Would mean hand-rolling JWT encode/verify on `node:crypto`. That is ~40 lines of security-critical code where a `timingSafeEqual` or base64url mistake is a real vulnerability. Kept deliberately. |
| `ai` | `streamText`, `convertToModelMessages`, `createUIMessageStreamResponse` and `UIMessage` types. | `ARCHITECTURE.md` §3.2 | The streaming agent loop would have to be written against raw SSE. |
| `@ai-sdk/openai-compatible` | One adapter for Fireworks Nexus, Climin AI Gateway and any custom endpoint. | `ARCHITECTURE.md` §1, `PRD.md` §1 | Three provider integrations instead of one. |
| `@mothership/shared` | Workspace link to the shared Zod schemas. | `ARCHITECTURE.md` §2 | Schema duplication between apps. |

### Dev / build

| Package | Why | Justification | If removed |
| :--- | :--- | :--- | :--- |
| `tsx` | Runs TypeScript directly for `pnpm dev` and as the watch runner. | `ARCHITECTURE.md` §5.2 (local dev) | A separate build-then-run loop on every change. |
| `esbuild` | Bundles the server to a single `dist/index.js` for production, inlining the shared TypeScript package. | `PLAN.md` §5.1 (multi-stage image) | `tsc` cannot emit a bundle that includes `@mothership/shared` source without a second build step. |
| `vitest` | Unit test runner for the sandbox and tool matrix. | `PLAN.md` §2.2, `docs/TESTING.md` | No test runner; `PLAN.md` §2.2 verification cannot pass. |
| `@types/node`, `@types/better-sqlite3` | Types for the Node API and the SQLite driver. | `ARCHITECTURE.md` §5.1 (strict TS) | `better-sqlite3` and `node:*` would be untyped, forcing `any`. |

## `apps/web`

### Runtime

| Package | Why | Justification | If removed |
| :--- | :--- | :--- | :--- |
| `react`, `react-dom` | The SPA framework. | `PRD.md` §3 (locked stack) | Stack change. |
| `@ai-sdk/react` | `useChat()` owns streaming messages, tool-call state, `status` and `stop()`. | `ARCHITECTURE.md` §4.1 | The entire streaming UI state machine would be hand-written. |
| `ai` | Required peer dependency of `@ai-sdk/react`; supplies the `UIMessage` types the SPA sends. | `ARCHITECTURE.md` §3.2 | `@ai-sdk/react` will not resolve. |
| `@radix-ui/react-dialog` | Accessible modal primitive: focus trap, Escape handling, ARIA wiring, scroll lock. | `DESIGN.md` §5.4 ("focus trap inside modal", `Escape` to close) | Hand-rolled focus trapping is the most commonly broken accessibility code in a React app. Kept deliberately. |
| `clsx` + `tailwind-merge` | The `cn()` helper: conditional classes with Tailwind conflict resolution. | `ARCHITECTURE.md` §2 (`lib/utils.ts`) | Class conflicts (`px-2` vs `px-3.5`) silently resolve by source order. |
| `lucide-react` | The single icon library. | `DESIGN.md` §7 ("SVG icons, no emoji") | Icons would be inline SVG per component or an emoji fallback the design forbids. |
| `@fontsource/inter`, `@fontsource/jetbrains-mono` | Self-hosted font files for the two permitted families. | `DESIGN.md` §3, `docs/AUTH_SECURITY.md` §4 (`default-src 'self'`) | Google Fonts would be an external origin, breaking the CSP requirement. |
| `@mothership/shared` | Shared schemas and enum labels (`PERMISSION_MODE_LABELS`, etc.). | `ARCHITECTURE.md` §2 | Enum labels and validation duplicated in the browser. |

### Dev / build

| Package | Why | Justification | If removed |
| :--- | :--- | :--- | :--- |
| `vite`, `@vitejs/plugin-react` | Dev server with HMR and the production build. | `PRD.md` §3 (locked stack) | Stack change. |
| `tailwindcss`, `postcss`, `autoprefixer` | The styling system bound to the `DESIGN.md` tokens. | `PRD.md` §3, `DESIGN.md` §2 | No token-driven utility layer. |
| `vite-plugin-mkcert` | Issues a **trusted** local certificate for `https://localhost:5173`. | `ARCHITECTURE.md` §5.2 ("a trusted local certificate") | Falls back to a self-signed cert, which browsers and the desktop app reject. |
| `typescript`, `@types/react`, `@types/react-dom` | Strict type checking for the SPA. | `ARCHITECTURE.md` §5.1 | Untyped React. |

---

## Deliberate deviations from the original spec

Three choices differ from a literal reading of the documents. Each is recorded here so
the difference is a decision, not an accident.

1. **`jose` and `@radix-ui/react-dialog` are new packages.** `ARCHITECTURE.md` §1 says
   "Zod + Node.js `crypto`" for crypto, and the design system assumes shadcn/ui, which
   itself depends on Radix. `jose` covers JWT signing (not mentioned in the spec) and
   Radix covers the modal's focus trap. Both replace hand-written security/accessibility
   code, which is the higher-risk alternative.
2. **`tsx` + `esbuild` instead of a `tsc` build.** The server consumes `@mothership/shared`
   as TypeScript source. `tsc` cannot bundle that into `dist/`, so `esbuild` produces a
   single deployable file and `tsx` runs the same sources in development.
3. **`TRUST_STORES=nss` on the web dev script.** `mkcert -install` otherwise writes to the
   **system** trust store, which requires `sudo`. Scoping it to the NSS user store
   (`~/.pki/nssdb`, which Chromium and the desktop app read) produces a trusted
   certificate with no elevation. Documented in `apps/web/package.json`.

## Removing a dependency

Deleting a row here without deleting the package — or the reverse — is a review failure.
Both move together.
