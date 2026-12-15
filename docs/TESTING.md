# TESTING.md — Mothership Code

* **Product:** Mothership Code (`https://github.com/climin-ai/mother-ship-code`)
* **Runner:** Vitest 2 (`apps/server`), no browser environment required
* **Command:** `pnpm test` (runs `pnpm -r test`, which is `vitest run` per package)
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
apps/server/src/agent/tools/
├── sandbox.ts
├── list-files.ts
├── read-file.ts
├── write-file.ts
├── search-code.ts
├── run-command.ts
├── git-diff.ts
├── index.ts                      # runTool: gate, execute, convert failures
└── __tests__/
    ├── sandbox.test.ts           # 45 tests — path jail, denylist, permissions
    └── tools.test.ts             # 30 tests — caps, truncation, refusals
```

## 3. What is covered

### `sandbox.test.ts` (45 tests)

| Area | Cases |
| :--- | :--- |
| Path jail | relative path, workspace root, `../../etc/passwd`, sibling workspace, absolute outside path, symlink escape, null byte |
| Write resolution | missing parent rejected, new file in an existing directory allowed |
| Elevated modes | `extended_path` refused without a provisioned mount and allowed with one; `full_ssd` refused without host access and allowed with it |
| Protected paths | `.git`, `.env`, `.env.local` blocked; `src/environment.ts` allowed |
| Command denylist | 11 destructive patterns blocked; 6 benign commands allowed; shell writes to `.env` and `.git` blocked |
| Permission modes | `read_only` allows the four read tools and refuses `write_file`/`run_command` |
| Approvals | never in `workspace_jail`; writes and shell in `extended_path`; every call in `full_ssd` |

### `tools.test.ts` (30 tests)

| Tool | Cases |
| :--- | :--- |
| `list_files` | lists entries, ignores `.git`/`node_modules`, rejects unknown fields, rejects `maxDepth` over the cap |
| `read_file` | reads a file, stops at 500 lines with a truncation notice, honours a line range, rejects an inverted range, reports a missing file, refuses traversal |
| `write_file` | creates inside the jail, refuses `.env`, refuses `.git`, refuses outside the jail, refused in `read_only` |
| `search_code` | finds matches, caps at 50 with a truncation notice, reports no matches |
| `run_command` | returns output and exit code, reports non-zero exit, blocks `sudo rm -rf /`, blocks shell writes to `.env`, caps combined output at 20 KB, kills on timeout, refused in `read_only` |
| `git_diff` | clean tree, shows added/removed lines, rejects unknown fields |

## 4. Known gaps — stated, not hidden

| Gap | Why | Mitigation |
| :--- | :--- | :--- |
| **Non-root execution** is not asserted by a test | The suite runs as whatever user runs `pnpm test`; asserting `uid != 0` would fail on a root CI container and prove nothing about production | The Docker image runs as a non-root user (`PLAN.md` §5.1) and is verified there |
| **The 60-second production timeout** is not exercised at its real value | Waiting a minute per run makes the suite unusable | `executeRunCommand` takes a test-only `timeoutMs` seam; the kill path is covered at 150 ms and the constant is asserted to be 60 000 in `TOOL_LIMITS` |
| **The 5-second search timeout** is not exercised | Same reason, and ripgrep on a fixture finishes in milliseconds | The timeout is wired to `execFile({ timeout })`; the truncation notice covers the observable result |
| **Approval replay and staleness** | Belongs to the streaming run lifecycle in `PLAN.md` §2.3 | Added with the orchestrator |
| **The denylist is a backstop, not a boundary** | Any pattern list can be evaded by an adversarial model | The primary controls are the non-root user, the path-jail, the timeout and the output cap. This is documented in `sandbox.ts` rather than implied |

## 5. Adding a test

Every new tool or permission rule needs, at minimum:

1. One case that succeeds inside the boundary.
2. One case that is refused just outside it, asserting `blocked === 'sandbox_violation'`.
3. One case at the exact cap and one past it, asserting `truncated`.

A tool that returns a structured `ToolResult` on failure — rather than throwing —
is what keeps a blocked call from killing the HTTP stream, so tests assert on
`ok`, `blocked` and `truncated` rather than on exceptions.
