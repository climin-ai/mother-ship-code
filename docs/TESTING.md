# TESTING.md — Mothership Code

* **Product:** Mothership Code (`https://github.com/climin-ai/mother-ship-code`)
* **Runner:** Vitest 4 (`apps/server` and `apps/web`), no browser environment required
* **Command:** `pnpm test` (runs `pnpm -r test`, which is `vitest run` per package)
* **End-to-end command:** `pnpm --filter @mothership/server test:e2e` — offline, no provider key
* **Source of Truth:** `PLAN.md` §2.2, `docs/FEATURES.md` Feature 4, `docs/AUTH_SECURITY.md` §3

---

## 1. Why the tests look like this

The riskiest code in Mothership Code is not the UI — it is the sandbox. The agent
runs shell commands on a real VPS as a real user, so a path-jail bug is a
security incident, not a cosmetic defect. The suite therefore concentrates almost
entirely on the six tools and the permission matrix, and exercises **both sides
of every boundary**: a path one segment inside the jail passes, and the same path
one segment outside is refused.

Tests run against a temporary workspace created with `fs.mkdtemp` in the OS temp
directory, so they never touch a real checkout and are safe to run in parallel.

## 2. Layout

```text
apps/server/src/
├── agent/tools/
│   ├── sandbox.ts, list-files.ts, read-file.ts, write-file.ts,
│   ├── search-code.ts, run-command.ts, git-diff.ts, index.ts
│   └── __tests__/
│       ├── sandbox.test.ts       # 53 tests — path jail, denylist, permissions
│       └── tools.test.ts         # 37 tests — caps, truncation, refusals
├── agent/__tests__/
│   ├── approvals.test.ts         # 7 tests — the one-time decision matrix
│   └── orchestrator.test.ts      # 7 tests — tok/s and reasoning-effort mapping
├── __tests__/
│   ├── config.test.ts            # 5 tests — env validation and the timeout bound
│   ├── shell-env.test.ts         # 3 tests — what the shell inherits
│   └── e2e.agent.test.ts         # 5 tests — the whole turn, scripted model
└── services/__tests__/
    ├── plan.test.ts, git-raw.test.ts, diff.service.test.ts
```

## 3. What is covered

### `sandbox.test.ts` (53 tests)

| Area | Cases |
| :--- | :--- |
| Path jail | relative path, workspace root, `../../etc/passwd`, sibling workspace, absolute outside path, symlink escape, null byte |
| Write resolution | missing parent rejected, new file in an existing directory allowed |
| Elevated modes | `extended_path` refused without a provisioned mount and allowed with one; `full_ssd` refused without host access and allowed with it |
| Protected paths | `.git`, `.env`, `.env.local` blocked; `src/environment.ts` allowed |
| Command denylist | 11 destructive patterns blocked; 6 benign commands allowed; shell writes to `.env` and `.git` blocked |
| Permission modes | `read_only` allows the four read tools and refuses `write_file`/`run_command` |
| Approvals | never in `workspace_jail`; writes and shell in `extended_path`; every call in `full_ssd` |

### `tools.test.ts` (37 tests)

| Tool | Cases |
| :--- | :--- |
| `list_files` | lists entries, ignores `.git`/`node_modules`, rejects unknown fields, rejects `maxDepth` over the cap |
| `read_file` | reads a file, stops at 500 lines with a truncation notice, honours a line range, rejects an inverted range, reports a missing file, refuses traversal |
| `write_file` | creates inside the jail, refuses `.env`, refuses `.git`, refuses outside the jail, refused in `read_only` |
| `search_code` | finds matches, caps at 50 with a truncation notice, reports no matches |
| `run_command` | returns output and exit code, reports non-zero exit, blocks `sudo rm -rf /`, blocks shell writes to `.env`, caps combined output at 20 KB, kills on timeout, refused in `read_only` |
| `git_diff` | clean tree, shows added/removed lines, rejects unknown fields |

### `e2e.agent.test.ts` (5 tests) — the real turn, a scripted model

This is the suite every behavioural claim about the agent rests on. It boots the
real app, the real SQLite database, the real tools and the real streaming path.
Only the model is scripted: a local HTTP server speaks the OpenAI-compatible SSE
protocol, so the suite needs no provider key and no network.

| Case | What it proves |
| :--- | :--- |
| three-step run | totals are summed across steps (`450` in / `60` out), the context ring holds the last step (`230`), tok/s is non-zero, both tool calls are audited with their exit codes |
| reload | the assistant turn is stored with its `tool-*` parts, so a replayed thread keeps its cards |
| ask mode | a `write_file` call is blocked and no file appears on disk |
| abort | the run settles as `aborted` and no `tool_calls` row is left `running` |
| reasoning effort | the provider's request body carries `reasoning_effort: "low"`, and `default` sends no opinion at all |

The harness was mutation-checked, because a green suite that cannot go red is
decoration. Switching the totals back to `usage` makes the first case fail with
`expected 200 to be 450`; removing the ask-mode read-only fence makes the third
fail with `expected 'success' to be 'blocked'`; dropping `providerOptions` makes
the reasoning-effort case fail with `expected undefined to be 'low'`.

Fixture: a local bare git repository is cloned into a temporary `WORKSPACES_DIR`,
and the workspace row is inserted through `insertWorkspace` — no GitHub, no PAT.

### Shell-dependent tests opt in explicitly (D2.1)

`RUN_COMMAND_ENABLED` defaults to `false`, so the unit suite and the end-to-end suite set it to
`true` in their own environment (`vitest.config.ts` and the top of `e2e.agent.test.ts`). That is a
deliberate opt-in inside isolated fixtures, not a weakening of the default. Tests that assert the
disabled behaviour flip `config.runCommandEnabled` at runtime and restore it afterwards.

### Native dependency verification (D3)

A native build can only be verified where shell execution is enabled:

```bash
# controlled development or test host only — never the deployed instance
RUN_COMMAND_ENABLED=true pnpm dev
```

Then, inside a workspace, the agent inspects `packageManager`, the lockfile and
`pnpm-workspace.yaml`, names the blocked package, and asks the operator to approve
that one package. Approval is recorded in `allowBuilds` (`docs/DEPENDENCIES.md`);
the agent never runs `pnpm approve-builds` itself, because the runner has no
interactive stdin; the targeted form (`pnpm approve-builds <pkg>`) is
non-interactive and rebuilds the approved package immediately, but it is still an
operator decision. After an approval, re-run the install and confirm the native
module loads.

On the deployed instance (`RUN_COMMAND_ENABLED=false`) this path is unavailable by
design: the agent reports the operator action instead of attempting it.

## 4. Known gaps — stated, not hidden

| Gap | Why | Mitigation |
| :--- | :--- | :--- |
| **Non-root execution** is not asserted by a test | The suite runs as whatever user runs `pnpm test`; asserting `uid != 0` would fail on a root CI container and prove nothing about production | The Docker image runs as a non-root user (`PLAN.md` §5.1) and is verified there |
| **The production timeout** is not exercised at its real value | Waiting a minute per run makes the suite unusable | The default comes from `RUN_COMMAND_TIMEOUT_SECONDS`; `config.test.ts` pins the 60 s default and the 600 s ceiling, and `tools.test.ts` proves the tool reads it by lowering it to 300 ms |
| **The 5-second search timeout** is not exercised | Same reason, and ripgrep on a fixture finishes in milliseconds | The timeout is wired to `execFile({ timeout })`; the truncation notice covers the observable result |
| **The render path has no browser test** | A7's history restore was "verified" by an API assertion while the canvas stayed empty; the defect was in React, not the API | Found and fixed by driving the real app in a browser. Render failures are now contained by `ErrorBoundary` (app and canvas) so one bad component degrades one surface instead of blanking the app. A browser-level test is still missing; UI changes are checked by hand |
| **What a provider does with `reasoning_effort`** | The suite asserts the field arrives in the request body, not that Fireworks honours it | `e2e.agent.test.ts` asserts the wire; the provider's policy is theirs to define |
| **The denylist is a backstop, not a boundary** | Any pattern list can be evaded by an adversarial model | The primary controls are the non-root user, the path-jail, the timeout and the output cap. This is documented in `sandbox.ts` rather than implied |

## 5. Adding a test

Every new tool or permission rule needs, at minimum:

1. One case that succeeds inside the boundary.
2. One case that is refused just outside it, asserting `blocked === 'sandbox_violation'`.
3. One case at the exact cap and one past it, asserting `truncated`.

A tool that returns a structured `ToolResult` on failure — rather than throwing —
is what keeps a blocked call from killing the HTTP stream, so tests assert on
`ok`, `blocked` and `truncated` rather than on exceptions.
