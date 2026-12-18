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

## Dependency build scripts (pnpm 12)

This repository pins `pnpm@12.28.0`. pnpm 12 does **not** run a dependency's
`install`/`postinstall` lifecycle scripts unless that package is explicitly allowed,
so a native module fails to build until it is approved.

### The approved convention

`allowBuilds` in `pnpm-workspace.yaml` is a package → boolean map. Only packages
listed there may run build scripts. The current file approves `better-sqlite3`
(compiles a native binding) and `esbuild` (downloads a platform binary), and
records why for each. That file is the approval register — not `package.json`,
not `.npmrc`.

Two settings must never be used to widen this: `dangerouslyAllowAllBuilds` and
`ignoreScripts`. The first approves every pending script, the second silently
skips them all; both hide the decision instead of recording it.

### Three different approvals

The pinned pnpm 12 documents three distinct behaviours, and they are not
interchangeable:

| Form | Behaviour |
| :--- | :--- |
| `pnpm approve-builds` (no names) | Interactive. Outside CI it needs a terminal and fails with `ERR_PNPM_APPROVE_BUILDS_NON_INTERACTIVE` — the agent's runner has no stdin, so this can never work there |
| `pnpm approve-builds <pkg> !<other>` | Targeted and non-interactive. Only the named packages change, and an approved package that was awaiting approval is **rebuilt immediately**. `--all` cannot be combined with names |
| `pnpm approve-builds --all` / `dangerouslyAllowAllBuilds` | Blanket. Approves every pending script; never appropriate here |

Two related facts the agent must not confuse with approval:

- **`ignoreScripts` disables lifecycle execution.** It suppresses builds; it does
  not approve anything, and a skipped build is not a verified build.
- **An install can write placeholders.** Packages with skipped builds are added to
  `allowBuilds` with a placeholder value during install. A placeholder is not an
  approval until an operator sets it to `true`.

Approvals are recorded in `allowBuilds` in `pnpm-workspace.yaml` (`true` to approve,
`false` to deny). Since pnpm v12.11.0, when a `permissions` setting exists, the
decisions are written there instead; this repository does not use that setting.

### Why the agent must not run `pnpm approve-builds`

Approval is a decision about executing third-party code, so it belongs to the
operator, not the agent. The runner also has no interactive stdin, so the
argument-less form cannot run at all. The agent names the exact package and
proposes the exact non-interactive command; it never runs the approval itself and
never reaches for `--all`.

### Operator review

1. The agent names the package, the reason it needs a build script, and the exact
   command.
2. The operator checks the package name against the registry and the lockfile,
   and decides whether that one package may build.
3. The operator runs the targeted non-interactive approval (which rebuilds that
   package immediately), or adds the single entry to `allowBuilds`, and commits
   the change with a reason.
4. The install is re-run and the native module is verified to load.

Approval is per package and never blanket. A popular package is not a reason to
approve it.

### When shell execution is disabled

`RUN_COMMAND_ENABLED=false` (the deployed default, `PLAN.md` D2.1) means the agent
cannot install dependencies or run lifecycle scripts at all. It reports which
package needs approval and what the operator should run, and states plainly that
nothing was installed or verified. This is a capability restriction, not a
sandbox: see `docs/SECURITY.md` §3.7 and §4.2.

---

## Security B4 dependency maintenance (18 Dec 2026)

This pass upgraded direct runtime and dev/test dependencies to clear the audited advisories
without changing the locked stack or introducing a new direct dependency. `ai@5.0.299`,
`@ai-sdk/react@2.0.302` and `@ai-sdk/openai-compatible@1.0.65` remain on their v5/v2/v1
lines; no v6 major was pulled in.

| Package | Before | After | Reason / compatibility notes |
| :--- | :--- | :--- | :--- |
| `zod` (`packages/shared`, `apps/server`) | `^3.25.76` (3.25.76) | `^4.6.7` (4.6.7) | Clears High GHSA-mrhx-c7xc-m3w5 (oversized constrained collections). Zod v4 required `z.record(z.string(), z.unknown())` in `packages/shared/src/errors.schema.ts` and `formatZodIssuePath` for Zod v4's `PropertyKey[]` issue paths (string/number formatting is identical; symbol segments are described safely). `.strict()`, `.url()`, `.coerce`, `z.ZodIssueCode.custom`, transforms and `superRefine` were audited and verified by the full suite. `apps/web/public/csp-eval-guard.js` remains in place for Zod v4's strict-CSP `allowsEval` probe; the production bundle still copies it, `theme.js`, and self-hosted Geist fonts with no `unsafe-eval` change. |
| `@hono/node-server` (`apps/server`) | `^1.14.0` (1.19.19) | `^2.1.13` (2.1.13) | Clears Moderate GHSA-rmxm-3fg6-px4f (`serveStatic` double path decoding / middleware bypass). Peer `hono: ^4 \|\| ^5.0.0-0` is satisfied by installed Hono 4.13.26. `serve`, `serveStatic`, `mountSpa` asset/shell/API behavior, and `c.env.incoming.socket.remoteAddress` were verified, including a new static/Node-listener regression test. |
| `vitest` (`apps/server`, `apps/web`) | `^2.1.8` (2.1.9) | `^4.1.12` (4.1.12) | Clears dev-only Vitest, `@vitest/mocker` and `tinypool` advisories (including critical path-traversal/RCE and prototype-pollution findings). Vitest configs remain unchanged and both `vitest run` and `vitest.e2e.config.ts` pass. The Node 26 close-failure test fixture in `write-containment.test.ts` now closes the real FileHandle before throwing the simulated close failure so Node 26 does not report a GC-closed handle; assertions were not weakened. |
| `vite` (`apps/web`; deduped for server via Vitest) | `^6.0.7` (6.4.6) | `^6.4.6` (6.4.6) | Clears dev-only Vite advisories (critical RCE patched in >=6.4.6, plus earlier traversal/launch-editor findings <=6.4.3). Workspace resolution dedupes Vitest's Vite dependency to the same 6.4.6 for both apps. `@vitejs/plugin-react@4.7.0`, `@tailwindcss/vite@4.3.5` and `vite-plugin-mkcert@2.1.0` remain compatible; the production build emits fonts, `theme.js` and `csp-eval-guard.js`. |
| `esbuild` (`apps/server`) | `^0.24.2` (0.24.2) | `^0.25.0` (0.25.12) | Clears dev-only esbuild <=0.24.2 advisory and matches Vite 6.4.6's `esbuild: ^0.25.0`. `tsx@4.23.16` retains its own `esbuild@0.28.2` (also patched >=0.25.0). Server `dist/index.js` and `dist/runner.js` bundling verified. |

### `pnpm-workspace.yaml` / build scripts

`pnpm-workspace.yaml` is unchanged. No new `allowBuilds` entries were added and no lifecycle
script permissions were widened: the existing `better-sqlite3`, `esbuild`, `@ui-sdk/core`
and `skills` entries remain as-is. `esbuild` was already approved, so its 0.25.12 binary built
during install and the server bundling step passed.

### Retained transitive advisories

`pnpm audit --json` before this pass reported **36 advisories** (low 4, moderate 20, high 8,
critical 4); after the upgrades it reports **18 advisories** (low 3, moderate 9, high 6,
critical 0). All direct runtime (`zod`, `@hono/node-server`) and dev/test (`esbuild`, `vite`,
`vitest`, `@vitest/mocker`, `tinypool`) findings were cleared. The remaining 18 are all
transitive through `@ai-sdk/provider-utils@3.0.48`:

- `undici@5.29.0` — 16 advisories (5 high, 8 moderate, 3 low). `@ai-sdk/provider-utils@3.0.48`
  declares `undici: ^5.29.0` and calls `nodeRequire("undici")` for `Agent` and `fetch` in its
  outbound validated-download fetch helper. Every patched version for these advisories is in
  undici 6.x (>=6.23.0 through >=6.29.1); no patched 5.x exists. A `pnpm` override to undici 6
  would violate the declared `^5.29.0` range and risks `ai@5` compatibility, so it was not
  forced. The npm undici package is **outbound-only** (AI SDK provider/download helper), not
  part of inbound Hono request parsing, SQLite, filesystem tools, authentication or static
  serving; the server's provider fetch wrappers also pass a custom fetch for chat/model/compact
  paths.
- `@fastify/busboy` — 2 advisories (1 high, 1 moderate). It is pulled in by undici 5's
  `lib/fetch/body.js` for multipart/form-data parsing. The application does not use npm
  undici's multipart parser: attachment uploads are parsed by Hono/Node's built-in
  `Request.formData`, so this parser is not reachable in normal application flows.

The audit reports these paths with `dev=false` because `ai`, `@ai-sdk/openai-compatible` and
`@ai-sdk/react` are runtime dependencies in the web/server packages; their actual reachability
is the outbound helper described above. Other installed undici lines (`7.30.5` via `shadcn`,
`8.14.1` via `vite-plugin-mkcert`) are not flagged by the audit.

---

## Pending Approval (F0 Evaluation — Not Installed)

Two packages were proposed for Phase F and both were **approved by the
operator for Phase F**. `file-type` was installed in F2 and `sharp` in F3.

### `sharp`

| Field | Value |
| :--- | :--- |
| **Purpose** | Image validation and normalization for screenshots: decode limits, downscale to ≤ 1568 px, EXIF/metadata stripping, normalized preview output. |
| **License** | Apache-2.0 |
| **Why** | Decoding a user-supplied PNG/JPEG/WebP safely needs a real decoder with explicit pixel, dimension and memory caps and a processing timeout. A malformed or hostile image must be rejected without allocating unbounded memory, and metadata (GPS, EXIF, comments) must be stripped before the model or a preview ever sees the bytes. Node's built-ins have no image decoder; a hand-written decoder would be a large, security-sensitive surface. |
| **Alternatives considered** | `canvas`/`node-canvas` (native Cairo toolchain, heavier install, no better limits), `jimp` (pure JS, slower, weaker format support), `imagemagick` CLI (external binary, shell coupling, inconsistent availability in the image), sharpening in the browser (untrusted client; the server must validate anyway). |
| **Native binary / pnpm 12 `allowBuilds`** | `sharp` ships prebuilt `libvips` bindings as platform-specific optional dependencies (`@img/sharp-linux-x64`, `@img/sharp-linuxmusl-x64`, `@img/sharp-linux-arm64`, …). On Node 22 on Debian/Bookworm (`linux-x64` glibc) and on `node:22-alpine` (musl) the prebuilt packages resolve from optional dependencies and **no compile step is required** — so `allowBuilds` should not need a `sharp` entry. Verified at install in F3: the prebuilt `@img/sharp-linux-x64` and
`@img/sharp-libvips-linux-x64` packages resolved, `sharp` loaded in Node 22 and
encoded an image with no compile step, and `pnpm-workspace.yaml` stayed
byte-for-byte unchanged — **no `allowBuilds` entry was needed**. |
| **Status** | **Installed in F3** (`sharp@0.35.6`). Prebuilt optional dependencies resolved (`@img/sharp-linux-x64@0.35.6`, `@img/sharp-libvips-linux-x64@1.3.5`), loaded in Node 22 with no compile step, and `pnpm-workspace.yaml` was byte-for-byte unchanged — no `allowBuilds` entry was needed. |

### `file-type`

| Field | Value |
| :--- | :--- |
| **Purpose** | Magic-byte media identification, to catch a file whose extension or declared MIME type disagrees with its actual bytes and to reject binary disguised as text. |
| **License** | MIT |
| **Why** | An extension and a `Content-Type` header are attacker-controlled. Reading the first bytes and matching known signatures is the only reliable check that a `.md` really is text and a `.png` really is a PNG. The package is small, pure JS/ESM, and has no native binary. |
| **Alternatives considered** | Hand-rolled signature table (small but needs maintenance for every format, and easy to get wrong); trusting the browser-declared MIME (unsafe); decoding every text file with `sharp` (images only). |
| **Native binary / pnpm 12 `allowBuilds`** | None — no install or postinstall script, so **no `allowBuilds` entry is required**. Confirmed at install in F2: `pnpm-workspace.yaml` was byte-for-byte unchanged. |
| **Status** | **Installed in F2** (`file-type@22.3.0`, `apps/server/package.json`). |

### What F0 does *not* propose

PDF, DOCX, XLSX and video processors remain deferred; no archive or folder
handling is proposed. If `sharp` is declined, the image half of the MVP must be
deferred rather than shipped with an unbounded decoder.

---

## Removing a dependency

Deleting a row here without deleting the package — or the reverse — is a review failure.
Both move together.
