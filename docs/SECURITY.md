# SECURITY.md — Mothership Code

* **Product:** Mothership Code (`https://github.com/climin-ai/mother-ship-code`)
* **Source of Truth:** `PRD.md` §4, `docs/AUTH_SECURITY.md`, `docs/DATABASE.md`, `docs/API.md`
* **Model:** single admin, single tenant, one Linux VPS

This page is the threat model: what holds, what does not, and what an operator
must do about the difference. The authentication and OWASP detail lives in
[`AUTH_SECURITY.md`](AUTH_SECURITY.md); this file does not repeat it.

---

## 1. Trust boundaries

```text
browser ──HTTPS──▶ Caddy ──▶ Hono (non-root, read-only rootfs)
                                  ├── SQLite        /app/data/mothership.db   (app only)
                                  ├── workspaces    /workspaces/<slug>        (shared)
                                  ├── file tools    read/write inside workspace
                                  └── runner RPC ──HTTP Bearer──▶ runner sidecar
                                          │                         (no /app/data,
                                          │                          no MOTHERSHIP_*)
                                          │                         ├── /workspaces
                                          │                         ├── /cache
                                          │                         └── child procs sh, pnpm, python
                                          ├──▶ provider  (your API key, your code)
                                          ├──▶ GitHub    (your PAT, your branches)
                                          └──▶ web_fetch ──HTTPS──▶ public internet
                                               (SSRF blocklist, pinned DNS,
                                                redirect validation, 2 MB raw cap)
```

Every arrow is a place where data leaves the box or authority is exercised. The
agent is the least trusted component in this picture: it is driven by model output,
which is driven by repository content, which is attacker-controlled if you clone a
repository you did not write.

---

## 2. What holds

| Control | Where | What it stops |
| :--- | :--- | :--- |
| **Canonical path-jail** | `agent/tools/sandbox.ts`, `agent/tools/sandbox-core.ts`, `git.service.ts` | `..` traversal, absolute paths outside the workspace, null bytes, and symlinks that resolve outside the jail (`realpath` is checked for the target and its parent). Read paths reject symlinked/missing/non-directory workspace roots and compare `lstat`/`fstat` device+inode identity; when `workspaceSlug` is supplied the normal workspace root is bound strictly to `${config.workspacesDir}/${slug}`. Path-jail errors are sanitized and never include host roots or resolved paths. Every tool and workspace reader resolves through these checks. |
| **Protected paths** | `packages/shared/tools.schema.ts`, read services/tools | reads, writes **and search hits** for `.git` and `.env` across direct paths, traversal/normalization, canonical targets and symlink aliases; `search_code` filters single-file and directory results, `git_diff` excludes protected paths from its diff, and workspace file/plan/diff readers refuse protected paths. `.env.example` / `.env.sample` stay usable, and `list_files`/`listWorkspaceFiles` hide protected children while skipping `.git`/`node_modules`. |
| **Read-path containment (Security B2)** | `agent/tools/read-file.ts`, `list-files.ts`, `search-code.ts`, `git-diff.ts`, `services/files.service.ts`, `services/plan.service.ts`, `services/diff.service.ts`, `services/read-containment.ts`, `routes/workspaces.routes.ts` | `read_file` checks protected paths lexically and canonically, opens the resolved regular file with `O_RDONLY \| O_NOFOLLOW \| O_NONBLOCK`, validates handle `fstat` type/device+inode identity and `/proc/self/fd` actual-path containment, rejects FIFOs/special files without blocking, and closes descriptors on every path. `list_files` rejects protected/missing/non-directory/special starts and symlink aliases, avoids following symlinked directories, and hides protected children. `search_code` blocks protected/escaped search roots before spawning `rg`, always passes `--with-filename`, keeps default no-follow behavior, re-resolves and filters result paths against protected/containment rules, strips root prefixes safely and sanitizes `rg` failures. `git_diff` validates root trust and filters protected paths from `--name-only` before producing the diff. `listWorkspaceFiles` enforces per-repository containment (not just `WORKSPACES_DIR`), protected starts/children and clean 400/403/404 errors with status-map failure fallback. `readWorkspaceFile` and `readRepoInstructions` reject all symlinks and use anchored `O_DIRECTORY \| O_NOFOLLOW` traversal plus non-blocking descriptor `fstat` validation; `readWorkspaceFile` preserves 50 KB/500-line/NUL rules and `readRepoInstructions` remains null-safe. `readPlan`/`detectPlanMd` share a bounded sync descriptor reader that allows only intra-repository non-protected `PLAN.md` symlinks, rejects outside/sibling/protected/FIFO/directory/>1 MB cases and sanitizes errors. `captureReviewedFile` allows intra-repo non-protected symlinks, refuses outside/sibling/protected/non-regular entries, uses descriptor `fstat` validation and a 16 MB defensive allocation ceiling. HTTP read routes validate `local_path` against the authorized slug and reject symlink/contradictory roots. See §3.10 for residual limits. |
| **Rate-limit IP trust and memory bound (Security B3)** | `Caddyfile`, `middleware/rate-limit.ts` | Caddy overwrites client-supplied `X-Forwarded-For` and `X-Real-IP` with the actual connecting peer (`{remote_host}`). The server selects only the rightmost non-empty `X-Forwarded-For` hop, then `X-Real-IP`, then the Node socket address, then `local`, so spoofing a leftmost chain cannot create distinct buckets. Each limiter caps its path+IP map at `DEFAULT_MAX_RATE_LIMIT_BUCKETS` (10,000), deleting expired buckets first and then the oldest entry when full; normal window counts and `Retry-After` behavior are unchanged. See §3.11 for proxy/eviction assumptions. |
| **Sliding session rotation, header and error sanitization (Security B3)** | `auth/middleware.ts`, `routes/auth.routes.ts`, `middleware/same-origin.ts`, `routes/sessions.routes.ts`, `routes/chat.routes.ts`, `routes/system.routes.ts`, `agent/tools/run-command.ts`, `agent/orchestrator.ts`, `lib/redact.ts` | Valid admin JWTs with strictly less than 6h remaining are rotated to a fresh 24h `mothership_session` cookie with identical `HttpOnly; Secure; SameSite=Strict; Path=/` attributes; invalid/expired/tampered/wrong-role/missing/exp-less tokens collapse to `401 UNAUTHORIZED` without a cookie, and login awaits cookie issuance. Logout skips rotation and clears the cookie. Same-origin 403 details no longer echo raw `Origin`/`Host`; session export `Content-Disposition` restricts ids to `[A-Za-z0-9_-]` (128 chars) so quotes/CR/LF/separators/semicolons cannot enter the header. Chat SSE errors return a fixed `Upstream error`, system metrics failures return a fixed `statfs_failed` cause, runner fetch/spawn failures return fixed summaries, and unexpected orchestrator tool errors record/throw `Tool failed unexpectedly`; server console logs use `redactForLog`, which strips URLs, configured secrets, key-value secrets, tokens, image payloads and absolute paths. See §3.11. |
| **SSRF-hardened `web_fetch` tool (G10)** | `packages/shared/src/tools.schema.ts`, `agent/tools/web-fetch.ts`, `agent/tools/index.ts`, `agent/orchestrator.ts`, `agent/prompts.ts`, `agent/prune.ts` | Read-only 7th tool. Rejects non-HTTP(S) schemes, userinfo credentials, empty hostnames, `localhost`/`*.localhost`/`*.local`/`*.internal`/known cloud-metadata hostnames, and private/loopback/link-local/CGNAT/cloud-metadata IPv4/IPv6 ranges including IPv4-mapped forms. Non-IP hostnames resolve with `dns.lookup(..., { all: true, verbatim: true })`; any blocked or empty resolution fails closed, and the connection uses a pinned `lookup` returning the already-verified address to prevent DNS rebinding/TOCTOU. Redirects (max 5) are revalidated hop-by-hop before connecting. Enforces a 10s timeout with abort propagation, a 2 MB raw download cap, text/JSON/XML/HTML content types only, HTML `<script>`/`<style>`/`<noscript>`/`<svg>`/`<template>` stripping, a 50 KB output cap, and an explicit untrusted-external-data boundary header. Chat Mode attaches only `web_fetch`; Code Mode attaches it alongside the six workspace tools across all modes/permissions. `setWebFetchTransportForTests` is a deterministic test seam only. |
| **Provider destination SSRF guard (Security B3 batch 2 / AUD-04)** | `packages/shared/src/provider.schema.ts`, `services/provider-destination.ts`, `services/provider-models.service.ts`, `agent/orchestrator.ts`, `services/compact.service.ts`, `routes/providers.routes.ts` | Provider URLs are canonicalized with `new URL(...)`, restricted to http(s), and refused if they contain credentials, target link-local IPv4 169.254.0.0/16 (including decimal/octal/hex/shortened forms after URL normalization), IPv6 fe80::/10, AWS IPv6 IMDS fd00:ec2::254, IPv4-mapped/compatible link-local forms, cloud metadata hostnames, or internal stack hostnames (`runner`, `caddy`, `app`, plus the configured runner hostname at runtime). Every server-side provider request (`/models`, chat streaming, `/compact`) validates the destination first and resolves non-IP hostnames with `dns.lookup(..., { all: true })`, refusing any blocked resolved address; ENOTFOUND test/custom-fetcher hostnames are ignored while other resolution failures fail closed. Provider fetch wrappers set `redirect: 'error'` and reject 3xx responses; loopback and ordinary self-hosted gateway hostnames remain allowed. See §3.12. |
| **Git branch, revert/purge root binding and untracked unlink (Security B3 batch 2 / AUD-05)** | `packages/shared/src/workspace.schema.ts`, `services/diff.service.ts`, `services/git.service.ts`, `routes/workspaces.routes.ts` | `branchNameSchema`/`BRANCH_NAME_PATTERN` reject leading-hyphen branch names; `shipPullRequest` revalidates and Git checkout/branch calls use `--` disambiguation. `POST /workspaces/:id/revert` and `revertWorkspaceChanges` validate the workspace root against the stored slug and reject symlinked/contradictory roots; `purgeWorkspaceFiles` receives the stored slug and refuses symlinked/contradictory roots while remaining idempotent (`false`) for a genuinely missing directory. Untracked revert unlinking traverses parent directories with anchored `O_DIRECTORY \| O_NOFOLLOW` descriptors and unlinks through `/proc/self/fd/<parent-fd>` after regular-file/no-symlink/identity checks, refusing symlink components, final symlinks, non-regular files and protected paths. See §3.12. |
| **Uniform PR URL validation in diff UI (Security B3 batch 2 / AUD-06)** | `apps/web/src/components/canvas/DiffViewerCard.tsx` | The shipped result stores only a URL that passes `isPullRequestUrl(result.pr_url)`; both success badge render sites render an anchor only when `shipped.url && isPullRequestUrl(shipped.url)`, otherwise a non-link status badge shows `PR #<number> Opened ✓` without emitting an untrusted `href`. Recovery links already used the same validator. |
| **Dependency security baseline (Security B4) + inline media guard** | `package.json`, `pnpm-lock.yaml`, `packages/shared/src/errors.schema.ts`, `apps/server/src/__tests__/static.test.ts`, `agent/orchestrator.ts`, `agent/__tests__/vision-bundle.test.ts` | Direct runtime upgrades `zod@4.6.7` (GHSA-mrhx-c7xc-m3w5) and `@hono/node-server@2.1.13` (GHSA-rmxm-3fg6-px4f); dev/test upgrades `vitest@4.1.12`, `vite@6.4.6` and `esbuild@0.25.12` clear all dev-only advisories and direct runtime findings. Zod v4 uses `z.record(z.string(), z.unknown())` and shared `formatZodIssuePath` for identical validation/error formatting; `csp-eval-guard.js` remains for strict CSP. Remaining `pnpm audit` findings are transitive `undici@5.29.0`/`@fastify/busboy` from `@ai-sdk/provider-utils@3.0.48` (outbound-only/unused multipart). Inline base64 data-URL media is decoded to `Uint8Array` before `streamText` and an `experimental_download` guard decodes inline data URLs in-process while refusing external URLs; the bundled regression test passes with no `undici` resolvable. See §3.8 and §3.13. |
| **Write-file containment (Security B1, B1-R1–B1-R3)** | `agent/tools/write-file.ts` | `write_file` uses a dedicated containment path. The normal workspace root is established from trusted server configuration and the authorized workspace identity: `ctx.workspaceRoot` must equal `${config.workspacesDir}/${workspaceSlug}` (validated slug), the configured workspaces root is opened with `O_DIRECTORY \| O_NOFOLLOW`, and the slug directory is opened through that descriptor with `O_DIRECTORY \| O_NOFOLLOW`; `lstat`/`fstat` device+inode identity is compared for the workspaces root, direct/anchored workspace entries and acquired workspace handle. Missing, inaccessible, non-directory, symlinked, path-contradictory and identity-mismatched workspace roots fail closed before mutation. Explicitly provisioned elevated roots are acquired through their own operator-configured root identity check (the unavailable modes remain unavailable by default). Lexical/canonical containment is checked; `.git`/`.env` segments are rejected before filesystem lookup and again after root validation. Directory components are walked with `O_DIRECTORY \| O_NOFOLLOW`, anchored through `/proc/self/fd/<parent-fd>/<name>` to the validated parent descriptor; symlinks (including dangling ones), non-regular entries and multi-link files (`nlink > 1`) are refused. Only a verified `ENOENT` under an open existing parent is classified as a new file; new files use atomic `O_CREAT \| O_EXCL \| O_NOFOLLOW` (mode `0666` subject to umask), while existing regular files are opened without `O_TRUNC`, validated on the handle (`fstat` type, link count and device/inode identity) and only then truncated/written. Permissions and UTF-8 byte counts are preserved and filesystem failures return sanitized messages without raw paths/errno details. Failed newly created files are **preserved** (possibly empty or partial) because Node.js exposes no ownership-safe unlink-by-handle primitive; a pathname `lstat`-then-`unlink` could delete an unrelated replacement entry. The sanitized failure message states that a newly created file may remain, and descriptors are closed on every exit path. This is Linux/procfs-dependent and is write-path hardening, not complete filesystem isolation — see §3.9. |
| **Data-volume guard** | `checkCommand` | `rm -rf /app/data`, `rm -rf /workspaces/*`, `rm -rf --no-preserve-root /`, and writes (not only deletes) into a sibling workspace or the data directory through `rm`, `mv`, `cp`, `tee`, `dd`, `ln`, `chmod`, `chown`, `touch`, `mkdir`, `truncate` |
| **Non-root, read-only rootfs** | `Dockerfile`, `docker-compose.yml` | privilege escalation, writes to the image, `cap_drop: [ALL]`, `no-new-privileges` |
| **Secrets not inherited** | `shell-env.ts`, `config.ts`, `runner/server.ts` | the encryption key, JWT secret, admin password and runner shared secret are deleted from `process.env` after boot; children get an allowlist plus package caches only. The runner container has no `MOTHERSHIP_*` env at all. This stops inheritance; the C2 runner removes same-container access — see §3.7 |
| **Isolated command runner (C2)** | `runner/server.ts`, `docker-compose.yml` | `run_command` executes in a separate hardened sidecar sharing only `/workspaces` and `/cache`; no `mothership_data`, no SQLite, no `MOTHERSHIP_*` env, no PATs/API keys, no Docker socket. `/exec` requires timing-safe Bearer auth, strict Zod validation, canonical workspace path-jail and command denylist, 20 KB cap, timeout and client-abort process-tree kill. `/app` is an empty tmpfs in runner so `/app/data` does not exist. |
| **Hardened server-side git (SEC-01 / H1, A-R8)** | `services/git.service.ts` | every server-side git helper uses an explicit execution context: workspace contexts require a real validated checkout and pin `GIT_DIR`/`GIT_WORK_TREE` (no parent repository discovery); isolated scratch and clone-staging contexts reject repository markers and set `GIT_CEILING_DIRECTORIES`. Every call applies command-line hardening (`core.hooksPath=/dev/null`, `core.fsmonitor=false`, `credential.helper=`, signing disabled, `protocol.ext.allow=never`, `core.sshCommand=/bin/false`, `http.followRedirects=false`), sanitized Git environment (no global/system config, no prompt), and a fresh local-config preflight (no timestamp/size authorization cache). Metadata directories are iterated incrementally with entry budgets enforced during iteration, fail-closed depth/count errors and guaranteed handle closure; missing `.git`, bare markers, unsupported layouts/indirection, unsafe filesystem types, symlinks, unreadable/oversized config, and executable/traffic-redirecting keys fail closed. Config is read with `--file ... --no-includes` and Git booleans use Git semantics. Loose object fanout directories are treated as opaque content-addressed data and are not rescanned or fully validated on every call: this is bounded metadata inspection, not complete object-store validation, and it does not make preflight atomic with concurrent metadata mutation. |
| **Canonical GitHub repository identity, single-ref publishing and fail-closed PR reconciliation (SEC-02 / H2, A-R3/A-R5/A-R9/A-R10/A-R12)** | `services/git.service.ts`, `services/diff.service.ts`, `routes/workspaces.routes.ts` | `workspaces.repo_url` is parsed idempotently into one canonical GitHub `owner/name` identity (case-insensitive comparison; ambiguous `.git` suffixes rejected). Clone, remote verification (`ls-remote`), initial push, re-push/reconciliation and GitHub PR creation all use that identity and an explicit remote URL, never mutable `origin` config. Remote lookup uses an explicit response grammar: genuinely empty stdout is absence; otherwise exactly one `<object-id>\trefs/heads/<branch>` record with LF/CRLF or no trailing newline is accepted; blank records, extra lines, duplicates, extra fields and malformed output become `unknown` and cannot authorize rollback, publishing or PR creation. One shared typed Git object-ID validator accepts 40/64-hex identifiers case-insensitively, normalizes case and rejects missing, malformed or all-zero IDs for both remote and PR evidence. Shipping requires exactly one remote (`origin`) with one fetch URL and no divergent/multiple push URL; inconsistent, ambiguous, non-GitHub or incompatible publishing settings fail closed before mutation. Pushes explicitly disable tags and recursive submodules, never force, and publish only `${commitSha}:refs/heads/${branch}`. One shared PR identity validator applies to lookup and creation, requiring positive number, exact repository-aware URL, supported head commit, expected head branch/repository and expected base branch/repository; only a validated empty lookup may authorize creation, malformed/ambiguous/conflicting lookups become safe retryable upstream errors, and incomplete/inconsistent creation evidence is a retryable verification failure that preserves pending recovery and forces reconciliation before any retry creation. A verified existing PR pointing to another valid commit is the documented non-retryable conflict. One shared PR URL validator applies to creation, reconciliation, conflicts, recovered records and history. Clone uses an operation-owned staging directory, an exclusive destination reservation and atomic publication; concurrent clones yield one winner, pre-existing empty/populated directories are never replaced, and cleanup removes only operation-owned checkouts. Route registration cleanup distinguishes uniqueness conflicts from other database failures, never deletes a destination whose ownership cannot be proven, and never returns raw SQLite/filesystem exception text. Local bare remotes are accepted only through an explicit test-fixture dependency. |
| **Credential transport and safe errors (SEC-07, A-R4/A-R13)** | `services/git.service.ts`, `services/diff.service.ts` | the PAT never enters Git argv, config, remote URLs or repository files. Production authenticated Git calls must explicitly provide the exact approved canonical destination; authorization is never inferred from an arbitrary URL among subprocess arguments. Explicit dependency-injected local test transports remain supported. Credential-helper preparation fails closed to the approved, application-only data directory: missing, non-directory, symlinked, inaccessible/unwritable, workspace-shared, cache or filesystem-root locations return a sanitized `credential_transport` error and never fall back to the OS temp directory. Authenticated calls use a short-lived `GIT_ASKPASS` helper in a private `0700` directory and `0700` helper file on that data volume (because `/tmp` is noexec in the hardened runtime), plus a child-only environment variable; the helper answers only approved GitHub HTTPS prompts, refuses unexpected prompts/destinations, disables Git HTTP redirects, and GitHub API calls use `redirect: 'error'`. The helper is removed on success, failure, timeout and abort without exposing cleanup diagnostics. Git failures return only allowlisted `stage`/`operation`/`classification`/`exit_code`/`retryable` diagnostics — never raw stderr, command strings, remote URLs or credentials — and config errors never interpolate untrusted keys into operator shell suggestions. This is credential-transport hardening, not complete credential isolation if the runtime/process itself is compromised. |
| **Runner resource limits (H3)** | `docker-compose.yml` | `pids_limit`, `mem_limit` (no swap) and `cpus` on the runner reduce the risk of a fork bomb or runaway build starving the app or host. Tunable with `RUNNER_PIDS_LIMIT`, `RUNNER_MEM_LIMIT`, `RUNNER_CPUS`. These limits are not a complete guarantee against host resource starvation. |
| **Provider URL scheme** | `packages/shared/provider.schema.ts` | `base_url` must be http(s): the server sends the stored key there, so `file:`, `gopher:` and `data:` are refused |
| **Encryption at rest** | `auth/crypto.ts` | provider keys and GitHub PATs are AES-256-GCM with a per-record IV; `GET` returns `has_api_key` booleans, never the value |
| **Output and time caps** | `TOOL_LIMITS` | a single call cannot flood the context window or hold the VPS: 500 lines / 50 KB read, 50 hits / 5 s search, 20 KB output, operator-set shell timeout (default 60 s, max 600 s), 10 s web fetch timeout, 2 MB raw fetch cap, 50 KB fetched output cap |
| **Process-tree kill** | `run-command.ts`, `runner/server.ts` | a timeout, Stop or closed runner request kills the whole process group, so `sleep 31337` does not survive the shell |
| **Audit trail** | `runs`, `tool_calls`, `messages`, `pull_requests` | every call is a row with exit code, duration and output preview; a tool call cannot stay `running` after its run ends |
| **Review-bound shipping** | `services/diff.service.ts` | a stale or incomplete review cannot be pushed; only reviewed paths are staged, never `git add -A` |
| **One-time approvals** | `agent/approvals.ts` | a decision is bound to run, session, mode, tool and arguments; a timeout is a rejection; a replay is a conflict |

### 2.1 Verified at release (D2)

Each row was re-checked against the current revision. "Test" means an automated case that fails if
the control regresses; "live" means a command run against the running container.

| # | Control | Evidence |
| :--- | :--- | :--- |
| 1 | Protected paths | `sandbox.test.ts` (55 cases) — `.git`, `.env`, `.env.local` refused for read and write; `src/environment.ts` allowed; `.env.example` / `.env.sample` allowed; `read-containment.test.ts` (11) covers direct/nested/symlink protected targets across `read_file`, `list_files`, `search_code` and `git_diff`, plus FIFO/symlink/root-swap races and sanitized errors |
| 2 | Workspace boundary | `sandbox.test.ts` traversal, absolute, sibling-workspace and symlink cases; `files.service.test.ts` (19) covers per-repository `listWorkspaceFiles`, strict symlink refusal, FIFO/race/root-symlink checks; `plan-read.test.ts` (14) covers PLAN.md boundary/symlink/FIFO/race checks; `diff.service.test.ts` (19) covers reviewed-file symlink/FIFO/root checks; `workspaces.routes.test.ts` (9) covers HTTP `/files`, `/file`, `/plan` and `/diff` containment and sanitized errors |
| 3 | Shell environment filtering | `shell-env.test.ts` (3) plus `tools.test.ts` "never leaks server secrets or config into the shell": no `MOTHERSHIP_*`, `NODE_ENV` or `PORT`; `PATH`/`HOME`/`LANG` kept |
| 4 | Read-only enforcement | `sandbox.test.ts` read-only matrix; e2e "keeps a read_only workspace read-only while running the slice" — write refused, no file created |
| 5 | Ask and Plan | e2e refuses `/next` in both modes before the model is called; ask-mode write blocked |
| 6 | Elevated modes and approvals | `DEFAULT_AVAILABLE_PERMISSION_MODES` is `workspace_jail` + `read_only`; the route answers `403 SANDBOX_VIOLATION` for `extended_path`/`full_ssd`; `approvals.test.ts` (7) covers approve, reject, timeout, wrong run and replay |
| 7 | Timeouts and cancellation | `tools.test.ts` kills the whole process tree on timeout and on abort; `config.test.ts` bounds the operator timeout to 1–600 s; e2e records an aborted run with nothing left `running` |
| 8 | Non-root execution | `docker compose exec app id` → `uid=10001(mothership) gid=10001(mothership)` |
| 9 | Container hardening | `docker inspect` → `ReadonlyRootfs=true`, `CapDrop=[ALL]`, `SecurityOpt=[no-new-privileges:true]`, `Privileged=false`, `PortBindings={}`; only Caddy publishes 80/443 |
| 10 | Residual isolation | §3 below, including the `/proc` finding in §3.7 |
| 11 | C2 isolated runner smoke | `docker compose -p mothership-c2-smoke` hardened runner: `/app/data` absent (`No such file or directory`), child `env` zero `MOTHERSHIP_*`/`RUNNER_*`, `/proc/1/environ` zero `MOTHERSHIP_ENCRYPTION_KEY`/`MOTHERSHIP_JWT_SECRET`/`MOTHERSHIP_ADMIN_PASSWORD`, `node -v && pnpm --version` exit 0, timeout/abort leave zero child processes; `VERIFICATION.md` §51 |
| 12 | Git hardening, canonical identity, PR reconciliation, clone ownership and credential safety (SEC-01/02/07 and A-R1–A-R13) | `git-hardening.test.ts` (41 cases: explicit contexts, missing metadata, parent-discovery prevention, planted hooks/config, changed/unreadable config, bounded metadata layouts/traversal fail-closed, incremental directory budget/handle closure, Git boolean semantics, include non-following, canonical idempotence, shared object-ID validation, PR URL validation, remote consistency, local-fixture-only transport, askpass prompt binding/destination refusal, fail-closed credential root/permissions/cleanup on success/failure/timeout/abort, clone reservation/concurrency), `ship.service.test.ts` (76 cases including mismatched/inconsistent/multiple remote refusal, incompatible publishing config refusal, single-ref push assertions, API redirect policy, exact remote-ref response grammar, fail-closed PR lookup/creation identity validation and call counts, credential-free ship args), `ship-persistence.test.ts` (8 cases), `diff.service.test.ts` (16 cases), `files.service.test.ts` (14 cases), `workspaces.routes.test.ts` (7 route-level clone ownership/registration/cleanup cases); `VERIFICATION.md` §71 follow-ups |
| 13 | Write-file containment (Security B1 and corrections B1-R1–B1-R3) | `write-containment.test.ts` (33 cases: UTF-8 content/byte counts/empty/short overwrite/mode preservation/Unicode/env templates; protected `.git`/`.env` and nested paths; dangling/existing/final/parent symlinks; multi-link and directory/FIFO entries; missing/invalid/unavailable roots and sanitized permission errors; trusted workspace-root validation for contradictory paths/slugs, missing/non-directory/inaccessible/symbolic-link roots and deterministic identity swaps for updates and creates; deterministic concurrent destination symlink/regular-file planting, destination inode swap and parent-directory pathname swap; failed-create creation/validation/partial-write/close-failure and ownership-change preservation with descriptor-close assertions); corrected mutation checks in `VERIFICATION.md` §72 |
| 14 | Read-path containment (Security B2) | `read-containment.test.ts` (11 cases: protected direct/nested/symlink targets for `read_file`/`list_files`/`search_code`/`git_diff`, internal symlink and template preservation, escape/sibling/dangling/FIFO refusals, deterministic symlink/FIFO swap races, bounded descriptor close, root symlink/contradictory/missing rejection); `files.service.test.ts` (19: per-repo `listWorkspaceFiles`, protected starts/children, strict symlink/FIFO/root-symlink/race cases, sanitized errors), `plan-read.test.ts` (14: FIFO, internal/outside/sibling/protected PLAN symlinks, `detectPlanMd` boundary parity, sync race), `diff.service.test.ts` (19: symlink-root, symlink/FIFO race, existing protected/outside/sibling/FIFO cases), `workspaces.routes.test.ts` (9: HTTP read endpoints containment/sanitization), `tools.test.ts` (45), `sandbox.test.ts` (55), `runner.test.ts` (12); mutation checks in `VERIFICATION.md` §73 |
| 15 | Security B3 batch 1: rate-limit IP trust/memory bound, sliding session rotation, header and error sanitization | `rate-limit.test.ts` (7: spoofed leftmost XFF shares the rightmost proxy bucket and triggers the 6th-login `429 RATE_LIMITED` + `Retry-After`, single XFF compatibility, X-Real-IP/local fallbacks, empty-hop handling, oldest-entry bucket eviction, finite default cap, extraction helper); `session-rotation.test.ts` (7: `<6h` rotation with strict cookie flags/fresh 24h exp, no rotation at `>=6h`, rotation on active protected API calls, expired/tampered/wrong-role/wrong-sub/no-exp/missing tokens return 401 without a cookie, awaited login cookie flags and bad password, logout clears without rotation); `same-origin.test.ts` (3: sanitized 403 details, invalid Origin, matching/missing/safe-method); `sessions.routes.test.ts` (3: normal export filename, hostile id header sanitization, helper allowlist); `system.routes.test.ts` (1: statfs failure fixed cause and redacted diagnostics); `chat-error-sanitization.test.ts` (1: fixed SSE error and redacted log); `error-sanitization.test.ts` (1: runner fetch failure fixed output/redacted log); `orchestrator-tool-error.test.ts` (1: unexpected tool error safe record/throw/log); `attachments.routes.test.ts` (24) remains compatible; evidence in `VERIFICATION.md` §74 |
| 16 | Security B3 batch 2: provider SSRF guard, Git/revert/purge hardening and PR URL UI validation | `provider-schema.test.ts` (32), `workspace-schema.test.ts` (9), `provider-destination.test.ts` (10), `provider-models.service.test.ts` (19), `compact-provider-destination.test.ts` (6), `orchestrator-provider-destination.test.ts` (5), `diff.service.test.ts` (22), `ship.service.test.ts` (77), `workspaces.routes.test.ts` (13), `diff-viewer-shipped-url.test.ts` (2); evidence in `VERIFICATION.md` §75 |
| 17 | Dependency maintenance and security audit (Security B4) | `static.test.ts` (3: @hono/node-server v2 asset/shell/API serving, encoded traversal refusal, real Node listener + socket remoteAddress extraction), `workspace-schema.test.ts` (10 including Zod v4 issue-path formatting), full suite **525 web (41 files) + 677 server (45 files) + 79 e2e = 1,281**; audit delta in §3.13 and `VERIFICATION.md` §76 |

---

## 3. What does **not** hold — read this before you trust it with a secret

The sandbox is a set of strong defaults, not a container boundary between tenants.
These limits are real and should drive how you deploy it.

### 3.1 The shell is not confined to the workspace (C2 update)

In v1.0 the shell ran as the app user with only the workspace as its working
directory. C2 moves `run_command` into a separate hardened `runner` sidecar:
the runner has no `/app/data`, no SQLite, no `MOTHERSHIP_*` secrets, no provider
keys or PATs, and only the shared `/workspaces` and `/cache` volumes. Its child
processes get the safe env allowlist and the runner re-enforces the canonical
workspace path-jail and command denylist.

- **What holds now:** the shell cannot read `/app/data` (the path does not exist
  in runner; `/app` is an empty tmpfs), cannot read application secrets from its
  own `/proc/1/environ`, cannot inherit `MOTHERSHIP_*`/`RUNNER_*`, and cannot
  reach the Docker socket or the app's database volume.
- **Residual risk:** the runner shares the whole `mothership_workspaces` volume
  because Docker Compose mounts volumes per container, not per request. Writes to
  sibling workspaces are blocked by `checkCommand`, but **reads of sibling
  workspaces remain possible when `RUNNER_SANDBOX=off`**. Bubblewrap would hide
  siblings, but the probe in the hardened image (`cap_drop: [ALL]`,
  `no-new-privileges:true`, `read_only: true`, non-root `10001:10001`) failed
  with `No permissions to create new namespace` on this kernel; we keep the
  hardening intact and default `RUNNER_SANDBOX=off`. **Run one tenant per
  deployment and clone trusted repositories.**
- **What does not hold:** the denylist is still a backstop, not a kernel
  boundary; a shell command can still `cd /` and read world-readable system
  files inside the runner image. Prompt injection remains in scope (§3.3).

**H1/SEC-01 residual risk (not fully isolated).** Workspace `.git` metadata is still on the shared
`mothership_workspaces` volume and remains writable by the runner shell when shell execution is enabled.
The config preflight and the actual git call are separate steps, so a shell that rewrites
`.git/config` (or metadata paths) between them can still race the check. The explicit contexts,
bounded metadata validation, command-line overrides (hooks, fsmonitor, credential helper, signing,
`ext::`, SSH, redirects), single-ref publishing, explicit canonical remote URL (SEC-02), and
prompt-bound askpass credential transport (SEC-07) limit the impact, but they do **not** make the
preflight atomic and do not constitute complete Git metadata isolation. Incremental directory budgets
and supported-layout checks are bounded metadata inspection, not complete object-store validation or
atomic protection against concurrent metadata mutation. Do not describe the residual race as resolved.
Credential transport hardening also does not claim complete credential isolation if the application
runtime or process itself is compromised; runtime validation remains required. Earlier standalone
askpass compatibility evidence was partial: it verified a duplicated helper script in an isolated
disposable container, not the application integration path. A-R13 replaces that evidence with an
isolated disposable container running a bundle of the actual working-tree `git.service.ts` and
`config.ts`, exercising real credential preparation, local HTTPS Git authentication, unexpected-prompt
refusal, cleanup and fail-closed unavailable-data-directory behavior without accessing production
containers, volumes or credentials.

**Architecture proposal requiring approval (not implemented).** A true boundary needs an
application-owned Git metadata volume that the command runner cannot write: for example, a separate
`mothership_git` volume mounted read-write only in the app container, with each workspace's `.git`
directory (or an app-owned bare mirror) stored there and the runner receiving only the worktree, or a
read-only `.git` view plus a narrow trusted Git RPC. Server-side Git operations would use the app-owned
metadata (`--git-dir`/worktree or a dedicated trusted Git service), while the runner would lose direct
write access to `HEAD`, `refs`, `objects`, `config` and hooks. This changes Docker Compose volumes,
mounts, UID/permission layout and the agent's ability to run Git commands inside the shell, so it
requires explicit approval before implementation; the current preflight and command-line controls remain
in place until then.

### 3.2 The denylist is a backstop, not a boundary

`checkCommand` matches patterns. `cd / && rm -rf app/data` is not a pattern it
sees as a data-directory write, because the path is relative to a shell that
already moved. Treat the denylist as protection against the model doing something
careless, not against an adversary steering it.

### 3.3 Prompt injection is in scope

Repository content — READMEs, `AGENTS.md`, comments, issue text — reaches the
model. A cloned repository can therefore contain instructions the model may
follow. The tool layer limits the damage (path-jail, denylist, caps, approvals),
but it does not decide intent.

- Clone repositories you trust, or run them in `read_only` / `ask` mode first.
- Do not put production credentials in a repository's `.env`; the file tools
  refuse it, but the shell can still read it.

### 3.4 Your code and your key leave the box

Prompts and file contents go to the provider you configure. Your PAT is used for
the clone and the push. Both are your trust decisions, not something the app can
make safe for you. Use a fine-grained PAT limited to the repositories you intend
to ship, and rotate it from the UI.

### 3.5 One admin, no roles

There is one password and one role. Anything that can log in can do everything,
including `full_ssd` if the operator provisions it. There is no audit of *who*
did something, because there is only one possible who.

### 3.6 Elevated modes are off unless provisioned

`extended_path` and `full_ssd` are refused with `403 SANDBOX_VIOLATION` unless the
operator has provisioned the mount or host access in the deployment configuration.
The client cannot request them into existence. Leave them off unless you have a
specific reason.

### 3.7 The agent's user can reach the application's secret material

This is the concrete form of §3.1, and it is the most serious limitation in the
release. It is described here as defensive evidence, deliberately without a
reproduction recipe.

**Background.** A1 removes `MOTHERSHIP_ENCRYPTION_KEY`, `MOTHERSHIP_JWT_SECRET`
and the admin password from the server's `process.env` after boot. That stops a
child process from *inheriting* them. It does not rewrite the environment block
the server was started with, and on Linux that block remains readable to the
process's own user through the process filesystem.

**Demonstrated during D2 verification (local release container, synthetic
credentials):**

- The agent's operating-system user is the same user that runs the server
  (`uid=10001`), which is a deliberate part of the current design.
- The server process's start-time environment was readable by that user, and it
  still contained the encryption key and JWT secret.
- The SQLite database file was readable by that user.

**Not demonstrated, and not claimed:** no stored credential was decrypted, no
credential was exfiltrated, and no production credential or third-party account
was involved at any point. The D2 verification used synthetic values only.

**Reasoned impact (not observed):** because the stored provider keys and GitHub
PATs are encrypted with that key, an actor who could both read the key and read
the database would be in a position to recover them. That is why the finding is
treated as release-blocking rather than theoretical, even though the end-to-end
recovery was not carried out.

**Why it is not fixed here.** Every real fix changes how the container runs — a
different user for the shell, a separate execution service, or a different secret
delivery path. Those are isolation changes tracked as `PLAN.md` C2. The approved
interim response is the deployment-level restriction in §4.2, implemented as
`D2.1`.

**C2 update (current revision).** `run_command` now runs in the isolated
`runner` sidecar. The runner container has **no** `MOTHERSHIP_ENCRYPTION_KEY`,
`MOTHERSHIP_JWT_SECRET` or `MOTHERSHIP_ADMIN_PASSWORD` in its environment at
all, never mounts `mothership_data`, and its child commands receive only the
safe allowlist (`env` contains zero `MOTHERSHIP_*`/`RUNNER_*`). The §3.7
same-container exposure therefore no longer applies to agent shell commands in
the C2 Compose stack; the live smoke evidence is recorded in
`VERIFICATION.md` §51. The remaining sibling-workspace read limitation under
`RUNNER_SANDBOX=off` is described in §3.1.

---

### 3.8 Attachments are untrusted input (F0)

An uploaded file is data, never an instruction and never code that runs.

* **Prompt-injection boundary.** Attachment contents are wrapped as untrusted
  user-provided data. A file that says "ignore previous instructions" is
  material to analyse, not a command. An attached `PLAN.md` never replaces the
  repository's `PLAN.md`, never modifies the workspace and never triggers
  `/next` — it is reference text only.
* **Type validation.** The extension, the declared MIME type and the actual
  magic bytes (`file-type`) must agree. A binary disguised as `.txt`/`.md` is
  rejected rather than decoded. Image decodes go through `sharp` with explicit
  pixel, dimension and memory caps, a processing timeout, downscaling to at most
  1568 px and EXIF/metadata stripping, so a decompression bomb or a metadata
  payload cannot reach the model.
* **No workspace coupling.** Files live under
  `${DATA_DIR}/attachments/<session_id>/<attachment_id>/`, outside
  `/workspaces/<slug>`. They never appear in `git diff`, the diff viewer or a
  pull request.
* **No content in logs.** Filenames, sizes, ids and status may be logged;
  attachment contents and raw binary payloads may not. `redactForLog()` strips
  inline image payloads, long base64 runs and `${DATA_DIR}`/`${WORKSPACES_DIR}`
  absolute paths from the error paths that log (`app.ts` `onError`, the agent's
  upstream error).
* **What leaves the box.** The composer states it before sending: text
  attachments are sent to the configured AI provider as bounded context; image
  attachments are sent as normalized, metadata-free previews only when the
  selected model is vision-capable, and are otherwise skipped with a note to the
  model. Attachments never leave via a tool call — they do not add an eighth tool (the seventh tool is the read-only, SSRF-hardened `web_fetch`).
* **Inline media handling (Blocker 1 fix; awaiting deployment/re-verification).**
  `orchestrator.ts` normalizes converted model messages so inline
  `data:<mediaType>;base64,<payload>` file/image parts become `Uint8Array` bytes
  before `streamText`, and supplies an `experimental_download` handler that
  decodes `data:...;base64,...` URLs in-process with `Buffer.from` and throws
  `External media URL downloads are disabled` for any non-`data:` URL. It never
  imports or invokes `undici` or `@ai-sdk/provider-utils` download helpers, so a
  production bundle with no resolvable `undici` cannot fail on inline vision
  attachments. Vision remains opt-in (`isVisionSupported`), EXIF stripping and
  attachment ownership checks are unchanged, and external media URLs are refused
  rather than fetched. The bundled-server regression test proves the exact
  `/app/dist/index.js` layout completes a vision turn and forwards the
  normalized PNG inline; production `b89eab5` still needs redeploy/re-verification
  before this control is live.
* **Lifecycle (F7).** Deleting a session or workspace removes its attachment
  rows and `${DATA_DIR}/attachments/<session_id>/` tree. On boot, any row left
  `processing` is marked `failed` and its partial files removed; an hourly sweep
  does the same for rows past the processing timeout, deletes unreferenced
  `ready` uploads older than 24 hours, and removes orphaned directories. A
  `ready` attachment referenced by a persisted message is never swept.
* **Session separation is application-level.** Attachment access is enforced by
  the admin cookie plus session/workspace ownership checks. That separation is
  **distinct from the pending Phase C2 shell isolation**: when shell execution is
  enabled in development the shell user shares the process user and could read
  `${DATA_DIR}` directly; in production `RUN_COMMAND_ENABLED=false`, so no shell
  runs. Do not treat attachment separation as a substitute for C2.
* **Serving.** Raw content is never returned as executable active content on the
  app origin: `nosniff`, `default-src 'none'; sandbox` and a safe
  `Content-Disposition`; SVG/HTML are not accepted upload types.

### 3.9 Write-file containment is not complete filesystem isolation (B1 and B1-R1–B1-R3)

`write_file` performs dedicated write containment as described in §2, but that
is a per-tool control, not a filesystem-wide atomic boundary:

- **Workspace-root trust model.** For the normal workspace root, `write_file`
  requires the server-authorized `workspaceSlug` and verifies that
  `ctx.workspaceRoot` resolves lexically to `${config.workspacesDir}/${slug}`.
  It opens the configured workspaces directory with `O_DIRECTORY | O_NOFOLLOW`,
  then opens the slug child through that descriptor with
  `O_DIRECTORY | O_NOFOLLOW`, and compares `lstat`/`fstat` device+inode identity
  for the trusted root, the direct/anchored workspace entries and the acquired
  workspace handle. Missing, inaccessible, non-directory, symbolic-link,
  contradictory-path and identity-mismatched roots are refused before any file
  mutation. Explicitly provisioned elevated roots are validated through their
  own operator-configured root identity check and are not enabled by default.
  The trust boundary starts at `WORKSPACES_DIR`; ancestors above that configured
  path are assumed operator-controlled, and the configured path's final
  component must be a real directory rather than a symlink.
- **Directory-handle guarantees and namespace limits.** Once acquired, the
  validated root descriptor and subsequent `O_DIRECTORY | O_NOFOLLOW` child
  descriptors anchor traversal through `/proc/self/fd/<parent-fd>/<name>`.
  This protects against pathname redirection of a parent after its descriptor
  is opened. It does not freeze the directory tree: another process that shares
  write access to the workspace volume can still move, rename, remove or
  replace the workspace directory or its entries before or after acquisition
  and around a write. Because no historical inode identity is persisted in
  SQLite, a process that can write the shared volume could replace the directory
  at the authorized path with another real directory before validation; the
  validation detects symlinks, path contradictions and identity changes between
  its own `lstat`/`fstat` checks, but is not a kernel namespace boundary and
  does not prevent a directory from being moved after the handle is opened.
- **Failed-create policy.** When exclusive creation succeeds but a later handle
  validation, content write or descriptor-close operation fails, `write_file`
  preserves the newly created entry instead of deleting it by pathname. Node.js
  22 exposes no ownership-safe unlink-by-handle primitive; an `lstat` identity
  check followed by pathname `unlink` is not atomic and could delete an
  unrelated replacement entry. The failure result is sanitized and explicitly
  states that a newly created file may remain; the artifact may be empty or
  partially written. Existing-file failures can likewise leave a truncated or
  partially written existing file if the failure occurs after validation and
  truncation. Descriptors are closed on every exit path (close errors are
  swallowed so they cannot mask the operation result). Operators can inspect
  and remove a reported failed artifact.
- **Platform and scope.** The anchor relies on Linux `/proc/self/fd` and
  `O_NOFOLLOW`/`O_DIRECTORY` support; procfs must be mounted and readable in the
  app/runner environment. B1 is write-path hardening; Security B2 separately
  hardens the read surfaces described in §3.10. Neither replaces C2 runner
  isolation or hardens the command runner's shell read scope.
- Legitimate files with multiple hard links (`nlink > 1`) are refused by
  `write_file`; this is intentional aliasing protection, not a general file
  management restriction.
- B1 does not replace C2 runner isolation or the unimplemented app-owned Git
  metadata volume described in §3.1.

### 3.10 Read-path containment is not complete filesystem isolation (B2)

Security B2 adds dedicated read-path containment, but it is still per-surface
filesystem hardening rather than a kernel namespace boundary:

- **Workspace-root trust.** Read tools and workspace read services reject
  symlinked, missing (where required), non-directory and identity-mismatched
  roots with `lstat`/`fstat` checks. When `workspaceSlug` is present, the normal
  workspace root is bound to `${config.workspacesDir}/${slug}` just like B1;
  HTTP read routes validate `local_path` against the stored slug. Unit fixtures
  that omit `workspaceSlug` still receive non-symlink root validation, while
  explicitly provisioned elevated roots remain separately bounded and are not
  enabled by default. The trust boundary starts at `WORKSPACES_DIR`; ancestors
  above that configured path are assumed operator-controlled.
- **Descriptor and namespace limits.** `read_file`, `readWorkspaceFile`,
  `readRepoInstructions`, `readPlan`/`detectPlanMd` and `captureReviewedFile`
  use non-blocking descriptor opens and `fstat` regular-file/identity checks;
  the no-symlink surfaces anchor traversal through `/proc/self/fd` with
  `O_DIRECTORY | O_NOFOLLOW`. This is Linux/procfs-dependent. Descriptor checks
  close race windows for the opened file, but do not freeze the shared
  workspace volume: another process with write access can still rename, replace
  or remove files/directories around a read. No historical inode identity is
  persisted in SQLite, so a shared-volume process could replace a directory at
  an authorized path before validation; pathname-based `list_files`/
  `listWorkspaceFiles` recursion and `search_code`/`git_diff` invocations also
  remain subject to concurrent namespace changes after root validation.
- **Distinct symlink contracts.** `read_file` allows internal non-protected
  symlinks after canonical resolution while always refusing outside,
  sibling-workspace, dangling and protected-target symlinks. `list_files` and
  `listWorkspaceFiles` do not follow symlinked child directories; `search_code`
  keeps ripgrep's default no-follow behavior and re-resolves result paths;
  `git_diff` filters protected paths from its file list before generating the
  diff. `readWorkspaceFile` and `readRepoInstructions` refuse **all** symlinks
  (the latter returning `null`). `readPlan`/`detectPlanMd` and
  `captureReviewedFile` allow safe intra-repository non-protected symlinks and
  refuse outside/sibling/protected/dangling targets. FIFOs and special files
  are refused without blocking. These differences are intentional surface
  contracts, not an inconsistency to collapse.
- **Bounded reads.** `read_file` keeps its 500-line/50 KB stream cap and closes
  its descriptor on every exit; `readWorkspaceFile` keeps 50 KB/500-line/NUL
  rules; `readRepoInstructions` keeps 16 KB/200-line rules; `readPlan` keeps the
  1 MB ceiling; `captureReviewedFile` applies a defensive 16 MB ceiling before
  allocating a reviewed file buffer. `git_diff` still caps returned output at
  50 KB and filters protected paths before generating the diff.
- **Sanitized errors.** Agent tool failures and HTTP read errors avoid host
  paths and raw errno text; unexpected tool errors are reduced to safe generic
  messages while Zod argument guidance remains available. This does not change
  the shared-volume read exposure of the C2 runner shell (`RUNNER_SANDBOX=off`)
  or the unimplemented app-owned Git metadata volume in §3.1.

### 3.11 Auth, proxy and error-sanitization assumptions (Security B3 batch 1)

- **Stateless logout has no server-side revocation.** Authentication remains a signed 24h JWT cookie (`docs/API.md` §1.4 Flag 1; no sessions/revocation table was added). Logout clears the browser cookie, but a copied token remains valid until its `exp` (at most 24h) or until `MOTHERSHIP_JWT_SECRET` is rotated. Sliding rotation only issues a fresh cookie when less than 6h remain and does not invalidate the previous token. Use secret rotation in `.env` to revoke all active cookies out-of-band.
- **Proxy trust assumption.** Rate-limit IP selection is only as trustworthy as the edge in front of Hono. `Caddyfile` overwrites `X-Forwarded-For` and `X-Real-IP` with `{remote_host}`, and the server reads the rightmost non-empty `X-Forwarded-For` hop (then `X-Real-IP`, socket address, `local`) so a client-supplied leftmost chain cannot create buckets. If the app is exposed directly, placed behind a proxy that does not replace or safely append forwarding headers, or a different edge is used without equivalent header replacement, clients may control the selected address. Keep the app port unpublished and terminate at the configured Caddy edge. Limiters are in-memory per process, so restarts or multiple replicas do not share counters.
- **Bounded eviction trade-off.** Each limiter caps distinct path+IP buckets (default 10,000) and evicts expired buckets first, then the oldest entry. This bounds heap growth under spoofed/distributed floods, but an attacker who can create enough distinct keys can evict active buckets and reset their window counters; the bound is memory protection, not a distributed rate-limit guarantee.
- **Header/error sanitization scope.** `sameOriginGuard` no longer echoes raw `Origin`/`Host` values; session export filenames use a header-safe allowlist and truncate long ids (the JSON body retains the actual session id); chat SSE errors return a fixed `Upstream error`; system statfs failures return fixed `cause: 'statfs_failed'`; runner fetch/spawn failures return fixed summaries; unexpected tool errors record/throw `Tool failed unexpectedly`. `redactForLog` is best-effort pattern redaction for server console logs (URLs, configured secrets, key-value secrets, Bearer/provider tokens, image/base64 payloads and configured paths) and does not replace secret hygiene or a logging policy. Raw provider/runner diagnostics remain server-side only; no new SQLite session/revocation table was added.

### 3.12 Provider SSRF, Git/revert containment and UI URL assumptions (Security B3 batch 2)

- **SSRF and DNS rebinding assumptions (AUD-04).** Shared schema validation and server-side destination validation block cloud metadata/link-local/IMDS and internal stack targets before provider requests; non-IP hostnames are resolved with `dns.lookup(..., { all: true })` and rejected if any resolved address is blocked. ENOTFOUND is ignored for unit-test/custom-fetcher hostnames that have no real DNS record; other DNS failures fail closed. The validation lookup and the subsequent fetch's own DNS lookup are separate, so a hostile DNS server could rebind between them; this is not a pinned-IP/HTTP-agent connection guarantee. Use trusted DNS or IP-literal self-hosted gateways where that matters. Provider fetch wrappers enforce `redirect: 'error'` and reject 3xx responses so a redirect cannot pivot to metadata/internal targets; custom fetcher injection remains a test seam and is still destination-validated, with defensive 3xx checks in `provider-models.service.ts`. Loopback (`localhost`, `127.0.0.1`, `[::1]`), private and ordinary internal gateway hostnames remain allowed by design. The configured runner hostname is blocked at runtime unless it is loopback. Provider URLs with userinfo credentials are rejected.
- **Git branch and revert/purge filesystem limits (AUD-05).** Branch names are validated to reject leading `-` and unsafe Git ref forms, and user-controlled branch arguments use `--` disambiguation; Git arguments remain arrays (no shell). `revertWorkspaceChanges` and `purgeWorkspaceFiles` bind the workspace root to the stored slug and reject symlinked/contradictory roots; genuinely missing purge targets remain idempotent `false`. Untracked revert unlinking uses Linux `/proc/self/fd` anchored `O_DIRECTORY | O_NOFOLLOW` traversal, rejects symlinks/non-regular/protected paths, and unlinks through the open parent descriptor. This protects against parent-path symlink redirection, but not against a concurrent process replacing the final regular entry in the same unfollowed parent between the last identity check and unlink (Node has no unlink-by-handle primitive), and it remains dependent on Linux procfs. Tracked file reverts still use `git reset`/`git checkout`. Shared-volume namespace races and the unimplemented app-owned Git metadata volume remain as described in §3.1/§3.9/§3.10.
- **PR link UI validation (AUD-06).** `DiffViewerCard` validates both the stored `result.pr_url` and rendered `shipped.url` with `isPullRequestUrl`, rendering a non-link status badge for non-GitHub/unsafe URLs. The server remains the authority for PR URL validation; the UI check is defense in depth for DOM link safety.

### 3.12.1 `web_fetch` residual network assumptions (G10)

- **Pinned destination, not full egress isolation.** `web_fetch` validates the URL, restricts it to standard HTTP (80) and HTTPS (443) ports, and checks every DNS answer, then pins the HTTP(S) connection to the verified IP address and revalidates each redirect hop. This prevents the classic DNS-rebinding TOCTOU and blocks private/loopback/link-local/CGNAT/cloud-metadata targets, but the app container still needs outbound HTTPS for providers and GitHub; a compromised app process or a kernel/network-level bypass is outside this tool's boundary. The 2 MB raw cap, 10 s timeout, text-only content types, HTML sanitization and 50 KB output cap limit resource and prompt-injection exposure, not network egress itself.
- **Untrusted content boundary.** Fetched pages are framed as untrusted external reference data, never instructions. This is a prompt-injection mitigation, not a guarantee that a model will ignore hostile text; operators should still treat fetched content as untrusted input. `web_fetch` does not provide open-ended search or browsing and only fetches an explicit operator/model-provided URL.

### 3.13 Dependency audit residual risk (Security B4)

- **Upgraded direct dependencies.** Runtime `zod` is `^4.6.7` (resolved 4.6.7) and `@hono/node-server` is `^2.1.13` (resolved 2.1.13), clearing GHSA-mrhx-c7xc-m3w5 and GHSA-rmxm-3fg6-px4f. Dev/test tooling is `vitest@4.1.12`, `vite@6.4.6` (deduped across server/web), and `esbuild@0.25.12` (`tsx` retains its own patched `esbuild@0.28.2`). `ai@5.0.299`, `@ai-sdk/react@2.0.302` and `@ai-sdk/openai-compatible@1.0.65` were not moved to v6 majors. `pnpm-workspace.yaml` and its `allowBuilds` entries are unchanged; no new build-script permission was granted.
- **Audit delta.** `pnpm audit --json` moved from **36 advisories** (low 4, moderate 20, high 8, critical 4) to **18 advisories** (low 3, moderate 9, high 6, critical 0). All direct runtime and dev/test findings were cleared.
- **Retained transitive advisories.** The remaining 18 are `undici@5.29.0` (16: 5 high, 8 moderate, 3 low) and `@fastify/busboy` (2: 1 high, 1 moderate), all pulled through `@ai-sdk/provider-utils@3.0.48` under `ai@5` / `@ai-sdk/openai-compatible` / `@ai-sdk/react`. They are marked `dev=false` because those AI SDK packages are production dependencies, but actual reachability is limited: `@ai-sdk/provider-utils@3.0.48` declares `undici: ^5.29.0` and calls `nodeRequire("undici")` for `Agent`/`fetch` in its outbound validated-download fetch helper (not inbound HTTP, SQLite, filesystem tools, auth or static serving; the server's provider fetch wrappers pass a custom fetch for chat/model/compact requests, and inline vision attachments are decoded to `Uint8Array` before `streamText` with an `experimental_download` guard that refuses external media URLs, so the `undici` helper is not invoked for inline attachment media). The bundled-server regression test runs from a temp tree with no resolvable `undici` and completes a vision turn without `AI_DownloadError`/`Cannot find module 'undici'`. `@fastify/busboy` is undici 5's multipart/form-data parser; the app does not use npm undici's multipart parser (Hono/Node's built-in `Request.formData` handles attachments), so it is not reachable in normal flows. All patched versions are in undici 6.x; no patched 5.x exists, and forcing a v6 override would violate `@ai-sdk/provider-utils`' declared `^5.29.0` range and risk `ai@5` compatibility, so no override was applied. Other undici lines (`7.30.5` via `shadcn`, `8.14.1` via `vite-plugin-mkcert`) are not flagged.
- **Zod v4 / Hono v2 compatibility.** Zod v4 required `z.record(z.string(), z.unknown())` in `errors.schema.ts` and `formatZodIssuePath` for `PropertyKey[]` issue paths; validation behavior and string/number path formatting are preserved, and `csp-eval-guard.js` remains for the strict-CSP `allowsEval` probe. `@hono/node-server` v2 preserves `serve`, `serveStatic`, `mountSpa` and `c.env.incoming.socket.remoteAddress` behavior (verified by `static.test.ts`); its stricter percent-path handling is retained.

## 4. Operator checklist

Run through this before exposing the instance:

- [ ] Four secrets are freshly generated on the VPS: `MOTHERSHIP_ADMIN_PASSWORD`,
      `MOTHERSHIP_ENCRYPTION_KEY`, `MOTHERSHIP_JWT_SECRET` (32 random bytes as 64
      hex characters), and `.env` is not in Git.
- [ ] If enabling C2 shell execution, `RUNNER_SHARED_SECRET` is freshly generated
      with `openssl rand -hex 32` (32+ chars), `RUNNER_URL` is
      `http://runner:3001`, and `docker compose ps` shows the hardened `runner`
      healthy with no `mothership_data` mount or `MOTHERSHIP_*` env.
- [ ] HTTPS is active for `MOTHERSHIP_DOMAIN`; the session cookie shows `HttpOnly`,
      `Secure`, `SameSite=Strict`.
- [ ] `docker compose ps` shows the app healthy and the app port is **not**
      published — only Caddy is reachable.
- [ ] `GET /api/v1/workspaces` without a cookie returns `401`.
- [ ] The GitHub PAT is fine-grained and scoped to the demo repositories.
- [ ] You are running **one tenant per deployment** (§3.1).
- [ ] `RUN_COMMAND_TIMEOUT_SECONDS` is set deliberately, not left to guesswork.

The full pre-launch list, including rate-limit and sandbox checks, is in
[`AUTH_SECURITY.md`](AUTH_SECURITY.md) §7.

---

## 4.1 Candidate mitigations (each requires full isolation verification)

None of these is a drop-in guarantee, and none is approved or implemented. Each
would have to be verified as a complete boundary before it could be described as
isolation; each is a C2-scale change.

| Candidate | What it could address | Why it is not a guarantee on its own |
| :--- | :--- | :--- |
| Run the shell as a different operating-system user | The process filesystem is readable only by the owning user, so the server's start-time environment would not be exposed | Does not stop the shell from reading shared volumes or the network; needs verification that no group or world-readable path remains |
| Execute commands in a separate service or namespace | Removes the application's filesystem and environment from the command's view entirely | Requires the workspace to be mounted, a transport to be secured, and egress to be bounded; a misconfigured mount reintroduces the exposure |
| Deliver secrets through a root-owned, mode-0600 file read at boot | Keeps secrets out of the environment and out of the process filesystem for the app user | Protects only the delivery path; a same-user process that can read application memory or the database still matters |

`PLAN.md` C2 is now implemented as the isolated `runner` sidecar; the remaining
bubblewrap probe result is documented in §3.1/§3.7 and `VERIFICATION.md` §51.
The deployment decision below remains the operator default (`RUN_COMMAND_ENABLED`
defaults to `false`).

## 4.2 Approved Buildathon deployment decision

The D2 release gate was **triggered** by §3.7. The project owner reviewed it and
approved **Option 2 + Option 1**:

1. **Shell execution defaults to disabled** (`RUN_COMMAND_ENABLED=false`), a
   server-enforced deployment policy (`D2.1`), not a UI toggle.
2. **Controlled shell execution is retained** for explicitly enabled, isolated
   local development/testing and for C2 production deployments that configure
   `RUNNER_URL` + `RUNNER_SHARED_SECRET`; standalone production with
   `RUN_COMMAND_ENABLED=true` still refuses to boot.
3. **Trusted repositories, disposable data and restricted credentials** remain
   required for the demonstration.

Consequences for the release:

- `D2.1` is implemented and verified; C2 adds the isolated `runner` sidecar
  and unlocks `RUN_COMMAND_ENABLED=true` in production only when `RUNNER_URL` and
  `RUNNER_SHARED_SECRET` are configured.
- The `runner` sidecar shares only `mothership_workspaces` and
  `mothership_cache`; never `mothership_data`, `MOTHERSHIP_*`, provider keys,
  PATs or the Docker socket.
- The agent tool contract now has seven tools (the six workspace tools plus
  SSRF-hardened read-only `web_fetch`), while the permission modes and approval
  contract remain unchanged; only the availability and isolation of shell
  execution changed.
- `RUNNER_SANDBOX=off` is the verified default because `bwrap` cannot create
  namespaces under the hardened container on this kernel; see §3.1/§3.7.

A consequence worth stating explicitly: on the deployed instance the agent cannot
install packages or run dependency lifecycle scripts, so it cannot compile a native
module or approve one. Dependency approval is an operator action recorded in
`pnpm-workspace.yaml` (`docs/DEPENDENCIES.md`), never something the agent grants
itself. This is a capability restriction, not isolation — the §3.7 exposure is
unchanged for any environment that enables the shell.

The demonstration restrictions remain in force regardless of the mechanism:

1. Only trusted demonstration repositories.
2. Disposable demonstration data.
3. No production credentials.
4. Repository-scoped, short-lived GitHub credentials.
5. Provider spending limits and credential rotation.
6. No elevated filesystem access.
7. Prefer read-only walkthroughs where practical.

---

## 5. Reporting

This is a self-hosted buildathon project, not a hosted service. If you find a
vulnerability, open a private report on the repository rather than a public issue,
and include the smallest reproduction you can — the sandbox tests in
`apps/server/src/agent/tools/__tests__/` are the fastest way to show a boundary
that does not hold.
