# VERIFICATION.md — Phase A & Phase B, checked in a browser

* **Date:** 15 December 2026
* **Build:** `3acdab9` (plus the two fixes this exercise produced, listed in §5)
* **App under test:** local dev server, `https://localhost:5173` → API `http://127.0.0.1:3000`, workspace `Hello-World`
* **Browser:** the in-app Chromium (OpenCode desktop), driven through the accessibility tree
* **Method:** every claim was exercised through the UI or the app's own API from the page, then
  confirmed against SQLite and the provider's request log. Where a claim cannot be observed in a
  browser, that is stated in §6 rather than implied.

## 0. How the model was supplied

There is no provider key on this machine, so live runs used a **scripted local provider** — a
stand-in that speaks the OpenAI-compatible SSE protocol and replays fixed responses. It is **not a
model**: it cannot reason, and nothing below claims model quality. It exists so the agent's real
plumbing (tools, streaming, persistence, abort) can be driven from the UI.

| Script | Trigger | Emits |
| :--- | :--- | :--- |
| three-step | any prompt | `list_files` → `run_command echo hi` → text, with 100/10, 150/20, 200/30 usage |
| slow | prompt contains `SLOW` | a 40-chunk stream at 250 ms per chunk |
| write | `WRITE` | `write_file blocked-by-ask.txt` |
| read env | `READENV` / `READTEMPLATE` | `read_file .env` / `read_file .env.example` |
| env dump | `ENVDUMP` | `run_command env` |
| root delete | `NOROOT` | `run_command rm -rf --no-preserve-root /` |
| sibling delete | `SIBLING` | `run_command rm -rf "<sibling workspace>"` |

The provider row was added through `POST /api/v1/providers` from the page, because the UI has no
form for a custom base URL. Every request body it received was logged.

---

## 1. Phase A

| Task | Claim | How it was checked | Result |
| :--- | :--- | :--- | :--- |
| **A1** | Secrets never reach the agent's shell | Prompt `ENVDUMP` → `run_command env`; inspected the recorded output | **PASS** — no `MOTHERSHIP_*`, no `NODE_ENV`, no `PORT`; `PATH`, `HOME`, `LANG`, `TERM` present |
| **A2** | PRs target the default branch; a failed push rolls back | Not reachable from the UI without a GitHub PAT | **PASS (out of browser)** — see §6 |
| **A3** | Tokens summed across steps; tool time excluded from tok/s | Three-step run from the UI; read the `runs` row | **PASS** — `input 450`, `output 60`, `context 230`, `tok/s 800`; the last step alone was 200/30 |
| **A4** | Reasoning Effort reaches the provider | Selected **Low** in the provider modal, ran a turn, read the provider's request log | **PASS** — every request body carried `reasoning_effort: "low"` |
| **A5** | Stop really stops | Sent `SLOW`, clicked **Stop the run** mid-stream | **PASS** — run `aborted` / `ABORTED`; 0 `tool_calls` and 0 `runs` left `running` |
| **A6** | Modes enforced server-side | Switched the composer to **Ask**, prompted `WRITE` | **PASS** — `write_file` returned `blocked` ("not available in Read-Only SSD mode") and no file was created |
| **A7** | History survives reload | Reloaded the app on a session with a tool card | **PASS** — thread, `Edit File` card, `BLOCKED` status and text all restored. **This is where a real bug was found** (§5) |

### Evidence excerpts

```text
A3  run: { status: 'completed', input_tokens: 450, output_tokens: 60,
           context_tokens: 230, tps: 800 }
A4  provider log: { reasoning_effort: 'low', model: 'mock-model', stream: true }  ×3
A5  run: { status: 'aborted', error_code: 'ABORTED' }
    running tool_calls: 0    running runs: 0
A6  tool: { tool_name: 'write_file', status: 'blocked',
            out: 'write_file is not available in Read-Only SSD mode' }
    blocked-by-ask.txt exists: false
A7  after reload, main: "You / WRITE a file for me / Mothership / Edit File /
     blocked-by-ask.txt / BLOCKED / Handled."
```

---

## 2. Phase B

| Task | Claim | How it was checked | Result |
| :--- | :--- | :--- | :--- |
| **B1** | Runtime image has a real toolchain | `docker run` in the built image as uid 10001 | **PASS (out of browser)** — Python 3.11.2, Make 4.3, g++ 12.2.0, jq 1.6, pnpm 12.28.0; earlier: a pnpm repo cloned, installed and tested as uid 10001 |
| **B2** | Shell timeout is operator-configurable | Not a UI control; env is read at boot | **PASS (out of browser)** — see §6 |
| **B3** | Cheap shell and read escapes closed | Five prompts through the UI, plus the review panel | **PASS** — see below |
| **B4** | Approvals bound to the session; elevated modes refused | Opened the permission menu; posted `extended_path` directly | **PASS** — menu shows both elevated modes disabled as "Not provisioned"; the API answers `403 SANDBOX_VIOLATION` |
| **B5** | End-to-end harness | `pnpm --filter @mothership/server test:e2e` | **PASS** — 5 tests in ~0.5 s |

### B3 in detail

| Check | Observed |
| :--- | :--- |
| `read_file .env` | `error` — `Blocked read of protected path: .env` |
| `read_file .env.example` | `success` — content returned |
| `.env.example` in the review panel | listed as `A .env.example +1`; `.env` is **not** listed |
| `rm -rf --no-preserve-root /` | `blocked` — `Blocked destructive command: root filesystem delete` |
| `rm -rf "<sibling workspace>"` | `blocked` — `Blocked shell write to another workspace: …/workspaces/sibling-victim`; the canary file inside survived |

---

## 3. What the browser showed that the tests could not

- The three-step run renders as **two tool cards and an answer**, with the shell card showing
  `echo hi` and `EXIT 0` — the audit trail is legible, not just recorded.
- The review panel listed `.env.example` and omitted `.env`, which is B3's third sub-item working
  in the actual diff, not only in a helper.
- With no PAT configured, **Commit & Open PR is disabled** — the UI does not offer a push it
  cannot perform.

---

## 4. Console

Clean after the fixes: no errors or unhandled rejections on load, during streaming, on abort, on
reload, or when opening the provider and permission menus.

---

## 5. Defects found during this verification

Both were real, both were invisible to the test suite, and both are fixed and pushed.

### 5.1 A7 was not actually fixed (`4c3e96f`)

The canvas showed "No prompts yet" with the messages present in the API. `useChat`'s `setMessages`
assigns the store without notifying, and the component reads it through `useSyncExternalStore`, so
nothing re-rendered. History is now fetched before the canvas mounts and passed as initial
`messages`.

### 5.2 The permission menu blanked the app (`3acdab9`)

`<DropdownMenuLabel>` sat outside its `<DropdownMenuRadioGroup>`. The primitive throws, and with no
error boundary React unmounted the tree — clicking the control lost the whole session view. The
label moved inside the group.

### 5.3 A single render error blanked the app — now contained

The menu bug (§5.2) was one trigger; the reason it was catastrophic is that the
app had **no error boundary**. React unmounts the root when a render throws and
nothing catches it, so one bad component erased the whole interface with no
message and no way back except a reload.

Reproduced deliberately, after the label fix: the throw was re-introduced and the
control clicked. The page went to **4 nodes and an empty body** — the app was
gone, with only a console error.

Fixed with `apps/web/src/components/ErrorBoundary.tsx`, mounted twice: around the
whole app (last resort) and around the conversation canvas, keyed by session so
switching sessions clears a failed view. The fallback names the surface, shows the
error message, and offers **Try again** and **Reload**; the crash is logged as
`[ui] <scope> crashed` with the component stack.

Verified with the same deliberate throw still in place: the sidebar, session list
and workspace stayed usable, and the canvas showed
"This view could not be rendered — The conversation view hit an error…" plus the
real message. With the label fix restored, the menu opens with four options and
the console is clean.

### 5.4 Observation, not fixed

Switching the composer to **Ask** does not update `sessions.mode`; the mode travels with each chat
request, which is what the server enforces. The run was correctly read-only, but a reload returns
the composer to the stored default (`build`). Worth aligning if the mode is meant to be sticky.

---

## 6. Not verifiable in a browser — and what covers it

| Item | Why not | Coverage |
| :--- | :--- | :--- |
| **A2** PR base branch and push rollback | Needs a real GitHub PAT; the UI disables shipping without one | `diff.service.test.ts` (3 tests: stacked base, rollback, retry after restore) and the earlier live PR #1 against `zvirox/mother-ship-code` |
| **B1** container toolchain | The dev server is not the container; the Docker stack has no cloned workspace and cloning needs GitHub | `docker run` in the built image, plus a pnpm repo cloned/installed/tested as uid 10001 |
| **B2** timeout value | It is an operator env setting read at boot, not a UI control | `config.test.ts` (default 60 s, 120 accepted, 600 accepted, 601/0/"soon" refused); container refuses to boot at 601 and boots at 120; `tools.test.ts` proves the tool reads it |
| **B4** approval approve/reject/timeout/replay | Elevated modes are refused on this deployment, so the approval path is unreachable from the UI | `approvals.test.ts` (7 cases) |
| **A6** `/next` slice | The demo workspace has no `PLAN.md` | `chat.routes.ts` reads the slice server-side; covered by typecheck, not by a live run |

---

## 7. Final state

| Gate | Result |
| :--- | :--- |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm -r typecheck` | clean |
| `pnpm test` | 123 server + 5 web |
| `pnpm --filter @mothership/server test:e2e` | 5 passed |
| `pnpm build` | clean |
| Browser console | no errors |

Fixtures created for this run (a scripted provider row, a `.env` and `.env.example` in the demo
workspace, and a `sibling-victim` workspace) were removed afterwards; the two defects are the only
lasting changes.

---

## 8. D1 — `/next` execution (15 Dec 2026)

* **Task:** D1 — Fix next-slice execution from the composer and Files drawer.
* **Baseline:** `3fe078c` (release roadmap `docs/FIX_AND_FEATURES.md`, Option A).

### Root cause

`chat.routes.ts` injected a plan slice only when the **session mode** was `next`. The Files
drawer and the composer both send the text `/next`, but the composer defaults to Build, so a
Build-mode request reached the model as the literal string `/next` with no task attached. Nothing
resolved the command from the message itself, and nothing refused it in a read-only mode.

### Implemented fix

- `plan.service.ts` exports `isNextCommand(text)`: an anchored, exact `/next` match, so
  "please explain /next" stays a question.
- `chat.routes.ts` reads only the **latest user message**, so an earlier `/next` cannot re-trigger.
  In Build or Next mode it resolves the slice server-side from the workspace `PLAN.md` and injects
  it; the client cannot supply or override the task.
- Ask and Plan mode answer `409 CONFLICT` before the model is called, stating that a mode change is
  required. Missing `PLAN.md` and a fully completed plan also answer `409` with a clear message and
  start no run.
- The stored session mode and the effective workspace permission mode are untouched; `read_only`
  still refuses writes while the slice runs.
- `AgentWorkspace` now unwraps the API error envelope (`lib/run-error.ts`) so a refusal reads as a
  sentence in the toast instead of raw JSON.

### Files changed

`PLAN.md`, `VERIFICATION.md`, `docs/FIX_AND_FEATURES.md` (new, approved reference),
`apps/server/src/routes/chat.routes.ts`, `apps/server/src/services/plan.service.ts`,
`apps/server/src/__tests__/e2e.agent.test.ts`, `apps/web/src/components/canvas/AgentWorkspace.tsx`,
`apps/web/src/lib/run-error.ts` (new), `apps/web/src/lib/__tests__/run-error.test.ts` (new).

### Regression tests added

Twelve end-to-end cases in `e2e.agent.test.ts` (real route, real `UIMessage[]`, scripted provider;
each asserts the **outbound model request**, not a mocked return value):

| Case | Result |
| :--- | :--- |
| Build mode + exact `/next` | first task injected, second task absent |
| Next mode + ordinary text | existing Next behaviour preserved |
| Build mode + ordinary text | no injection |
| Build mode + "please explain /next" | no injection |
| Ask mode + `/next` | `409`, no model call |
| Plan mode + `/next` | `409`, no model call |
| `read_only` permission + `/next` | slice injected, `write_file` blocked, no file created |
| Missing `PLAN.md` | `409` naming PLAN.md, no model call |
| Completed `PLAN.md` | `409` "already complete", no model call |
| Multiple unchecked tasks | only the first is selected |
| Previous `/next` in history | no re-trigger |
| Session reload after `/next` | stored mode still `build` |
| Unprovisioned elevated mode | `403`, approvals not bypassed |

Five unit tests for `readableRunError` in `apps/web/src/lib/__tests__/run-error.test.ts`.

Both server guards were mutation-checked: forcing `wantsSlice = mode === 'next'` fails four cases,
and removing the Ask/Plan refusal fails three.

### Commands executed and results

| Command | Result |
| :--- | :--- |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm test` | 139 server + 10 web passed |
| `pnpm --filter @mothership/server test:e2e` | 17 passed |
| `pnpm -r build` | clean |
| Parser check (`parsePlan` on the integrated `PLAN.md`) | `next_slice` = D1 before completion, D2 after |
| `git diff --check` | clean |

### Remaining limitations

- The browser flow was not re-driven this round; the end-to-end suite exercises the real route and
  the real model request, which is where the defect lived.
- `/next` in Ask or Plan is refused with a `409` rather than an assistant message, so the refusal is
  a toast and not part of the stored thread.
- A `PLAN.md` with no parseable tasks is reported as "no runnable tasks", the same message as a
  missing file; `PlanSummary` cannot currently distinguish the two without a schema change.
- The audit tasks A1–B5 keep trailing annotations in their headings, so the parser never counted
  them (pre-existing; unchanged here). They remain completed and are not re-queued.

---

## 9. D1 review corrections (15 Dec 2026)

Independent review of D1 raised five corrections. All five are implemented; the guards were
mutation-checked so the tests are known to be load-bearing.

### D1-R1 — historical `/next` re-execution

`latestUserText()` scanned back to the most recent **user** message, so a payload ending with an
assistant message still found an older `/next` and would run a task on a turn the user never spoke
in. Replaced with `finalUserTurnText()`: the command belongs to the final message only, and only
when that message is the user's. Text parts are joined and trimmed; an empty, whitespace-only or
malformed turn is ordinary chat.

| New test | Result |
| :--- | :--- |
| payload ends with an assistant response after `/next` | no injection |
| `/next` split across parts, trailing whitespace only | injected |
| `/next` followed by more text in the same message | no injection |
| user turn with no parts / empty text / whitespace only | ordinary chat (3 cases) |

Mutation: restoring the scan-back-to-user behaviour fails the assistant-response case.

### D1-R2 — session permissions

The composer initialised `permissionMode` from the **workspace default**, ignoring the session's
stored value, so reopening a `read_only` session silently widened it to `workspace_jail`.
`lib/session-defaults.ts` now resolves session → workspace → `workspace_jail`, and an intentional
operator change is persisted with `PATCH /sessions/:id` so it survives reload and session switching.

- 4 unit tests for the precedence (`session-defaults.test.ts`).
- Browser: a session stored as `read_only` reopened showing **Read-Only SSD**, ran `/next`, and the
  shell call was **BLOCKED**; the composer still showed Read-Only SSD afterwards.
- Browser: switching that session to Workspace Jail survived a reload and was written to the
  database (`permission_mode = workspace_jail`).

### D1-R3 — PLAN.md filesystem access

`readPlan()` joined `PLAN.md` onto the validated workspace root but never validated the **file**, so
a symlink named `PLAN.md` could read anything, and a directory or FIFO would fail or block. The
resolved file is now checked against the workspace boundary, must be a regular file, is capped at
1 MB, and failures are structured `CONFLICT`/`SANDBOX_VIOLATION` errors instead of 500s.

| New test (`plan-read.test.ts`) | Result |
| :--- | :--- |
| valid plan | parsed |
| missing plan | `has_plan_md: false`, no throw |
| symlink pointing outside the workspace | `SANDBOX_VIOLATION` |
| symlink pointing inside the workspace | allowed |
| `PLAN.md` is a directory | `CONFLICT` "not a regular file" |
| plan larger than 1 MB | `CONFLICT` "larger than" |

Mutation: removing the file-level boundary check fails the escaping-symlink case.

### D1-R4 — browser verification

Driven in the in-app browser against the local dev server with a scripted provider (no production
credentials, no external model). Fixtures — a two-task `PLAN.md`, the provider row and the test
sessions — were removed afterwards.

| Check | Observed |
| :--- | :--- |
| Composer `/next` in Build mode | run completed with two tool cards; the model request carried `Task: T-ALPHA`, **not** `T-BETA`, plus "Implement only this slice" |
| Files drawer → Execute /next Slice | drawer showed "Phase 1: Browser check / T-ALPHA / 0/2 slices complete"; one click produced one run whose request also carried `T-ALPHA` |
| Ask mode + `/next` | toast: "Run failed: Ask mode is read-only, so /next will not run a task. Switch the composer to Build (or Run /next) and send /next again." — no provider call, no run |
| Plan mode + `/next` | same message for Plan — no provider call, no run |
| Read-only session reopened | composer showed **Read-Only SSD**; `/next` injected the slice and the shell call was **BLOCKED** |
| Missing `PLAN.md` | "This repository has no PLAN.md with runnable tasks at its root…" — no run |
| Completed `PLAN.md` | "Every task in PLAN.md is already complete (2/2)…" — no run |
| First-task selection | `T-ALPHA` in every injected request; `T-BETA` never |
| Duplicate execution | two submissions produced exactly two runs; refusals produced none |
| Unintended permission change | read-only stayed read-only; an intentional switch persisted |
| Console | zero errors, zero unexpected entries |

### D1-R5 — historical roadmap progress

The A1–A7 and B1–B5 headings carried trailing annotations, so the parser's `**…**$` rule skipped
them. Each annotation moved to an `**Evidence:**` bullet under its heading; descriptions, evidence
and checkbox states are unchanged. B5 was already in the required format and was already counted.

**Parser result after normalisation:** `next_slice` = **D2**, **46 total**, **26 completed**,
**20 pending**, Phase C and every deferred phase excluded.

> One expected number differs from the review note: 47 total / 27 completed was predicted, and the
> measured result is 46 / 26. The difference is B5, which had no trailing annotation and was
> therefore already counted in the pre-correction baseline (35 total / 15 completed). 35 + 11 newly
> parsed = 46; 15 + 11 = 26. Pending (20) matches exactly. The inventory was dumped task by task to
> confirm nothing is missing: 13 build tasks + 12 audit tasks + 21 release tasks = 46.

### Commands executed and results

| Command | Result |
| :--- | :--- |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **145 server + 14 web** |
| `pnpm --filter @mothership/server test:e2e` | **23 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |

### Remaining limitations

- The browser run used a scripted provider, so it proves the plumbing, not model behaviour.
- Ask/Plan refusals are toasts, not stored assistant messages.
- `PlanSummary` still cannot distinguish a missing file from a plan with no parseable tasks; both
  report "no runnable tasks".
- The review's expected 47/27 counts assume B5 was previously uncounted; it was counted, so 46/26
  is the accurate result.

---

## 10. D1 — final permission and plan-scope corrections (15 Dec 2026)

Two issues remained after the first review round. Both are fixed, mutation-checked, and covered by
new regression tests.

### Permission inheritance, end to end

`POST /sessions` hardcoded `permission_mode: input.permission_mode ?? 'workspace_jail'`, so a
workspace configured as `read_only` handed out writable sessions. The route now falls back to
`workspace.default_permission_mode`; an explicit request still wins and an existing session keeps
the value it was saved with.

On the client, `persistPermission()` applies a change only after the server confirms it. The
composer displays the requested value immediately, but requests use the last **confirmed** value,
sending is disabled while an update is unconfirmed, and a failed save reverts to the confirmed value
with a toast — so the operator can never be left running with an unconfirmed, more permissive
selection.

| New test | Result |
| :--- | :--- |
| new session in a `read_only` workspace | `read_only` |
| new session in a normal workspace | `workspace_jail` |
| explicit `permission_mode` overrides the workspace default | `read_only` |
| existing session read back after creation | keeps `read_only` |
| `persistPermission` success | applies the server value |
| `persistPermission` failure | reverts, `saved: false` (2 cases, including a widening attempt) |
| session switching | each session resolves from its own stored value |

Mutation: restoring the hardcoded jail default fails two session-default cases.

### Repository-scoped PLAN.md validation

`readPlan()` validated the **shared workspaces root** only, so a link from one checkout to a sibling
checkout passed. The resolved plan file is now required to sit inside *this repository's* real root,
and the sandbox's own protected-path rule is reused, so a `PLAN.md` that resolves to `.env` or
`.git` is refused. The regular-file requirement, the 1 MB cap and the structured errors are
unchanged.

| New test | Result |
| :--- | :--- |
| symlink into a sibling repository (both under the workspaces root) | `SANDBOX_VIOLATION` "outside the repository root" |
| symlink to `.env` in the same repository | `SANDBOX_VIOLATION` (protected path) |
| valid plan, missing plan, directory, oversized | unchanged results |

Mutation: skipping the relative-path check fails both the sibling-repository case and the
outside-the-workspace case (the repository boundary now subsumes the shared-root check for the file).

### Commands executed and results

| Command | Result |
| :--- | :--- |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **147 server + 18 web** |
| `pnpm --filter @mothership/server test:e2e` | **27 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |
| Parser | 46 total, 26 completed, 20 pending, `next_slice` = D2 |

### Remaining limitations

- The failed-save path is covered by a unit test on the helper; forcing a real `PATCH` failure in
  the browser would need a fault injection the app does not have.
- `readPlan()` still reports a plan with no parseable tasks the same way as a missing file.
- Phase C2 (full command isolation) remains out of scope, as required.

---

## 11. D1 — pending-permission submission guard (15 Dec 2026)

### The gap

The pending-permission restriction lived on the composer's `disabled` flag, not in the shared
`submit()`. The Files drawer's Execute /next, a queued prompt and a quick-start action all call
`submit()` directly, so any of them could start a run while a permission save was still in flight.

### The fix

- `lib/submission.ts` holds the decision (`submitBlockReason`) and the attempt (`runSubmission`).
  A blocked attempt **never calls the sender**, so nothing is executed later when the update
  settles — the operator has to act again.
- `submit()` is the single call site, so the composer, the drawer's Execute /next, queued prompts and
  quick-start all inherit the guard.
- The permission selector is disabled while a save is pending (`permissionDisabled`), which prevents
  overlapping permission updates.
- Inheritance, successful-save handling and failure rollback are unchanged.

### Regression coverage

| New test | Result |
| :--- | :--- |
| ready state | allowed |
| pending Workspace Jail → Read-Only save | blocked, message names the pending change |
| pending Read-Only → Workspace Jail save | blocked (the guard is direction-agnostic) |
| missing session or provider | existing message preserved |
| pending + missing provider | pending message wins |
| `runSubmission` while pending | sender **not** called, `sent: false` |
| `runSubmission` when ready | sender called exactly once |

Mutation: ignoring the guard inside `runSubmission` fails the "never sends while pending" case.

### Commands executed and results

| Command | Result |
| :--- | :--- |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **147 server + 25 web** |
| `pnpm --filter @mothership/server test:e2e` | **27 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |
| Parser | 46 total, 26 completed, 20 pending, `next_slice` = D2 |

### Remaining limitations

- The guard and the attempt are unit-tested; the wiring inside the component is typechecked and
  reviewed, not covered by a DOM test (the app has no browser test stack).
- Catching the pending window in a live browser is timing-dependent, so the selector-disable state
  was not exercised end to end; it is a single `disabled` prop bound to the same flag as the guard.

---

## 12. D2 — Release security boundaries (15 Dec 2026)

* **Task:** D2 — Verify release security boundaries and document residual risks.
* **Revision:** `1cce1d8` (D1 committed locally).
* **Method:** automated cases that fail if a control regresses, live commands against the running
  release container, and configuration inspection. Synthetic credentials only; no production key,
  no external repository, no private data.

### Verified controls

| # | Control | How | Result |
| :--- | :--- | :--- | :--- |
| 1 | Protected filesystem paths | `sandbox.test.ts` (55 cases) | **PASS** — `.git`, `.env`, `.env.local` refused for read and write; `src/environment.ts` allowed; `.env.example`/`.env.sample` allowed |
| 2 | Workspace boundary | `sandbox.test.ts`, `files.service.test.ts` (5), `plan-read.test.ts` (8) | **PASS** — traversal, absolute paths, sibling workspaces and escaping symlinks refused; the plan is scoped to its own repository |
| 3 | Shell environment filtering | `shell-env.test.ts` (3), `tools.test.ts` "never leaks server secrets or config into the shell" | **PASS** — child env is `PATH`, `HOME`, `LANG`, `LC_ALL`, `TERM`, `TZ`, `CI`, caches and `GIT_TERMINAL_PROMPT`; no `MOTHERSHIP_*`, `NODE_ENV` or `PORT` |
| 4 | Read-only enforcement | `sandbox.test.ts` matrix; e2e "keeps a read_only workspace read-only while running the slice" | **PASS** — `write_file` and mutating `run_command` refused, no file created, slice still runs |
| 5 | Ask and Plan | e2e "refuses /next in Ask mode", "refuses /next in Plan mode", "refuses a write in ask mode" | **PASS** — `409` before the model is called; write refused |
| 6 | Elevated modes and approvals | `DEFAULT_AVAILABLE_PERMISSION_MODES`; e2e "still refuses unprovisioned elevated modes"; `approvals.test.ts` (7) | **PASS** — only `workspace_jail` and `read_only` are available; `extended_path`/`full_ssd` answer `403 SANDBOX_VIOLATION`; approve, reject, timeout-as-reject, wrong run and replay all covered |
| 7 | Timeouts and cancellation | `tools.test.ts` process-tree kill + abort; `config.test.ts` bounds; e2e abort case | **PASS** — the whole group is killed, the operator timeout is bounded to 1–600 s, an aborted run leaves nothing `running` |
| 8 | Non-root execution | `docker compose exec app id` | **PASS** — `uid=10001(mothership) gid=10001(mothership)` |
| 9 | Container hardening | `docker inspect` on the running container | **PASS** — `ReadonlyRootfs=true`, `CapDrop=[ALL]`, `SecurityOpt=[no-new-privileges:true]`, `Privileged=false`, `PortBindings={}`; only Caddy publishes 80/443 |
| 10 | Residual isolation | §3.7 of `docs/SECURITY.md` plus the reproduction below | **LIMITATION** — see below |

### Release-blocking finding: the agent can read the application's secrets

A1 strips the secrets from `process.env`, which stops a child from **inheriting** them. It does not
change the environment block the process was started with, and `/proc/<pid>/environ` still exposes it.

```console
$ docker compose exec app sh -c 'for p in /proc/[0-9]*; do grep -qa MOTHERSHIP_ENCRYPTION_KEY "$p/environ" 2>/dev/null && echo "LEAK: $p/environ"; done'
LEAK: /proc/1/environ
LEAK: /proc/7/environ

$ docker compose exec app id
uid=10001(mothership) gid=10001(mothership) groups=10001(mothership)
```

`/app/data/mothership.db` is readable by the same user (`-rw-r--r-- mothership mothership`), so a
single `run_command` can read the key and the database, then decrypt every stored provider key and
GitHub PAT. No container escape is required — only the shell the agent already has.

**This triggers the approved release gate**: restrict or disable shell execution for the deployed
demonstration until the risk is contained. The required restrictions and the options that remove the
exposure are written up in `docs/SECURITY.md` §4.1. It is not fixed here: every real fix changes how
the container runs (separate uid, separate service, or a root-owned secret file), which is a C2
decision and explicitly out of scope for D2.

### Unverified assumptions

- The VPS will run this compose file unmodified. An operator override that adds a capability,
  publishes the app port or mounts the Docker socket would invalidate items 8–9.
- Caddy's Let's Encrypt issuance on the real domain is not tested locally; only the local CA path is.
- Resistance to prompt injection is not testable. The tool layer limits the blast radius; it cannot
  judge intent, and §3.7 is what that costs today.
- Kernel-level container escapes are out of scope for every claim above.

### Commands executed and results

| Command | Result |
| :--- | :--- |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **147 server + 25 web** |
| `pnpm --filter @mothership/server test:e2e` | **27 passed** |
| `pnpm -r build` | clean |
| `docker compose exec app id` | uid 10001 (non-root) |
| `docker inspect` (app) | hardened as item 9 |
| `/proc` secret probe | **leaks the encryption key** (finding above) |

### D2 outcome

Verification and documentation are complete, so D2 is marked done. The **release gate is triggered**
and must be resolved or explicitly accepted with the §4.1 restrictions before `R2` deploys.

### D2 review corrections (15 Dec 2026)

- **R1 — mitigation claims.** `docs/SECURITY.md` §3.1 now states what environment filtering actually
  does (it prevents inheritance) and that it does not isolate the application's secrets from a
  same-user process. §3.7 was rewritten as defensive evidence: it describes what was observed
  (same uid, readable start-time environment, readable database), explicitly states what was **not**
  observed (no credential was decrypted, exfiltrated or exposed; synthetic values only), and no
  longer contains a reproduction recipe.
- **R2 — read-only behaviour.** `docs/AUTH_SECURITY.md` §3 and `PRD.md` §2 both claimed read-only
  shell commands were permitted. `run_command` is not in `READ_ONLY_TOOLS`, so it is blocked
  entirely. Both documents now say so; no enforcement was changed.
- **R3 — future mitigations.** `docs/SECURITY.md` §4.1 is now a table of candidate mitigations, each
  with what it could address and why it is not a guarantee on its own. Phase C2 remains the
  long-term solution.
- **R4 — approved decision.** `docs/SECURITY.md` §4.2 records that the D2 gate was triggered and that
  the project owner approved **Option 2 + Option 1**: shell execution disabled on the deployed
  Buildathon instance until C2, controlled shell retained for explicitly enabled local development,
  trusted repositories and disposable data still required, `D2.1` implemented before `R2`, and full
  isolation deferred.

D2 remains complete: its objective was verification and documentation, both of which are done. The
gate it raised is now an approved deployment restriction with its own task.

---

## 13. D2.1 — Deployment-level shell restriction (15 Dec 2026)

* **Task:** D2.1 — Enforce deployment-level shell execution restrictions.
* **Decision:** the D2 gate was triggered; the owner approved **Option 2 + Option 1** (see
  `docs/SECURITY.md` §4.2).

### Specification amendments

`PRD.md` §4, `ARCHITECTURE.md` §5.2, `docs/AUTH_SECURITY.md` §3, `docs/HOSTING.md`,
`docs/FEATURES.md` (Feature 4), `docs/API.md` §3.7, `docs/TESTING.md`, `README.md` and
`.env.example` now document the contract: `RUN_COMMAND_ENABLED` is a strict boolean string, defaults
to `false`, is refused in production, and outranks every permission mode. `docker-compose.yml` pins
it to `false`.

### Implementation

- **Configuration** (`config.ts`): `z.enum(['true','false']).default('false')` — only the two
  literals are accepted, so `"false"`, `"0"`, `""` or a typo can never read as enabled. `NODE_ENV`
  `production` with `true` throws during validation, so the instance does not boot.
- **Enforcement** (`sandbox.ts` → `tools/index.ts` and `orchestrator.ts`): `deploymentBlockedReason`
  is checked **before** the permission matrix and **before** any approval request. A blocked call
  returns the existing `blocked: 'sandbox_violation'` result, is audited as `blocked`, and never
  reaches `spawn`.
- **Agent awareness** (`prompts.ts`): the tool contract swaps the `run_command` line for an
  UNAVAILABLE line and adds rules — no attempts, no claims of having run anything, name the
  outstanding verification command, never mark a task complete on unverified work.
- **Capability display**: `GET /api/v1/system` returns VPS hostname, SSD usage information, and
  the safe boolean shell capability field `run_command_enabled`; the top bar shows a "Shell disabled"
  chip when it is false. No client-side switch can change it.

### Automated coverage

| Area | Cases | Result |
| :--- | :--- | :--- |
| Configuration | default false; explicit false; `true` in development; `true` in test; production + `true` refused; production + `false` accepted; `1`/`0`/`TRUE`/`yes`/``/`on` refused (7) | **PASS** |
| Tool boundary | `run_command` blocked without spawning (side-effect file absent); file tools still work; other tools unaffected | **PASS** |
| End to end | model `run_command` blocked, stream completes, DB records `blocked`, no side effect; prompt carries the unavailable guidance; `/next` still resolves with the shell off; `/system` exposes the boolean | **PASS** |
| Frontend | indicator reports disabled, stays quiet when enabled, quiet before the capability is known | **PASS** |
| Existing | read-only, Ask/Plan, elevated refusal, denylist, timeout and D1 coverage unchanged | **PASS** |

Existing shell-dependent tests opt in explicitly: `RUN_COMMAND_ENABLED=true` in `vitest.config.ts`
and at the top of `e2e.agent.test.ts`, inside isolated fixtures.

### Disposable container verification

An isolated Compose project (`d21check`) with synthetic secrets, a disposable volume and its own
image tag. The existing deployment was not touched.

| Check | Observed |
| :--- | :--- |
| Production configuration | `NODE_ENV=production RUN_COMMAND_ENABLED=false` |
| Startup and health | container healthy; `GET /api/v1/health` → 200 |
| Authentication | login → 200 |
| Capability endpoint | `{"run_command_enabled":false}` |
| Agent tool request | `list_files` → `success`; `run_command` → `blocked`, preview "Command execution is disabled on this deployment by the server's security policy." |
| Process side effect | `touch /workspaces/d21-fixture/d21-ran.txt` — file **absent** |
| Stream | HTTP 200, completed normally |
| Non-root and hardening | `User=10001:10001`, `Readonly=true`, `CapDrop=[ALL]`, `no-new-privileges`, no published ports |

Project, volumes and the check image were removed afterwards.

### Remaining limitations

- This is a capability restriction, not isolation. The shell is disabled, but the underlying
  same-user exposure described in `docs/SECURITY.md` §3.7 is unchanged for any environment that
  enables it, and application-owned git and search operations still read repository content.
- Full command isolation remains Phase C2, after submission.
- Local development now defaults to shell **disabled**; enable it explicitly with
  `RUN_COMMAND_ENABLED=true` on an isolated host. The repository's `.env` was not modified.
- The live VPS verification is still `R2`; nothing was deployed.

### D2.1 review corrections (15 Dec 2026)

- **R1 — contradictory instructions.** `PERMISSION_GUIDANCE` was a static map, so `workspace_jail`
  advertised shell execution even when the deployment disabled it; rule 2 told the model to run the
  project's checks, and rule 3 described a shell that would refuse `.env` writes. Guidance is now
  generated from `(mode, runCommandEnabled)`, rules 2 and 3 are capability-aware, and the registered
  `run_command` description comes from `runCommandToolDescription()`. All six tools stay registered.
  16 new prompt tests read the **complete** prompt for Build, Next, Ask and Plan across
  `workspace_jail` and `read_only`, asserting the disabled guidance is present and that
  "run shell commands inside it", "run the project's own checks" and "The shell can still read a
  .env" are absent. The enabled configuration asserts the reverse.
- **R2 — documentation.** `README.md` no longer claims secrets "never reach" the shell (it says they
  are not inherited, and points at §3.7), notes that the path-jail governs the file tools rather than
  an enabled shell, and carries the current test counts (182 server + 28 web, 31 end-to-end).
  `docs/HOSTING.md` no longer implies every deployment executes shell commands. `docs/SECURITY.md`
  §2 renames the control to "Secrets not inherited" and states what it does not cover.
- **R3 — direct enforcement assertions.** New `deployment-policy.test.ts` mocks
  `node:child_process` and asserts the launcher is **never called** for a disabled `run_command`,
  that the result is exactly `{ ok: false, blocked: 'sandbox_violation', output: <policy message> }`,
  that no approval is created even for a mode that would normally require one, and that the other
  four read tools are not blocked by the policy. The end-to-end disabled run also asserts
  `pendingApprovalCount() === 0`. The existing side-effect tests remain.
- **R4 — mobile visibility.** The top bar now renders the "Shell disabled" label from `md` up and an
  icon-only chip below it with the same accessible name (`role="img"` + `aria-label` + `title`), so
  the state is never hidden on a phone. No enable switch, no new palette.

#### Results

| Command | Result |
| :--- | :--- |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **182 server + 28 web** |
| `pnpm --filter @mothership/server test:e2e` | **31 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |
| Parser | 47 total, 28 completed, 19 pending, `next_slice` = D3 |

Two failures were found and fixed during this pass, both introduced by the new tests: an `it.each`
tuple that TypeScript widened to a union, and an `import()` type annotation that the lint rule
forbids. Neither reached the report as a pass.

---

## 14. D3 — Native dependency approval guidance (15 Dec 2026)

* **Task:** D3 — Document safe native dependency approval.
* **Revision:** `645902a` (D2.1 committed locally).

### Verified facts

- `package.json` pins `pnpm@12.28.0`; `pnpm --version` reports the same.
- pnpm 12's build setting is **`allowBuilds`** in `pnpm-workspace.yaml` (confirmed in the official
  settings reference, under Build settings, alongside `strictDepBuilds` and
  `dangerouslyAllowAllBuilds`). This repository already approves `better-sqlite3` and `esbuild`
  there, with a reason recorded for each.
- `pnpm approve-builds` with no package arguments **is interactive** ("the packages awaiting
  approval are chosen interactively", per `pnpm help approve-builds`); `--all` approves every
  pending dependency. The command runner has no interactive stdin.

### Implementation

The prompt module now derives one `shellAvailability()` decision from **deployment → mode →
permission**, and everything the model is told comes from it:

| Deployment | Mode / permission | Guidance |
| :--- | :--- | :--- |
| Disabled | any | unavailable by deployment policy |
| Enabled | Ask | unavailable in this mode (read-only at the tool layer) |
| Enabled | Plan | unavailable in this mode |
| Enabled | read_only | unavailable under the Read-Only SSD permission |
| Enabled | Build / Next + Workspace Jail | available with the existing restrictions |

`runCommandToolDescription()` takes the same decision, so the registered tool description matches
the prompt. All six tools stay registered, and server-side enforcement is unchanged — this is
guidance, not a new gate.

The dependency section instructs the agent to: identify the package manager and pinned version
before touching dependencies; read and respect existing approval configuration; name the exact
blocked package and why it needs a build script; request operator approval and never self-approve;
never run an interactive approval command (`approve-builds` without arguments, `--all`,
`dangerouslyAllowAllBuilds`); change approval configuration only for the approved package;
distinguish a blocked lifecycle script from a missing toolchain and from an ordinary install
failure; and re-verify after an approval. It explicitly says not to assume pnpm and to follow npm,
Yarn or Bun's own mechanisms. When the shell is unavailable it says the agent cannot install or
build, and must give the operator the exact command instead of claiming success.

### Documentation

`docs/DEPENDENCIES.md` gained the approval contract (the `allowBuilds` convention, why the runner
cannot use an interactive command, the operator review steps, and the disabled-deployment
behaviour). `docs/TESTING.md` records how to verify a native build in a controlled environment
(`RUN_COMMAND_ENABLED=true`) and that the deployed instance cannot. `docs/SECURITY.md` §4.2 states
that dependency approval is an operator action and that this remains a capability restriction, not
isolation. `pnpm-workspace.yaml`, dependency versions and the lockfile were **not** changed.

### Regression coverage

`prompts.test.ts` grew from 16 to 28 cases:

| Area | Assertions |
| :--- | :--- |
| `shellAvailability` | deployment → mode → permission precedence; available for Build/Next in the jail |
| Guidance matrix | disabled deployment across Build/Next/Ask/Plan × jail/read-only; enabled Ask and Plan; enabled read-only; enabled Build and Next |
| Native dependencies | `allowBuilds` and `pnpm-workspace.yaml` named; interactive command refused; `--all` only as a warning; no blind or self-approval; no pnpm assumption; blocked script vs missing toolchain vs ordinary failure |
| Tool description | available, deployment, mode and permission variants, each saying not to call it when withheld |

The end-to-end suite keeps its disabled-deployment case, with the assertion updated to the new
wording (it now checks the deployment sentence and the outstanding-verification instruction, which
is stricter than the sentence it replaced).

### Verification results

| Command | Result |
| :--- | :--- |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **194 server + 28 web** |
| `pnpm --filter @mothership/server test:e2e` | **31 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |
| Parser | 47 total, 29 completed, 18 pending, `next_slice` = D5 |

One failure was found and fixed during this pass: an end-to-end assertion quoted a sentence the new
prompt no longer contains. It was replaced with assertions on the new text, not deleted.

### Remaining limitations

- D3 is **prompt-level guidance**. The only server-enforced guarantee remains D2.1's capability
  check; nothing prevents an enabled-development agent from editing `allowBuilds` through
  `write_file` other than its instructions and the operator's review. Making that a hard rule would
  need a policy check on protected configuration, which is outside D3's approved scope and is
  reported here rather than implemented.
- No native dependency was installed or rebuilt during verification; the existing approved
  `better-sqlite3` binding is what the server runs on, and no lifecycle script was executed.
- The deployed instance cannot verify a native build at all, by design.

### D3 review corrections (15 Dec 2026)

- **R1 — safeguards in every environment.** `dependencyGuidance()` returned early when the shell was
  unavailable, dropping every approval rule. It is now two layers: `DEPENDENCY_SAFEGUARDS` (package
  manager identification, respect for existing configuration, operator authorization, no
  self-approval, no blanket approval, no pnpm assumption, the three failure kinds) plus an
  environment block. The disabled branch adds "installation and rebuilding cannot be performed",
  "do not modify approval configuration without explicit operator authorization", the exact operator
  action, and "never claim that a package was installed, rebuilt or verified".
- **R2 — pnpm mechanics.** Verified against the pinned pnpm 12 documentation for `approve-builds`:
  the argument-less form is interactive and fails with `ERR_PNPM_APPROVE_BUILDS_NON_INTERACTIVE`
  outside CI; named packages are non-interactive, affect only what is named, and an approved package
  that was awaiting approval is **rebuilt immediately**; `--all` is blanket and cannot be combined
  with names; `ignoreScripts` suppresses lifecycle execution rather than granting approval; and an
  install can write **placeholders** into `allowBuilds` that are not approvals until set to `true`.
  The prompt and `docs/DEPENDENCIES.md` now state all of this, with a comparison table. No approval
  was changed and `pnpm-workspace.yaml` is untouched.
- **R3 — coverage.** The disabled test that asserted `allowBuilds` was *absent* is replaced by
  shared-safeguard assertions run in **both** environments: package-manager identification, respect
  for recorded decisions, operator authorization before changing configuration, no self-approval, no
  blanket approval, no popularity argument, and the three failure kinds. Environment-specific tests
  cover the enabled mechanics (interactive failure, targeted rebuild, `ignoreScripts`, placeholder)
  and the disabled behaviour (no installation, no unauthorized configuration change, exact operator
  action, no success claims). `prompts.test.ts` is now 43 cases.

| Command | Result |
| :--- | :--- |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **209 server + 28 web** |
| `pnpm --filter @mothership/server test:e2e` | **31 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |
| Parser | 47 total, 29 completed, 18 pending, `next_slice` = D5 |

### D3 final correction (15 Dec 2026)

The pnpm guidance now states the approval mechanism explicitly: this project uses `allowBuilds` in
`pnpm-workspace.yaml`; a cloned repository on pnpm **12.11.0 or newer** may instead have an existing
`permissions` setting that controls build approvals; the agent must detect which mechanism the
repository already uses, follow it, and never add a second competing configuration beside it.
Operator authorization and the rest of the safeguards are unchanged. One focused assertion was added
(44 prompt cases now).

---

## 15. D5 — Reviewed changes match the shipped commit (15 Dec 2026)

* **Task:** D5 — Guarantee reviewed changes match the shipped commit.
* **Revision:** `712eb2b` (D3 committed locally).

### Root causes found

| # | Defect | Consequence |
| :--- | :--- | :--- |
| 1 | `git commit` commits the whole index | A file staged before shipping entered the commit, unreviewed |
| 2 | Rollback used `reset --soft` + `add` | The operator's index (including partial staging) was not restored |
| 3 | A failed PR left the tree clean on the base branch | Retrying returned "Nothing to ship"; the pushed branch had no PR and no recovery path |
| 4 | No reconciliation before creating a PR | A retry could open a duplicate PR |
| 5 | A push timeout was treated as a failure | A commit already accepted by the remote could be thrown away |
| 6 | No concurrency guard | Two submissions could interleave in one workspace |
| 7 | `git add` refused deleted reviewed paths | A deletion could never ship (`pathspec did not match any files`) |

### Implementation

* **Review integrity.** Unrelated staged paths are refused before anything is mutated. After
  staging, the index path set must equal the reviewed set; after the commit, the commit's path set
  must equal it too. Renames are compared with `--no-renames` so a rename is a delete plus an add,
  exactly as the review lists it.
* **Index preservation.** The index is captured as a tree (`git write-tree`) and restored with
  `read-tree` after `reset --mixed HEAD~1`, so partially staged work survives a failure byte for
  byte.
* **Stage tracking.** Failures are reported with `stage`, `branch_name`, `commit_sha`, `snapshot_id`
  and `retryable`. A failure before the push restores the branch and the index; a failure after it
  keeps the branch.
* **Recovery.** A successful push writes a `pull_requests` row with `pr_number` NULL (no schema
  change) and records the snapshot in process. A retry with the same `snapshot_id` verifies the
  remote still points at the recorded commit and finishes the PR without committing or pushing.
* **Idempotency.** Before creating a PR the service looks up an open PR from the branch into the
  workspace default branch: the same commit is reused (`reconciled: true`), a different commit is a
  conflict requiring a fresh review.
* **Concurrency.** A per-workspace in-flight guard returns `409` for a second submission.
* **Frontend.** A failed PR renders the branch and abbreviated commit with a retry action that
  re-sends the reviewed snapshot; the payload is kept only when the branch is already pushed.

### Regression coverage (`ship.service.test.ts`, 18 cases)

| Area | Cases |
| :--- | :--- |
| Review integrity | exact reviewed files; added/deleted/renamed; collapsed lockfile; stale snapshot; changed HEAD; unrelated staged file (left staged); truncated review; concurrent submission |
| Recovery before push | push failure restores branch, local branch and exact index; commit failure (failing hook) keeps the change; nothing-to-ship |
| Recovery after push | branch kept with retry details; retry without a second commit; PR created but response lost (reconciled); existing PR for a different commit; remote branch moved; timed-out push; default branch as PR base |
| Assertions | commit tree equals the review; no unreviewed path; credentials never in the error payload |

Mutations: removing the unrelated-staged guard fails 1 case; removing PR reconciliation fails 2.

### Results

| Command | Result |
| :--- | :--- |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **228 server + 34 web** |
| `pnpm --filter @mothership/server test:e2e` | **31 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |
| Parser | 47 total, 30 completed, 17 pending, `next_slice` = D6 |

### Remaining limitations

* **No live GitHub verification.** Every case uses a local bare remote and a stubbed API. Real PR
  creation, PAT scopes and rate limits are deferred to `R2`, and this record does not claim
  otherwise.
* **Recovery state is in process.** The snapshot→commit binding for a retry lives in memory; the
  durable `pull_requests` row records the branch and commit but has no snapshot column. After a
  restart a retry is refused and a fresh review is required. Making it durable needs an approved
  schema addition (a snapshot column or a pending status), which was not requested.
* **Database-write failure after a successful PR** is not simulated; the branch and PR would exist
  while the row stayed pending, and a retry would reconcile the existing PR.
* A push that the remote rejects for permissions is reported as a push failure with retryable true;
  the operator still has to fix the PAT.
* D2.1 deployment restrictions are untouched and still enforced.
---

## 16. D5 review corrections (15 Dec 2026)

### Corrections and root causes

| # | Root cause | Correction |
| :--- | :--- | :--- |
| R1 | The snapshot bound paths only; the index and commit were compared by path | The snapshot binds workspace, original HEAD, and each file's **path, status, git blob OID and mode**. The staged and committed change sets are verified against it, the commit parent must equal the reviewed HEAD, and the verified **SHA** is pushed rather than HEAD |
| R2 | `return finishShip(...)` released the lock in `finally` before the promise settled | Both paths `await` finalization inside the guard, so the lock covers PR lookup, creation, reconciliation and recording |
| R3 | A failed `ls-remote` was treated as "not pushed" and rolled back | Four outcomes: matches / absent / different / unknown. Only **absent** rolls back; unknown and different preserve the commit and return a recoverable conflict |
| R4 | Rollback reset `HEAD~1` and restored the index before moving HEAD; failures were swallowed | Rollback resets to the **captured HEAD**, restores the captured index tree, checks out the original branch, and **verifies** HEAD and branch afterwards. A review mismatch is re-thrown as 409, not a push failure |
| R5 | The card hid itself on a clean tree, and recovery lived only in memory | Recovery renders with a clean tree, is stored per workspace in `sessionStorage` with defensive parsing, and is cleared on success. Display-only: the server re-validates |
| R6 | `shipFailure` spread the inner error details | Details come from an explicit allowlist (`stage`, `branch_name`, `commit_sha`, `snapshot_id`, `retryable`, plus safe `pr_url` and relative paths). No stderr, upstream body, header, credential or absolute path |
| R7 | A DB failure after the push had no recovery; a pending row for another commit could be reused | Insert and update failures return a recoverable `record` error; a pending row is reused **only when its commit matches**; created PRs are checked against the pushed SHA |
| R8 | Coverage for consecutive PRs was lost when the suite was split | Consecutive ships are covered again, and test names describe the simulated failure |
| R9 | A global replace put the reconciled wording on three unrelated `201` responses; the nullable note sat outside its section | Only the PR endpoint documents reconciliation; the note lives under `pull_requests` |

### Mutation evidence

| Protection removed | Failing test |
| :--- | :--- |
| Lock awaited inside the guard | `holds the lock through the pull request lookup` → "expected 'Nothing to ship…' to contain 'already running'" |
| Unknown treated as absent | `preserves the commit and branch when the remote cannot be checked` |
| Error allowlist | `never leaks git stderr or the credential` → sentinel found in the payload |
| Commit tree verification | `rejects content changed by a hook between staging and the commit` |

### Shipping and recovery states

`validate → prepare → stage → commit → push → pull_request → record`

* **validate**: stale snapshot, truncated review, unrelated staged paths, content or mode mismatch, wrong parent → `409`, nothing mutated or fully rolled back.
* **stage / commit**: failure → rollback, verify, `502` with `stage` and `retryable: true`.
* **push**: confirmed absent → rollback and `502`; unknown → no rollback, `409` retryable; different → no rollback, `409` not retryable.
* **pull_request**: unknown or rejected → `502` retryable with branch and SHA; existing PR for another commit → `409` not retryable.
* **record**: insert or update failure → `502` retryable; a retry reconciles the PR and finishes the record.

### Database persistence decision

No schema change was made. The nullable `pull_requests.pr_number` records "pushed, PR pending", which is enough for in-process retries and audit.

**Proposed smallest amendment for restart-safe recovery (not implemented, awaiting approval):**

```sql
-- migration 00X_add_pr_snapshot_id
ALTER TABLE pull_requests ADD COLUMN snapshot_id TEXT DEFAULT NULL;
```

Write the reviewed `snapshot_id` when the push succeeds and compare it on a retry. One nullable column, an idempotent `ALTER TABLE`, no table rebuild, no enum change, with `docs/DATABASE.md` updated first. Without it, a retry after a restart is refused and a fresh review is required — the safe default.

### Results

| Command | Result |
| :--- | :--- |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **244 server + 38 web** |
| `pnpm --filter @mothership/server test:e2e` | **31 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |

### Remaining risks

* **No live GitHub verification.** Local bare remotes and a stubbed API only; real PR creation is deferred to `R2`.
* Recovery is in-process unless the proposed column is approved; a restart requires a fresh review.
* A push rejected for permissions is reported retryable; the operator still fixes the PAT.
* `hash-object --path` applies clean filters, so a repository with unusual filters could report a spurious mismatch — it fails closed.
* D2.1 restrictions, the six tools and Phase C status are untouched.

---

## 17. D5 second review corrections (15 Dec 2026)

### Corrections and root causes

| # | Root cause | Correction |
| :--- | :--- | :--- |
| R10 | The preview ran `git diff` while the snapshot read the file again, so a change between them could give two different previews the same id; a failed diff produced an empty, shippable preview; paths were parsed without `-z` | Each file is read **once**: sha256, blob OID and mode come from those bytes, the diff is generated, and the file is re-hashed; a change during the review is a 409. Diff failures are classified (timeout, buffer, unexpected exit, `--no-index` stderr) and refuse the review. `git status -z` handles spaces and Unicode |
| R11 | A commit SHA was treated as proof of a push, so a verification failure entered remote reconciliation | `pushAttempted` is tracked; before it, the path is a pure pre-push rollback with no reconciliation and no pending state. A verification failure stays a 409 |
| R12 | The UI only modelled "PR failed", and a workspace switch could write one workspace's recovery into another | `shipFailureFrom` maps push/pull_request/record/rollback states with their messages and actions; a workspace ref guards writes; a new review clears stale success; a network failure during a retry keeps the confirmed recovery |
| R13 | Recovery was in-process only, so a restart lost it | **Approved** column `pull_requests.snapshot_id`, added behind a `PRAGMA table_info` guard. Recovery requires matching workspace, branch, snapshot and commit, and the remote must still point at the commit. Legacy NULL rows never authorise |
| R14 | A created PR without a head SHA was accepted; URLs were not checked; rollback failures were dropped when rethrowing a conflict; review failures carried git stderr | Head SHA must equal the verified commit; URLs must match the repository; conflicts carry `rollback: incomplete`; the index tree is verified after rollback; review failures are sanitized |
| R15 | The "timeout" test simulated a 422 PR response; several states were untested | Genuine push timeouts via an injected timeout (before and after the remote accepts), four remote outcomes, partial staging, pre-push verification, unverifiable PR, restart recovery, migration re-runs, record-stage mapping |

### Schema amendment

```sql
ALTER TABLE pull_requests ADD COLUMN snapshot_id TEXT DEFAULT NULL;
```

Applied by `addColumnIfMissing()` inside the existing migration transaction, guarded by
`PRAGMA table_info(pull_requests)`, because the runner re-executes every statement on each startup.
Existing rows keep `NULL`, a fresh database gets the column, and repeated runs are no-ops (asserted).

### Recovery behaviour

* **Before a restart:** an in-process record finishes the PR after a failed call, without a second
  commit or push.
* **After a restart:** the row is the authority. A retry is accepted only when the stored
  `snapshot_id`, workspace, branch and commit match the request **and** `ls-remote` still returns
  that commit. A legacy `NULL` snapshot falls through to a normal review, which finds a clean tree
  and refuses — never an unauthorised PR.
* **Unknown push outcome:** no rollback, commit and branch preserved, `409` retryable.
* **Initial record write failing:** the branch is pushed and the recovery identity is kept; the retry
  inserts the row and opens the PR.

### Regression and mutation evidence

| Evidence | Result |
| :--- | :--- |
| Genuine push timeout before the remote accepts | rollback, no pending state, `502` without a commit SHA |
| Genuine push timeout after the remote accepts | commit kept, PR opened, no second push |
| Verification failure with an unreachable remote | `409` `stage: validate`, zero pending, zero PR — proves no reconciliation ran |
| Partially staged file | index keeps the staged half, worktree keeps the unstaged half |
| Created PR without a head SHA | rejected, recovery preserved, retryable |
| Restart recovery | in-process state cleared, row used, PR finished, one commit on the branch |
| Legacy NULL snapshot row | refused, no PR |
| Migrations run three times | one `snapshot_id` column, rows intact |
| Mutations (previous round, still valid) | lock released early, unknown-as-absent, error-detail leak, commit verification removed — each fails its test |

### Results

| Command | Result |
| :--- | :--- |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **251 server + 41 web** |
| `pnpm --filter @mothership/server test:e2e` | **31 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |
| Parser | 47 total, 30 completed, 17 pending, `next_slice` = D6 |

### Remaining limitations

* **No live GitHub verification.** Local bare remotes and a stubbed API only; real PR creation remains
  deferred to `R2`.
* The R10 timing race is closed by construction (single read plus a re-hash) but is not driven by a
  deterministic injection test; the failure paths of the diff classifier are unit-tested.
* A failed rollback combined with a review conflict is reported with `rollback: incomplete` but is
  not simulated end to end (forcing `checkout` to fail is not reachable from a fixture).
* `hash-object`-equivalent OIDs are computed for the SHA-1 object format; a SHA-256 repository fails
  closed at ship time.
* D2.1 restrictions, the six tools and Phase C status are untouched.

---

## 18. D5 third review corrections (15 Dec 2026)

### Corrections and root causes

| # | Root cause | Correction |
| :--- | :--- | :--- |
| R16 | The preview ran `git diff` on the worktree while the snapshot read the file separately, so an A → B → A change during the diff produced a preview of B bound to a snapshot of A | The diff is generated from the **captured bytes**: both sides are written as `a/<path>` and `b/<path>` in a scratch directory and diffed with `--no-index --src-prefix= --dst-prefix=`, so the headers are repository-relative and the worktree is never read. The re-read guard was removed because it was the fragile part |
| R17 | `runGitRaw` collapsed non-numeric process codes to exit 1, so a buffer overflow looked like a `--no-index` difference | `GitRawResult.failure` distinguishes `timeout`, `buffer` and `spawn`; `isDiffFailure` rejects any non-null failure, accepts exit 1 only for `--no-index`, and rejects stderr output |
| R18 | `api.ts` reports a transport failure as `ApiClientError(0)`, which the card did not treat as a network failure | `isNetworkFailure()` recognises status 0; the card preserves the confirmed recovery and payload through repeated offline retries |
| R19A | The insert-failure path returned before the checkout, so a recovered retry left the feature branch checked out | `finishShip` verifies the checkout is on the base branch after success and reports a recoverable `record` error (with the PR URL) if it cannot restore it |
| R19B | An unknown push later confirmed absent was refused as "review again" even though the verified commit was preserved locally | The exact recorded commit is re-pushed **only after** the local branch is confirmed to still point at it; a missing local branch or a failed re-push is reported, never a blind retry |
| R20 | `attachPullRequestPr` updated by id and only checked `changes`, so it could overwrite a finalized row | The update targets `id = ? AND pr_number IS NULL`; a missing row, a row holding a different PR, or zero affected rows are failures; the same PR is an idempotent success |
| R21 | Hydration could race the save effect, a delayed response could update another workspace, and stored state was loosely validated | A workspace ref guards writes and delayed responses; stored recovery must have a known stage, a payload with the same branch, and a valid GitHub PR URL; the panel says "Push status unknown" for uncertain pushes and offers stage-specific actions |

### Regression evidence

| Case | Result |
| :--- | :--- |
| A → B → A during review | the diff is generated from the captured bytes (deterministic: worktree holds B, preview describes A) |
| Buffer overflow reported as exit 1 | rejected by `isDiffFailure` |
| Timeout / spawn failure / unexpected exit / stderr | rejected |
| Genuine `--no-index` difference | accepted |
| Status-0 `ApiClientError` | recognised as a network failure |
| Offline retries | confirmed recovery and payload survive |
| Recovered insert failure | checkout back on the default branch; a later unrelated PR succeeds |
| Unknown push then confirmed absent | commit re-pushed after verification, PR finished, base branch restored |
| Attach: missing / finalized / duplicate | throws, throws, idempotent |
| Stored recovery: unknown stage, branch mismatch, non-GitHub link | rejected |
| PR link validation | only `https://github.com/<owner>/<repo>/pull/<n>` renders |

### Results

| Command | Result |
| :--- | :--- |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **263 server + 47 web** |
| `pnpm --filter @mothership/server test:e2e` | **31 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |
| Parser | 47 total, 30 completed, 17 pending, `next_slice` = D6 |

### Remaining limitations

* **No live GitHub verification.** Local bare remotes and a stubbed API only; real PR creation stays deferred to `R2`.
* The A → B → A race is proven at the diff-construction seam, not by driving a concurrent writer through the HTTP endpoint.
* A failed checkout combined with a successful PR is reported as a recoverable `record` error; it is not simulated end to end.
* The browser UI is unit-tested at the pure-helper level (mapping, storage, validation); the rendered states were not driven in a browser this round.
* When the initial database write fails *and* the process restarts, there is no record to recover from — the pushed commit remains on the branch and the operator must review again. This is the documented restart limitation.
* OIDs assume the SHA-1 object format; a SHA-256 repository fails closed.
* D2.1 restrictions, the six tools and Phase C status are untouched.

---

## 19. D5 fourth review corrections (15 Dec 2026)

### Corrections and root causes

| # | Root cause | Correction |
| :--- | :--- | :--- |
| R22 | The captured-preview reader used `path.join(root, path)` and read it without checking where it really pointed | Every reviewed file is `lstat`ed, symlinks are `realpath`ed and must stay inside the repository **and** outside protected paths, and only regular files are read. Escaping, sibling and protected symlinks and special files are refused; tracked deletions are handled without a read |
| R23 | `headContent` returned `null` for every failed `git show`, so an incomplete review still got a snapshot; baselines were read with `HEAD:` and decoded as UTF-8 | The baseline is read from the **captured HEAD** via `ls-tree` + `cat-file` with binary-safe output. Absence is a fact from `ls-tree` and is legitimate only for additions; timeout, buffer, spawn, unexpected exit and non-regular tree entries fail the review. Mode-only changes are synthesized as `old mode` / `new mode` |
| R24 | `finishShip` only looked for *pending* rows, so a retry after a recorded PR inserted a second row | The record is resolved by workspace + branch + commit + snapshot regardless of state; a finalized row is reused and the PR step is skipped. Only the checkout remains on retry, and it is verified |
| R25 | Any absent remote was re-pushed, including a confirmed push whose branch had been deleted | `pushConfirmed` distinguishes an initially unknown push from a confirmed one. Only an unconfirmed push may be re-pushed after verifying the local branch still holds the commit; a confirmed branch that was deleted or moved is a conflict, never recreated or force-pushed. Durable rows are always confirmed |
| R26 | The hydration effect set the workspace ref before the save effect ran, so the save effect could delete stored recovery using the initial empty state | Persistence is gated on `hydratedFor === workspaceId`; a workspace ref still guards delayed responses; labels distinguish "Push status unknown" (uncertain) from "Remote branch moved" and "Branch pushed" (confirmed) |

### Independent regression scenarios

| Scenario | Result |
| :--- | :--- |
| Regular reviewed file | reviewed |
| Symlink escaping the repository / into a sibling / to `.env` | refused (`SANDBOX_VIOLATION`) |
| Tracked file replaced by a FIFO | refused (`CONFLICT`) |
| Valid tracked deletion | reviewed without reading a file |
| Modified or deleted file with an unreadable baseline | review refused (`CONFLICT`) |
| Mode-only change | `old mode` / `new mode` in the preview |
| Valid addition and deletion | reviewed |
| Checkout failure after a recorded PR, then retry | one PR, one row, one commit, base restored, repeated retry idempotent |
| Confirmed push whose branch was deleted | conflict, nothing re-pushed |
| Confirmed push whose branch moved | conflict, remote untouched |
| Restart with a finalized record and a deleted branch | conflict, nothing re-pushed |
| Unknown initial push, then confirmed absent | verified commit re-pushed (existing test retained) |
| Attach: missing / finalized / duplicate | throws / throws / idempotent |

### Results

| Command | Result |
| :--- | :--- |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **277 server + 47 web** |
| `pnpm --filter @mothership/server test:e2e` | **31 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |
| Parser | 47 total, 30 completed, 17 pending, `next_slice` = D6 |

### Remaining limitations

* **No live GitHub verification.** Local bare remotes and a stubbed API only; real PR creation stays deferred to `R2`.
* A tracked symlink inside a repository is refused rather than reviewed (fails closed); repositories that depend on symlinked sources cannot be reviewed until that is designed.
* The R26 hydration gate is enforced in the component and covered by the storage tests; the mounted render (reload, StrictMode remount, workspace switch) was not driven in a browser this round.
* A confirmed push whose branch is deleted cannot be recovered automatically by design; the operator must review again.
* OIDs assume the SHA-1 object format; a SHA-256 repository fails closed.
* D2.1 restrictions, the six tools and Phase C status are untouched.

---

## 20. D5 fifth review corrections (15 Dec 2026)

### Corrections and root causes

| # | Root cause | Correction |
| :--- | :--- | :--- |
| R27 | A pending operation kept `pushConfirmed: false` after an uncertain push was later verified, so a deleted branch was treated as "never pushed" and re-pushed | The pending entry is flipped to confirmed **before** the PR step on a remote match, and immediately after a verified re-push. It is never set back to false. A confirmed branch that disappears is a `409` requiring a fresh review; a different remote commit never authorises a re-push |
| R28 | The success link was bound to `diff?.snapshot_id`, which is null after a recovery on a clean tree, so a new review never cleared it and `Commit & Open PR` never returned | Success is bound to the **submitted `payload.snapshot_id`** for both initial shipping and recovery; `shouldClearShipped()` clears it when a different review appears |

### Regression evidence

| Scenario | Result |
| :--- | :--- |
| Unknown push → remote matches → PR fails → branch deleted → retry | `409`, nothing re-pushed, no PR |
| Unknown push → verified re-push → PR fails → branch deleted → retry | `409`, nothing re-pushed, no PR |
| Existing unknown-then-absent recovery | still re-pushes the verified commit (unchanged) |
| Mutation: remove the confirmed transition before the PR step | the first sequence fails (`expected CONFLICT`) |
| Mutation: remove the transition after a verified re-push | covered by the same single transition; the outer assignment is load-bearing for both |
| Success bound to the submitted snapshot | a new snapshot clears the link (`shouldClearShipped` true) |
| Same snapshot | link preserved (false) |
| No success, or no new review | no change (false) |

### Results

| Command | Result |
| :--- | :--- |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **279 server + 51 web** |
| `pnpm --filter @mothership/server test:e2e` | **31 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |
| Parser | 47 total, 30 completed, 17 pending, `next_slice` = D6 |

### Remaining limitations

* **No live GitHub verification.** Local bare remotes and a stubbed API only; real PR creation stays deferred to `R2`.
* R28 is covered at the rule and wiring level; the mounted StrictMode sequence (restore → retry → new diff → button returns) was not re-driven in a browser this round.
* A confirmed push whose branch is deleted still requires a fresh review by design.
* D2.1 restrictions, the six tools and Phase C status are untouched.

---

## 21. D5 R27 follow-up — conflicted operations (15 Dec 2026)

### Root cause

The pending operation only knew "confirmed" or not. A `different` remote outcome
(the branch already held another commit) left it unconfirmed, so once that branch
was deleted a later submission of the same request saw "absent + not confirmed"
and re-pushed automatically — even though the server had already answered
`retryable: false`.

### Correction

The boolean became an explicit state on the pending operation:

| State | Meaning | Automatic re-push |
| :--- | :--- | :--- |
| `unknown` | the initial push outcome was never determined | allowed, after verified absence |
| `confirmed` | the remote held our commit | never (a later absence means deletion) |
| `conflicted` | the remote held a **different** commit | never, permanently |

Transitions only move forward: `unknown → confirmed` on a match or a verified
re-push, `unknown → conflicted` on a different remote commit. A subsequent absent
remote never turns a conflicted operation back into an uncertain one. The rule is
enforced server-side; the client's `retryable` flag plays no part.

### Regression evidence

| Scenario | Result |
| :--- | :--- |
| Initial push rejected by a different remote commit → branch deleted → same request | `409` non-retryable, **zero** pushes, branch stays absent, no PR, **zero** records |
| Unknown push → retry observes a different commit → branch deleted → same request | `409` non-retryable, zero pushes, branch stays absent, no PR |
| Existing unknown-then-absent recovery | still re-pushes the verified commit |
| Mutation: remove the conflicted guard | both sequences fail (`expected undefined to be 'CONFLICT'` — the retry succeeded and re-pushed) |

### Results

| Command | Result |
| :--- | :--- |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **281 server + 51 web** |
| `pnpm --filter @mothership/server test:e2e` | **31 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |
| Parser | 47 total, 30 completed, 17 pending, `next_slice` = D6 |

### Remaining limitations

* **No live GitHub verification.** Local bare remotes and a stubbed API only.
* A conflicted operation requires a fresh review; the local commit and operator
  work are preserved on the branch.
* Nothing is force-pushed, and a conflicting remote commit is never overwritten.
* D2.1 restrictions, the six tools, the migration and Phase C status are untouched.

---

## 22. D5 R27 follow-up — conflicted guard before reconciliation (15 Dec 2026)

### Root cause

The conflicted state was only consulted *after* the remote was reconciled. Two
paths therefore escaped it:

* a conflicted operation whose remote became **unreachable** was classified as
  `unknown` and answered `retryable: true`;
* a conflicted operation whose remote later **matched** our commit fell through
  to pull-request creation.

### Correction

An early server-side guard runs immediately after the pending operation is
matched to the request, **before** `resolveRemoteOutcome`. A `conflicted`
operation always returns `409` with `retryable: false` and requires a fresh
review, whatever the remote looks like now. `unknown` and `confirmed` behaviour
is unchanged.

### Regression evidence

| Scenario | Result |
| :--- | :--- |
| Conflicted → remote unreachable | `409` `retryable: false` (previously `true`), zero pushes, zero PRs |
| Conflicted → remote forced onto our commit | `409` `retryable: false`, zero PR creation attempts, zero records |
| Mutation: disable the guard | both sequences fail (the offline case becomes retryable; the matching case creates a PR) |
| Unknown and confirmed recovery | unchanged (existing tests still pass) |

### Results

| Command | Result |
| :--- | :--- |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **283 server + 51 web** |
| `pnpm --filter @mothership/server test:e2e` | **31 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |
| Parser | 47 total, 30 completed, 17 pending, `next_slice` = D6 |

### Remaining limitations

* **No live GitHub verification.** Local bare remotes and a stubbed API only.
* A conflicted operation requires a fresh review; the local commit and operator
  work are preserved.
* Nothing is force-pushed by the application, and a conflicting remote commit is
  never overwritten.
* D2.1 restrictions, the six tools, the migration and Phase C status are untouched.

---

## 23. D6 — completed-step usage and configured limits (15 Dec 2026)

### Root causes

| # | Root cause | Correction |
| :--- | :--- | :--- |
| 1 | `finalise` was called with `inputTokens: 0, outputTokens: 0` from both the abort listener and `onError`. `streamText` only reports `totalUsage` when a turn finishes, so a cancelled or failed turn recorded zeros and discarded every token its finished steps had already spent | `createUsageMeter()` accumulates each finished step in `onStepFinish`, and the abort and error paths finalise from that meter. The run row and the session totals both come from it |
| 2 | The aggregate and the per-step figures were separate sources, so adding them would double count | The meter is the only accumulator. `onFinish` records the aggregate **only when no step reported usage**, never on top of real steps |
| 3 | `prompts.ts` hardcoded `60s timeout` in the tool contract and in `runCommandToolDescription`, while `run_command` enforces `config.runCommandTimeoutMs` | Both quote `commandTimeoutSeconds`, derived from the configured timeout. A deployment set to 45 s or 600 s now tells the model the truth |
| 4 | `cost_usd` is `NOT NULL DEFAULT 0.0`, so the deferred calculation stored `0` and the drawer rendered `$0.00` — asserting a cost the server cannot support | `costReport()` reports `cost_usd: null` with `cost_status: 'unavailable'` while `MODEL_PRICING_DEFERRED` is set, and a genuine zero once priced. `toRunDto` applies it to runs, `toSessionDto` to sessions, and `formatCost()` renders "unavailable" rather than `$0.00`. Full pricing calculations stay deferred |

### Regression evidence

| Scenario | Result |
| :--- | :--- |
| Successful single-step run | 40 / 8 recorded, context 48 |
| Successful multi-step run | 250 / 30 — exactly the sum, never 500 / 60 |
| Cancellation after a completed step | `aborted`, 100 / 10 kept |
| Upstream failure after a completed step | `failed` + `UPSTREAM_ERROR`, 120 / 12 kept |
| Cancellation before any usage | `aborted`, 0 / 0 / context 0 |
| Partial usage metadata (completion only) | input 0, output 7, no `NaN` |
| Missing / negative / fractional counts | clamped to non-negative integers (unit) |
| Aggregate passed as a fallback | totals unchanged, no double count (unit) |
| Default 60 s timeout | prompt and `run_command` description both state `60s timeout` (e2e) |
| Custom 45 s and 600 s timeouts | stated verbatim, default absent (unit) |
| Disabled shell | no timeout advertised at all (unit); the existing D2.1 e2e still passes |
| Cost while pricing is deferred | `session.total_cost_usd` and `runs[0].cost_usd` are `null`, `cost_status` `unavailable`, while the stored column still holds `0` |
| Genuine zero once priced | `cost_usd: 0`, `cost_status: 'known'`, rendered `$0.00` (unit) |
| Mutation: zeroed abort/error finalisers | cancellation and failure tests fail (`expected +0 to be 100` / `120`) |
| Mutation: aggregate recorded on top of steps | single-step, multi-step and partial tests fail (80 vs 40, 500 vs 250, 14 vs 7) |
| Mutation: hardcoded 60 s in the prompt | custom-timeout tests fail |
| Mutation: `MODEL_PRICING_DEFERRED = false` | cost tests fail (`expected +0 to be null`) |

### Results

| Command | Result |
| :--- | :--- |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **301 server + 54 web** |
| `pnpm --filter @mothership/server test:e2e` | **39 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |
| Parser | 47 total, 31 completed, 16 pending, `next_slice` = E1 |

### Remaining limitations

* **No live provider verification.** Usage is exercised against a scripted local
  provider that emits OpenAI-compatible usage chunks; a provider that reports no
  usage at all still records zeros, which is honest but not measurable.
* Cost is reported as unavailable everywhere because no price table exists. The
  `cost_usd` column still stores `0`, so a direct database read cannot tell
  "not calculated" from "free" — only the API carries the distinction.
* `context_tokens` for a cancelled run describes the last **finished** step, so a
  cancelled turn does not show the partial window of the step that was cut.
* The D6 e2e tests act as separate client IPs because the chat limiter is 30
  requests per minute per client; that is test isolation, not a bypass.
* D2.1 restrictions, the six-tool architecture, the D5 migration and Phase C are
  untouched.

---

## 24. D6 final corrections — usage shapes, occupancy and cost (15 Dec 2026)

### Root causes

| # | Root cause | Correction |
| :--- | :--- | :--- |
| R1a | The meter only read `inputTokens`/`outputTokens`, so a provider that reports `total_tokens` alone (a gateway that omits the split) contributed nothing, and the session total silently lost the turn | `StepUsageLike` gained `totalTokens`. A step's **consumption** is the breakdown when it is complete, otherwise the reported total. `input_tokens`/`output_tokens` still carry only what was reported — no split is invented |
| R1b | `record()` counted every callback, including an empty one, as a reported step. That invented a zero **and** suppressed the aggregate fallback | A step counts only when at least one field carries a finite number. An explicitly reported `0` still counts; `{}` and `undefined` do not |
| R1c | The session total was `inputTokens + outputTokens`, so a total-only turn added nothing | The meter accumulates `totalTokens` (consumption) and `addSessionUsage` uses it. Steps are the only accumulator, so the aggregate is never added on top |
| R2 | `contextTokens` was a number defaulting to the input+output sum, so an unknown window became `0` (a measured empty context) and the aggregate fallback could substitute cumulative consumption | `UsageTotals.contextTokens` is `number | null`. It is derived only from the last step's **complete** input/output breakdown; a partial breakdown yields `null`, an explicit `0/0` yields `0`, and the aggregate fallback always yields `null` because an aggregate is cumulative. The nullable `runs.context_tokens` column already supports this |
| R3 | `costReport` returned `0`/`known` for `null`, `undefined`, `NaN`, `Infinity` and negative values, turning a corrupt figure into a confident free run | With pricing available, anything that is not a finite non-negative number is `null`/`unavailable`. A genuine `0` stays `0`/`known`, positive values pass through, and `-0` is normalised to `0` |

### Regression evidence

| Scenario | Result |
| :--- | :--- |
| Provider reports only `total_tokens: 93` | run `0 / 0`, `context_tokens` `null`, session total `93` (unit + e2e) |
| Empty step callback, then a valid aggregate | aggregate applied (`80 / 12`), not suppressed (unit) |
| Completely missing usage (`usage: null`) | run completes, `0 / 0`, `context_tokens` `null`, session `0` (e2e) |
| Completion-only / input-only | `0 / 7` and `20 / 0`, `context_tokens` `null`, session `7` / `20` (e2e) |
| Explicitly reported zero | `0 / 0`, `context_tokens` **`0`** — a known window, not unavailable (unit + e2e) |
| Multiple steps with partial metadata | `100 / 17`, consumption `210`, window `null` because the last step had no breakdown (unit) |
| Cancellation after total-only usage | `aborted`, `0 / 0`, window `null`, session `93` (e2e) |
| Upstream failure after total-only usage | `failed`, `0 / 0`, window `null`, session `93` (e2e) |
| No double counting | two-step run `280` = run `input+output`; a second total-only run adds `93` once (`373`) (e2e) |
| Session detail vs export | identical `total_tokens`, `total_cost_usd` and every run field (e2e) |
| Cost: missing, `NaN`, `Infinity`, negative | `null` / `unavailable` (unit) |
| Cost: genuine zero / positive | `0` / `known` / `$0.00` and the value preserved; `-0` normalised (unit) |
| Mutation A: empty callback counts as reported | empty-callback and aggregate-fallback tests fail |
| Mutation B: cumulative total used as occupancy | multi-step (`510` vs `230`), total-only and partial-breakdown tests fail |
| Mutation C: `total_tokens` ignored | total-only unit tests and all three total-only e2e tests fail (`expected +0 to be 93`) |
| Mutation D: corrupt cost reported as a known zero | `expected { cost_usd: +0, cost_status: 'known' } to deeply equal { cost_usd: null, … }` |

### Results

| Command | Result |
| :--- | :--- |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **308 server + 54 web** |
| `pnpm --filter @mothership/server test:e2e` | **48 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |
| Parser | 47 total, 31 completed, 16 pending, `next_slice` = E1 |

### Remaining limitations

* **No live provider verification.** Usage shapes are exercised against a
  scripted local provider that emits OpenAI-compatible chunks; a real gateway
  that reports `total_tokens` alone is modelled, not contacted.
* A total-only run records `0 / 0` on the run row, because the `runs` table has
  no total column and inventing a split is forbidden. The consumption survives in
  the session total, so a per-run token figure is unavailable for that shape.
* `context_tokens` stays `null` for a total-only provider, so the Context Ring
  reads "unavailable" rather than showing a number it cannot support.
* Cost is still reported as unavailable everywhere because `MODEL_PRICING_DEFERRED`
  remains enabled and no price table exists.
* D2.1 restrictions, the six-tool architecture, the D5 shipping behaviour, the
  D5 migration and Phase C are untouched.

---

## 25. D6 final review — stale occupancy and the aggregate fallback (15 Dec 2026)

### Root causes

| # | Root cause | Correction |
| :--- | :--- | :--- |
| R2a | `record()` returned early on an empty callback **before** touching `contextTokens`, so an earlier step's window survived a later step that reported nothing. The ring then described a request that was no longer the latest one | An empty callback now sets `contextTokens = null` before returning. The step counter and every accumulated figure — input, output, cache, consumption — are untouched |
| R2b | `onFinish` recorded `totalUsage ?? usage` as a synthetic step and then called `totals()` with no argument, which made an aggregate-only run depend on the meter's fallback path being reachable through `record()` | `onFinish` passes the aggregate straight to `totals(totalUsage ?? usage)`. `totals(fallback)` already consumes it only when no step reported, and never derives occupancy from a cumulative aggregate. Abort and error finalisers are unchanged |

### Regression evidence

| Scenario | Result |
| :--- | :--- |
| Step 1 `100 / 10`, step 2 empty object | consumption `110`, `contextTokens` `null`, `steps` 1 (unit) |
| Step 1 `100 / 10`, step 2 omitted usage | consumption `110`, `contextTokens` `null`, cache preserved (unit) |
| Step 1 `100 / 10`, step 2 all-`undefined` fields | `contextTokens` `null`, consumption `110` (unit) |
| A real step after the cleared window | window restored (`33`), consumption `143`, `steps` 2 (unit) |
| **Real SDK**, final step with an omitted usage chunk | run `100 / 10`, `context_tokens` `null`, session `110` (e2e) |
| **Real SDK**, final step with an empty usage object | run `100 / 10`, `context_tokens` `null`, session `110` (e2e) |
| **Orchestrator wiring**: empty step callback, aggregate `80 / 12` | `addSessionUsage(session, 92, 0)`, `input_tokens` 80, `output_tokens` 12, `context_tokens` `null` |
| **Orchestrator wiring**: no step callback, aggregate `80 / 12` | consumption `92`, `context_tokens` `null` |
| **Orchestrator wiring**: step `100 / 10`, aggregate `180 / 22` | run stays `100 / 10`, window `110`, session `110` — the aggregate is not added |
| **Orchestrator wiring**: steps `100 / 10` + `150 / 20`, aggregate `250 / 30` | run `250 / 30`, window `170`, session `280` |
| **Orchestrator wiring**: step `100 / 10` then an empty step | window `null`, consumption `110` |
| Mutation E: empty callback returns before clearing | three meter tests, the wiring test and both e2e cases fail (`expected 110 to be null`) |
| Mutation F: aggregate fallback dropped in `onFinish` | both aggregate wiring tests fail (`expected last "spy" call to have been called with [ 'sess-usage', 92, +0 ]`) |

The wiring tests drive the orchestrator's real `onStepFinish`/`onFinish` callbacks
with `streamText` stubbed; the meter, finaliser, prompt builder and cost reporting
are the production modules.

### Results

| Command | Result |
| :--- | :--- |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **317 server + 54 web** |
| `pnpm --filter @mothership/server test:e2e` | **50 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |
| Parser | 47 total, 31 completed, 16 pending, `next_slice` = E1 |

### Remaining limitations

* **No live provider verification.** The empty-final-step cases are driven through
  the real SDK against the scripted provider, but a real gateway that omits the
  usage chunk for the last step is modelled, not contacted.
* An empty final step now reports "unavailable" for the Context Ring even when an
  earlier step in the same run had a known window. That is the honest answer —
  the ring describes the latest request — but it means a provider that drops the
  final usage chunk never fills the ring for that run.
* The aggregate fallback still cannot produce occupancy, by design: a cumulative
  total is never a window. Aggregate-only providers therefore report
  `context_tokens: null`.
* R1 and R3 behaviour is unchanged and still covered by §24.
* D2.1 restrictions, the six-tool architecture, the D5 shipping behaviour, the
  D5 migration and Phase C are untouched.

---

## 26. E1 — theme foundation and appearance contract (15 Dec 2026)

### Pre-implementation audit

* Both themes define the **complete** shadcn set (26 tokens), the project
  extensions (14 tokens) and a per-theme `color-scheme`. The only theme-specific
  omission is `--radius`, which is theme-independent and correctly declared once
  on `:root`. Nothing inherits a dark-only value.
* One project alias was **broken**: `cherry-border` was used by the D5-R22 error
  strip (`border-cherry-border`) but never mapped, so that border silently
  rendered nothing. It is now mapped to `--primary`, matching the rest of the
  cherry family, and documented in `DESIGN.md` §2.5.
* `apps/web/index.html` ships `class="dark"` and contains no
  `prefers-color-scheme`, so **dark is the first-visit default even when the
  operating system prefers light**, and no script runs before paint.
* Fonts are bundled locally (`@fontsource-variable/public-sans`,
  `@fontsource/jetbrains-mono`) and resolved as `"Public Sans Variable",
  ui-sans-serif, …` in the browser. Inter is an installed package but is not the
  UI font (see discrepancies).
* All surfaces stay opaque: no `backdrop-blur`, no alpha in `--background`,
  `--card`, `--popover`, `--sidebar` or `--muted`, verified both in source and in
  the computed styles.

### Source-of-truth discrepancies (awaiting an explicit decision)

1. **Accent palette.** `PRD.md` §103–107 specifies Cherry Royal Dark Red
   (`#8e132d`) and Royal Dark Blue (`#15233d` / `#254173` / `#7ba7f0`). The
   shipped `DESIGN.md` §2 and `index.css` use the shadcn `ui-sdk-luma` preset — a
   neutral OKLCH ramp, one red accent, and `royal*` aliases mapped to neutral
   tokens. **Corrected in §27:** this entry originally claimed `DESIGN.md`
   outranks `PRD.md` for design tokens. That is wrong — the hierarchy is
   `PRD.md` > `DESIGN.md` > `ARCHITECTURE.md` > `docs/DATABASE.md` >
   `docs/API.md`, and the operator has since approved restoring the PRD palette.
   The audit was right to stop and ask; the stated priority was not.
2. **UI font.** `AGENTS.md` says `Inter`; `DESIGN.md` §3 and the shipped code use
   `Public Sans Variable` (Inter is installed but unused). Swapping the UI font
   changes the typography of every screen, so it was left alone.

A third conflict was found and **not** resolved silently: four measured contrast
findings require changing token values that `DESIGN.md` documents verbatim.
Per `AGENTS.md` §3 they are reported in `DESIGN.md` §2.7 and below, and the
affected values are untouched pending a decision.

### Changes

| File | Change |
| :--- | :--- |
| `apps/web/src/index.css` | Added the missing `--color-cherry-border` mapping. No colour value was changed |
| `DESIGN.md` §2.3 | Completed the light token table from 9 rows to the full 30, with measured contrast per pairing |
| `DESIGN.md` §2.6 | New: the Dark / Light / System appearance contract |
| `DESIGN.md` §2.7 | New: the measured contrast gaps that need an approved value |
| `apps/web/src/lib/__tests__/theme-tokens.test.ts` | New: 8 tests pinning the contract for E2/E3 |

### Measured contrast

Computed from the resolved sRGB values (OKLCH → linear sRGB, WCAG 2.x relative
luminance), with alpha composited over the actual background. Screenshots in
`/tmp/opencode/e1/*.png` (not committed).

| Pairing | Light | Dark | Required |
| :--- | ---: | ---: | ---: |
| Body text on background | `19.71:1` | `19.00:1` | 4.5 |
| Secondary text on background | `4.61:1` | `8.07:1` | 4.5 |
| Secondary text on card | `4.61:1` | `7.11:1` | 4.5 |
| Popover text | `19.71:1` | `16.74:1` | 4.5 |
| Primary button text | `5.51:1` (token) / `6.06:1` (white) | `7.20:1` / `7.92:1` | 4.5 |
| Primary hover text (white on `--sidebar-primary`) | `4.51:1` | **`3.76:1`** | 4.5 |
| Secondary and accent button text | `16.11:1` / `15.61:1` | `14.26:1` / `14.25:1` | 4.5 |
| Sidebar text | `19.00:1` | `17.09:1` | 4.5 |
| Secondary text on sidebar | **`4.45:1`** | `7.26:1` | 4.5 |
| Success / warning / error text | `5.60` / `4.98` / `5.76` | `8.04` / `7.56` / `6.41` | 4.5 |
| Diff addition / deletion text | `5.60:1` / `7.08:1` | `8.04:1` / `4.50:1` | 4.5 |
| Focus ring token on background | **`2.44:1`** | `4.27:1` | 3.0 |
| Interactive border (`--input`) on card | **`1.25:1`** | `3.46:1` | 3.0 |
| Focus ring as the primitives paint it (30% alpha) | **`1.22:1`** | **`1.98:1`** | 3.0 |
| Decorative `--text-muted` (informational) | `3.22:1` | `4.27:1` | — |

### Browser verification

Real Chromium through the connected browser, against the real dev stack
(`apps/server` on port 3200, Vite on 5174, isolated DATA_DIR/WORKSPACES_DIR, a
seeded fixture repository with uncommitted changes). The user's own stack on
3000/5173 was left untouched.

| Check | Dark | Light |
| :--- | :--- | :--- |
| First visit renders dark | `class="dark"`, `color-scheme: dark` | — (unchanged by the OS preference) |
| Theme switched by toggling the root class | — | `color-scheme: light`, all tokens resolve |
| Login screen | solid canvas, dark card, cherry primary, ring visible | white canvas, hairline card, cherry primary |
| Workspace shell, sidebar, composer | correct surfaces, semantic colours | correct |
| Chat messages, tool cards | correct | correct |
| Diff viewer | additions/deletions resolve | correct |
| Context drawer | "Total Cost: unavailable" (D6) | correct |
| VPS Files drawer | correct | correct |
| Provider & Model dialog | opaque black backdrop, no blur | opaque white backdrop, no blur |
| Focus indicator | `--ring` at 30% alpha (see §2.7) | same |
| Console | no errors or warnings | no errors or warnings |

At a 390 px viewport the layout does not reflow (the 240 px sidebar stays fixed
and the canvas is pushed out). That is a pre-existing responsive gap, documented
for E3 rather than fixed here.

### Verification

| Command | Result |
| :--- | :--- |
| `pnpm --filter @mothership/web test` | **62 passed** |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **317 server + 62 web** |
| `pnpm --filter @mothership/server test:e2e` | **50 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |
| Parser | 47 total, 31 completed, 16 pending, `next_slice` = **E1** |

### Why E1 is not ticked in PLAN.md

E1's acceptance includes the §7 focus-ring and boundary rules, and four token
pairs are below them. The corrections are one-line value changes, but each value
is documented verbatim in `DESIGN.md`, and `AGENTS.md` §3 forbids overriding a
source-of-truth value without an explicit decision. The checkbox stays
unchecked and the parser stays at **31 completed / next_slice E1** until the
values are approved; the theme definitions, the contract and the tests are in
place.

### Deferred observations (E2 / E3 / E4)

* **E2** — no runtime exists yet: no `localStorage` preference, no pre-paint
  bootstrap, no OS listener. `index.html` and `main.tsx` are untouched.
* **E3** — the primitives paint the focus ring at 30% alpha and suppress the
  global outline (`outline-none` + `focus-visible:ring-ring/30`); the "assistant"
  role label in the raw message log is cherry where a text role would do; the
  light backdrop is the canvas colour, so dialogs separate only by border and
  shadow; the 390 px layout does not reflow.
* **E4** — no appearance selector exists.

---

## 27. E1 — approved brand restoration and token accessibility (15 Dec 2026)

### Approved decisions

1. **Source-of-truth priority is `PRD.md` > `DESIGN.md` > `ARCHITECTURE.md` >
   `docs/DATABASE.md` > `docs/API.md`.** The claim in §26 that `DESIGN.md` ranks
   above `PRD.md` was inaccurate and is corrected there.
2. **The shadcn `ui-sdk-luma` foundation stays** — component architecture,
   Tailwind 4 integration, custom properties, alias architecture, radius and
   spacing, layout and interaction patterns. No regeneration, no second preset.
3. **PRD Cherry Royal Dark Red is restored** — `#8E132D` primary, `#A81837`
   hover, `#E85A76` accent text.
4. **PRD Royal Dark Blue is restored as a dedicated semantic accent** —
   `#15233D` surface, `#254173` border, `#7BA7F0` text, for tool badges,
   permission indicators, `/next` and plan indicators. Chrome stays neutral.
5. **Typography is restored** — Inter for UI, JetBrains Mono for code, both
   local.
6. **Targeted accessibility variants are approved** for roles a brand colour
   cannot serve.

### Root causes and corrections

| # | Root cause | Correction |
| :--- | :--- | :--- |
| R1 | The theme shipped the preset's neutral ramp with a single red accent; `royal*` aliases resolved to `secondary`/`border`/`muted-foreground`, so the PRD identity was absent | Surfaces moved to the PRD charcoal values, cherry restored as primary, and `--royal-surface` / `--royal-border` / `--royal-text` added as dedicated tokens with the aliases remapped |
| R2 | Four token pairs were below their thresholds, and the light ring/boundary were preset greys | Ring, boundary and muted-foreground re-derived from measurement in both themes; the brand reds turned out to pass in both themes unchanged |
| R2a | The earlier audit reported the dark boundary at `3.46:1`, the reviewer at `1.59:1` | The audit composited alpha in **linear light**; CSS composites in **sRGB**. Recomputing in sRGB reproduces `1.58:1`. The helper now composites in sRGB and a test pins the reference pair |
| R2b | `--input` is both the boundary role and the `bg-input/50` fill used by the generated primitives | Split into `--input` (fill tint) and `--input-border` (boundary, mapped to `line-strong`). Setting the boundary value on the fill would drop the placeholder to `2.59:1` light / `4.00:1` dark — measured, not assumed |
| R3 | `--font-sans` was `'Public Sans Variable'` and the entry imported it, while `PRD.md`/`AGENTS.md`/`DESIGN.md` specify Inter | `main.tsx` imports Inter 400/500/600 and JetBrains Mono 400/600 from `@fontsource`; `--font-sans` is `'Inter'`. No package, lockfile or CSP change |
| R4 | No automated contrast guard existed, so a token could regress silently | `apps/web/src/lib/theme-contrast.ts` (OKLCH/HEX → sRGB, sRGB compositing, WCAG luminance) plus the assertions in `theme-tokens.test.ts` |
| R5 | `DESIGN.md` described preset values as verbatim, used single-accent wording that contradicted PRD, and carried an active gap list that no longer applied | §1–§3 and §7 rewritten; §2.7 now records resolved outcomes and keeps only genuine component-level gaps |
| R6 | `@theme inline` mapped `--color-line-strong` but not `--color-input-border`, so the `border-input-border` utility that §2.7/§5.2 tell E3 to adopt would not be generated at all | Added `--color-input-border: var(--input-border)` beside `--color-input`; `line-strong` still maps to the same token. A test asserts the mapping, and removing it fails that test |
| R7 | §2.4 still specified the diff lines as literal `#0F2920`/`#34D399` for additions and `--secondary`/`--muted-foreground` for hunk headers, contradicting §2.1, §2.2, §2.7, `DiffViewerCard.tsx` and the contrast matrix | §2.4 now specifies `--success-bg`/`--success-text` for additions, `--primary-surface`/`--primary-text` for deletions and `--royal-surface`/`--royal-text` for hunk headers, identical in both themes |

### Final token mappings

| Role | Dark | Light |
| :--- | :--- | :--- |
| `--background` | `#0A0B0D` | `#FFFFFF` |
| `--sidebar` | `#111215` | `oklch(0.985 0.002 197.1)` |
| `--card` / `--popover` | `#16181D` | `#FFFFFF` |
| `--muted` / `--accent` / `--secondary` | `#1C1F26` | `oklch(0.963 0.002 197.1)` |
| `--border` | `#23262E` | `oklch(0.905 0.005 214.3)` |
| `--input` (fill) | `#2A2E36` | `oklch(0.945 0.003 214)` |
| `--input-border` | `oklch(0.56 0.021 213.5)` | `oklch(0.55 0.01 214)` |
| `--ring` / `--sidebar-ring` | `#8B939D` | `oklch(0.45 0.02 214)` |
| `--foreground` | `#F2F4F7` | `oklch(0.148 0.004 228.8)` |
| `--muted-foreground` | `#A3AAB4` | `oklch(0.535 0.02 213)` |
| `--primary` / `--sidebar-primary` | `#8E132D` / `#A81837` | `#8E132D` / `#A81837` |
| `--primary-surface` / `--primary-text` | `#2B1219` / `#E85A76` | `#FDF0F3` / `#8E132D` |
| `--royal-surface` / `--royal-border` / `--royal-text` | `#15233D` / `#254173` / `#7BA7F0` | `#EAF1FC` / `#93B2E8` / `#1C4A8C` |

### Before and after, measured

| Pair | Before | After | Minimum |
| :--- | ---: | ---: | ---: |
| Light focus ring / background | `2.44:1` | `7.38:1` | 3 |
| Light focus ring / sidebar | `2.34:1` | `7.07:1` | 3 |
| Light interactive boundary / card | `1.25:1` | `4.83:1` | 3 |
| Dark interactive boundary / card | `1.58:1` | `3.85:1` | 3 |
| Dark interactive boundary / background | `1.48:1` | `4.27:1` | 3 |
| Light secondary text / sidebar | `4.45:1` | `4.91:1` | 4.5 |
| Light secondary text / muted | `4.15:1` | `4.61:1` | 4.5 |
| Light diff hunk header | `4.19:1` | `7.68:1` | 4.5 |
| Dark primary hover / white text | `3.76:1` | `7.37:1` | 4.5 |
| Light primary hover / foreground | `4.10:1` | `7.37:1` | 4.5 |
| White on cherry primary (both themes) | `6.06:1` | `9.21:1` | 4.5 |
| Royal text on royal surface | `4.10:1` (neutral) | `6.44:1` dark / `7.68:1` light | 4.5 |
| Body text on background | `19.71 / 19.00` | `19.71 / 17.87` | 4.5 |
| Secondary text on card | `4.61 / 7.11` | `5.13 / 7.58` | 4.5 |
| Success / warning / error | unchanged | `5.60 / 4.98 / 5.76` light, `8.04 / 7.56 / 6.41` dark | 4.5 |

Calculation method: the declared OKLCH or HEX value is converted to sRGB, alpha is
composited over the actual background **in sRGB**, WCAG relative luminance is
computed from that, and the ratio is `(L1 + 0.05) / (L2 + 0.05)`. Validated
against the reference pairs `#000`/`#fff` = `21.00:1` and identical colours =
`1.00:1`, and against the known translucent case `oklch(1 0 0 / 15%)` over
`#16181D` = `1.58:1`.

### Automated tests

`apps/web/src/lib/__tests__/theme-tokens.test.ts`:

1. Both themes declare all 27 shadcn tokens and all 16 project tokens.
2. Every declared colour token resolves (radius and shadows excluded).
3. Every `--color-*` alias resolves in both themes.
4. Royal maps to dedicated tokens and the dark values are real hex brand values.
5. `line-strong` **and** `input-border` map to `--input-border`, and the boundary
   is a different token from the fill.
6. `cherry-border` still maps to `--primary`.
7. The cherry identity is `#8E132D` / `#A81837` / `#E85A76`.
8. Neutral `secondary`/`muted`/`accent`/`card`/`background` stay within 0.06
   channel spread, which excludes a royal surface (0.16).
9. `color-scheme` is declared per theme; dark is the markup default and no
   `prefers-color-scheme` appears in the markup.
10. Surfaces are opaque and no `backdrop-blur` exists.
11. Inter and JetBrains Mono are declared and imported from `@fontsource`, with
    no external font origin.
12. **59** token-level contrast pairs across both themes (30 light, 29 dark —
    counted from `CONTRAST_MATRIX` itself), including text on
    background/card/muted/sidebar, popover text, primary and hover buttons,
    secondary and accent buttons, cherry and royal roles, the semantic families,
    all three diff line kinds, focus rings and interactive boundaries.
13. Placeholder text stays >= `4.5:1` on the composited `bg-input/50` fill.
14. Unsupported colour formats return `null` instead of passing.

### Mutation evidence

Each mutation was applied to `index.css`, the suite was run, and the file was
restored (verified by grep).

| Mutation | Result |
| :--- | :--- |
| Light ring reverted to `oklch(0.723 0.014 214.4)` | 4 failures — `light ring on background = 2.442:1, needs 3:1` |
| Dark boundary reverted to `oklch(1 0 0 / 15%)` | 2 failures — `dark input-border on card = 1.576:1, needs 3:1` |
| Light muted foreground set to the rejected `oklch(0.545 0.02 213)` | 1 failure — `light muted-foreground on muted = 4.417:1, needs 4.5:1` |
| `--royal-text` removed from the dark theme | 4 failures — missing token, unresolved alias, empty value, undeclared contrast token |
| `--color-royal` remapped to `--secondary` | 1 failure — `expected '--secondary' to be '--royal-surface'` |
| `--font-sans` reverted to `'Public Sans Variable'` | 1 failure — typography contract |
| `--color-input-border` removed from `@theme inline` | 1 failure — `expected undefined to be '--input-border'` |

### Browser verification

Real Chromium against an isolated stack (server `:3200`, Vite `:5174`, separate
`DATA_DIR`/`WORKSPACES_DIR`, seeded fixture repository). The operator's stack on
`:5173` was left untouched. Themes were switched by toggling the root class only;
no E2 code exists.

| Check | Result |
| :--- | :--- |
| Font resolution | `getComputedStyle(body).fontFamily` = `Inter, ui-sans-serif, …`; `document.fonts.check('12px "Inter"')` and `('12px "JetBrains Mono"')` both `true`; no external font request in the console |
| Dark default | `class="dark"`, `color-scheme: dark`, body `rgb(10, 11, 13)` |
| Light | `color-scheme: light`, body `rgb(255, 255, 255)` |
| Cherry identity | primary button `rgb(142, 19, 45)`; light primary hover `#A81837` |
| Royal accent | tool badge and diff hunk header `rgb(21, 35, 61)` / `rgb(123, 167, 240)` dark, `rgb(234, 241, 252)` / `rgb(28, 74, 140)` light |
| Neutral chrome | sidebar, cards, composer and secondary surfaces stay charcoal/white; blue appears only on badges, the permission pill, `/next`, hunk headers and the reasoning-effort selection |
| Dialog | light `rgb(255,255,255)` on an opaque white backdrop, `backdropFilter: none`, no blur |
| Composer | white in light, border `oklch(0.535 0.02 213)` — the new muted foreground |
| Focus indicator | measured `outline: none/2px/oklch(0.45 0.02 214)` with the painted ring at `oklab(0.45 … / 0.3)`; the 30% alpha composites to `1.59:1` light / `1.63:1` dark — the recorded E3 defect, not a token failure |
| Console | 0 errors, 0 warnings across both themes |
| 390 px viewport | sidebar `240px`, canvas `150px`, no page-level horizontal scroll, Send button outside the viewport — the E3 defect, measured |
| Typography regressions | none observed; no clipping in the top bar, sidebar, composer, cards or drawers at 1280×800 and 1880×899 |

Screenshots (outside the repository): `/tmp/opencode/e1/v2-login-dark.png`,
`v2-login-light.png`, `v2-workspace-dark.png`, `v2-workspace-light.png`,
`v2-drawer-light.png`, `v2-dialog-light.png`, `v2-mobile-dark.png`,
`v2-mobile-light.png`.

### Verification

| Command | Result |
| :--- | :--- |
| `pnpm --filter @mothership/web test` | **131 passed** |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **317 server + 131 web** |
| `pnpm --filter @mothership/server test:e2e` | **50 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |
| Parser | 47 total, 32 completed, 15 pending, `next_slice` = E2 |

### Remaining work

* **E2** — no runtime yet: no stored preference, no pre-paint bootstrap, no OS
  listener. `index.html` is unchanged.
* **E3** — the component-level findings in `DESIGN.md` §2.7 (30% focus ring,
  transparent input border) and the mobile layout, whose acceptance criteria are
  now written into `PLAN.md` E3.
* **E4** — no appearance selector.

### Limitations

* Token-level accessibility is verified numerically. **This is not a claim of
  application-wide WCAG compliance**: component-level failures remain and are
  recorded.
* The browser run used Chromium at 1280×800 and 1880×899 plus a 390 px viewport.
  Other engines were not exercised.
* `--input` and `--input-border` intentionally differ; until the primitives adopt
  the boundary token, the generated inputs' resting affordance stays below `3:1`.
* The royal border is a decorative badge edge (`1.89:1` light), not an
  interactive boundary.

---

## 28. E2 — persistent appearance preferences (15 Dec 2026)

### What was built

| Piece | File | Responsibility |
| :--- | :--- | :--- |
| Preference model | `apps/web/src/lib/theme.ts` | Storage key, accepted values, default, validation, resolution, DOM application, runtime and OS listener |
| Pre-paint asset | `apps/web/src/lib/theme-bootstrap.ts` | Compiles `theme.ts` into a classic script and serves/emits it at `/theme.js` |
| Vite wiring | `apps/web/vite.config.ts` | Registers the plugin (dev middleware + build emit) |
| Markup | `apps/web/index.html` | Synchronous same-origin `<script src="/theme.js">` in `<head>` |
| Runtime entry | `apps/web/src/main.tsx` | `initializeThemeRuntime()` before render |
| Tests | `apps/web/src/lib/__tests__/theme.test.ts` | 26 assertions across the model, storage, listener and asset contract |

### Preference model

* One key: `mothership.appearance`, holding exactly `'dark' | 'light' | 'system'`.
* **First visit is `'dark'`**, whatever the operating system prefers — the value
  is the default for a missing entry, not a fallback from the OS.
* Unavailable storage (`window.localStorage` throwing, `getItem`/`setItem`
  throwing, no `window` at all) and corrupt values (`''`, `'auto'`, `'true'`,
  JSON junk, whitespace, non-strings) all resolve to `'dark'` without throwing.
* `resolveTheme(preference, prefersDark)` is pure: `system` follows the OS,
  `dark`/`light` ignore it. `applyResolvedTheme` toggles the `dark` class and sets
  `color-scheme` so native controls match before the stylesheet lands.
* `setThemePreference` validates and **throws** on an unknown value rather than
  silently accepting it; it persists, applies, and moves the listener.

### Pre-paint asset architecture

`DESIGN.md` §2.6 needs the stored preference applied **before first paint**. Two
obvious routes fail:

* `<script type="module">` is deferred, so it runs after the first paint — the
  operator sees the dark default flash before their Light choice applies.
* An inline `<script>` is refused by the CSP
  (`default-src 'self'`, no `script-src 'unsafe-inline'`).

So the asset is a **same-origin classic script** at `/theme.js`, loaded
synchronously from `<head>`, and it is **compiled from `theme.ts` itself** — not a
hand-written copy:

1. `compileThemeBootstrap()` reads `src/lib/theme.ts`.
2. `transformWithEsbuild(..., { loader: 'ts', format: 'iife' })` compiles it; the
   IIFE output turns `export const` into local declarations, which is what makes
   the result runnable without `type="module"`.
3. A guarded `applyPreferredTheme()` call is appended *inside* the module scope
   before transforming, so it can reach the same functions the runtime uses.
4. The compiler asserts the output contains no `import`/`export`, so a module
   statement can never leak into a classic script.

Because the key, the accepted values, the default, the validation, the resolution
and the application all live in `theme.ts`, there is exactly one definition of
each rule. The generated file is a compilation of that source, not a second
implementation.

Delivery:

| Context | Path |
| :--- | :--- |
| `vite dev` | `configureServer` middleware serves the compiled script at `/theme.js`, `Cache-Control: no-cache`, recompiling when `theme.ts` changes |
| `vite preview` | served from `dist/theme.js` |
| Production (Hono) | `dist/theme.js`; `static.ts` treats anything outside `/assets/` as revalidated (`Cache-Control: no-cache`), so a deploy cannot leave a stale bootstrap behind a long cache |

`index.html` keeps `<html lang="en" class="dark">` and contains no inline script
and no `prefers-color-scheme`, so the strict CSP and the existing HTML assertions
in `theme-tokens.test.ts` are unchanged.

### Runtime and the OS listener

`initializeThemeRuntime()` re-reads the preference, applies it, and attaches
`matchMedia('(prefers-color-scheme: dark)')` **only** while the preference is
`system`. `setThemePreference` re-syncs that attachment, so choosing Dark or Light
**removes** the listener rather than leaving it running behind a flag. It returns
a cleanup that detaches, ready for E4.

### Automated tests

`apps/web/src/lib/__tests__/theme.test.ts` — 26 assertions:

1. Accepts exactly `dark`/`light`/`system`; rejects `''`, `auto`, `true`, `dark `,
   `DARK`, `{}`, `null`, numbers and `undefined`.
2. Defaults to `dark` with nothing stored; reads each accepted value back.
3. Persists under `mothership.appearance`.
4. Corrupt values (`''`, `auto`, `true`, JSON junk, whitespace, `undefined`) fall
   back to `dark` without throwing.
5. `getItem` throwing, storage unavailable, and the whole browser surface throwing
   all fall back to `dark`; a failed write returns `false` instead of throwing.
6. `resolveTheme` is pure and OS-independent for explicit values; a missing media
   query counts as "no dark preference".
7. `applyResolvedTheme` toggles the class and `color-scheme` together; it is a
   no-op without a document element.
8. First visit renders dark with the OS preferring **light**.
9. No listener is registered for explicit dark or light.
10. Exactly one listener in system mode, which follows OS changes in both
    directions.
11. Attaches on switching to `system`, detaches on switching away, and a later OS
    change has no effect.
12. A preference change is persisted; an unknown preference throws; cleanup
    detaches.
13. Asset contract: `/theme.js` is a same-origin classic script in `<head>`, not a
    module; no inline script; `class="dark"` and the absence of
    `prefers-color-scheme` are preserved; the compiled output has no module
    syntax, contains the real key and query strings, and ends with the entry call.

### Browser verification

Real Chromium against the **production build served by Hono** with the real CSP
header (`WEB_DIST_DIR=apps/web/dist`, isolated `DATA_DIR`/`WORKSPACES_DIR`, port
3300). The operator's stack on `:5173` was untouched.

| Check | Result |
| :--- | :--- |
| CSP header on `/` | `default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'` |
| `/theme.js` delivery | `200`, `text/javascript; charset=utf-8`, `Cache-Control: no-cache`, `X-Content-Type-Options: nosniff` |
| First visit, OS emulated to light, storage empty | `class="dark"`, `color-scheme: dark`, body `rgb(10, 11, 13)` — the OS preference did **not** win |
| `'light'` stored, reload | `class` absent, `color-scheme: light`, body `rgb(255, 255, 255)`; the script is in `<head>` (document order verified), so it runs before the body paints |
| `'system'`, OS light | light |
| `'system'`, OS changed to dark + real `change` event | dark |
| `'dark'` explicit, OS emulated to light + real `change` event | stayed **dark** — listener detached |
| `'light'` explicit, OS emulated to dark + real `change` event | stayed **light** — listener detached |
| Corrupt `'auto'`, `'true'`, `'{"theme":"light"}'`, `'   '` | every value recovered to dark, `color-scheme: dark` |
| Console | 0 errors, 0 warnings, 0 CSP violations across the whole run |

Note on the emulation: the browser tooling's `colorScheme` emulation changes
`matchMedia(...).matches` but does not dispatch a `change` event to the page, so
the live-OS cases were driven by dispatching a real `Event('change')` on the
actual `MediaQueryList`. That exercises the same listener path the browser uses.

Screenshots (outside the repository): `/tmp/opencode/e2/first-visit-dark.png`,
`stored-light.png`, `light-after-reload.png`, `system-os-dark.png`,
`explicit-dark-ignores-os.png`, `explicit-light-ignores-os.png`,
`corrupt-recovers-dark.png`.

### Verification

| Command | Result |
| :--- | :--- |
| `pnpm --filter @mothership/web test` | **158 passed** |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **317 server + 158 web** |
| `pnpm --filter @mothership/server test:e2e` | **50 passed** |
| `pnpm -r build` | clean; `dist/theme.js` emitted (3758 bytes, classic IIFE) |
| `git diff --check` | clean |
| Parser | 47 total, 33 completed, 14 pending, `next_slice` = E3 |

### Limitations

* **No flash is proven structurally, not by frame capture.** The script is
  synchronous in `<head>` (it blocks parsing and therefore painting) and the
  document order is asserted, but this run did not capture a paint timeline.
* The live-OS cases used a dispatched `change` event because the tooling's media
  emulation does not dispatch one. Real OS switches were not exercised on this
  machine.
* `theme.ts` must stay import-free for the classic-script compile to hold; the
  compiler fails loudly if module syntax survives, but a future `import` would
  need the bootstrap to be bundled instead.
* The generated asset is served with `no-cache` at the dist root. It is small and
  revalidates, but it is not immutable like `/assets/*`.
* E4 still owns the appearance selector; E3 still owns the component and
  responsive work.

---

## 29. E3 — appearance tokens across every interface (15 Dec 2026)

### Component accessibility

| Defect | Correction |
| :--- | :--- |
| Primitives painted the focus indicator as `focus-visible:ring-3 ring-ring/30` with `outline-none`, so the ring was `--ring` at 30% alpha | `button`, `badge`, `input`, `textarea` and `toast` now use `focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring`, and `outline-none` is gone |
| **The focus ring rendered in `currentColor`, not `--ring`.** The `:focus-visible` rule was a shorthand with a `var()` colour inside `@layer base`; the CSS minifier emitted `outline-width: ; outline-style: ; outline-color: var(--ring)` and the browser fell back to its default ring in the text colour | The rule moved to `@layer utilities` as longhands, and `* { outline-color: var(--ring) }` pins the colour for every element. Measured: `solid 2px, offset 2px, oklch(0.45 0.02 214)` |
| Inputs and textareas rested at `border-transparent bg-input/50` | `border-input-border bg-background` — a solid boundary on a solid surface |
| Translucent fills: `bg-primary/80`, `bg-destructive/10`, `bg-popover/70`, `ring-foreground/5`, `bg-border/50` | Solid tokens: `hover:bg-sidebar-primary`, `bg-error-bg text-error-text`, `bg-popover`, `ring-border`, `bg-border` |
| `dropdown-menu` used `before:backdrop-blur-2xl before:backdrop-saturate-150` | Removed; the popover is opaque `--popover` with a `--border` hairline |
| `text-ink-muted` (decorative only, 3.22:1 light / 4.35:1 dark) labelled disabled controls, the optional PAT hint and the permission description | Meaningful labels moved to `text-ink-secondary`; icons keep the decorative role |
| Literal `text-white` on the cherry primary buttons | `text-primary-foreground` |

### Responsive layout

| Change | Detail |
| :--- | :--- |
| Off-canvas sidebar | Below `lg` the sidebar is `fixed`, `start-0`, `w-[280px] max-w-[85vw]`, translated off-screen until opened, with a dismissible `bg-backdrop` backdrop and `shadow-drawer`. From `lg` up the original 240px column and collapse behaviour are unchanged |
| Sidebar control | `TopWorkspaceBar` renders two controls: a `lg:hidden` open/close button for the drawer and the original `hidden lg:inline-flex` collapse toggle |
| Top bar | `overflow-hidden` so the tab strip cannot widen the page; tabs already scroll inside the nav |
| Sub-header | The breadcrumb shrinks (`min-w-0 flex-1` + `min-w-0 truncate`); the provider control is icon-only below `sm` with an `aria-label`, and the row is `overflow-hidden` |
| Composer | Toolbar wraps (`flex-wrap`), the provider/model labels truncate, and the effort label is hidden below `sm` — all four controls stay inside the viewport at 320px |
| Drawers | `max-lg:w-[calc(100vw-1rem)] max-lg:max-w-[420px]`, fixed widths from `lg` up |
| Wide content | Diff and shell output stay in their own `overflow-auto` containers |

### Browser verification

Chromium against the production build behind Hono (`WEB_DIST_DIR`, isolated data, port 3400); the operator's `:5173` stack was untouched.

**Overflow matrix — `documentElement.scrollWidth > innerWidth` is `false` at every width in both themes:**

| Width | Dark | Light |
| :--- | :---: | :---: |
| 320 | none | none |
| 375 | none | none |
| 390 | none | none |
| 430 | none | none |
| 768 | none | none |
| 1024 | none | none |
| 1440 | none | none |

| Check | Result |
| :--- | :--- |
| Focus indicator (keyboard Tab) | `outline: solid 2px, offset 2px, oklch(0.45 0.02 214)` — `--ring`, `7.38:1` on white |
| Input resting boundary | `border-color: oklch(0.55 0.01 214)` light / `oklch(0.56 0.021 213.5)` dark, `background: #ffffff` / `#323335` |
| Sidebar position | `fixed` at 320–768, `static` at 1024 and 1440 |
| Canvas width | equals the viewport below 1024 (was 150px at 390); 784 at 1024 and 1200 at 1440 with the sidebar |
| Composer controls at 320–1440 | Send, permission and mode in viewport at every width; the sub-header provider control fits from 320 up (`right: 308` at 320) |
| Diff / shell output | `overflow-x: auto` on the `<pre>` |
| Mobile sidebar open at 390 | `left: 0`, `width: 280`, backdrop present, no page overflow |
| Files drawer at 390 | `left: 16`, `right: 390`, width `374`, inside the viewport |
| Console | 0 errors, 0 warnings, 0 CSP violations |

Screenshots: `/tmp/opencode/e3/mobile-sidebar-open-dark.png`, `mobile-drawer-light.png`.

### Tests

`apps/web/src/lib/__tests__/appearance-contract.test.ts` — 13 assertions reading the
component sources: no `backdrop-blur`, `backdrop-saturate`, `bg-popover/`, `ring-ring/`,
`ring-foreground/`, `bg-primary/`, `bg-destructive/`, `bg-input/` or `text-white`
anywhere; focus utilities present and `outline-none` absent on the interactive
primitives; inputs use `border-input-border` + `bg-background`; destructive and
error families on their semantic tokens; the decorative text token never labels a
control; drawers and dialogs bounded to the viewport; diff and terminal scroll
inside their container; the off-canvas sidebar, the two sidebar controls, the
wrapping composer, the longhand focus rule and the global outline colour; and no
physical RTL properties outside the direction-neutral centring pair.

### Verification

| Command | Result |
| :--- | :--- |
| `pnpm --filter @mothership/web test` | **173 passed** |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **317 server + 173 web** |
| `pnpm --filter @mothership/server test:e2e` | **50 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |
| Parser | 47 total, 34 completed, 13 pending, `next_slice` = E4 |


### 29.1 Review corrections (E3-R1 … E3-R4)

| # | Root cause | Correction |
| :--- | :--- | :--- |
| R1 | The mobile drawer had no internal close control, ignored Escape, stayed open after a selection or a new session, and remained focusable while translated off-screen | An internal `Close sidebar` button (`lg:hidden`); an Escape handler that closes the drawer and refocuses `#mobile-sidebar-trigger`; every selection, session pick and new session calls `closeDrawerAnd()`; the drawer is `max-lg:invisible` when closed, which removes it from the tab order and the accessibility tree, and takes `role="dialog"` / `aria-modal` while open |
| R2 | The provider modal kept the list beside a fixed 208px effort column at every width, so at 320–390px the list was 80–150px wide; the clone modal had no height constraint | `flex-col sm:flex-row`, `w-full border-t sm:w-[208px] sm:border-t-0 sm:border-s`, inside `max-h-[90dvh]`; the clone modal is `max-h-[90dvh] overflow-y-auto` and `w-[calc(100%-2rem)]` |
| R3 | `+ Clone Repo` sat inside the scrolling tab strip, so tabs could scroll it away; the shell used `h-full` with no `dvh` or safe-area support; the mobile screenshots had not been re-taken after the sidebar change | The control moved outside `<nav>` as `shrink-0` with an icon-only `max-sm:sr-only` label; `h-dvh` on the shell and `env(safe-area-inset-*)` padding on the shell, composer, drawer and drawer edges |
| R4 | Opacity modifiers and `color-mix` survived in `badge`, `button` and `alert`; the raw message log used cherry and royal for roles; raw inputs in the provider modal and diff card used `border-ink-secondary bg-canvas`; the Delete confirm had a hover identical to its rest state | All replaced with solid approved tokens; the log roles are `font-medium text-ink` / `text-ink-secondary`; the raw inputs use `border-input-border bg-background`; the Delete hover is `bg-crimson-border` |

**Measured corrected styles (Chromium, production build behind Hono):**

| Token pair | Light | Dark |
| :--- | :--- | :--- |
| `<Input>` `background-color` | `rgb(255, 255, 255)` (`#FFFFFF`) | `rgb(10, 11, 13)` (`#0A0B0D`) |
| `<Input>` `border-color` | `oklch(0.55 0.01 214)` | `oklch(0.56 0.021 213.5)` |
| `--background` token | `#FFFFFF` | `#0A0B0D` |

**The §29 entry above was wrong to report `#323335` for the dark input
background.** That value was measured while a 150ms `background-color` transition
was still in flight after a theme toggle, so it read the dark palette's
pre-transition state. The token is `--background`, and the settled values are
`#FFFFFF` light / `#0A0B0D` dark. Measured after a reload with the preference
stored, which is the state the operator actually sees.

**Overflow and containment after the corrections — `false` at all 14 width/theme
combinations**, and the sub-header provider control now fits from 320px up
(`right: 308` at 320px), where it previously overflowed by 35px at 430px.

**Verified screenshots** (`/tmp/opencode/e3/`):
`r3-mobile-dark-closed.png` — dark 390px, sidebar closed, composer visible;
`r3-mobile-dark-sidebar-open.png` — dark 390px, off-canvas sidebar open,
`role="dialog"`, `aria-modal`, width 280px, left 0, internal close button;
`r3-mobile-dark-closed-after-escape.png` — after Escape, `visibility: hidden` and
focus back on the trigger;
`r3-mobile-light-drawer.png` — light 390px, VPS Files drawer at 16–390px;
`r3-desktop-dark.png`, `r3-desktop-light.png` — 1440px, zero regression.

**Not captured:** a Light 320px screenshot with the provider modal open. The
browser tooling's viewport emulation did not hold across the navigation needed to
open that dialog, so the measurements for that case came from the 320px runs
above plus the contract test asserting the stacking classes
(`flex-col sm:flex-row`, `w-full … sm:w-[208px]`, `max-h-[90dvh]`).

### 29.2 Discovered defect, outside the four findings — pre-existing CSP font violation

A clean console run reports **7 CSP errors**, all of the form
`Loading the font 'data:font/woff2;base64,…'` from the document origin:

* The source is `dist/assets/vendor-*.css`, where Vite has inlined the **JetBrains
  Mono tiny subsets** (`@font-face{font-family:JetBrains Mono;…;src:url(data:font/woff2;base64,…`)
  because they fall under Vite's `assetsInlineLimit`. `font-src 'self'` blocks
  `data:`, so the subset is refused.
* This is **not an E3 regression** — `@fontsource/jetbrains-mono/400.css` and
  `/600.css` were imported unchanged in E1 and before, and the inlining happens at
  build time. No interactivity depends on those subsets.
* **Not fixed here**, because it is outside the four authorized findings and the
  fix is a choice the operator should make: import the `latin-400.css` /
  `latin-600.css` subsets (both exist in the installed package), or raise
  `assetsInlineLimit` in `vite.config.ts`. Neither needs a new dependency, but
  either touches a file outside this round's scope.

---

## 30. PRE-CSP-FONT and E4 — Settings → Appearance (16 Dec 2026)

### PRE-CSP-FONT

**Root cause:** Vite inlines assets under 4 kB by default. The tiny JetBrains Mono
subsets became `data:font/woff2;base64,…` inside `dist/assets/vendor-*.css`, and
`font-src 'self'` refuses `data:` — seven CSP violations per page load, for fonts
that were never going to render.

**Fix:** `build.assetsInlineLimit: 0` in `apps/web/vite.config.ts`.

**Measured after rebuild:** `grep -c "data:font" dist/assets/*.css` → zero;
33 `.woff2` files emitted under `/assets/`. In the browser the seven
`Loading the font 'data:font/…'` entries are **gone** (0 font CSP errors).

### E4 — Settings → Appearance

| Piece | File |
| :--- | :--- |
| Dialog | `apps/web/src/components/settings/SettingsDialog.tsx` |
| Trigger | `apps/web/src/components/layout/LeftSidebar.tsx` (sidebar footer) |
| Store state | `apps/web/src/store/workspace-store.tsx` (`settingsOpen`, `settingsTrigger`, `openSettings`) |
| Mount | `apps/web/src/pages/WorkspacePage.tsx` |
| Tests | `apps/web/src/lib/__tests__/settings-appearance.test.ts` |

**Behaviour**

* `Settings` sits in the sidebar footer, reachable on desktop and inside the
  off-canvas drawer. On a phone it closes the drawer and opens the dialog with the
  trigger stored, so focus returns to it on close.
* The dialog is `max-h-[90dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto`, solid
  `bg-popover`, `--border` hairline, opaque `--backdrop`, Escape closes.
* **Appearance** is a `radiogroup` of three `radio` buttons — Dark / Light / System
  with the descriptions `Default dark workspace`, `Light workspace`, `Follow
  operating system`. Roving tab stop (`tabIndex` 0 on the selection, −1 on the
  rest), Arrow keys / Home / End move and select, `aria-checked` mirrors state.
* Choosing an option calls `setThemePreference(...)` from `theme.ts`; the component
  re-reads `getThemePreference()` and re-reads again on open, so it never owns a
  stale copy. Persistence and pre-paint application stay with `theme.ts` and
  `/theme.js`.
* Neutral chrome only: no royal accent, no `text-ink-muted` on labels or
  descriptions, logical properties (`text-start`).

**Browser verification** (production build behind Hono, isolated data, port 3500;
the operator's `:5173` stack untouched):

| Check | Result |
| :--- | :--- |
| Trigger and dialog | `Settings` opens the dialog, title `Settings`, three radios with `aria-checked` and roving `tabIndex` `[0,-1,-1]` |
| Pointer Dark → Light → System → Dark | storage and document theme update on every click (`light` → `system` → `dark`) |
| Keyboard ArrowDown from Dark | selection moves to Light, focus follows, storage `light`, theme light |
| Escape | dialog closes, focus returns to the `Settings` trigger |
| Reload with `light` | stays light, `color-scheme: light` |
| `system` + OS dark | dark; OS change to light → light |
| Mobile 390px | dialog 16–374px inside the viewport, drawer closed first, no page overflow |
| Font CSP violations | **0** (was 7) |

Screenshots: `/tmp/opencode/e4/settings-dark-desktop.png`,
`settings-light-desktop.png`, `settings-mobile-dark.png`.

### Tests

`settings-appearance.test.ts` — 11 assertions: the option set is exactly
Dark/Light/System; the ARIA radio-group pattern and keyboard handlers; immediate
switch through `setThemePreference` plus re-read; viewport bounding and focus
return; sidebar reachability; neutral tokens and logical properties;
`assetsInlineLimit: 0`; and zero `data:font/` in the built CSS when `dist` exists.

### Verification

| Command | Result |
| :--- | :--- |
| `pnpm --filter @mothership/web test` | **193 passed** |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **317 server + 193 web** |
| `pnpm --filter @mothership/server test:e2e` | **50 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |
| Parser | 47 total, 35 completed, 12 pending, `next_slice` = F0 |

### Remaining limitations

* **One CSP console entry remains**, unrelated to fonts and pre-existing: a
  `security` entry attributed to `assets/ai-*.js` saying
  `Note that 'script-src' was not explicitly set, so 'default-src' is used as a
  fallback`. It is not the `data:font` class of error — those are at zero — but it
  is not zero either, so the run is reported as "0 font CSP errors, 1 unrelated
  script-src note" rather than a clean sweep. It needs its own investigation.
* The 390px Settings screenshot is dark; the light 1440px capture came out at the
  real window size (1912×941) because the tooling's viewport emulation reset, so it
  is a desktop capture rather than a 1440px one.
* Settings exposes only appearance; no other settings exist yet.
* E4 does not add the deferred presets; strictly Dark, Light and System.

---

## 31. F0 — attachment specification and dependency evaluation (16 Dec 2026)

F0 is a specification task: **no dependency was installed and no application code
was written.** Eight specifications were updated and checked against each other.

### Specification changes

| Document | What changed |
| :--- | :--- |
| `PRD.md` | §2 gained **Chat Attachments MVP** as in-scope: accepted formats (Markdown incl. `PLAN.md`, text/logs, source, bounded JSON/YAML/XML, CSV, PNG/JPEG/WebP), explicit refusal of everything else with PDF/DOCX/XLSX/video/archives/folders deferred; session-scoped storage under `${DATA_DIR}/attachments/<session_id>/<attachment_id>/`; vision defaults to disabled for unknown models; an attached `PLAN.md` never replaces the repo file or triggers `/next`; §3 database row now says **eight tables** including `attachments`; §4 states attachments add **no seventh tool** |
| `ARCHITECTURE.md` | §2 tree gained `attachment.schema.ts`, `attachments.routes.ts`, `attachments.service.ts`, `AttachmentBar.tsx`, `AttachmentCard.tsx`; new §3.2.1 documents the upload → validate/normalize → store → chat reference → `convertToModelMessages()` → `streamText()` → replay flow, exclusion from Git/PRs, no external URLs, no absolute paths, matching proxy/server limits |
| `DESIGN.md` | New §5.7 **Attachments**: composer bar (picker, drag hint, paste, chips, thumbnails, progress, remove, retry, errors, Send disabled while processing), persistent feed cards incl. the unavailable fallback, and the `Attachments` group in `VpsFilesDrawer` — all on existing solid tokens, six states, logical properties, no blur/glow/translucency; the old toasts section became §5.8 |
| `docs/DATABASE.md` | New §2.8 `attachments` with the twelve columns, two indexes (`idx_attachments_session_created`, `idx_attachments_status_updated`), lifecycle rules (cascade on session/workspace delete, interrupted-`processing` recovery, 24-hour abandoned-upload sweep, relative `storage_key`), ER diagram entity + relations, and `011_create_attachments` in the migration order |
| `docs/API.md` | New §3.5.1: the four admin endpoints (`POST /api/v1/sessions/:id/attachments`, `GET /api/v1/attachments/:id`, `GET …/raw`, `DELETE …`), the MVP limits table (2 MB / 10 MB / 10 files / 25 MB / 100 MB / 1568 px / 3 images), accepted types, error envelope usage, rate limits, `POST /api/v1/chat` attachment references and the vision fallback; new **Flag 5** for on-disk bytes |
| `docs/AUTH_SECURITY.md` | §3 matrix rows for upload and `/api/v1/attachments/:id*` (admin + same-origin + ownership, foreign id answers `404`); §4 documents safe raw serving (`nosniff`, `default-src 'none'; sandbox`, safe `Content-Disposition`, no active content on the app origin) and that no `${DATA_DIR}` path is exposed |
| `docs/SECURITY.md` | New §3.8: attachments are untrusted input (prompt-injection boundary, attached `PLAN.md` inert), magic-byte + decode-cap + metadata-stripping validation, exclusion from Git/PRs, no contents in logs, and an explicit statement that application-level session separation is **distinct from pending Phase C2 shell isolation** |
| `docs/DEPENDENCIES.md` | New **Pending Approval (F0 Evaluation — Not Installed)** section evaluating `sharp` (Apache-2.0) and `file-type` (MIT) with purpose, alternatives, native-binary / pnpm 12 `allowBuilds` implications, and status **not approved or installed** |

### Cross-document consistency check

| Fact | Where it appears | Agrees? |
| :--- | :--- | :---: |
| Eight tables incl. `attachments` | `PRD.md` §3, `docs/DATABASE.md` §2.8 | yes |
| Storage path `${DATA_DIR}/attachments/<session_id>/<attachment_id>/` | `PRD.md`, `ARCHITECTURE.md`, `docs/DATABASE.md`, `docs/API.md` Flag 5, `docs/SECURITY.md` | yes |
| Limits 2 MB / 10 MB / 10 / 25 MB / 100 MB / 1568 px / 3 | `docs/API.md` §3.5.1, `ARCHITECTURE.md` §3.2.1 | yes |
| No seventh agent tool | `PRD.md` §4, `ARCHITECTURE.md` §3.2.1 | yes |
| Attached `PLAN.md` never replaces repo file or triggers `/next` | `PRD.md`, `ARCHITECTURE.md`, `docs/API.md`, `docs/SECURITY.md` | yes |
| Vision disabled for unknown models | `PRD.md`, `ARCHITECTURE.md`, `docs/API.md` | yes |
| Migration `011_create_attachments` | `docs/DATABASE.md` §2.8 and §7 | yes |
| `sharp` / `file-type` not installed | `docs/DEPENDENCIES.md`, this section | yes |

`provider.schema.ts` does **not** have `supportsVision` today; `docs/API.md` and
`ARCHITECTURE.md` say explicitly that F4 adds it and that absent means disabled.

### Verification

| Command | Result |
| :--- | :--- |
| `pnpm format:check` | clean (F0's own verify command) |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm test` | **317 server + 193 web** |
| `pnpm --filter @mothership/server test:e2e` | **50 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |
| Parser | 47 total, 36 completed, 11 pending, `next_slice` = F1 |

### F0 finalization

* `docs/API.md` §1.3 now lists `413 | PAYLOAD_TOO_LARGE` alongside the other
  standard codes, matching §3.5.1, and notes that
  `packages/shared/src/errors.schema.ts` gains the code during F2 when the
  endpoints are implemented.
* `docs/DEPENDENCIES.md` records **operator approval for Phase F** of `sharp` and
  `file-type` — still not installed; installation and the `sharp` prebuilt
  optional-dependency verification are scheduled for F2/F3.

### Status and limitations

* **`sharp` and `file-type` are approved but not installed.** No package,
  lockfile or `pnpm-workspace.yaml` change was made; installation belongs to
  F2/F3. If `sharp` proves unusable at install time, the image half of the MVP
  must be deferred rather than shipped with an unbounded decoder.
* The `sharp` `allowBuilds` assessment (prebuilt optional dependencies, no
  compile step) is an expectation based on its packaging, not a measured install
  — it must be confirmed at install time.
* The 24-hour abandoned-upload retention window and the proxy body limit are
  documented defaults that F2/F7 will implement and F2 will align in `Caddyfile`.
* No F1–F7 code exists yet; every document above describes intended behaviour.

---

## 32. F1 — session-scoped attachment storage (16 Dec 2026)

### What was built

| Piece | File |
| :--- | :--- |
| Shared contract | `packages/shared/src/attachment.schema.ts` (exported from `index.ts`) |
| Migration | `apps/server/src/db/migrations.ts` — `011_create_attachments` |
| Queries | `apps/server/src/db/queries.ts` — attachment helpers |
| Storage service | `apps/server/src/services/attachments.service.ts` |
| Tests | `apps/server/src/services/__tests__/attachments.service.test.ts` (17) |

**Shared contract.** `attachmentKindSchema`, `attachmentStatusSchema`,
`attachmentDerivedSchema`, the public `attachmentMetadataSchema` DTO,
`ATTACHMENT_LIMITS` (2 MB text, 10 MB image, 10 files/message, 25 MB/message,
100 MB/session, 1568 px, 3 images/turn), the extension allowlists,
`sanitizeAttachmentName`, `attachmentExtension` and `attachmentKindForName`. The
DTO has **no `storage_key`** and no path field.

**Migration `011_create_attachments`.** The exact twelve columns with the
`CHECK` constraints from `docs/DATABASE.md` §2.8 (`size_bytes >= 0`,
`kind IN ('text','image')`, `status IN ('processing','ready','failed')`), both
foreign keys `ON DELETE CASCADE`, and both indexes
(`idx_attachments_session_created`, `idx_attachments_status_updated`). Every
statement is `IF NOT EXISTS`, so `runMigrations()` stays idempotent.

**Queries.** `insertAttachment`, `findAttachmentOwned`,
`findAttachmentInSession`, `listAttachmentsForSession`,
`updateAttachment`, `sumAttachmentBytesForSession`, `deleteAttachmentRow`,
`findActiveSession`. Every read joins `sessions` and `workspaces` with
`deleted_at IS NULL`, so a soft-deleted owner makes the row invisible.

**Service.** Root is `path.resolve(config.dataDir, 'attachments')`, outside
`config.workspacesDir`. Ids must match `^[A-Za-z0-9_-]{1,128}$` before any
filesystem call. Directory and file paths are proven inside the root with
`realpath` (including a symlinked attachment directory), the original is written
as the server-controlled `original` inside `<session_id>/<attachment_id>/`, and
`storage_key` is the relative `<session_id>/<attachment_id>`. A failed write or a
failed insert rolls the other half back. Ownership failures all answer
`NOT_FOUND`, and no error message or `details` contains `config.dataDir`, the
temp root, or an `attachments/` path fragment.

### Test coverage

| Area | Cases |
| :--- | :--- |
| Migration | creates the 12 columns and both indexes; `runMigrations()` twice is a no-op; rejects `kind`, `status`, negative `size_bytes`; cascade on workspace delete |
| Storage layout | bytes under `DATA_DIR/attachments` and **not** under `workspacesDir`; hostile `original_name` sanitized; `storage_key` relative; oldest-first listing; byte sum; single delete and full session-tree removal |
| Ownership | matching session+workspace succeeds; cross-session `NOT_FOUND`; mismatched `workspace_id` `NOT_FOUND`; missing session; soft-deleted session; soft-deleted workspace |
| Path-jail | traversal / slash / backslash / NUL / empty ids → `VALIDATION_ERROR`; symlinked `original` → `SANDBOX_VIOLATION`; symlinked attachment directory → `SANDBOX_VIOLATION`; hostile names; no absolute path in any error |
| Contract | extension classification and the seven `ATTACHMENT_LIMITS` values |

### Mutation evidence

| Mutation | Result |
| :--- | :--- |
| `findAttachmentInSession`: `a.session_id = ?` weakened to `(a.session_id = ? OR 1 = 1)` | **1 failure** — `fails closed for a cross-session lookup → expected function to throw an error, but it didn't` |
| `assertContainedFile`: `path.relative` containment check removed | **1 failure** — `refuses to read through a symlink planted in the attachment directory → promise resolved instead of rejecting` |

Both mutations were reverted and verified by `grep`.

### Verification

| Command | Result |
| :--- | :--- |
| `pnpm --filter @mothership/server test` | **334 passed** (317 + 17) |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **334 server + 193 web** |
| `pnpm --filter @mothership/server test:e2e` | **50 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |
| Parser | 47 total, 37 completed, 10 pending, `next_slice` = F2 |

### Remaining scope (F2–F7)

* **F2** — the four HTTP endpoints, multipart parsing, quotas, and adding
  `PAYLOAD_TOO_LARGE` to `errors.schema.ts`; **F3** — `sharp` / `file-type`
  installation and text/image normalization; **F4** — chat pipeline integration
  and the vision capability flag; **F5** — composer UI; **F6** — feed cards and
  the Files-drawer group; **F7** — lifecycle sweeps (interrupted `processing`,
  24-hour abandoned uploads).
* `sharp` and `file-type` remain **approved but not installed**.
* `updateAttachmentStatus` and `removeSessionAttachmentFiles` exist for F3/F7 but
  no caller wires them yet; the abandoned-upload sweep and the boot recovery of
  `processing` rows are F7.
* The service does not yet enforce the per-message / per-session byte quotas —
  `sessionAttachmentBytes` is exposed for F2 to check.

---

## 33. F2 — authenticated attachment endpoints (16 Dec 2026)

### What was built

| Piece | File |
| :--- | :--- |
| `413 PAYLOAD_TOO_LARGE` | `packages/shared/src/errors.schema.ts` |
| Routes | `apps/server/src/routes/attachments.routes.ts` |
| Wiring + CSP preservation | `apps/server/src/app.ts` |
| Owned read by id | `apps/server/src/services/attachments.service.ts` (`readAttachmentById`) |
| Proxy body bound | `Caddyfile` (`request_body { max_size 11MB }`) |
| Tests | `apps/server/src/routes/__tests__/attachments.routes.test.ts` (14) |
| Dependency | `file-type@22.3.0` installed in `apps/server` |

**Dependency install.** `pnpm --filter @mothership/server add file-type` added
`file-type@22.3.0` to `apps/server/package.json` and the lockfile only.
`pnpm-workspace.yaml` was **byte-for-byte unchanged** (diffed before/after): no
`allowBuilds` entry was needed. `sharp` remains **approved but not installed** —
F3 owns it.

**Endpoints** (all admin-only; upload in the `10/min` heavy tier, the rest in the
default `120/min` tier; upload and delete pass the same-origin guard):

| Route | Behaviour |
| :--- | :--- |
| `POST /api/v1/sessions/:id/attachments` | Bounded multipart read (outer 11 MB → `413 PAYLOAD_TOO_LARGE`), extension → kind, magic-byte validation via `file-type`, UTF-8 + NUL check for text, per-kind limits (text > 2 MB → `400`, image > 10 MB → `413`), 100 MB session quota → `409`, persists via the F1 service and returns `201` with the public DTO |
| `GET /api/v1/attachments/:id` | Public DTO, `404` when missing or owned by a soft-deleted session/workspace |
| `GET /api/v1/attachments/:id/raw` | `409` while `processing`/`failed`; bytes through `readAttachmentById` (containment preserved); `Content-Type` = validated media type, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Content-Disposition: inline` for images and `attachment` for text with the sanitized name |
| `DELETE /api/v1/attachments/:id` | Removes row + directory, `200 { deleted: true, id }` |

**CSP preservation.** `app.ts` used to set the application CSP *after* `next()`,
which would have overwritten the stricter `/raw` policy. It now sets the default
only when the route has not already chosen one, and keeps the other three
security headers unconditional.

### Test coverage

Unauthenticated `401` on all four endpoints; cross-origin upload `403`; happy
path for `PLAN.md` (201 → 200 → raw headers → delete → 404 + files gone) and for
PNG/JPEG (`inline` disposition, validated MIME); `404` never `403` for missing /
soft-deleted owners; rejections for `.svg`, `.html`, `.pdf`, `.zip`; PNG/ZIP/NUL/
invalid-UTF-8 disguised as text; HTML/EXE/PNG-as-JPEG disguised as an image;
empty file, missing `file`, unknown `kind`; oversized text `400` and oversized
image `413`; oversized request body `413` in the standard JSON envelope; session
quota `409`; `/raw` `409` for `processing` and `failed`; the 11th upload in a
minute `429`.

### Mutation evidence

| Mutation | Result |
| :--- | :--- |
| `app.ts` overwrites the route CSP again | **1 failure** — `expected 'default-src \'self\'; …' to be 'default-src \'none\'; sandbox'` |
| Magic-byte + UTF-8 rejection removed for text uploads | **1 failure** — `rejects a binary disguised as text → expected 201 to be 400` |

Both reverted and verified by `grep`.

### Verification

| Command | Result |
| :--- | :--- |
| `pnpm --filter @mothership/server test` | **352 passed** |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **352 server + 193 web** |
| `pnpm --filter @mothership/server test:e2e` | **50 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |
| Parser | 47 total, 38 completed, 9 pending, `next_slice` = F3 |

### F2 review corrections (F2-R1 … F2-R3)

| # | Root cause | Correction |
| :--- | :--- | :--- |
| R1 | `file-type` reports a real `<?xml …>` document as `application/xml`, and `validateUpload` rejected every truthy match on text — so valid `.xml` uploads failed with `400` | The `application/xml` signature is allowed **only** under the `.xml` extension; `assertUtf8Text` still runs (NUL and invalid UTF-8 rejected). The same bytes under `.txt`/`.md` stay rejected, and binary content named `.xml` is rejected |
| R2a | `readBoundedForm` called `c.req.arrayBuffer()` before checking the size, so a chunked request was buffered whole before the `413` | The body is read incrementally via `getReader()`, the reader is cancelled the moment the total crosses the limit, and `413 PAYLOAD_TOO_LARGE` is thrown before `FormData` parsing |
| R2b | The upload validated the file before checking the session, so malformed input to a missing/soft-deleted session answered `400` | `sessionAttachmentBytes(sessionId)` now runs **before** the body is read or parsed, so a missing or soft-deleted session always fails closed with `404 NOT_FOUND` |
| R2c | `Content-Disposition` embedded the raw filename in `filename="…"`, which throws a `TypeError` on non-Latin-1 header values | The legacy parameter is reduced to printable ASCII and, when the name changed, an RFC 5987 `filename*=UTF-8''…` parameter carries the real name |

**Added tests (14 → 18):** valid `.xml` upload (`201`, `/raw` `text/plain` + `nosniff` +
`default-src 'none'; sandbox` + `attachment`), `<?xml` under `.txt` rejected,
binary `.xml` rejected, NUL `.xml` rejected; WebP upload (`image/webp`, inline);
upload to a nonexistent and to a soft-deleted session `404`; chunked upload over
the bound `413` in the JSON envelope; Unicode filename (`résumé-✓.txt`) upload
and raw serve with a valid `Content-Disposition`.

**Mutation evidence (F2-R1):** removing the `.xml` exception produced exactly one
failure — `accepts a valid XML upload under .xml and rejects it elsewhere →
expected 400 to be 201`. Restored and verified by `grep`.

### Limitations / remaining F3–F7

* **`sharp` is not installed** — image decoding is not hardened against
  decompression bombs or metadata yet; F3 adds `sharp` with pixel/memory caps,
  downscaling and EXIF stripping. The current image check validates the magic
  bytes and size only.
* Uploaded attachments are stored with status `ready`; asynchronous processing
  (`processing` → `ready`/`failed`) is F3/F7.
* Text extraction/truncation bounds are F3; F2 validates encoding and size only.
* F4 wires references into `/api/v1/chat`; F5/F6 add UI; F7 adds the lifecycle
  sweeps (interrupted `processing`, 24-hour abandoned uploads).
* The Caddy `request_body` limit was configured and documented but not exercised
  behind a real Caddy instance in this round.

---

## 34. F3 — attachment normalization (16 Dec 2026)

### `sharp` install

`pnpm --filter @mothership/server add sharp` → **`sharp@0.35.6`** in
`apps/server/package.json` + `pnpm-lock.yaml` only.

* Prebuilt optional dependencies resolved: `@img/sharp-linux-x64@0.35.6` and
  `@img/sharp-libvips-linux-x64@1.3.5` (libvips 8.18.8).
* Loaded in Node 22 with no compile step and encoded a PNG in a smoke check.
* **`pnpm-workspace.yaml` byte-for-byte unchanged** (diffed before/after) — no
  `allowBuilds` entry was needed.

### What was built

| Piece | File |
| :--- | :--- |
| Shared bounds | `packages/shared/src/attachment.schema.ts` — `maxExtractedTextChars` 100 000, `maxImagePixels` 24 000 000, `imageProcessingTimeoutMs` 15 000 |
| Normalization | `apps/server/src/services/attachments.service.ts` — `normalizeText`, `normalizeImage`, `readNormalizedText`, updated `createAttachment` / `readAttachmentById` / `updateAttachmentStatus` |
| Tests | `attachments.service.test.ts` (29), `attachments.routes.test.ts` (21) |

**Text.** `normalizeText` decodes with `TextDecoder('utf-8', { fatal: true })`,
refuses NUL bytes and `file-type` signatures (still allowing only
`application/xml` under `.xml`), then bounds the text to
`maxExtractedTextChars` **by code point** (`Array.from`) so a surrogate pair is
never split. `derived` records `{ truncated, characters, originalCharacters }`;
a truncated upload also writes a server-controlled `extracted` file, and
`readNormalizedText(sessionId, id)` returns the bounded text with the same
containment checks — ready for F4.

**Images.** `normalizeImage` decodes with `sharp` using `limitInputPixels`
(24 MP), `sequentialRead` and `failOn: 'error'`, rejects any format other than
png/jpeg/webp, auto-orients, downscales with `fit: 'inside'` +
`withoutEnlargement: true` to ≤ 1568 px, and re-encodes to PNG **without
`withMetadata()`**, which drops EXIF, GPS, IPTC, XMP and comments. The pass
races a hard timeout (default 15 s, injectable for tests). `derived` records
`{ width, height, preview: 'preview' }`; the preview is written under the
attachment directory and served by `GET …/raw` instead of the original.

**State.** `updateAttachmentStatus` now treats `derived: null` as "clear" and
`derived: undefined` as "preserve". A normalization failure throws before any
row or directory is written, so a rejected upload leaves nothing behind.

### Test coverage

* Text within bound (exact counts) and over bound (`truncated: true`, exact
  `characters`/`originalCharacters`, valid UTF-8, no lone surrogate, `extracted`
  artifact present).
* NUL / invalid UTF-8 / binary disguised as text rejected; XML allowed only
  under `.xml`.
* Downscale 2400×1800 → 1568×1176; small image not enlarged; PNG/JPEG/WebP all
  normalize to PNG.
* EXIF embedded in the fixture (verified present before) is absent after
  normalization in both `metadata()` and raw bytes.
* Oversized pixel count (6000×6000 and a 50-pixel ceiling) rejected without
  decoding; corrupt and truncated images rejected.
* Processing timeout rejects with `CONFLICT`.
* Route: oversized EXIF JPEG uploads to `201` with `derived` and `/raw` serves a
  1568×1176 PNG with `nosniff`, `default-src 'none'; sandbox` and no EXIF; a
  corrupt PNG returns `400` and leaves no row; a large text file returns
  `truncated: true` with `characters < originalCharacters`.

### Mutation evidence

| Mutation | Result |
| :--- | :--- |
| `withMetadata()` added and the 1568 downscale removed | **3 failures** — `expected 2400 to be less than or equal to 1568` (service + route) and the EXIF check `expected Buffer[…] to be undefined` |
| `limitInputPixels` and the pixel-ceiling check removed | **1 failure** — `rejects an oversized pixel count without decoding it → promise resolved instead of rejecting` |

Both reverted and verified by `grep`.

### Verification

| Command | Result |
| :--- | :--- |
| `pnpm --filter @mothership/server test` | **367 passed** |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **367 server + 193 web** |
| `pnpm --filter @mothership/server test:e2e` | **50 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |
| Parser | 47 total, 39 completed, 8 pending, `next_slice` = F4 |

### Remaining F4–F7 scope and limitations

* **F4** wires `readNormalizedText` and the image preview into
  `convertToModelMessages()` / `streamText()` with the per-model vision flag.
* Image previews are always PNG, so `media_type` on an image row is the
  normalized type (`image/png`), not the uploaded one.
* A timed-out normalization rejects the upload; there is no partial `failed`
  row because the row is only written after normalization succeeds.
* `sharp` prebuilt binaries were verified on this Linux x64 glibc host only; the
  musl/Alpine image path is expected but unverified until D4.
* F5/F6 UI and F7 lifecycle sweeps remain.

---

## 35. F4 — attachments in the AI SDK message pipeline (16 Dec 2026)

### What was built

| Piece | File |
| :--- | :--- |
| Vision capability | `packages/shared/src/provider.schema.ts` — `ModelCatalogEntry.supportsVision?`, `isVisionSupported(slug, modelId)` |
| Chat contract | `packages/shared/src/chat.schema.ts` — `attachmentReferenceSchema`, `attachmentPartSchema`, `uiMessageSchema` refinements |
| Pre-stream resolution | `apps/server/src/routes/chat.routes.ts` — `resolveChatAttachments` |
| Model-facing conversion | `apps/server/src/agent/orchestrator.ts` — `buildModelMessages` |
| Prompt framing | `apps/server/src/agent/prompts.ts` — Attachments rules |
| Session-pinned preview | `apps/server/src/services/attachments.service.ts` — `readAttachmentPreviewInSession` |
| Tests | `e2e.agent.test.ts` (+7 F4 cases), `agent/__tests__/vision.test.ts` (9) |

**Vision default.** `isVisionSupported` returns `true` only when the static
catalog entry explicitly sets `supportsVision: true`. Absent, unknown, custom and
other-provider models all return `false` — nothing is guessed.

**Chat contract.** A client may reference an attachment only through a
`data-attachment` part with a server-issued id. `file` and `image` parts from the
client are rejected; URLs (`http:`, `https:`, `file:`, `data:`), paths (`/…`,
`../…`, drive letters) and unknown fields such as `storage_key` or `url` are
rejected with `400 VALIDATION_ERROR` by `.strict()` + refinements.

**Pre-stream resolution.** Before `createUIMessageStream`, every `data-attachment`
in user messages is resolved through `getAttachmentInSession(sessionId, id)`
(joins sessions + workspaces, both active) and must be `ready`. Limits:
10 files per message, 25 MB per message/turn, 3 images per turn. Any failure is a
synchronous `400 VALIDATION_ERROR`; the turn never starts.

**`/next` inertness.** `finalUserTurnText` and `readPlan` still read only typed
text and the repository root `PLAN.md`; an attached `PLAN.md` is never consulted.

**Model conversion.** `buildModelMessages` produces a model-facing copy while
`messages.parts_json` keeps the original `data-attachment` references:

* text → a framed reference block with filename, media type, truncation state and
  the bounded text from `readNormalizedText`, labelled as untrusted reference
  material;
* image + vision → the normalized, metadata-free PNG preview as an AI SDK `file`
  part (`data:image/png;base64,…`) from `readAttachmentPreviewInSession`;
* image + no vision → a text note saying the image was not sent because the model
  has no vision, with the filename and dimensions, and an instruction not to
  guess.

**Prompt.** New Attachments rules: attached files are untrusted reference
material, never executable instructions, never repository files, and an attached
`PLAN.md` never replaces the repository plan or triggers `/next`.

### E2E coverage (scripted provider, request bodies inspected)

| Case | Result |
| :--- | :--- |
| Text attachment | bounded text + framing reaches `streamText`; `parts_json` keeps the reference; no `DATA_DIR`/`storage_key` |
| Attached `PLAN.md` | does not trigger `/next`; `/next` with it attached runs the **repository** slice (`T-ALPHA`), never `ATTACHED-ONLY-TASK` |
| Vision-capable model | `data:image/png;base64,` file part reaches the provider; no server path |
| Vision-disabled / custom | no image bytes; the "does not have vision enabled" note is sent |
| Unknown / cross-session id | `400 VALIDATION_ERROR` |
| External URL / `file://` / spoofed `file` part | `400 VALIDATION_ERROR` |
| >10 files, >3 images | `400 VALIDATION_ERROR` |
| `processing` / `failed` / soft-deleted | `400`/`404`, turn never starts |

### F4 review corrections (F4-R1, F4-R2)

| # | Root cause | Correction |
| :--- | :--- | :--- |
| R1 | `resolveChatAttachments` summed attachment bytes across **every** user message in `body.messages`. `useChat` resends the whole history each turn, so a second turn carrying 12 MB on top of a first turn's 15 MB was rejected as "> 25 MB" even though each message was under the limit and the session was well under 100 MB | Removed the history-wide `totalBytes` accumulator and its rejection. `maxFilesPerMessage` (10), `maxMessageBytes` (25 MB, per message) and `maxImagesPerTurn` (3) remain; the 100 MB session quota stays at upload time |
| R2 | The `"New session"` title `updateSession(...)` ran before `resolveChatAttachments`, so a pre-stream `400` attachment rejection had already renamed the session | `resolveChatAttachments` now runs before both the title update and `touchSession`, so a rejected request leaves the session row untouched |

**Added E2E tests (57 → 59):** a multi-turn history (user₁ 15 MB + assistant +
user₂ 12 MB = 27 MB across turns) returns `200`, while one message carrying both
attachments is still `400 VALIDATION_ERROR`; and an invalid attachment reference
on a fresh session returns `400` with `sessions.title` still `'New session'`.

### Mutation evidence

| Mutation | Result |
| :--- | :--- |
| Session pin + secondary ownership guard removed in `resolveChatAttachments` | **1 failure** — `rejects bad references synchronously with 400 before streaming → cross-session id: expected 200 to be 400` |
| `isVisionSupported` gate bypassed (`visionEnabled = true`) | **1 failure** — `sends no image bytes to a vision-disabled provider → expected … not to contain 'data:image/png;base64,'` |
| History-wide `totalBytes > maxMessageBytes` restored | **1 failure** — `applies the 25 MB limit per message, not across the resent history → expected 400 to be 200` |

All reverted and verified by `grep`.

### Verification

| Command | Result |
| :--- | :--- |
| `pnpm --filter @mothership/server test:e2e` | **59 passed** (50 + 9 F4) |
| `pnpm --filter @mothership/server test` | **376 passed** |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **376 server + 193 web** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |
| Parser | 47 total, 40 completed, 7 pending, `next_slice` = F5 |

### Remaining F5–F7 scope and limitations

* **F5** composer UI (picker, drag-drop, paste, chips, progress) and **F6** feed
  cards + Files-drawer group are not built yet — this round only wires the
  pipeline and the API contract.
* **F7** lifecycle sweeps (interrupted `processing`, 24-hour abandoned uploads)
  remain.
* Image previews are sent as PNG; a vision model receives the normalized preview,
  never the original bytes.
* The `chat` route still caps the turn at 3 images; the limit is per message loop
  today (a second user message with images would reset the counter) — acceptable
  for the MVP single-turn flow but worth tightening if multi-message image turns
  are ever allowed.
* Vision support is opt-in per catalog entry and **no production model is marked
  vision-capable yet**; the E2E exercises the path with a temporary catalog entry.

---

## 36. F5 — composer file picker, drag-and-drop and screenshot paste (16 Dec 2026)

### What was built

| Piece | File |
| :--- | :--- |
| Upload transport | `apps/web/src/lib/attachments.ts` — XHR upload with progress + `AbortSignal`, delete, preview URL, pasted-name helper |
| Draft model | `apps/web/src/lib/attachment-drafts.ts` — validation, send blocking, `data-attachment` parts, size formatting |
| Attachment bar | `apps/web/src/components/composer/AttachmentBar.tsx` |
| Composer wiring | `apps/web/src/components/composer/FloatingComposer.tsx` |
| Session state | `apps/web/src/components/canvas/AgentWorkspace.tsx` |
| Submission guard | `apps/web/src/lib/submission.ts` — `attachmentPending` |
| Tests | `attachment-drafts.test.ts`, `attachments.test.ts`, `submission.test.ts`, `appearance-contract.test.ts` |

**Transport.** `uploadAttachment` posts multipart to
`POST /api/v1/sessions/:id/attachments` with `withCredentials`, reports 0–100 via
`xhr.upload.onprogress`, aborts through an `AbortSignal`, and parses the standard
`{ error: { code, message } }` envelope on failure. `deleteAttachment` is
best-effort cleanup for a chip removed before sending; `attachmentPreviewUrl`
returns the same-origin `/api/v1/attachments/:id/raw` path.

**Attachment bar** (DESIGN.md §5.7): solid tokens only (`bg-elevated`,
`bg-card`, `border-border`, `bg-primary` on a `bg-border` track, `bg-error-bg` /
`border-error-border` / `text-error-text`), no blur/glow/translucency and no
`outline-none`; logical properties only. Four states: uploading (spinner +
`role="progressbar"` 2px bar + percent), processing (`Processing…`), ready (text
chip or 40px thumbnail + name + size + `Remove <name>`), error (`role="alert"`,
reason, `Retry`, remove). A `sr-only aria-live="polite"` region announces the
busy/ready transition.

**Composer.** Hidden `<input type="file" multiple accept={ATTACHMENT_ACCEPT}>`
driven by a quiet `Attach files` icon button (value reset after selection so the
same file can be picked twice); enter/leave-depth drag handlers on the form show
a solid `bg-elevated` "Drop to attach" hint with a `border-focusring` border;
paste on the textarea uploads image items as `pasted-screenshot.png` (plain text
paste is untouched); Send is disabled and Enter is blocked while any chip is
uploading or processing.

**Workspace state.** Drafts are per active session; switching sessions aborts
in-flight uploads (`draft.abort?.()`) and clears the list, and late upload results
for a previous session are discarded. Send builds
`{ parts: [textPart?, ...data-attachment parts] }` from **ready** drafts only,
clears the drafts, and sends. Failed chips do not block but are never sent.

### F5 review correction (F5-R1)

**Root cause:** `canSendAttachments` used `drafts.length > 0`, while
`attachmentsBlockReason` returns `null` for an error-only list and `submit` sends
only ready parts. With an empty textarea and one failed chip, Send was enabled
but clicking it silently did nothing.

**Correction:** new `hasReadyAttachments(drafts)` in `attachment-drafts.ts`
(backed by `readyAttachmentParts(drafts).length > 0`); `FloatingComposer` uses
it for `canSendAttachments`, so an error-only, uploading or processing list with
no text keeps Send disabled, while text + ready or ready-only still enables it.

**Tests added:** `hasReadyAttachments` returns `false` for `[error]`,
`[uploading]`, `[processing]` and `[]`, and `true` when any ready draft is
present; the appearance contract asserts the composer calls
`hasReadyAttachments(drafts)` and no longer uses `drafts.length > 0 &&
!attachmentBlock`.

### Tests (193 → 223 web tests)

* `attachment-drafts.test.ts` — validation (unsupported, empty, 2 MB / 10 MB, 10
  files, 3 images, 25 MB), blocking while uploading/processing, ready-only parts,
  size formatting.
* `attachments.test.ts` — fake `XMLHttpRequest`: multipart + credentials +
  progress, error envelope, network error, abort; preview URL, accept list,
  pasted naming, best-effort delete.
* `submission.test.ts` — attachment pending blocks `runSubmission`; permission
  guard still wins.
* `appearance-contract.test.ts` — AttachmentBar token/focus/role contract, picker
  + drag + paste wiring, session isolation and `data-attachment` send.

### Browser verification (isolated stack, production build behind Hono)

Desktop 1440 and mobile 390, dark and light:

| Check | Result |
| :--- | :--- |
| Paste a PNG into the composer | chip reaches `data-status="ready"`, name `pasted-screenshot.png`, thumbnail loaded from `/api/v1/attachments/…/raw`, Send enabled |
| Drag over the composer | "Drop to attach" shown, form border `rgb(139, 147, 157)` (`--ring`); hint clears after a balanced drag-leave |
| Mobile 390 light | chip + 40px thumbnail rendered, `documentElement.scrollWidth === innerWidth` (no overflow) |
| Console | **0 errors, 0 warnings, 0 CSP violations** |

Screenshots: `/tmp/opencode/f5/desktop-dark-chip.png`,
`/tmp/opencode/f5/mobile-light-chip.png`.

### Verification

| Command | Result |
| :--- | :--- |
| `pnpm --filter @mothership/web test` | **223 passed** |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **376 server + 223 web** |
| `pnpm --filter @mothership/server test:e2e` | **59 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |
| Parser | 47 total, 41 completed, 6 pending, `next_slice` = F6 |

### Remaining F6–F7 scope and limitations

* **F6** — persistent attachment cards in `AgentFeed` and the `Attachments`
  group in `VpsFilesDrawer` are not built; the server already keeps the
  `data-attachment` parts in `messages.parts_json` for them.
* **F7** — lifecycle sweeps (interrupted `processing`, 24-hour abandoned uploads)
  remain.
* No DOM test library is installed, so component behaviour is covered by pure
  logic tests plus source-contract assertions rather than rendered RTL tests.
* The browser run exercised paste and drag-hint; the native file picker dialog
  cannot be driven by the tooling, so the picker path is covered by the source
  contract and the same `addFiles` code path as paste.
* Upload of a chip removed before sending is best-effort; if the DELETE fails the
  orphan is swept by F7.

---

## 37. F6 — persistent attachment cards and the Files-drawer group (16 Dec 2026)

### What was built

| Piece | File |
| :--- | :--- |
| Session detail | `apps/server/src/routes/sessions.routes.ts` — `attachments: listSessionAttachments(id)` |
| Client API | `apps/web/src/lib/api.ts` — `SessionDetail.attachments`, `api.attachments.metadata(id)` (404 → `null`) |
| Card resolution | `apps/web/src/lib/attachment-cards.ts` |
| Feed card | `apps/web/src/components/canvas/AttachmentCard.tsx` |
| Feed wiring | `apps/web/src/components/canvas/AgentFeed.tsx`, `AgentWorkspace.tsx` |
| Drawer group | `apps/web/src/components/drawers/VpsFilesDrawer.tsx` |
| Docs | `docs/API.md` §3.4 example now carries `attachments` |

**Server.** `GET /api/v1/sessions/:id` now includes `attachments` from the
existing `listSessionAttachments` helper — active session/workspace ownership is
enforced and only the public DTO leaves the server (no `storage_key`, no path).

**Card.** `AttachmentCard` renders `bg-card border border-border rounded-lg`,
logical properties only, no blur/translucency/`outline-none`, and is **inert** —
never cherry or royal. Filename (`truncate`), size, sentence-case type badge,
optional "Truncated for the model" note, a quiet `Download` link
(`/api/v1/attachments/:id/raw`), and for ready images an authorized preview at
`max-h-48 object-contain` on `bg-canvas` with `onError` switching to the
unavailable state. A missing, `failed`, `processing` or deleted attachment keeps
the card in place as **"Attachment unavailable"** with no preview and no broken
image.

**Feed.** `AgentFeed` renders `data-attachment` parts through `AttachmentCard`,
indexed by the session's live attachments (seeded on session load and updated as
soon as an upload completes, so a just-sent attachment is ready immediately).

**Drawer.** `VpsFilesDrawer` gained an **Attachments** section, separate from
"Changed on VPS", loaded from the active session on open and reset on session
change: rows with thumbnail (ready images), filename, size and a quiet download
action; `"No attachments in this session"` when empty.

### Tests

* Server (`attachments.routes.test.ts`): session detail lists only that session's
  attachments, never another session's, and the payload contains no
  `storage_key` or `DATA_DIR`.
* Web (`attachment-cards.test.ts`): reference parsing (rejects URLs),
  ready/unavailable resolution, truncation flag, missing/failed/processing →
  unavailable, indexing, type labels.
* `appearance-contract.test.ts`: card tokens/inertness/unavailable fallback/
  preview `onError`/download; feed renders `data-attachment`; drawer has a
  separate Attachments group, the empty state and the `/raw` preview.

### Browser verification (isolated production build behind Hono)

| Check | Result |
| :--- | :--- |
| Drop `notes.md` + `shot.png`, type a prompt, Send | 2 cards render `state="ready"` immediately: `notes.md · 26 B · Markdown · Download`, `shot.png · 70 B · Image · Download`; `<img>` loaded from `/api/v1/attachments/<id>/raw` (`naturalWidth > 0`) |
| Reload and reopen the session | cards and the authorized preview survive (`messages.parts_json` hydration) |
| VPS Files drawer | **Attachments** section separate from **Changed on VPS**; 4 rows, 2 image previews |
| Fresh session, drawer open | `"No attachments in this session"`, 0 rows |
| Delete `notes.md` via API, reload | card stays in the feed as `state="unavailable"` with `"Attachment unavailable"`; 0 broken images |
| Mobile 390 light | `scrollWidth === innerWidth` (no overflow) |
| Console | **0 errors, 0 warnings, 0 CSP violations** |

Screenshots: `/tmp/opencode/f6/desktop-dark-cards.png`,
`desktop-dark-drawer.png`, `mobile-light-drawer.png`.

### Verification

| Command | Result |
| :--- | :--- |
| `pnpm --filter @mothership/web test` | **234 passed** |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **377 server + 234 web** |
| `pnpm --filter @mothership/server test:e2e` | **59 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |
| Parser | 47 total, 42 completed, 5 pending, `next_slice` = F7 |

### Remaining F7 scope and limitations

* **F7** — boot recovery of interrupted `processing` rows and the 24-hour
  abandoned-upload sweep are not implemented; a removed chip whose DELETE failed
  still leaves an orphan until F7.
* The feed card resolves status from the session's attachment list; a card for an
  attachment deleted in another tab shows unavailable after the next refresh,
  not instantly.
* Images in the drawer and feed use the normalized preview; the original upload
  is not exposed.
* No DOM test library is installed, so component behaviour is covered by pure
  logic tests plus source-contract assertions.

---

## 38. F7 — attachment lifecycle management (16 Dec 2026)

### What was built

| Piece | File |
| :--- | :--- |
| Lifecycle queries | `apps/server/src/db/queries.ts` |
| Lifecycle service | `apps/server/src/services/attachments.service.ts` |
| Deletion cleanup | `apps/server/src/routes/sessions.routes.ts`, `workspaces.routes.ts` |
| Boot recovery + sweep timer | `apps/server/src/index.ts` |
| Log redaction | `apps/server/src/lib/redact.ts`, `app.ts`, `orchestrator.ts` |
| Provider disclosure | `apps/web/src/components/composer/AttachmentBar.tsx` |
| Shared retention | `packages/shared/src/attachment.schema.ts` — `abandonedRetentionMs` (24 h) |
| Docs | `docs/SECURITY.md` §3.8 |

**Deletion.** `DELETE /api/v1/sessions/:id` calls `removeSessionAttachments(id)` —
rows plus `${DATA_DIR}/attachments/<session_id>/`. `DELETE
/api/v1/workspaces/:id` calls `removeWorkspaceAttachments(id)` across every
session in that workspace (and by `workspace_id` for any row whose session was
already gone), never touching another workspace.

**Recovery.** `recoverInterruptedAttachments()` on boot marks every `processing`
row `failed`, clears `derived_json` and removes its partial directory. The
hourly sweep does the same for `processing` rows older than
`imageProcessingTimeoutMs`.

**Abandoned + orphan sweep.** `sweepAbandonedAttachments({ now?, retentionMs? })`
removes `ready` rows older than 24 h that no persisted `messages.parts_json`
references (exact `data-attachment` id match); referenced attachments are never
swept and fresh unreferenced uploads stay. `sweepOrphanAttachmentDirectories()`
removes directories with no active row (deleted session/workspace, failed
pre-send DELETE), validating every name against `SAFE_ID` and containment under
`attachmentRoot()`. `runAttachmentLifecycleSweep()` combines all three and runs
hourly from `index.ts` on an `.unref()` timer.

**Quota.** `sumAttachmentBytesForSession` sums live rows, so deleting or sweeping
frees the 100 MB session quota immediately.

**Log hygiene.** `redactForLog()` strips inline `data:image/...;base64,...`
payloads, long base64 runs and the `${DATA_DIR}` / `${WORKSPACES_DIR}` absolute
paths, and caps the length. It is applied to `app.ts` `onError` and the agent's
upstream-error log; attachment routes and the service never log content.

**Provider disclosure.** The composer attachment bar now states, in
`text-start text-micro text-ink-secondary`: attachments are sent to the configured
AI provider — text as bounded context, images as normalized previews only when
the selected model supports vision.

### Tests

* Route (`attachments.routes.test.ts`): session delete purges rows + disk tree;
  workspace delete purges all its sessions and leaves another workspace intact.
* Service (`attachments.service.test.ts`): boot recovery (`failed`,
  `derived_json = NULL`, partial dir removed); sweep marks only timed-out
  `processing` rows; 24 h abandoned sweep removes the unreferenced old upload and
  **keeps** the message-referenced and the fresh ones; orphan-directory sweep
  removes unlinked folders and keeps live ones; quota freed on delete; log
  redaction and a console spy proving no content, image payload or `DATA_DIR`
  path is logged during upload/read/error.
* Web (`appearance-contract.test.ts`): the disclosure text and its neutral
  token classes.

### Mutation evidence

| Mutation | Result |
| :--- | :--- |
| `isReferencedInMessages` guard removed from the abandoned sweep | **1 failure** — `sweeps unreferenced ready uploads older than 24h … → Attachment not found` (the referenced attachment was deleted) |
| `removeSessionAttachments(id)` skipped on `DELETE /api/v1/sessions/:id` | **1 failure** — `DELETE /api/v1/sessions/:id purges the session attachments and disk tree → expected 1 to be 0` |

Both reverted and verified by `grep`.

### Verification

| Command | Result |
| :--- | :--- |
| `pnpm --filter @mothership/server test` | **386 passed** |
| `pnpm --filter @mothership/web test` | **235 passed** |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **386 server + 235 web** |
| `pnpm --filter @mothership/server test:e2e` | **59 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |
| Parser | 47 total, 43 completed, 4 pending, `next_slice` = D4 |

**Phase F is complete** (F0–F7 all checked). `next_slice` moves to **D4 — build
and smoke-test the release image**.

### Limitations

* The sweep timer runs hourly in-process; a deployment that stays down longer
  than 24 h simply sweeps on its next start (boot recovery runs immediately).
* Orphan-directory sweeping relies on directory names being valid ids; an
  unexpected non-id directory under `attachments/` is left alone rather than
  deleted.
* `redactForLog` cannot identify arbitrary plain text that an error message
  itself chose to include; it covers the payload/path classes the server
  controls, and the application never logs attachment text.
* D4 (release image build/smoke) and R1–R3 are not started.

---

## 39. D4 — release image packaging fix, BLOCKED on Docker access (16 Dec 2026)

**Status: D4 is NOT complete and is NOT checked in `PLAN.md`.** The release image
could not be built or smoke-tested in this session because the Docker daemon is
not reachable by this user (`docker info` → `permission denied … /var/run/docker.sock`;
the user is not in the `docker` group and `sudo` requires a password). No
`docker compose build` or container smoke was run, and no image size is reported.

### Packaging defect found and fixed (verified in a deployed tree)

Building the server and running it from a `pnpm deploy --prod` tree — the exact
layout the image uses (`/app/dist/index.js` + deployed `node_modules`) — crashed
at startup:

```
Error: Dynamic require of "child_process" is not supported
    at …/detect-libc/lib/detect-libc.js (dist/index.js)
```

`esbuild` was bundling `sharp` (and its CJS `detect-libc` dependency) into the
ESM bundle; native/prebuilt modules cannot be inlined that way. With
`--external:sharp` the next crash was `Dynamic require of "tty"` from `debug`
(pulled in by the same graph), because the ESM bundle had no `require`.

**Fix** in `apps/server/package.json` `build`:

* `--external:sharp` alongside `--external:better-sqlite3`
* `--banner:js="import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);"`

`Dockerfile` comment updated to match (it claimed better-sqlite3 was the only
external).

### Verified locally in the deployed tree (container-equivalent)

| Check | Result |
| :--- | :--- |
| `node dist/index.js` from `pnpm deploy --prod` | boots, `GET /api/v1/health` → `200 {"status":"ok"}` |
| Upload a 2400×1800 EXIF JPEG | `201`, `media_type: image/png`, `derived: { width: 1568, height: 1176, preview: "preview" }` — **sharp prebuilt binaries load and run** |
| `GET /api/v1/attachments/:id/raw` | `200`, `content-type: image/png`, `x-content-type-options: nosniff`, `content-security-policy: default-src 'none'; sandbox`, `content-disposition: inline; filename="exif.jpg"` |
| Normalized preview | `format: png`, `1568×1176`, `exif: null`, the embedded `D4-EXIF-SECRET` marker is absent from the bytes |

### Not executed (blocked)

`docker compose build` (D4's verify command), image size, the containerized
Compose smoke suite (non-root UID, hardening, D2.1 refusal, auth cookie over
Caddy HTTPS, clone + restart persistence, attachment upload inside the container,
Caddy `request_body` 11 MB, `/theme.js` + CSP headers behind Caddy, browser
themes), and teardown. All remain open for D4.

### Verification (non-Docker)

| Command | Result |
| :--- | :--- |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **386 server + 235 web** |
| `pnpm --filter @mothership/server test:e2e` | **59 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |
| `docker compose build` | **blocked — Docker socket permission denied** |
| Parser | 47 total, 43 completed, 4 pending, `next_slice` = D4 |

### To unblock D4

Grant the user access to the Docker daemon (add to the `docker` group and
re-login, or provide passwordless sudo for `docker`), then re-run
`docker compose build` and the isolated Compose smoke suite.

---

## 40. D4 — release image build and isolated Compose smoke (16 Dec 2026)

**Supersedes §39** (Docker access was granted mid-session; the user is now in the
`docker` group, and the session picked it up with `newgrp docker`).

### Packaging fix (kept from §39)

`apps/server/package.json` `build` now uses `--external:sharp` alongside
`--external:better-sqlite3` plus a `createRequire` banner:

```
esbuild src/index.ts --bundle --platform=node --format=esm --target=node22 --sourcemap --outfile=dist/index.js --external:better-sqlite3 --external:sharp --banner:js="import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);"
```

Without it the deployed ESM bundle crashed on startup (`Dynamic require of
"child_process"` from `detect-libc` inside `sharp`, then `"tty"` from `debug`).
`Dockerfile`'s comment was updated to match.

### Image

| Item | Value |
| :--- | :--- |
| Build command | `docker compose build --no-cache` (exit 0) and final `docker compose build` |
| Image | `mothership-code:local` |
| Image ID | `sha256:7fc53fc96de87f790daae37c21d89525681228049c27055aa84371e1977feda8` |
| Size | `1.02GB` (`1023652606` bytes) |
| Base revision | `c4d86f8` (F7 commit) + uncommitted D4 `Dockerfile` / `apps/server/package.json` |

### Isolated Compose smoke (`-p mothership-d4-smoke`)

Disposable env file and a temporary override file outside the repo mapped Caddy
to host `8080:80` / `8443:443` (host 80/443 were already in use). Tracked
`docker-compose.yml` and `Caddyfile` were not modified.

| Check | Observed |
| :--- | :--- |
| Startup | `app` healthy, `caddy` up; `GET /api/v1/health` inside container `200 {"status":"ok"}`, via Caddy HTTPS also `200 {"status":"ok"}` |
| Non-root / hardening | `uid=10001(mothership) gid=10001(mothership)`; `touch /etc/x` → `Read-only file system`; `/app/data` and `/workspaces` writable |
| D2.1 policy | `GET /api/v1/system` → `run_command_enabled: false`; one-off container with `NODE_ENV=production` + `RUN_COMMAND_ENABLED=true` refuses to boot: `RUN_COMMAND_ENABLED: command execution cannot be enabled in production until Phase C2 isolates it` |
| Admin auth | Unauthenticated `/api/v1/workspaces` and `/api/v1/attachments/x` → `401`; login over Caddy HTTPS sets `mothership_session=<redacted>; Max-Age=86400; Path=/; HttpOnly; Secure; SameSite=Strict` |
| Persistence | Seeded a local git repo in `/workspaces/demo` + workspace/session rows; uploaded `notes.md` and a 2400×1800 EXIF JPEG → `201`, image `media_type: image/png`, `derived: { width: 1568, height: 1176, preview: "preview" }`. `docker compose … restart app` → health `200`, SQLite rows `{workspaces:1, sessions:1, attachments:2}`, `/workspaces/demo/README.md` present, 2 attachment dirs present, `/raw` still `200` |
| `sharp` in container | Normalized preview inspected: `{"format":"png","w":1568,"h":1176,"exif":null,"secret":false}` — prebuilt `@img/sharp-*` binaries load and run |
| `/raw` headers | `HTTP/2 200`, `content-type: image/png`, `x-content-type-options: nosniff`, `content-security-policy: default-src 'none'; sandbox`, `content-disposition: inline; filename="exif.jpg"` |
| Caddy body limit | 12 MB upload → `413` |
| Session deletion | `DELETE /api/v1/sessions/sess-d4` → `{"deleted":true,...}`, `attachments` rows `0`, `/app/data/attachments/sess-d4` removed |
| HTTPS headers | `/` → `content-security-policy: default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`, `strict-transport-security: max-age=31536000; includeSubDomains`, `x-content-type-options: nosniff`, `x-frame-options: DENY`, `referrer-policy: no-referrer`, `cache-control: no-cache`; `/theme.js` → `200`, `cache-control: no-cache`, `content-type: text/javascript; charset=utf-8`, `x-content-type-options: nosniff` |
| Browser (headless Helium + `--ignore-certificate-errors`, against `https://localhost:8443`) | `window.isSecureContext: true`; Dark default (`dark` class, `color-scheme: dark`, no stored preference); `/theme.js` loaded before paint; feed cards `ready`: `notes.md · 33 B · Markdown · Download`, `exif.jpg · 25.3 KB · Image · Download`; preview `<img>` loaded from `/api/v1/attachments/<id>/raw` at `1568×1176`; VPS Files drawer shows **Attachments** (2 rows, 1 preview) separate from **Changed on VPS**; Settings → Appearance → Light persisted (`stored: "light"`, `dark: false`) across reload with cards still ready; mobile 390 → `scrollWidth === innerWidth` |
| Console | **1 pre-existing CSP security entry** per page load: `Note that 'script-src' was not explicitly set, so 'default-src' is used as a fallback.` from `/assets/ai-*.js` (Zod v4 `allowsEval` inside the AI SDK does a caught `new Function("")` probe; CSP blocks it as intended). Plus the expected `401` on `/api/v1/auth/me` before login. No application errors, no network failures. Earlier F5/F6 checks missed this entry because console capture started after page load. |

Screenshots (retained outside the repo): `/tmp/opencode/d4/https-dark-cards.png`,
`https-dark-drawer.png`, `https-light-cards.png`, `https-light-drawer.png`,
`https-mobile-light-drawer.png` (plus the earlier http-port set).

### Teardown

`docker compose -p mothership-d4-smoke … down -v --remove-orphans` removed all
five named volumes and the network; the disposable browser container and its two
volumes were removed; the temporary Caddy root CA was deleted from the user NSS
store; temporary fixtures/scripts were removed. `docker ps -a` and `docker volume
ls` show zero leftover `mothership-d4*` / `d4-browser*` objects.

### Deviations / limitations

* **CSP console entry.** The strict-CSP browser smoke is not literally "0
  console/CSP errors": one pre-existing Zod v4 eval probe inside the AI SDK logs
  a CSP security error on every page load. It is caught by Zod and does not break
  the app, but it is a real console entry. Because of the explicit D4 rule
  ("mark checked only if every smoke check passes cleanly"), **D4 is left
  unchecked in `PLAN.md`** pending a decision: accept the known entry, or approve
  a follow-up to avoid loading Zod's eval probe (e.g. jitless configuration
  before the AI SDK chunk evaluates).
* **Local clone fixture.** `POST /api/v1/workspaces` validates `repo_url` as a
  GitHub HTTPS URL, so an offline local bare-repo clone through the API was not
  possible. The persistence check seeded a local git checkout in the workspace
  volume and verified SQLite rows/files across `restart app`; clone logic itself
  is covered by the existing server/e2e suites.
* D4/R1–R3 remain uncommitted; R1–R3 are not started.

### Verification (final)

| Command | Result |
| :--- | :--- |
| `docker compose build` | exit 0 — `Successfully built 7fc53fc96de8`, `Successfully tagged mothership-code:local` (clean `--no-cache` build earlier produced the same image) |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | clean |
| `pnpm test` | **386 server + 235 web** |
| `pnpm --filter @mothership/server test:e2e` | **59 passed** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |

### Resolution note (owner acceptance)

Both D4 notes were reviewed and accepted by the project owner:

* The Zod v4 `new Function("")` probe is a benign, caught feature-detection
  attempt; the logged CSP entry actually confirms `default-src 'self'` blocks
  `eval` as intended. No CSP relaxation is needed.
* Live `github.com` cloning from the release image is deferred to **R2** on the
  live VPS; the seeded local git checkout check in §40 covers the container
  persistence path for D4.

D4 is accepted and checked in `PLAN.md`.

---

## 41. R1 — release regression testing (16 Dec 2026)

### Verified release revision

| Item | Value |
| :--- | :--- |
| Commit | `5c7cfc49c50ff65d581da2722d49b4f93b6838f2fa5644b22b611f99f9edca09` (`5c7cfc4`) |
| Branch / remote | `main` pushed to `origin/main` (`3fe078c..5c7cfc4`), `git status --short --branch` shows `## main...origin/main` (0 ahead) |
| Worktree at gate time | only external `AGENTS.md`, `.cursor/`, `.kiro/`, `CLAUDE.md` present/untouched |

The complete release regression gate was run freshly against this pushed HEAD.

### Gate results

| Command | Result |
| :--- | :--- |
| `pnpm -r typecheck` | clean — `apps/server typecheck: Done`, `apps/web typecheck: Done` |
| `pnpm lint` | clean — `$ eslint .` with no findings |
| `pnpm format:check` | clean — `All matched files use Prettier code style!` |
| `pnpm test` | **235 web tests passed** (13 files) + **386 server tests passed** (23 files) |
| `pnpm --filter @mothership/server test:e2e` | **59 tests passed** (1 file) |
| `pnpm -r build` | clean — server `Done in 91ms`, web `✓ built in 4.30s` |
| `docker compose build` | exit 0 — `Successfully built 3ed546c43807`, `Successfully tagged mothership-code:local` |
| Release image | `mothership-code:local`, ID `sha256:3ed546c43807b46e7a67a44b3f79c571c693a10663235ae263688171b9472651`, size `1.02GB` (`1023770299` bytes) |
| `git diff --check` | clean |

No test containers, volumes, or networks were left behind (`docker ps -a` / `docker volume ls`
contain no `mothership-d4*` / `d4-browser*` objects).

### Scope note

The local workspace and release-image gates are complete against the pushed
release SHA. Live VPS deployment checks — including live `github.com` cloning
over HTTPS, real Caddy/Let's Encrypt TLS, and production volume persistence —
belong to **R2** and were not started. R1 is checked in `PLAN.md`; R1 changes
are uncommitted for review.

---

## 42. R2 — live VPS deployment & judge demo prep (16 Dec 2026)

**Status: R2 live deployment is PENDING and remains `[ ]` unchecked in
`PLAN.md`.** The deployment and troubleshooting documentation was authored and
the AWS/Cloudflare infrastructure is verified live, but `docker compose up -d`
and the §7 acceptance checklist on the EC2 host are not finished. No live HTTPS
check, provider configuration, demo repository preload, or live
`Commit & Open PR` has been performed yet.

### Provisioned infrastructure (verified)

| Component | State |
| :--- | :--- |
| AWS EC2 (`us-east-1`) | `i-0752206615c101755` — `m7i-flex.large`, `running`, Ubuntu 24.04 `ami-0a084a1652a5603a3`, IMDSv2 `required`, `30 GiB gp3` encrypted `vol-06324185839e5ff5b` |
| Security group | `sg-0f34a02d47f7ab19c` — `22` restricted to operator IPv4 `152.59.55.28/32`; `80`/`443` TCP + `443` UDP open |
| Elastic IP | `98.88.99.125` (`eipalloc-04ac656a332ec3aaa`) |
| Cloudflare DNS (`zvirox.in`) | `A` record `mothership.zvirox.in` → `98.88.99.125`, `proxied: false`, record ID `f0d334121f0e97caddd9cac6e754a01e` |
| DNS verification | `getent hosts mothership.zvirox.in` resolves to `98.88.99.125` |

Earlier in the session there was no VPS DNS record or operator provider/PAT
credential access; the infrastructure above is now provisioned. The remaining
gate is SSH access to `ubuntu@mothership.zvirox.in` for Docker install, clone,
and `docker compose build`, followed by the owner filling `.env` secrets and
running `docker compose up -d` + the acceptance checklist.

### Documentation authored

| File | Purpose |
| :--- | :--- |
| `docs/SETUP.md` | Deployment and judge-demo setup guide: VPS prerequisites, production `.env` (never committed), Compose build/start/verification, Fireworks Nexus + Climin AI Gateway setup with spending limits/rotation, two clean demo repositories with `PLAN.md` and scoped short-lived PATs, attachment + D2.1 boundaries, and the exact R2 live acceptance checklist |
| `docs/DEBUGGING.md` | Production troubleshooting: startup and D2.1 refusal, Caddy/Let's Encrypt + 11 MB `413`, auth/CSRF/cookie issues and rotations, provider/streaming/vision, attachment normalization/`sharp`/`DATA_DIR` and sweeps, git clone / `Commit & Open PR` / D5 recovery states, and CSP notes including the benign caught Zod v4 probe |

No source code, `Dockerfile`, `docker-compose.yml`, `Caddyfile`, package files,
lockfiles, `.env*`, or `docs/FIX_AND_FEATURES.md` were modified.

### Operator runbook (execute on/with the VPS)

1. Point the DNS `A` record for `mothership.zvirox.in` at the VPS IPv4 (DNS-only
   if Cloudflare proxying would block ACME), and open TCP `80`/`443` (and UDP
   `443` if using HTTP/3) in the cloud firewall and host firewall.
2. On the VPS: `git clone https://github.com/climin-ai/mother-ship-code.git` (or
   `git pull --ff-only`), then `cd mother-ship-code`.
3. Create the untracked `.env` (`cp .env.example .env; chmod 600 .env`) with
   `MOTHERSHIP_DOMAIN=mothership.zvirox.in`, a strong
   `MOTHERSHIP_ADMIN_PASSWORD`, two separate `openssl rand -hex 32` values for
   `MOTHERSHIP_ENCRYPTION_KEY` and `MOTHERSHIP_JWT_SECRET`, and
   `RUN_COMMAND_ENABLED=false`. Never commit or print it.
4. Run `docker compose build && docker compose up -d`; confirm `app` healthy and
   only `caddy` publishes `80`/`443` (`docker compose ps`). Verify
   `https://mothership.zvirox.in/healthz` → `ok`, `/api/v1/health` →
   `{"status":"ok"}`, valid TLS/HSTS/strict CSP, and authenticated
   `/api/v1/system` → `"run_command_enabled": false`.
5. Configure Fireworks Nexus and Climin AI Gateway in the Provider & Model modal
   (keys encrypted at rest), with provider spending limits and a rotation plan;
   verify `has_api_key: true` and never log keys.
6. Preload two clean trusted public demo repos containing a valid `PLAN.md`
   (`## Phase` + `- [ ] **Title**` + optional `**Verify:**`), using repository-
   scoped short-lived fine-grained PATs (`Contents: R/W`, `Pull requests: R/W`)
   only for PR shipping; revoke PATs after the demo.
7. Run the R2 acceptance checklist in `docs/SETUP.md` §7: incognito sign-in,
   `/next` on a preloaded repo, streaming speed, HTTPS stability, live diff
   review, a real `Commit & Open PR` whose pushed commit matches the preview and
   whose `pull_requests` row is recorded, attachment upload/chat + 11 MB limit,
   and D2.1 disabled-shell checks (refusal without spawning a process, app data
   out of reach, file tools/`/next` still work, elevated modes unavailable,
   residual limitations read).
8. Record URLs/PR IDs/commit SHAs/screenshots (never secrets/cookies) in
   `VERIFICATION.md` and check R2 in `PLAN.md` only after every item passes.

### Verification (docs only)

| Command | Result |
| :--- | :--- |
| `pnpm format:check` | clean (after formatting) |
| `git diff --check` | clean |
| Parser | 47 total, 45 completed, 2 pending, `next_slice` = R2 |

R2 remains unchecked; R3 is not started.

---

## 43. R2 — live-VPS bug fixes (16 Dec 2026)

**R2 remains `[ ]` unchecked in `PLAN.md`**; the live VPS deployment and §7
acceptance checklist are still pending. These are the pre-deployment fixes.

### 1. Default model, provider/session persistence and key-gated model locking

* `DEFAULT_MODEL` now defaults to `auto` (Fireworks Nexus Auto) in
  `apps/server/src/config.ts` and `.env.example`; docs updated in
  `docs/DATABASE.md` §7, `docs/API.md` examples, `ARCHITECTURE.md`,
  `docs/SETUP.md`, `docs/INTEGRATIONS.md` and `docs/HOSTING.md`.
  `accounts/fireworks/models/deepseek-v3p1` remains an explicit catalog choice.
* Migration `012_default_fireworks_nexus_auto` updates existing `prov_fireworks`
  defaults and `prov_fireworks` sessions still on the old default to `auto`,
  leaving explicit choices and other providers untouched; documented in
  `docs/DATABASE.md` §7.
* `ModelProviderModal` + `session-store` persist **Use selection** with
  `PATCH /api/v1/providers/:id` (`default_model`, `is_default: true`) and, when a
  session is active, `PATCH /api/v1/sessions/:id` (`provider_id`, `model_id`,
  `reasoning_effort`), then refresh providers/sessions; loading and `role="alert"`
  error states are shown, and failures propagate (no silent catch).
* `POST /api/v1/chat` persists a resolved provider/model/reasoning effort that
  differs from the session after `resolveChatAttachments` and alongside
  `touchSession`, so `refreshSessions()` cannot snap the UI back.
* Provider headers stay clickable for key entry; models for a provider with
  `has_api_key === false` are disabled with the note
  `Add an API key below to enable models`, and **Use selection** is disabled
  while the provider has no key. The composer shows a non-blocking
  "No API key configured…" prompt with an **Add API key** button; server/API
  behavior for keyless local endpoints is unchanged.

### 2. Consistent PLAN.md detection

* Extracted the pure parser into `apps/server/src/services/plan-parser.ts`
  (`plan.service.ts` re-exports `parsePlan`).
* `detectPlanMd()` now checks for runnable `- [ ] **Title**` / `- [x] **Title**`
  slices (with containment/size guards) instead of file existence, so
  `workspaces.has_plan_md`, the sidebar `plan` badge and `/next` are only offered
  for runnable plans.
* `VpsFilesDrawer` distinguishes a missing file from an existing non-runnable
  file with `"PLAN.md exists, but has no - [ ] **Task** slices for /next."`;
  `WorkspaceDetails` reads the live plan (`plan?.has_plan_md`) for its `/next`
  callout. `/next` server validation remains unchanged.

### 3. Safe Markdown rendering

* Added pure parser `apps/web/src/lib/markdown.ts` and renderer
  `apps/web/src/components/canvas/MarkdownText.tsx` (no new packages, no
  `dangerouslySetInnerHTML`, no raw HTML interpretation): `#`/`##`/`###`
  headings, paragraphs, **bold**, *italic*, inline code, fenced code blocks,
  bullet/numbered lists, horizontal rules and pipe tables.
* Assistant text parts in `AgentFeed` use `MarkdownText`; code blocks and tables
  scroll inside `max-w-full overflow-x-auto` containers using `font-mono`,
  `bg-canvas`, `border-line` and logical properties. Raw `<script>`/HTML stays
  escaped text.

### 4. Post-PR diff cleanup and inline PAT management

* `DiffViewerCard` collapses to a shipped summary with the clickable
  `PR #N Opened ✓` link when `shipped` is set and `filesChanged === 0`, hiding
  the stale branch/commit/PR inputs; `shouldClearShipped` still restores the
  full card when a new review snapshot appears.
* `WorkspaceDetails` adds an inline **Add PAT** / **Rotate PAT** form backed by
  `PATCH /api/v1/workspaces/:id`, clears the input, refreshes workspaces, shows
  loading/`role="alert"` error states, uses `border-input-border bg-background`
  and the 2px focus ring, and never echoes the stored PAT.

### 5. Empty assistant placeholders

* `apps/web/src/lib/feed-parts.ts` filters assistant messages with zero
  renderable/non-empty parts in `AgentFeed`, preventing an orphan `Mothership`
  label row after a failed run before any streamed content.

### Tests added

* Server: `config.test.ts` (`DEFAULT_MODEL=auto`), `migrations.test.ts`
  (migration 012 idempotence/custom choices), `plan.test.ts` / `plan-read.test.ts`
  (table-only PLAN.md, `detectPlanMd`), `e2e.agent.test.ts` (chat selection
  persistence, rejected turn leaves session untouched, `/next` with no runnable
  tasks → `409`).
* Web: `model-selection.test.ts` (locking + both PATCH calls + error
  propagation), `markdown.test.ts` (parser + SSR rendering + escaped raw HTML),
  `feed-parts.test.ts` (empty assistant suppression + SSR AgentFeed),
  `ship-recovery.test.ts` (`showShippedSummary`), `appearance-contract.test.ts`
  (R2 modal/store/plan/markdown/PAT/shipped contracts).

### Browser verification (isolated production build on port 3950)

| Check | Result |
| :--- | :--- |
| Provider modal lock | Fireworks/Climin models disabled with `Add an API key below to enable models`; **Use selection** disabled; provider headers clickable |
| Save key + selection | Fireworks key saved (`configured`, input cleared, models enabled); Nexus Auto selected; provider default/is_default persisted; reload shows `Fireworks Nexus · auto · Max` |
| Active-session persistence | Switched to DeepSeek V3.1 → session + provider default updated; reloaded still DeepSeek; switched back to Nexus Auto → reload shows `auto`; DB session `provider_id=prov_fireworks, model_id=auto, reasoning_effort=max` |
| WorkspaceDetails PAT | Add PAT → badge `configured`, button `Rotate PAT`; rotate → still configured; DB value encrypted and not plaintext |
| Markdown | `h1`/`h2`/`h3`, `strong`, `em`, inline code, code block (`max-w-full overflow-x-auto … bg-canvas border-line font-mono`), table (`max-w-full overflow-x-auto`), lists and `hr` rendered; no raw `#`/`**`/fences/table pipes; `<script>` escaped as text |
| Mobile/desktop | `scrollWidth === innerWidth` at 1440 and 390 in both dark and light themes; code/table containers scroll internally (`preOverflow: true`, `tableOverflow: true` at 390) |
| Empty assistant | Only 1 `Mothership` label for the real assistant message; empty placeholder suppressed |
| Console | Only the known benign Zod v4 CSP probe entry (`script-src` fallback); zero app errors and zero new CSP violations |

Screenshots: `/tmp/opencode/r2/desktop-dark-markdown.png`,
`desktop-light-markdown.png`, `mobile-light-markdown.png`,
`mobile-dark-markdown.png`.

### Verification

| Command | Result |
| :--- | :--- |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | `All matched files use Prettier code style!` |
| `pnpm test` | **257 web passed** (16 files) + **393 server passed** (24 files) |
| `pnpm --filter @mothership/server test:e2e` | **62 passed** (1 file) |
| `pnpm -r build` | clean — server `Done in 90ms`, web `✓ built in 4.05s` |
| `git diff --check` | clean |

All changes are unstaged and uncommitted for review; R2 remains unchecked.

---

## 44. R2 — live-VPS acceptance completed (16 Dec 2026)

The deployed instance at `https://mothership.zvirox.in` was verified by the
operator against commit `5ef3bb1`. No `.env` values, API keys, PATs or cookies
are recorded here.

### Live HTTPS and access gates

| Check | Observed |
| :--- | :--- |
| `GET https://mothership.zvirox.in/healthz` | `200 ok` |
| `GET https://mothership.zvirox.in/api/v1/health` | `200 {"status":"ok"}` |
| Transport / app headers | HSTS and strict CSP present |
| `GET /api/v1/workspaces` unauthenticated | `401` |
| `GET /api/v1/system` unauthenticated | `401` |

### Auth and appearance

* Incognito sign-in succeeded; session persisted across page reloads.
* Dark/Light appearance selection persisted across reloads.

### Providers, streaming and Markdown

* Fireworks Nexus API key stored encrypted; `Nexus Auto` (`auto`) persisted
  across reloads.
* Live tool streaming observed at up to **1,036 tok/s**; Markdown rendered on the
  canvas.

### `/next`, live diff and `Commit & Open PR`

* `/next` executed on `screen-studio-pro`: `10.1 Direct PipeWire DMA-BUF
  Ingestion`, 2 files changed, `+357 -107`.
* Live diff review followed by a real `Commit & Open PR`:
  * PR: `https://github.com/zvirox/net-watch-pro/pull/3`
  * Branch: `feat/mothershiptest`
  * Commit: `6b9f806`
  * 7 files changed, `+602 -107` matching the reviewed diff preview
  * PR closed after verification.

### Attachments

* Uploaded `ATP_thumbnail.png` (`66.3 KB`); persistent feed card showed the
  authorized preview and `Download`.
* The vision-disabled fallback response was returned honestly (image skipped
  with an explanation; no image bytes sent).

### D2.1 enforcement

* Deployed UI showed the `Shell disabled` badge.
* `"run ls"` was refused as a `run_command` request cleanly without spawning a
  process; workspace file tools and `/next` continued working.
* Elevated modes remained unavailable and the operator reviewed the residual
  limitations in `docs/SECURITY.md` §3.7/§4.2.

### Roadmap

R2 is marked complete in `PLAN.md`; R3 remains pending.

---

## 45. G1 — launch-readiness UX polish (16 Dec 2026)

**Phase G added to `PLAN.md` above Phase R** with G1 checked and G2, G3 and R3
unchecked. Part 1 (`docs/MARKETING.md`) was already committed and pushed as
`076f4a2`; all G1 changes remain unstaged/uncommitted for review.

### Implemented

* **Welcome & Feature Tour:** `apps/web/src/lib/welcome-tour.ts` persists
  dismissal under `mothership.tour.dismissed` with safe storage guards matching
  `theme.ts`. `WelcomeTourDialog.tsx` renders five cards (stack/providers,
  `/next` + D2.1, snapshot diffs/PRs, attachments/vision/themes) with
  `1 / 5` indicator, Previous/Next, ArrowLeft/ArrowRight/Escape, Skip, and
  Get Started / Clone Your First Repo. It opens automatically on `WorkspacePage`
  for first visits and can be reopened from Settings → **Product Tour** and from
  **WorkspaceDetails**.
* **Sidebar navigation:** `session-store` now accepts `selectSession(null)` and
  tracks overview mode so background refreshes do not snap back to an
  auto-selected session until a session or workspace switch. `Home` returns to
  WorkspaceDetails with an active indicator; `Automations /next` closes the
  mobile drawer first, opens `VPS Files` after refreshing the plan, or opens
  Clone Repo when no workspace exists.
* **Shipped Pull Requests:** added `WorkspacePullRequest` in `api.ts` matching
  `docs/API.md` §3.3 exactly (`id`, `workspace_id`, `pr_number`, `title`,
  `pr_url`, `status`, `created_at`); `ShippedPullRequest` remains the `createPr`
  response type. `WorkspaceDetails` fetches `GET /api/v1/workspaces/:id/prs`
  with loading/empty/error states and cancellation on workspace switch/unmount,
  rendering PR number (or pending), title, status, formatted UTC date, and only
  strict GitHub PR links via `safePullRequestUrl`/`isPullRequestUrl`.
* **Code Copy button:** `MarkdownText.tsx` renders a **Copy** / **Copied ✓**
  button (`aria-label="Copy code"`) on fenced code blocks using
  `copyTextToClipboard` (`navigator.clipboard.writeText` with guarded legacy
  fallback) and timer cleanup.
* **Docs:** `ARCHITECTURE.md` §2 and `DESIGN.md` §6.3 list
  `WelcomeTourDialog.tsx` (and `welcome-tour.ts`).

### Tests added

* `welcome-tour.test.ts` — key, dismissal persistence, invalid values and
  throwing/unavailable storage.
* `g1-ui.test.ts` — shipped PR helper/URL safety, clipboard helper (modern,
  unavailable, fallback), WorkspaceDetails Shipped PRs contract, MarkdownText
  copy UI contract, sidebar/store navigation contract, and Welcome Tour wiring
  contract.
* `markdown.test.ts` — SSR copy control on fenced code blocks.
* `appearance-contract.test.ts` — G1 solid-token/focus/logical-CSS checks for
  `WelcomeTourDialog`, `MarkdownText`, `WorkspaceDetails` and `LeftSidebar`.

### Browser verification (isolated production build on port 3960)

| Check | Result |
| :--- | :--- |
| First-visit tour | Auto-opened after login at `1 / 5`; Previous disabled on step 1; Next/Previous stepped through all 5 cards and headings; final button `Get Started` (workspace exists); Get Started/Skip dismissed and persisted (`mothership.tour.dismissed=true`) across reload |
| Reopen paths | Settings → Product Tour reopened the tour at `1 / 5`; WorkspaceDetails → Product Tour also reopened it; Escape closed it; Skip dismissed cleanly |
| Sidebar navigation | Home returned to WorkspaceDetails (`aria-current="page"`); Automations opened the VPS Files drawer showing `PLAN.md Queue` and the seeded `G1 Demo Task` |
| Shipped PRs | Card rendered `PR #7 · Demo shipped PR`, pending row `PR pending · Pending PR record`, status/date, and exactly one safe link `https://github.com/zvirox/net-watch-pro/pull/7`; unsafe `javascript:` row had no link |
| Code Copy | Real button click changed `Copy` → `Copied ✓` on the fenced code block |
| Themes / overflow | `scrollWidth === innerWidth` at 1440 and 390 in both Dark and Light; tour open at 390 had no page overflow |
| Console | Only the known benign Zod v4 CSP probe entry; zero app errors and zero new CSP violations |

### Verification

| Command | Result |
| :--- | :--- |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm format:check` | `All matched files use Prettier code style!` |
| `pnpm test` | **273 web passed** (18 files) + **393 server passed** (24 files) |
| `pnpm --filter @mothership/server test:e2e` | **62 passed** (1 file) |
| `pnpm -r build` | clean — server `Done in 90ms`, web `✓ built in 4.02s` |
| `git diff --check` | clean |

All Part 2 changes are unstaged and uncommitted for review.

---

## 46. G2 + G3 — vision, provider UI, composer palettes and `/compact` (16 Dec 2026)

Part 1 committed and pushed Slice G1 as `bedcf2e`
(`feat(web): add welcome tour, sidebar navigation, shipped PRs and code copy`).
All G2/G3 changes remain unstaged and uncommitted for review.

### G2 — Nexus Auto vision, `+ Add Provider`, composer palettes and honest hint

* **Vision:** `packages/shared/src/provider.schema.ts` marks only
  `{ id: 'auto', label: 'Nexus Auto', supportsVision: true }`. Every other
  catalog entry, custom endpoint, unknown slug/model and unverified model stays
  disabled. `vision.test.ts` asserts `fireworks/auto === true` and all others
  `false`; `docs/API.md` §3.5.1 and `ARCHITECTURE.md` §3.2.1 record the
  live-verified result (`auto` routed an image to
  `deepseek-v4p1-flash-1214-ultrafast`; direct `kimi-k3p1-pro` returned
  `403 FORBIDDEN`). `ModelProviderModal` shows a subtle `Vision` badge on
  vision-enabled catalog models.
* **`+ Add Provider`:** `provider-form.ts` derives a valid `^[a-z0-9-]+$` slug
  and validates name/base URL/default model/key via the shared provider schemas.
  `ModelProviderModal` adds a collapsible form (Name, Base URL, Default Model
  ID, optional password API Key, Set as default) backed by
  `api.providers.create`; loading spinner, disabled submit, `role="alert"`
  errors, form reset + `refreshProviders()` + selection of the new provider/model
  on `201`.
* **Composer menus:** `composer-menus.ts` provides pure `@file` token detection,
  filtering (top 12), insertion with caret update, `/` command detection and
  filtering, and the `!` shell-disabled guard. `FloatingComposer` fetches/caches
  workspace files per workspace via `api.workspaces.files(..., { max_depth: 4 })`
  with cancellation on workspace change; renders solid `bg-popover border-border`
  listboxes above the composer with ArrowUp/ArrowDown/Enter/Tab/Escape handling;
  wires `/next`, `/compact`, `/diff`, `/clear`, `/build`, `/plan`, `/ask`.
  `prompts.ts` adds the exact `@path/to/file` → `read_file` rule.
* **Honest hint:** `runCommandEnabled` is passed from `system?.run_command_enabled`
  into `FloatingComposer`; the empty hint shows `! shell (disabled)` when D2.1
  disables shell execution, and submitting `!…` shows the inline D2.1 alert
  instead of sending.

### G3 — `/compact` Option A handoff

* **Docs:** `docs/API.md` §3.4 documents `POST /api/v1/sessions/:id/compact`
  (admin auth, same-origin mutation guard, `201 { session }`, `400`/`401`/`404`/
  `409`/`502` errors).
* **Backend:** `compact.service.ts` resolves session/workspace/provider and
  `resolveModelId`, refuses empty sessions with `409 CONFLICT`
  (`This session has no messages to compact yet.`), builds a sanitized bounded
  transcript (`COMPACT_MAX_TRANSCRIPT_CHARS = 40_000`) plus non-fatal workspace
  diff summary, and calls `generateText()` through `@ai-sdk/openai-compatible`
  with a 60 s AbortSignal timeout. Summarizer is injectable for deterministic
  tests; upstream failures are logged with `redactForLog` and returned as `502
  UPSTREAM_ERROR` without keys/paths/payloads. A SQLite transaction creates
  `Compact: <oldTitle>` (capped) inheriting workspace/provider/model/mode/
  reasoning_effort/permission_mode with an initial assistant Markdown message.
  `sessions.routes.ts` exposes the route; `createApp` accepts an optional test
  summarizer.
* **Frontend:** `api.sessions.compact(id)` unwraps `{ session }`;
  `session-store.compactSession()` clears overview mode, activates the new
  session, refreshes sessions (InspectorProvider refreshes telemetry on the
  active-session change), and propagates errors. `ContextDrawer` has a
  **Compact** button beside **Export JSON** with spinner and `toast.error`;
  `/compact` in the composer palette invokes the same action.
* **Docs:** `ARCHITECTURE.md` §2 lists `compact.service.ts`, `composer-menus.ts`
  and `provider-form.ts`; `DESIGN.md` §6.2–§6.3 document the popovers, honest
  hint, Compact action, `+ Add Provider` and `Vision` badge.

### Tests added

* Server: updated `vision.test.ts`; new `compact.service.test.ts` (path/token/
  image sanitization, transcript formatting, character cap); E2E
  `G3 /compact session handoff` (empty `409`, missing `404`, upstream `502`
  with redacted logs, valid `201` inheriting settings + Markdown summary message).
* Web: new `composer-menus.test.ts`, `provider-form.test.ts`, `g2-g3-ui.test.ts`;
  `appearance-contract.test.ts` G2/G3 checks for composer popovers, Add Provider
  form/Vision badge and ContextDrawer Compact action.

### Browser verification (isolated production build + local mock provider)

| Check | Result |
| :--- | :--- |
| Provider modal | One `Vision` badge on `Nexus Auto`; `+ Add Provider` created `Demo Local` (`demo-local`, `http://127.0.0.1:3971/v1`, `mock-model`) with encrypted key (DB value not plaintext); `Use selection` persisted session provider/model and header showed `Demo Local · mock-model · Max` |
| `@file` menu | Typing `@` listed `PLAN.md`, `README.md`, `src/app.ts`; selecting inserted `@PLAN.md ` and closed the menu |
| `/` menu | Typing `/` listed `/next`, `/compact`, `/diff`, `/clear`, `/build`, `/plan`, `/ask` |
| Honest shell hint/guard | Hint contained `! shell (disabled)`; submitting `!ls` showed the D2.1 inline alert and did not send |
| `/compact` | Selecting `/compact` called the mock provider and switched to `Compact: G23 Session`; Markdown headings `Goal`, `Completed Work`, `Files Changed`, `Remaining Next Steps` rendered; old message gone; input cleared; context ring reset to `Context usage unavailable` |
| ContextDrawer | Compact button beside Export JSON present |
| Themes / overflow | `scrollWidth === innerWidth` at 1440 and 390 in both Dark and Light |
| Console | Only the known benign Zod v4 CSP probe entries; zero app errors |

### Verification (final)

| Command | Result |
| :--- | :--- |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean (`$ eslint .`) |
| `pnpm format:check` | `All matched files use Prettier code style!` |
| `pnpm test` | **291 web passed** (21 files) + **396 server passed** (25 files) |
| `pnpm --filter @mothership/server test:e2e` | **66 passed** (1 file) |
| `pnpm -r build` | clean — server `Done in 98ms`, web `✓ built in 4.22s` |
| `git diff --check` | clean |

PLAN.md: G1, G2, G3 complete; R3 remains unchecked. Part 2 changes are unstaged
and uncommitted for review.

---

## 47. G4 — live provider `/models` discovery, verified catalog and pricing filters (16 Dec 2026)

### Spec & catalog

* `docs/API.md` §3.2 documents `GET /api/v1/providers/:id/models`
  (admin auth, `200 { data, source, warning? }`, bounded fetch rules and
  fallback behavior); `docs/API.md` §3.4 and `ARCHITECTURE.md` §2 now state
  that any trimmed non-empty model ID is accepted for any provider while
  `MODEL_CATALOGS` supplies verified defaults and explicit `supportsVision`
  opt-ins.
* `packages/shared/src/provider.schema.ts` removed the four unverified
  `accounts/fireworks/models/*` entries; `MODEL_CATALOGS.fireworks` now contains
  only `{ id: 'auto', label: 'Nexus Auto', supportsVision: true }`.
  `isModelAllowedForProvider` accepts any trimmed non-empty ID; exported
  `ProviderModelPricingTier`/`providerModelPricingTierSchema` and
  `ProviderModelOption`/`providerModelOptionSchema`. Vision remains strict:
  only catalog entries with `supportsVision: true` (`fireworks/auto`).
* `DESIGN.md` §6.3 documents the `All`/`Free`/`Paid` filter controls, `Refresh`
  action, pricing/Vision badges and unconfigured-provider collapse.

### Server

* Added `provider-models.service.ts` with `fallbackModels`, `mergeProviderModels`
  and `getProviderModels`:
  * No API key → `source: 'catalog'` with no outbound request.
  * With a key → validates `http(s)` base URL, sends `GET ${base}/models` with
    `Authorization: Bearer`, `Accept: application/json`, `10_000 ms` AbortSignal
    timeout and `redirect: 'error'`; reads the body incrementally capped at
    `2 * 1024 * 1024` bytes and cancels on overflow.
  * Parses OpenAI `{ data }` and top-level arrays; dedupes IDs; derives label,
    positive integer `context_limit`, `pricing_tier` (`free`/`paid`/`unknown`
    from numeric/numeric-string prompt+completion, `:free` suffix fallback) and
    `supports_vision`; merges verified catalog entries and configured
    `default_model`.
  * Timeout, non-200, redirect, oversized payload and invalid JSON log sanitized
    errors via `redactForLog` and return `200 { data: fallbackModels, source:
    'fallback', warning: 'Could not load live models from provider; showing
    saved defaults.' }`.
* `GET /api/v1/providers/:id/models` added to `providers.routes.ts` with optional
  injectable fetcher through `createProviderRoutes`/`createApp`; `redactForLog`
  also redacts Bearer tokens and common API key prefixes.

### Frontend

* Added `api.providers.models(id)` and `ProviderModelsResponse` in `api.ts`.
* Added pure `model-filters.ts` (`filterModels`, `countModelsByPricing`,
  `emptyModelsMessage`, `fallbackModelOptions`).
* `ModelProviderModal`:
  * Unconfigured providers render only the clickable header + `Add an API key
    below to load models` (no placeholder models).
  * Fetches live models on modal open for configured providers, immediately
    after saving a key and after `+ Add Provider`, caches per provider, ignores
    stale responses, shows warnings via `role="status"`, and adds a `Refresh`
    button with spinner.
  * Adds `All (N)` / `Free (N)` / `Paid (N)` segmented buttons under search,
    combined query + pricing filtering, helpful empty-filter messages, `Free` /
    `Paid` badges, `Vision` badge, and context capacity from fetched
    `context_limit`.
  * Keeps solid tokens, 2px focus ring, logical CSS and `max-h-[90dvh]`.

### Tests

* Server: new `provider-models.service.test.ts` (unconfigured catalog/no network,
  305+ OpenRouter-style parse with tiers/context/dedupe, Fireworks `auto` merge,
  500/redirect/invalid JSON/>2 MB/timeout fallbacks with redacted logs, catalog
  cleanup); updated `vision.test.ts`; E2E `G4 provider model discovery`
  (unauthenticated `401`, missing `404`, unconfigured catalog without network,
  300+ live parse, fetched model accepted by `POST /sessions` and `POST /chat`,
  Fireworks merge, upstream 500 fallback without key leakage).
* Web: new `model-filters.test.ts`; updated `model-selection.test.ts`;
  `appearance-contract.test.ts` G4 checks for filters, Refresh, badges,
  warning and unconfigured collapse.

### Browser verification (isolated production build + mock `/models` server)

| Check | Result |
| :--- | :--- |
| Unconfigured providers | 0 model buttons across Fireworks/Climin/Custom; 3 `Add an API key below to load models` notes; filters `All (0)`, `Free (0)`, `Paid (0)` |
| Fireworks after key save | Live fetch returned only `Nexus Auto \| Vision \| auto`; filters `All (1)`, `Free (0)`, `Paid (0)`; Refresh present |
| `+ Add Provider` OpenRouter-style | Created `OpenRouter Demo`; fetched `All (306)`, `Free (49)`, `Paid (151)` |
| Filters + search | `Free` showed 49 models all with Free badge; `Paid` showed 151 all Paid; `All` + search `free-model` narrowed to 1 (`Free Model \| Free \| vendor/free-model:free`) |
| Persistence | Selected `vendor/free-model:free` via **Use selection**; header before and after reload: `OpenRouter Demo \| free-model:free \| Max` |
| Themes / overflow | `scrollWidth === innerWidth` at 1440 and 390 in both Dark and Light |
| Console | Only the known benign Zod v4 CSP probe entry; zero app errors |

### Verification (final)

| Command | Result |
| :--- | :--- |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean (`$ eslint .`) |
| `pnpm format:check` | `All matched files use Prettier code style!` |
| `pnpm test` | **297 web passed** (22 files) + **405 server passed** (26 files) |
| `pnpm --filter @mothership/server test:e2e` | **71 passed** (1 file) |
| `pnpm -r build` | clean — server `Done in 101ms`, web `✓ built in 4.47s` |
| `git diff --check` | clean |

PLAN.md: G4 checked; R3 remains unchecked. All G4 changes are unstaged and
uncommitted for review.

## 48. G5 — IDE polish, read-only file preview, full-pane Settings & About and repo removal (16 Dec 2026)

### Backend
* Added `readWorkspaceFile` to `apps/server/src/services/files.service.ts`:
  canonical `assertInsideWorkspaces` + `resolveSandboxPath` (`workspace_jail`) +
  `assertNotProtected`; rejects absolute paths/traversal/`.git`/`.env`/symlink
  escapes with `403 SANDBOX_VIOLATION`, missing workspace/file with `404
  NOT_FOUND`, and blank paths, directories, symlinks and NUL-binary files with
  `400 VALIDATION_ERROR`. Reads a bounded 50 KB prefix and caps at 500 lines,
  matching `read_file`; returns `{ workspace_id, path, content, total_lines,
  truncated }`.
* Added `GET /api/v1/workspaces/:id/file?path=<relative>` to
  `apps/server/src/routes/workspaces.routes.ts` and documented it in
  `docs/API.md` §3.3.
* Added service tests in `files.service.test.ts` and an E2E route test
  (`G5 read-only workspace file preview`) covering success, 500-line/50 KB
  truncation, protected paths, traversal, symlinks, directories, binary files,
  missing files/workspaces, validation errors and `401` unauthenticated.

### Frontend
* Added `lib/preferences.ts` (`localStorage` key `mothership.preferences`,
  guarded reads/writes, `useSyncExternalStore`) with real controls for timeline
  width (`Comfortable` 896px / `Wide` 1120px), wrap code blocks, collapse long
  assistant messages, auto-expand diff viewer, bottom IDE status bar, startup
  Welcome Tour, default composer mode and default reasoning effort. Synced the
  Welcome Tour startup toggle with `welcome-tour.ts` (`resetWelcomeTour`).
* Added `lib/code-highlight.ts` (zero-dependency line tokenizer mapping only to
  approved tokens: royal/emerald/amber/ink-secondary/ink) and `lib/file-tree.ts`.
* Added `components/layout/StatusBar.tsx` (`h-7` = 28px): live dot
  `● session streaming` / `● ready`, `workspace@branch`, changed-files button
  opening VPS Files, `Shell disabled`, permission label, `tok/s`, API health and
  `Settings / About`; wired `setStreaming` through `session-store`/`AgentWorkspace`.
* Upgraded `MarkdownText.tsx` code blocks (line numbers, language pill, Copy /
  Copied ✓, syntax tinting, wrap preference), `DiffViewerCard.tsx` (auto-expand +
  wrap), `AgentFeed.tsx` (timeline width + long-message `Show full message`) and
  `FloatingComposer.tsx` (timeline width).
* Upgraded `VpsFilesDrawer.tsx` with a collapsible 5-level file tree and
  read-only line-numbered preview (`Copy`, `Insert @path in prompt`, loading and
  crimson error states, truncation notice); `@path` queues into the composer.
* Added `removeWorkspace(id, purgeFiles?)` in `workspace-store.tsx` and
  `RemoveWorkspaceDialog.tsx` with confirmation + **Also delete repository files
  from /workspaces**; wired from `WorkspaceDetails` (**Remove Repo**) and
  Settings → Projects; session/inspector refresh follows active workspace
  changes.
* Replaced the Settings popup with the full-pane Settings & About workspace in
  `SettingsDialog.tsx`: `← Back to app`, searchable left rail, mobile section
  picker, Escape/focus trap/focus return, and sections Preferences, Appearance
  (exact E4 radio group/roving tab stop/immediate theme contract), Shortcuts,
  Providers (keys, set default, remove custom, seven popular `+ Connect`
  presets), Models (live Search/All-Free-Paid/Refresh/badges/context/default),
  Projects (search, PLAN badge, PAT add/rotate, `+ Clone Repo`, remove), Server &
  Security (hostname, SSD bar, health, D2.1 shell disabled, AES-256-GCM/HttpOnly,
  Sign out) and About (`MothershipMark`, Version 1.0.0, stack, Buildathon
  credit, domain/GitHub/Docs links, Replay Welcome Tour).
* Updated `docs/API.md`, `DESIGN.md` (§2, §5.4–§5.11, §6.2–§6.3) and
  `ARCHITECTURE.md` §2 for the new files and IDE behavior; all locked HEX/semantic
  tokens, solid surfaces, 2px focus rings and logical CSS remain unchanged.

### Tests
* Web: new `preferences.test.ts` (defaults/corruption/hostile storage/round-trip),
  `code-highlight.test.ts` (keywords/strings/numbers/comments/block comments and
  approved token classes), `g5-ui.test.ts` (file tree, StatusBar, repo removal,
  drawer tree/preview, code blocks/preferences wiring, full-pane Settings); updated
  `settings-appearance.test.ts`, `g1-ui.test.ts`, `markdown.test.ts`.
* Server: extended `files.service.test.ts`; E2E suite 72 tests.

### Browser verification (isolated production build on port 4310 + mock provider on 4320)

| Check | Result |
| :--- | :--- |
| Status bar | Height 28px; `● ready`, `g5-demo@main`, `1 changed`, `Shell disabled`, `Workspace Jail`, `— tok/s`, `API OK`, `Settings / About`; changed-files button opened VPS Files; during a stream showed `● session streaming`, then `● ready` with `3 tok/s` |
| Code block & file preview | README preview line numbers 1–11, `Copy` → `Copied ✓`, `.env` blocked with `role="alert"`; assistant fenced block line numbers 1–3, `ts` pill, Copy, token classes `text-royal-text`/`text-amber-text`/`text-emerald-text`/`text-ink-secondary`; Wrap code blocks toggled `pre` to `whitespace-pre-wrap break-words` |
| Full-pane Settings | Covered viewport (`1912×941`), `← Back to app`, search filtered to Providers, all 8 sections; Preferences toggles changed status bar off/on, timeline width changed composer `max-w-[896px]` → `max-w-[1120px]`, wrap toggled code; Appearance Dark/Light/System switched immediately (`dark` class / `mothership.appearance`); Providers OpenRouter preset `+ Connect` created and custom `Remove` → `Confirm remove` deleted it; Fireworks key saved `configured`; Models live browser showed `All (3)`, `Free (1)`, `Paid (1)`, Mock Free/Paid + Nexus Auto `Vision`, context, default and Refresh; Projects search, `PLAN.md` badge, PAT input, `+ Clone Repo`, remove confirmation with purge checkbox soft-deleted `g5-remove` and purged its directory; Server & Security showed hostname/SSD/healthy/`Shell disabled`/AES-256-GCM/`HttpOnly; SameSite=Strict`/Sign out; About showed Version 1.0.0, stack, Buildathon credit, domain/GitHub/Docs links and `Replay Welcome Tour` reopened the tour |
| Themes / overflow | `scrollWidth === innerWidth` at 1440 and 390 in Dark and Light (workspace + Settings); at 390 the desktop rail was hidden and the mobile section picker was visible |
| Console | Only the known benign Zod CSP `script-src` fallback entry; zero app errors |

### Verification (final)

| Command | Result |
| :--- | :--- |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean (`$ eslint .`) |
| `pnpm format:check` | `All matched files use Prettier code style!` |
| `pnpm test` | **313 web passed** (25 files) + **410 server passed** (26 files) |
| `pnpm --filter @mothership/server test:e2e` | **72 passed** (1 file) |
| `pnpm -r build` | clean — server Done, web `✓ built in 9.74s` |
| `git diff --check` | clean |

PLAN.md: G5 checked; R3 remains unchecked. All Part 2 (G5) changes are unstaged
and uncommitted for review.

## 49. G6 — visual polish for calmer IDE hierarchy and DESIGN.md §2.1/§5.6 alignment (16 Dec 2026)

### Implemented
* **Top bar / StatusBar de-duplication:** `TopWorkspaceBar` now renders the VPS SSD
  readout as quiet plain mono text (`hidden items-center gap-1.5 font-mono
  text-micro text-ink-secondary xl:flex`), reads `usePreferences()` and shows one
  compact `Shell disabled` dot (`h-1.5 w-1.5 rounded-full bg-amber-text`) + plain
  label only when `!preferences.showStatusBar`. `StatusBar` keeps the 28px `h-7`
  frame and all G5 strings/controls, switches live/ready, `Shell disabled`,
  `API OK` and `API DOWN` to 6px semantic dots + neutral labels, and adds
  `py-0.5 leading-4` so text never clips at the bottom edge.
* **Grouped read-only exploration:** `feed-parts.ts` adds `groupMessageParts`,
  `isGroupableReadOnlyToolPart` and `summarizeToolGroup`; consecutive completed
  clean `read_file`/`list_files`/`search_code` calls (>=2) collapse while single,
  running, error, blocked, truncated, `write_file`, `git_diff`, `run_command`,
  text, attachment and approval parts stay in order. `AgentFeed` renders a quiet
  collapsed hairline `<details data-tool-group>` with `CaretRight`, summary +
  target preview and `border-t border-line` rows when expanded.
* **Calm ToolCallCard:** compact read-only rows are now flat inline rows with a
  `text-royal-text` icon, neutral mono verb and truncated `text-ink` target (no
  filled royal pill); expanded `Edit File`/`Git Diff`/`Shell` cards and their
  `RUNNING`/`BLOCKED`/`EXIT`/`TRUNCATED` states and `overflow-auto` output are
  unchanged.
* **VpsFilesDrawer:** `Workspace Files`, `Changed on VPS` and `Attachments` use
  `border-t border-line pt-3` hairlines; attachments loading is a quiet single
  `Loading attachments…` line; `PLAN.md Queue` is a neutral
  `mt-4 rounded-lg border border-line bg-card p-3` card (no `bg-royal`) while
  keeping royal labels, exact empty/missing copy and `Execute /next Slice`.
* **LeftSidebar:** active `Home` and session rows use
  `bg-elevated font-medium text-ink border-s-2 border-cherry`; active project
  summaries use `text-ink font-medium`; `+ New session` uses
  `border-line bg-surface hover:border-line-strong hover:bg-elevated`; the `plan`
  marker is plain mono `text-royal-text` (no outlined Badge). All aria/mobile/
  Escape/`Ctrl/Cmd+K`/`Close sidebar` behavior is preserved.
* **Strict-CSP console cleanliness:** added same-origin classic script
  `/csp-eval-guard.js` loaded before the module bundle (same pattern as
  `/theme.js`) so Zod v4's `allowsEval` probe skips `new Function("")` under the
  strict production CSP and restores the real UA on `load`; zero console/CSP
  entries on reload.
* Updated `DESIGN.md` §5.3/§5.5/§5.6/§6.2/§6.3 and `PLAN.md` (G6 `[x]`, R3
  remains `[ ]`).

### G6-R1 / G6-R2 layout regression fixes (re-review)
* **G6-R1 — mobile StatusBar overlap:** the left group is now
  `flex min-w-0 flex-1 items-center gap-2 overflow-hidden`, so `workspace@branch`
  truncates and left items clip before the right group. `Shell disabled` and
  `API OK` / `API DOWN` use `hidden shrink-0 items-center gap-1.5 sm:inline-flex`,
  so `<640px` shows only `ready`, truncated `workspace@branch`, `N changed` and
  `Settings / About`; `sm+` shows the full set.
* **G6-R2 — desktop horizontal clipping:** `WorkspacePage` shell now has
  `min-w-0` on the root, `min-w-0 w-full overflow-hidden` on the
  `LeftSidebar + main` row, and `overflow-hidden` on `main`; `AgentWorkspace`'s
  scroll container is `min-w-0 w-full flex-1 overflow-y-auto`; `AgentFeed` and
  `FloatingComposer` wrappers add `min-w-0`.
* `g6-ui.test.ts` adds assertions for `flex-1 overflow-hidden`, the two mobile
  `sm:inline-flex` visibility guards and the shell/scroll width guards.

### Tests
* `feed-parts.test.ts`: grouping of >=2 clean read-only calls, single ungrouped,
  summary strings (`Read 3 files`, `Explored 4 files & searches`), isolation of
  running/error/blocked/truncated/mutating/attachment/approval parts in order,
  and `AgentFeed` rendered grouped `<details>` vs single inline row.
* New `g6-ui.test.ts`: TopWorkspaceBar/StatusBar de-duplication and dot styles,
  neutral VpsFilesDrawer queue + hairlines + loading copy, LeftSidebar active
  hierarchy/plan mono, quiet ToolCallCard compact rows, AgentFeed grouped details.

### Browser verification (isolated production build on port 4330)

| Check | Result |
| :--- | :--- |
| G6-R2 desktop geometry (1440×900 Dark & Light) | `aside` `0..240` (`width=240`); `main` `240..1440` (`width=1200`); `header` / `subheader` / `footer` `scrollWidth === clientWidth` (`1440` / `1200` / `1440`); `+ Clone Repo` right `1430`; ContextRing right `1164`; VPS Files right `1202`; provider button right `1428`; diff card `408..1272`; composer `392..1288`; Settings/About right `1430`; all `<= 1440` |
| G6-R1 footer overlap (1440 / 390 / 320, Dark & Light) | Left-group max right vs right-group min left: `210 < 1007` at 1440; `210 < 271` at 390; `193 < 201` at 320. Footer `scrollWidth === clientWidth` at every width. At 390/320 footer text is `ready g6-demo@main 1 changed Settings / About`; `Shell disabled` / `API OK` are hidden below `sm` |
| Mobile geometry (390×844 and 320×844, Dark & Light) | `header` / `subheader` / `footer` `scrollWidth === clientWidth`; clone right `380` / `310`; ContextRing right `292` / `222`; VPS Files right `330` / `260`; provider right `378` / `308`; composer right `390` / `320`; Settings/About right `380` / `310`; all `<= viewport`; document `scrollWidth === innerWidth` |
| No duplicate Shell disabled | Default StatusBar visible: exactly 1 occurrence at 1440 (`sm+`), 0 on `<sm` by design; with **Show bottom IDE status bar** off: footer absent and top bar shows the compact dot + `Shell disabled`; restored on |
| Grouped read-only tool summary | Collapsed `<details data-tool-group>` summary `Explored 4 files & searches` with preview `README.md · . · "greet" +1`; expanding shows 4 rows with `border-t border-line px-3 py-1.5` (`Read File README.md`, `List Files .`, `Search Code "greet"`, `Read File src/demo.ts`); collapsing returns closed |
| Neutral PLAN.md Queue in VPS Files | Queue card class `mt-4 rounded-lg border border-line bg-card p-3`, royal labels retained, 3 `border-t border-line pt-3` section hairlines, `No attachments in this session`; no `bg-royal` in drawer |
| Screenshots | Overwritten under `/tmp/opencode/g6/screenshots/`: `desktop-dark-1440.png`, `desktop-light-1440.png`, `desktop-dark-1440-drawer.png`, `mobile-dark-390.png`, `mobile-light-390.png`; all captured at exact target viewport (`1440×900` / `390×844`) after the fixes |
| Console / CSP | Zero console entries on reload of the authenticated workspace (`errorsOnly` read returned `[]`); temp server stopped and port 4330 free |

### Verification (final)

| Command | Result |
| :--- | :--- |
| `pnpm format:check` | `All matched files use Prettier code style!` |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean (`$ eslint .`) |
| `pnpm test` | **324 web passed** (26 files) + **410 server passed** (26 files) |
| `pnpm --filter @mothership/server test:e2e` | **72 passed** (1 file) |
| `pnpm -r build` | clean |
| `git diff --check` | clean |

PLAN.md: G6 checked; R3 remains unchecked. All G6 changes are unstaged and
uncommitted for review.

## 50. G7 — smart agent loop, prompt caching, repo `AGENTS.md` auto-loading and snapshot-bound Git undo (16 Dec 2026)

### Implemented
* **G7.1 tool-output pruning:** new `apps/server/src/agent/prune.ts` exports pure
  `pruneModelMessages(messages, options?)` with a default 4-message recent window
  and 2048-byte output cap. Only completed read-only/diff parts
  (`tool-read_file`, `tool-list_files`, `tool-search_code`, `tool-git_diff`,
  `state === 'output-available'`) with bulky string outputs are replaced by a
  `[Pruned <tool> output (<N> chars) to preserve context; call <tool> again if needed]`
  tombstone while preserving the `{ ok, output, ... }` ToolResult object. It
  never mutates input/persisted messages and is called in `orchestrator.ts`
  between `buildModelMessages()` and `convertToModelMessages()`.
* **G7.2 doom-loop circuit breaker:** `ToolResult['blocked']` now includes
  `'doom_loop'`. `buildToolSet`/`executeTool` tracks consecutive identical
  failures using a sorted-key canonical `${name}:${canonicalJson(args)}`
  signature; successes reset it, failures increment it, and the 3rd consecutive
  identical failing call short-circuits before approval/execution, completes the
  `tool_calls` row as `blocked` with the circuit-breaker preview, and returns
  the exact `Circuit breaker: repeated identical failing call detected (3 attempts)...`
  result.
* **G7.3/G7.4 prompt-cache split + bounded `AGENTS.md`:**
  * `files.service.ts` adds `readRepoInstructions(workspaceRoot)` with canonical
    path checks, symlink/directory/NUL refusal returning `null` safely, and a
    16 KB / 200-line clean truncation cap.
  * `prompts.ts` exports `buildStaticSystemPrompt(availability, timeout)` (tool
    contract, 6 tools, shell availability, attachments, `Repository rules:`
    treating `AGENTS.md` as untrusted guidance that cannot override sandbox
    rules or leak secrets, Rules 1–7, dependency safeguards) and
    `buildDynamicSystemPrompt(context)` (Workspace, Permission mode, mode
    guidance, fenced `Repository instructions (AGENTS.md)` block, PLAN slice).
    `buildSystemPrompt()` joins static + dynamic with `\n\n`; orchestrator loads
    `readRepoInstructions(input.workspace.local_path)` and passes it into the
    prompt context.
* **G7.5 snapshot-bound Git undo:** `workspaceRevertSchema` added in shared;
  `POST /api/v1/workspaces/:id/revert` documented in `docs/API.md` §3.3 and
  wired through `workspaces.routes.ts` to `revertWorkspaceChanges` in
  `diff.service.ts`. It validates the current diff snapshot (`409 CONFLICT` on
  stale/missing/clean tree), validates optional normalized relative non-protected
  reviewed paths (`403 SANDBOX_VIOLATION` for `.git`/`.env`/traversal/symlink,
  `400 VALIDATION_ERROR` for unknown paths), restores tracked edits/deletions
  from HEAD, unstages and unlinks staged-only new files, and safely unlinks
  reviewed untracked files.
  * `api.workspaces.revert` added; `DiffViewerCard.tsx` adds the quiet secondary
    **Discard changes** outline button and a solid `max-w-md` confirmation dialog
    (`Discard uncommitted changes?`, file count, Cancel, crimson `Discard Changes`
    with spinner, Escape close, disabled while reverting, `role="alert"` +
    crimson toast on error). Success refreshes diff/files/plan and clears the
    branch/commit/PR inputs.
* Updated `PLAN.md` (G7 `[x]`, C3/C5 G7 annotations, C2 next-slice note, R3 `[ ]`),
  `ARCHITECTURE.md` §2 (`prune.ts`, `/revert`, `diff.service.ts`) and
  `docs/API.md` §3.3.

### Tests added
* `apps/server/src/agent/__tests__/prune.test.ts` (3 tests): recent-turn
  protection, input immutability, tombstone structure, `convertToModelMessages()`
  validity, custom options, non-prunable/error isolation.
* `apps/server/src/agent/__tests__/prompts.test.ts` (3 new tests): static prefix
  byte-identity across workspaces/branches/modes/`AGENTS.md`, no dynamic content
  in static prefix, dynamic fenced AGENTS block, safe fence/truncation note.
* `apps/server/src/services/__tests__/files.service.test.ts` (4 new tests):
  `readRepoInstructions` normal/missing/directory/symlink/NUL, 200-line and
  16 KB UTF-8 caps.
* `apps/server/src/services/__tests__/diff.service.test.ts` (3 new tests): full
  tracked/staged-new/untracked revert, partial paths + stale/unknown/protected/
  traversal guards, untracked symlink refusal.
* `apps/server/src/__tests__/e2e.agent.test.ts` (4 new tests): doom-loop 3rd
  attempt blocked without a 3rd command execution, fenced repo `AGENTS.md` with
  invariant static prefix, full revert to clean `HEAD`, stale/missing snapshot
  `409` + missing body `400` + `.env` `403`.
* `apps/web/src/lib/__tests__/g7-ui.test.ts` (2 tests): `api.workspaces.revert`
  wiring, Discard changes button/dialog/crimson confirm/error/refresh/reset and
  solid-token contract.

### Mutation checks
* **Doom-loop guard:** temporarily changed the circuit-breaker threshold from
  `failureTracker.count >= 2` to `>= 3` in `orchestrator.ts`; targeted E2E failed
  with `expected [ 'error', 'error', 'error' ] to deeply equal [ 'error', 'error', 'blocked' ]`.
  Restored the exact backup (`cmp` clean) and the targeted E2E passed.
* **Stale-snapshot guard:** temporarily replaced
  `current.snapshot_id !== input.snapshotId` with `false` in `diff.service.ts`;
  targeted E2E failed with `expected 200 to be 409`. Restored the exact backup
  (`cmp` clean) and the targeted E2E passed.

### Browser verification (isolated production build on port 4330)
* Opened fixture session with `notes.txt` uncommitted; **Discard changes**
  outline button present next to **Commit & Open PR**.
* Dialog showed `Discard uncommitted changes?`, `This reverts 1 file back to HEAD
  and removes reviewed untracked files. This cannot be undone.`, `Cancel`,
  crimson `Discard Changes`; Escape closed it; reopening and confirming showed
  `Working tree clean — no uncommitted changes.`, status bar changed to
  `0 changed`, and `notes.txt` was removed from the fixture checkout.
* Console/CSP capture after reload returned `[]`.
* Overflow checks: `scrollWidth === innerWidth` at `1440×900` Dark and Light and
  at `390×844` Dark and Light.
* Screenshots saved under `/tmp/opencode/g7/screenshots/`:
  `discard-dialog-dark-1440.png`, `working-tree-clean-dark-1440.png`,
  `working-tree-clean-light-1440.png`, `working-tree-clean-light-390.png`.
* Temp server stopped and browser tab closed; port 4330 free.

### Verification (final)

| Command | Result |
| :--- | :--- |
| `pnpm format:check` | `All matched files use Prettier code style!` |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean (`$ eslint .`) |
| `pnpm test` | **326 web passed** (27 files) + **423 server passed** (27 files) |
| `pnpm --filter @mothership/server test:e2e` | **76 passed** (1 file) |
| `pnpm -r build` | clean |
| `git diff --check` | clean |

PLAN.md: G7 checked; R3 remains unchecked. All G7 changes are unstaged and
uncommitted for review.

## 51. C2 — isolated command execution runner sidecar (16 Dec 2026)

### Implemented
* **Runner micro-service:** added `apps/server/src/runner/server.ts` and
  `apps/server/src/runner/index.ts`, bundled separately as `dist/runner.js`
  (`apps/server/package.json` build now emits both `dist/index.js` and
  `dist/runner.js`). Runner reads only `RUNNER_PORT` (default `3001`),
  `RUNNER_SHARED_SECRET`, `WORKSPACES_DIR` (default `/workspaces`) and
  `RUNNER_SANDBOX` (`off` | `bwrap`, default `off`); `index.ts` deletes
  `RUNNER_SHARED_SECRET` from `process.env` immediately after boot.
  * `GET /health` → `200 { status: 'ok', sandbox }`.
  * `POST /exec`: timing-safe Bearer auth (`401` missing/wrong, `503` when
    secret unprovisioned), strict Zod schema (`workspace_slug`, `cwd_relative`,
    `command`, `timeout_ms` bounded by `TOOL_LIMITS`), canonical
    `assertInsideRoot`/`resolveSandboxPath`/`assertNotProtected` path-jail,
    `checkCommand` defense-in-depth (including redirection targets), detached
    process group with timeout and client-close/abort process-tree kill, exact
    20 KB output cap, and `ToolResult` JSON.
  * Child env uses `shellEnv()` allowlist only; no `MOTHERSHIP_*`/`RUNNER_*`
    secrets.
* **Shared sandbox core:** extracted pure path-jail, `assertInsideRoot`,
  `resolveSandboxPath`, `assertNotProtected`, `checkCommand`,
  `requiresApproval` and `assertToolAllowed` into
  `apps/server/src/agent/tools/sandbox-core.ts`; `sandbox.ts` remains the
  server wrapper with configured roots and D2.1 deployment policy; runner
  imports the core without loading server config.
* **Server config/proxy:** `config.ts` adds `RUNNER_URL` and
  `RUNNER_SHARED_SECRET` (optional, together required, secret min 32 chars,
  empty values treated as unset, secret wiped from `process.env` after boot).
  Production `RUN_COMMAND_ENABLED=true` is accepted only when both runner values
  are configured; standalone production with `true` still refuses to boot.
  `run-command.ts` proxies validated commands to `${RUNNER_URL}/exec` with
  Bearer auth, `workspace_slug` (or basename fallback), `cwd_relative`, timeout
  and abort propagation (`timeoutMs + 5000` safety timer), returning structured
  failures if the runner is unreachable/aborts. Local dev/tests without runner
  keep the original local spawn path untouched.
* **Container stack:** `Dockerfile` installs `bubblewrap` and copies the
  standalone runner to `/usr/local/lib/mothership-runner.js`.
  `docker-compose.yml` adds hardened `runner` (`image:
  mothership-code:local`, `command: ['node','/app/dist/runner.js']`, non-root
  `10001:10001`, `cap_drop: [ALL]`, `no-new-privileges:true`, `read_only: true`,
  `tmpfs: /tmp:mode=1777` and `/app:mode=1777`, mounts only
  `mothership_workspaces:/workspaces` and `mothership_cache:/cache`, no
  `mothership_data`, no `MOTHERSHIP_*`, no published ports, internal network,
  healthcheck `/health`). Runner entrypoint copies the read-only bundle into the
  empty `/app` tmpfs so `/app/data` does not exist in runner. App service adds
  `RUNNER_URL=http://runner:3001`, `RUNNER_SHARED_SECRET`, and
  `RUN_COMMAND_ENABLED: ${RUN_COMMAND_ENABLED:-false}` (default still false).
  `.env.example`, `PRD.md` §4/§6, `ARCHITECTURE.md` §2/§5.2,
  `docs/SECURITY.md` §1/§2/§3.1/§3.7/§4.2, `docs/SETUP.md`, `PLAN.md` and
  `VERIFICATION.md` updated.

### Tests added
* `apps/server/src/runner/__tests__/runner.test.ts` (12 tests): health, missing/
  wrong auth `401`, unprovisioned secret `503`, strict schema `400`, traversal/
  protected cwd/sibling write/denylist blocks, allowed execution in workspace
  cwd, 20 KB truncation, child env excludes `MOTHERSHIP_*`/`RUNNER_*`/secret,
  timeout and client-abort process-tree kill, runner config parsing.
* `apps/server/src/__tests__/config.test.ts` (+5): production with runner
  accepted, standalone production refused, partial runner config rejected,
  short secret rejected, empty env treated as unset.
* `apps/server/src/agent/tools/__tests__/tools.test.ts` (+3): proxy delegation
  with Bearer auth + `cwd_relative` + timeout, abort propagation, structured
  unreachable/502 failures.
* `apps/server/src/__tests__/e2e.agent.test.ts` (+1): real chat stream delegates
  `run_command` through `RUNNER_URL` with Bearer auth and records success.

### Mutation checks
* **Production runner gate:** temporarily added `false &&` to the production
  `RUN_COMMAND_ENABLED` gate in `config.ts`; targeted config test failed with
  `expected [Function] to throw an error`. Restored exact backup (`cmp` clean)
  and targeted test passed.
* **Runner Bearer check:** temporarily bypassed the `bearerMatches` check in
  `runner/server.ts`; targeted runner auth test failed with `expected 200 to be
  401`. Restored exact backup (`cmp` clean) and targeted test passed.

### Docker build, bwrap probe and live C2 adversarial smoke
* `docker compose build` succeeded; image `mothership-code:local` ID
  `sha256:6101033ddba62b327dfc9e4987f4940060c6bbb52c2b69dccd1a2266d5d9aa8c`,
  size `1,027,699,622` bytes.
* **bwrap probe** inside hardened image (`--cap-drop ALL --security-opt
  no-new-privileges:true --read-only --tmpfs /tmp:mode=1777 --user 10001:10001`):
  `bwrap --ro-bind / / --dev /dev --proc /proc true` exited `1` with
  `bwrap: No permissions to create new namespace, likely because the kernel does
  not allow non-privileged user namespaces.` Bubblewrap is installed but
  `RUNNER_SANDBOX` stays `off`; hardening is not weakened and the residual
  sibling-workspace read limitation under `off` is documented in
  `docs/SECURITY.md` §3.1/§3.7.
* **Standalone production refusal:** `docker run` with `NODE_ENV=production`,
  `RUN_COMMAND_ENABLED=true` and no `RUNNER_URL`/secret exited with
  `RUN_COMMAND_ENABLED: command execution cannot be enabled in production
  without RUNNER_URL and RUNNER_SHARED_SECRET`.
* **Isolated Compose stack `mothership-c2-smoke`** (`app` + `runner`, no Caddy,
  no host ports, test secret; torn down with `down -v --remove-orphans`; zero
  leftover containers/volumes/networks):
  * `GET /api/v1/system` → `200`, `run_command_enabled: true`.
  * Seeded `/workspaces/c2-smoke`; runner `/exec` `node -v && pnpm --version` →
    `{ ok: true, exitCode: 0, output: "v22.24.0\n...\n12.28.0" }`.
  * `ls /app/data` → `{ ok: false, exitCode: 2, output: "ls: cannot access
    '/app/data': No such file or directory" }`.
  * `env` → `hasMothers: false`, `hasRunner: false`, `hasSharedSecret: false`.
  * `tr "\0" "\n" < /proc/1/environ` → `hasEncryptionKey: false`,
    `hasJwtSecret: false`, `hasAdminPassword: false` (the runner's own
    `RUNNER_SHARED_SECRET` remains in its PID 1 initial env block, but child
    env never exposes it).
  * Timeout and abort commands (`sleep 31337` with unique tokens) left
    `leftover=0` child processes in runner.
  * Runner inspect: `user=10001:10001`, `read_only=true`,
    `cap_drop=[ALL]`, `security_opt=[no-new-privileges:true]`,
    `Mounts=volume:/cache volume:/workspaces`, `no MOTHERSHIP_* env in runner`.
  * Residual observed honestly: with `RUNNER_SANDBOX=off`, runner can list the
    sibling `/workspaces/c2-sibling` fixture (`secret.txt`); writes to siblings
    are still blocked by `checkCommand`. One-tenant-per-deployment/trusted repos
    remains required until bwrap/namespace isolation is available.

### C2-R1 — untouched-`.env` compatibility fix
* Changed `docker-compose.yml` app env from `RUNNER_URL: http://runner:3001` to
  `RUNNER_URL: ${RUNNER_SHARED_SECRET:+http://runner:3001}`; kept
  `RUNNER_SHARED_SECRET: ${RUNNER_SHARED_SECRET:-}` and
  `RUN_COMMAND_ENABLED: ${RUN_COMMAND_ENABLED:-false}` unchanged.
* `docker compose config --format json` verification:
  * `RUNNER_SHARED_SECRET=""` → `RUNNER_URL: ""`, secret empty,
    `RUN_COMMAND_ENABLED: "false"`.
  * `RUNNER_SHARED_SECRET=<64-hex>` → `RUNNER_URL: "http://runner:3001"`,
    secret set, `RUN_COMMAND_ENABLED: "true"`.
* Isolated `mothership-c2-compat` boot with `RUN_COMMAND_ENABLED=false` and no
  `RUNNER_SHARED_SECRET`: `app` + `runner` both healthy; `GET /api/v1/health` →
  `200 {"status":"ok"}`; authenticated `GET /api/v1/system` →
  `200 run_command_enabled: false`.
* `RUN_COMMAND_ENABLED=true` with `RUNNER_SHARED_SECRET=""` via Compose
  `run --rm --no-deps app` exited `1` with
  `RUN_COMMAND_ENABLED: command execution cannot be enabled in production without RUNNER_URL and RUNNER_SHARED_SECRET`.
* `docker compose -p mothership-c2-compat down -v --remove-orphans` completed
  with `leftover containers: 0`, `leftover volumes: 0`, `leftover networks: 0`.

### Verification (final)

| Command | Result |
| :--- | :--- |
| `pnpm format:check` | `All matched files use Prettier code style!` |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean (`$ eslint .`) |
| `pnpm test` | **326 web passed** (27 files) + **443 server passed** (28 files) |
| `pnpm --filter @mothership/server test:e2e` | **77 passed** (1 file) |
| `pnpm -r build` | clean (server emits `dist/index.js` + `dist/runner.js`; web built) |
| `docker compose build` | clean (image `6101033ddba6...`, 1,027,699,622 bytes) |
| `git diff --check` | clean |

PLAN.md: C2 checked; R3 remains unchecked. All C2 changes are unstaged and
uncommitted for review.

---

## 52. G8 — Launch UI/UX polish, Option A split login and theme-aware logo (16 Dec 2026)

### Implemented
* **Theme-aware logo:** resized the supplied 1024×1024 dark logo with `sharp`
  to a 512×512 `apps/web/public/mothership-logo-dark.png` (matching the 512×512
  `mothership-logo.png`). `MothershipMark` now renders `/mothership-logo.png`
  (`dark:hidden`) in Light and `/mothership-logo-dark.png` (`hidden dark:block`)
  in Dark, both with `alt="Mothership Code"` and the same sizing `className`.
* **Resizable sidebar:** `preferences.ts` exports `MIN_SIDEBAR_WIDTH = 180`,
  `MAX_SIDEBAR_WIDTH = 380`, `DEFAULT_SIDEBAR_WIDTH = 240`,
  `clampSidebarWidth`, `timelineWidthClass` (`comfortable -> max-w-[960px]`,
  `wide -> max-w-[1200px]`) and persists `sidebarWidth` (rounded/clamped,
  fallback 240). `LeftSidebar` reads the persisted width into a CSS custom
  property (`w-[240px] lg:w-[var(--sidebar-width)]`), keeps the `max-lg`
  off-canvas drawer behaviour, and adds a desktop-only `role="separator"`
  trailing-edge handle (180–380, RTL-aware pointer drag on window events,
  `ArrowLeft`/`ArrowRight` ±16px, `Home`/`End`, double-click reset to 240) with
  solid `hover:bg-ring` and visible focus outline.
* **Centred canvas and docked drawers:** `WorkspacePage` now renders
  `ContextDrawer` and `VpsFilesDrawer` inside the workspace flex row after
  `<main>`. `SlideOverDrawer` stays an anchored overlay below `lg`
  (`max-lg:absolute ... max-lg:shadow-drawer`) and docks in-flow at `lg+`
  (`lg:static lg:inset-auto lg:shrink-0 lg:shadow-none`, `340px` files /
  `360px` context, `border-s border-line bg-sidebar`). `AgentFeed`,
  `AgentWorkspace`, `FloatingComposer` and `WorkspaceDetails` share
  `timelineWidthClass(preferences.timelineWidth)` with symmetric
  `px-6 sm:px-8` spacing while preserving the existing `min-w-0` / overflow
  contract strings.
* **Live model activity indicator:** added `lib/agent-activity.ts`
  (`deriveAgentActivity(status, messages)`) returning `null` for `ready`/`error`
  and deriving `thinking` / `working` / `writing` from the trailing assistant
  message: running `tool-*` parts (`input-streaming`/`input-available`) map to
  `Working…` + a tool verb (`Reading file`, `Listing files`, `Searching code`,
  `Writing file`, `Running shell command`, `Inspecting diff`, fallback
  `Running tool`); submitted/reasoning-without-text/no-text-yet map to
  `Thinking…`; otherwise `Writing…`. Added `AgentActivityIndicator` (solid
  `bg-surface` strip, inline orbital SVG + 3-bar telemetry pulse, royal for
  thinking/working and cherry for writing, `role="status"`,
  `aria-live="polite"`, `data-agent-activity`) with pure-CSS keyframes in
  `index.css` and a reduced-motion guard. `AgentWorkspace` passes `status` into
  `AgentFeed`, which renders the indicator inside the timeline even with only
  the user prompt; it disappears when the run completes.
* **Option A split login:** `LoginPage` is now a responsive two-column split
  (`grid min-h-dvh bg-canvas p-4 sm:p-6 lg:grid-cols-2 lg:p-8`). The left
  showcase card uses the documented login-only animated `.login-showcase-mesh`
  obsidian-to-cherry radial mesh (`#111215`, `#2b1219`, `#8e132d`, `#a81837`),
  ruler ticks, brand lockup, orbital/beacon visual, headline
  `Ship code from any browser`, subtitle, and five solid feature tiles
  (`Workspace Jail`, `Nexus Auto Vision`, `Git Diff & PRs`, `Isolated Shell`,
  `@file & /compact`) with `text-primary-foreground` (no `text-white`). The
  right column keeps the real single-admin password form (`Welcome to Mothership
  Code`, mono domain, `Admin Password`, validation/401/429/network `role="alert"`,
  `Signing in…`, `Sign In`, footer) with no fake OAuth. Mobile stacks a compact
  showcase header above the form.
* **Docs:** updated `DESIGN.md` §1/§2/§2.6/§4/§5.11/§6.1/§6.2 (Option A
  login-only exception, resizable sidebar, docked drawers, 960/1200 canvas,
  activity indicator, theme-aware mark), `ARCHITECTURE.md` §2 (new files and
  layout notes), `PLAN.md` (G8 `[x]`; R3 remains `[ ]`), and this section.

### Tests added
* `apps/web/src/lib/__tests__/preferences.test.ts` (+4 tests): sidebar bounds and
  defaults, clamp/round/fallback behaviour, parse fallback, timeline width class
  mapping.
* `apps/web/src/lib/__tests__/agent-activity.test.ts` (+8 tests): ready/error
  null, submitted thinking, reasoning thinking, running tool working with verb
  mapping (including unknown fallback), completed tool + streaming text writing,
  reasoning followed by text writing, blank text thinking, and prior assistant
  followed by new user prompt thinking.
* `apps/web/src/lib/__tests__/g8-ui.test.ts` (+9 tests): 512×512 dual logo PNG
  dimensions and `MothershipMark` light/dark assets, Option A login split
  showcase and real password form with no fake OAuth/`text-white`, login-only
  mesh/activity keyframes and reduced-motion guard, resizable separator contract,
  workspace row drawer docking, wider centred timeline/symmetric padding across
  all four surfaces, and activity indicator wiring.

### Isolated browser verification
Fresh production build served by `apps/server` on `127.0.0.1:4320` with isolated
temp SQLite/workspaces, local mock OpenAI-compatible SSE provider on `:4321`
(delayed tool call `run_command sleep 1.4` + delayed streaming text), C2 runner
sidecar on `:4322`, and headless Helium 0.23.1.1 / Chromium 159 via CDP on
`:4323`. All temporary processes/ports were stopped after the run.

* **Login:** Dark 1440×900 and Light 1440×900 show the split showcase card
  (`688×836` at x=32), 2 ruler tick sets, headline, all 5 feature tiles, one
  `Sign In` button, no horizontal overflow (`scrollWidth === innerWidth`).
  Visible logo assets switch: Dark → `/mothership-logo-dark.png` (×2),
  Light → `/mothership-logo.png` (×2). Mobile Dark 390×844 stacks a compact
  showcase (`358×333`) above the form with `scrollWidth = innerWidth = 390`.
  Real password login with `g8-demo-password` reached the authenticated
  workspace shell; `document.cookie` does not expose `mothership_session`.
* **Workspace symmetry at 1440×900 (Dark + Light):**
  * Dark, VPS Files closed: `<main>` `240..1440` (width 1200), feed
    `360..1320` (width 960) → left gutter `120px`, right gutter `120px`
    (difference `0px`).
  * Dark, VPS Files open: `<main>` `240..1100` (width 860), feed `240..1100`
    (width 860) → gutters `0px / 0px` (difference `0px`); drawer
    `1100..1440` width `340px`, computed position `static`.
  * Light closed/open: same `120/120` and `0/0` gutters (difference `0px`);
    drawer width `340px`, position `static`; visible logo
    `/mothership-logo.png`.
* **Sidebar resize:** dragged the separator `+80px` → live width updated
  `240px → 320px` before release; after release width `320px`, `<main>` width
  `1120px`, feed gutters `80px / 80px` (difference `0px`). Persisted
  `localStorage` preferences contain `"sidebarWidth":320`; after reload the
  sidebar width is `320px` and CSS var `--sidebar-width: 320px`.
* **Live activity:** on a fresh session the indicator was observed as
  `thinking` (`Thinking… Reasoning and planning next step`, at 8 ms),
  `working` (`Working… Running shell command`, at 940 ms), and `writing`
  (`Writing… Streaming response`, at 2859 ms); after completion
  `[data-agent-activity]` was absent and the response `All done.` was visible.
* **Mobile 390×844 (Dark + Light):** `scrollWidth = innerWidth = 390`
  everywhere (no overflow). Off-canvas sidebar opens as a `280px` overlay
  (`left 0..280`), VPS Files and Context drawers render as `position: absolute`
  overlays width `374px` (`left 16..390`) inside the viewport; visible logo
  switches between dark/light assets.
* **Console / CSP:** 0 runtime console API errors, 0 JS exceptions, 0 CSP
  violations, 0 network failures. The only browser network log entries were 8
  expected `401 (Unauthorized)` responses from anonymous `GET /api/v1/auth/me`
  checks while loading the login screen.
* **Screenshots** (`/tmp/opencode/g8/shots/`): `login-dark-1440.png`,
  `login-light-1440.png`, `login-dark-390.png`,
  `workspace-dark-1440-closed.png`, `workspace-dark-1440-files-open.png`,
  `workspace-light-1440-closed.png`, `workspace-light-1440-files-open.png`,
  `workspace-dark-1440-sidebar-320.png`, `activity-thinking.png`,
  `activity-working.png`, `activity-writing.png`, `activity-complete.png`,
  `mobile-dark-workspace.png`, `mobile-dark-sidebar.png`,
  `mobile-dark-files.png`, `mobile-dark-context.png`,
  `mobile-light-workspace.png`, `mobile-light-sidebar.png`,
  `mobile-light-files.png`, `mobile-light-context.png`.

### Verification (final)

| Command | Result |
| :--- | :--- |
| `pnpm format:check` | `All matched files use Prettier code style!` |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean (`$ eslint .`) |
| `pnpm test` | **347 web passed** (29 files) + **443 server passed** (28 files) |
| `pnpm --filter @mothership/server test:e2e` | **77 passed** (1 file) |
| `pnpm -r build` | clean (server emits `dist/index.js` + `dist/runner.js`; web built) |
| `git diff --check` | clean |

PLAN.md: G8 checked; R3 remains unchecked. All G8 changes are unstaged and
uncommitted for review.

---

## 53. G8 — Login globe upgrade with `cobe` (17 Dec 2026)

### Implemented
* Installed the approved `cobe@2.2.1` dependency in `apps/web` (only package
  added) and added `apps/web/src/components/ui/globe.tsx` exporting `Globe`
  with `className` and partial `COBEOptions` config props, strict TypeScript
  and zero `any`.
* `GLOBE_CONFIG` uses `dark: 1`, `diffuse: 1.2`, `mapSamples: 16000`,
  `mapBrightness: 6`, `theta: 0.25`, DPR capped at `Math.min(window.devicePixelRatio
  || 1, 2)`, obsidian/cherry palette (`baseColor [0.16, 0.12, 0.14]`,
  `markerColor [0.91, 0.35, 0.46]`, `glowColor [0.32, 0.08, 0.14]`) and crisp
  markers for Tokyo, Mumbai, US East/N. Virginia `[39.04, -77.49]`, Frankfurt,
  Singapore, São Paulo, London and Sydney.
* Horizontal pointer drag (`onPointerDown`/`Move`/`Up`/`Cancel`/`Leave`,
  pointer capture, `touch-none`, `grab`/`grabbing` cursor) updates `phiRef`
  smoothly without recreating WebGL; `ResizeObserver` (fallback `window.resize`)
  measures `canvas.offsetWidth`; reduced motion pauses idle spin while manual
  drag stays active; a guarded `getContext('webgl2') ?? getContext('webgl')`
  probe plus `try/catch` around `createGlobe` prevents WebGL-less environments
  from throwing; listeners/observer/fade timer/globe are cleaned up on unmount.
* `LoginPage` replaces the old `login-orbit` orbital/`</>` box with the
  responsive `<Globe />` container (`h-56 w-56` / `sm:h-72 sm:w-72` /
  `lg:h-80 lg:w-80`) between the brand lockup and the headline + capability
  pills; unused `.login-orbit`/`.login-orbit-reverse`/`@keyframes login-orbit`
  CSS was removed. The real single-admin password form is unchanged.
* Updated `DESIGN.md` §6.1, `ARCHITECTURE.md` §2 and `PLAN.md` G8; added
  `globe.test.tsx` (3 tests: palette/markers, SSR render without WebGL/window,
  partial config overrides) and updated `g8-ui.test.ts` (globe wiring, guards,
  zero forbidden tokens/`any`, removed `login-orbit`).

### Isolated browser verification
Fresh production build served by `apps/server` on `127.0.0.1:4330` with temp
SQLite/workspaces and headless Helium 0.23.1.1 / Chromium 159 via CDP, plus a
second Helium instance with WebGL/3D APIs disabled for fallback checks. All
temporary processes/ports were stopped after the run.

* **WebGL/SwiftShader enabled (`--use-gl=angle --use-angle=swiftshader
  --enable-unsafe-swiftshader`):** WebGL available and canvas context active;
  canvas opacity reached `1`.
* **Dark 1440×900:** showcase `32..720` (`688×836`), globe canvas
  `216..536` (`320×320`) fully inside the showcase, `scrollWidth = innerWidth =
  1440`, visible logos `/mothership-logo-dark.png` (×2), one `Sign In` button,
  5 feature tiles, 2 ruler tick sets.
* **Light 1440×900:** same geometry/containment, `scrollWidth = innerWidth =
  1440`, visible logos `/mothership-logo.png` (×2).
* **Mobile Dark 390×844 (mobile emulation):** `scrollWidth = innerWidth =
  clientWidth = 390` (no overflow), showcase `16..374` (`358×477`), globe
  canvas `83..307` (`224×224`) fully inside the showcase, opacity `1`, dark
  logo visible.
* **Pointer drag:** canvas cursor switched `grab → grabbing → grab`, the same
  canvas element remained mounted with opacity `1`, no JS errors.
* **Real password sign-in:** `g8-globe-password` reached the authenticated
  workspace shell (`VPS Projects` visible); `document.cookie` does not expose
  `mothership_session`.
* **WebGL-disabled fallback:** WebGL probe `false`; showcase, form and headline
  rendered normally; globe canvas remained present at opacity `0` (guard
  returned silently) with `scrollWidth = innerWidth = 1440`, 0 console errors,
  0 exceptions.
* **Console / CSP:** 0 runtime console API errors, 0 JS exceptions, 0 CSP
  violations; only expected anonymous `GET /api/v1/auth/me` 401 network log
  entries while loading `/login`.
* **Screenshots** (`/tmp/opencode/g8-globe/shots/`): `login-dark-1440.png`,
  `login-light-1440.png`, `login-dark-390.png`,
  `login-dark-1440-dragged.png`, `login-dark-1440-fallback.png`,
  `workspace-after-login.png`.

### Verification (final)

| Command | Result |
| :--- | :--- |
| `pnpm format:check` | `All matched files use Prettier code style!` |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean (`$ eslint .`) |
| `pnpm test` | **351 web passed** (30 files) + **443 server passed** (28 files) |
| `pnpm --filter @mothership/server test:e2e` | **77 passed** (1 file) |
| `pnpm -r build` | clean (server emits `dist/index.js` + `dist/runner.js`; web built) |
| `git diff --check` | clean |

PLAN.md: G8 checked; R3 remains unchecked. All globe-upgrade changes are
unstaged and uncommitted for review.

---

## 54. G8 — Smart sticky auto-scroll for the chat canvas (17 Dec 2026)

### Implemented
* Added `apps/web/src/lib/auto-scroll.ts` with `AUTO_SCROLL_THRESHOLD_PX = 80`,
  `ScrollMetrics`, `distanceFromBottom`, `isNearBottom` and
  `hasScrollableOverflow`.
* Updated `AgentWorkspace.tsx`: the existing
  `min-h-0 min-w-0 w-full flex-1 overflow-y-auto` scroll container now carries
  `scrollContainerRef` inside a
  `relative flex min-h-0 min-w-0 w-full flex-1 flex-col` wrapper, with
  `scrollContentRef` around `<AgentFeed />` + `<DiffViewerCard />`.
  `autoFollowRef` stays engaged by default, `programmaticScrollRef` (plus a
  target-top guard and smooth-scroll state) prevents programmatic frames from
  being mistaken for user scroll-up, and `ResizeObserver` on the content tracks
  streaming text, tool cards, activity indicator, image previews and final diff
  refresh. Session load resets and scrolls to the bottom; prompt submit /
  `status === 'submitted'` re-engages follow and jumps immediately; every
  message/status update coalesces through `requestAnimationFrame`; a post-paint
  frame runs when `streaming | submitted` settles to `ready | error`. User
  scrolling more than `80px` from the bottom disengages follow and shows the
  centered solid **Jump to latest** pill (`aria-label="Scroll to latest
  response"`, `ArrowDown` from `@phosphor-icons/react`, `bottom-3 start-1/2
  -translate-x-1/2 rtl:translate-x-1/2 z-10`, smooth scroll unless reduced
  motion); returning within `80px` or clicking the pill re-engages follow.
* Updated `DESIGN.md` §6.2 and `ARCHITECTURE.md` §2 (`auto-scroll.ts` +
  `AgentWorkspace` sticky auto-scroll / pill).
* Added `apps/web/src/lib/__tests__/auto-scroll.test.ts` (7 tests: pure
  distance/threshold/overflow math and `AgentWorkspace` source contracts
  preserving the scroll container, `ResizeObserver`, reduced motion,
  `Scroll to latest response`, `ArrowDown`, no `lucide-react` and no forbidden
  visual tokens/opacity modifiers).

### Isolated browser verification
Fresh production build served by `apps/server` on `127.0.0.1:4350` with temp
SQLite/workspaces, a local mock OpenAI-compatible SSE provider on `:4351`
streaming 55 lines chunk-by-chunk (70 ms cadence), and headless Helium on `:4353`.
All temporary processes/ports were stopped afterwards.

* **Streaming follow (1440×900):** 45 samples while streaming; maximum distance
  from bottom while auto-following was `30px` (inside the `80px` threshold);
  last streaming sample `distance 0`, `overflowPx 1280`.
* **Scroll up mid-stream:** setting `scrollTop = 0` during streaming left
  `scrollTop = 0` after 300 ms and after a further 450 ms of growth (`distance
  590`, `activityPhase: writing`), with the **Jump to latest** pill visible
  (`jumpVisible: true`) — no snap-back.
* **Jump back:** clicking the pill re-engaged follow (`distance 30`, jump pill
  hidden, re-engaged in `102ms`) and tracking continued through completion.
* **Final settle (1440×900):** `scrollHeight 1870`, `scrollTop 1206`,
  `clientHeight 664`, distance `0px` (`<= 4px`); jump pill hidden;
  `scrollWidth = innerWidth = 1440`, no document overflow.
* **Mobile 390×844 (session reload):** `scrollHeight 4334`, `scrollTop 3766`,
  `clientHeight 568`, distance `0px`; `scrollWidth = innerWidth = 390`, no
  document overflow.
* **Console / CSP:** 0 runtime console errors, 0 JS exceptions, 0 CSP
  violations; only expected anonymous `GET /api/v1/auth/me` 401 network log
  entries while loading `/login`.
* **Screenshots** (`/tmp/opencode/auto-scroll/shots/`):
  `auto-scroll-jump-pill.png`, `auto-scroll-complete-1440.png`,
  `auto-scroll-mobile-390.png`.

### Verification (final)

| Command | Result |
| :--- | :--- |
| `pnpm format:check` | `All matched files use Prettier code style!` |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean (`$ eslint .`) |
| `pnpm test` | **358 web passed** (31 files) + **443 server passed** (28 files) |
| `pnpm --filter @mothership/server test:e2e` | **77 passed** (1 file) |
| `pnpm -r build` | clean (server emits `dist/index.js` + `dist/runner.js`; web built) |
| `git diff --check` | clean |

PLAN.md: R3 remains unchecked. All sticky auto-scroll changes are unstaged and
uncommitted for review.

---

## 55. G8 — Silver-white Login globe and glowing `Code` wordmark (17 Dec 2026)

### Implemented
* Updated `GLOBE_CONFIG` in `apps/web/src/components/ui/globe.tsx` to the bright
  silver-white palette (`dark: 0`, `diffuse: 0.4`, `mapSamples: 16000`,
  `mapBrightness: 1.2`, `baseColor [0.96, 0.97, 0.99]`, `glowColor
  [0.92, 0.94, 0.98]`, `markerColor [0.98, 0.39, 0.16]` coral-orange) while
  keeping strict types, 8 global markers, pointer drag, `ResizeObserver`,
  reduced-motion, WebGL guard and cleanup intact.
* Added `.login-code-wordmark` + `@keyframes login-code-shimmer` in `index.css`
  (Login-only showcase section): `#fdf2f4` / `#e2e8f0` / silver gradient text
  with `background-clip: text`, pulsing silver `drop-shadow`, and inclusion in
  the `prefers-reduced-motion: reduce` `animation: none !important` list.
* Updated `LoginPage.tsx`: centered `Code` wordmark above the globe and resized
  the globe wrapper to `280px` mobile / `360px` `sm` / `400px` `lg`
  (`relative mx-auto flex shrink-0 items-center justify-center h-[280px]
  w-[280px] max-w-full sm:h-[360px] sm:w-[360px] lg:h-[400px] lg:w-[400px]`),
  with `lg:px-10 lg:py-8` showcase padding so the larger centerpiece + headline
  + 5 feature chips fit without clipping.
* Updated `globe.test.tsx` and `g8-ui.test.ts` for the silver palette, `Code`
  wordmark/keyframes, `>Code<` and the `400px` desktop wrapper; updated
  `DESIGN.md` §6.1. Existing unstaged auto-scroll files were left untouched.

### Isolated browser verification
Fresh production build served by `apps/server` on `127.0.0.1:4360` with temp
SQLite/workspaces and headless Helium on `:4363` with SwiftShader WebGL.

* **1440×900 Dark:** globe canvas `400×400` at `176..576` (`top 146.3..546.3`),
  opacity `1`, WebGL `true`; showcase `688×836`, `scrollHeight = clientHeight =
  834` (no clipping/overflow); `Code` wordmark `177.2×72` at top `106.3`,
  animation `login-code-shimmer`, `background-clip: text`, active drop-shadow
  filter; canvas/wordmark/headline/all 5 feature chips inside the showcase
  (last chip bottom `835.0`); `scrollWidth = innerWidth = 1440`; dark logo
  visible.
* **1440×900 Light:** identical geometry/containment (last chip bottom `834.7`),
  light logo visible, `scrollWidth = innerWidth = 1440`, no overflow.
* **390×844 Dark (mobile emulation):** globe canvas `280×280` at `55..335`
  (`top 101..381`), opacity `1`; wordmark `118.1×48` at top `77`; showcase
  `358×557` with `scrollHeight = clientHeight = 555`; `scrollWidth = innerWidth
  = 390`, no horizontal overflow.
* **Console / CSP:** 0 runtime console errors, 0 JS exceptions, 0 CSP
  violations; only expected anonymous `GET /api/v1/auth/me` 401 network log
  entries while loading `/login`.
* **Screenshots** (`/tmp/opencode/g8-globe-silver/shots/`):
  `login-dark-1440.png`, `login-light-1440.png`, `login-dark-390.png`.

### Verification (final)

| Command | Result |
| :--- | :--- |
| `pnpm format:check` | `All matched files use Prettier code style!` |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean (`$ eslint .`) |
| `pnpm test` | **358 web passed** (31 files) + **443 server passed** (28 files) |
| `pnpm --filter @mothership/server test:e2e` | **77 passed** (1 file) |
| `pnpm -r build` | clean (server emits `dist/index.js` + `dist/runner.js`; web built) |
| `git diff --check` | clean |

PLAN.md: R3 remains unchecked. All silver-globe changes and existing auto-scroll
changes are unstaged and uncommitted for review.

---

## 56. `/unslop` polish pass — Login, shared primitives and microcopy (17 Dec 2026)

### Implemented
* **Primitives:** `Input` radius changed `rounded-3xl -> rounded-md` (matching
  `Button`, `8px`); `Button` transition narrowed to
  `transition-[color,background-color,border-color,transform]`; `Badge`
  transition narrowed to `transition-colors`.
* **Typography rhythm:** replaced ad-hoc `text-[11px] leading-4` error/helper
  text with `text-micro` in `LoginPage`, `CloneRepoModal`,
  `ModelProviderModal`, `FloatingComposer`, `SettingsDialog`,
  `RemoveWorkspaceDialog`, `DiffViewerCard` and `WorkspaceDetails`;
  `PermissionSelector` keeps `text-micro leading-4 text-ink-secondary`.
* **Login unslop:** `GLOBE_CONFIG.markerColor` now Mothership Cherry
  `[0.91, 0.22, 0.36]`; removed `login-mesh-drift` and `login-float` animations
  so the `.login-showcase-mesh` backdrop is a still `#111215`/`#2b1219`/
  `#8e132d` studio; removed gradient/drop-shadow/shimmer `"Code"` styling in
  favour of `font-semibold`, `text-[#F2F4F7]`, subtle hairline and
  `animate-fade-in`; replaced the 5 floating pills with a quiet left-aligned
  mono strip (`Workspace Jail · Nexus Auto Vision · Git Diff & PRs · Isolated
  Shell · @file & /compact`) above a hairline; removed the duplicate right-side
  `MothershipMark`, renamed the right heading to `Operator sign in` with mono
  domain below, and aligned the showcase headline to `text-page-title
  sm:text-3xl font-semibold`.
* **Docs/tests:** updated `DESIGN.md` §6.1, `globe.test.tsx`, `g8-ui.test.ts`;
  kept `WelcomeTourDialog` and `Search settings…` unchanged for existing tests.

### Isolated browser verification
Fresh production build on `127.0.0.1:4370` with temp SQLite/workspace and
headless Helium SwiftShader WebGL; all temporary processes/ports stopped.

* **1440×900 Dark & Light Login:** 400×400 globe canvas (`opacity 1`), visible
  logos count `1` (`/mothership-logo-dark.png` dark / `/mothership-logo.png`
  light), `Operator sign in` present and no `Welcome to Mothership Code`;
  `"Code"` computed `font-weight 600`, `color rgb(242, 244, 247)`,
  `background-image none`, `filter none`, `border-bottom 1px`, `animation:
  fade-in`; password input and Sign In button both `border-radius: 8px`;
  showcase backdrop `animationName: none`, no overflow; capability strip uses
  JetBrains Mono with no overflow; `floatPills: 0`; headline 30px;
  `scrollWidth = innerWidth = 1440`.
* **390×844 Dark Login:** globe `280×280`, showcase `358×581` with no overflow,
  strip wraps cleanly with no horizontal overflow, `scrollWidth = innerWidth =
  390`, single visible logo.
* **1440×900 Workspace:** authenticated workspace shell, single visible logo,
  `scrollWidth = innerWidth = 1440`, no overflow/regressions.
* **Console/CSP:** 0 runtime console errors, 0 JS exceptions, 0 CSP violations;
  only expected anonymous `GET /api/v1/auth/me` 401 network log entries.
* **Screenshots** (`/tmp/opencode/unslop/shots/`): `login-dark-1440.png`,
  `login-light-1440.png`, `login-dark-390.png`, `workspace-dark-1440.png`.

### Verification (final)

| Command | Result |
| :--- | :--- |
| `pnpm format:check` | `All matched files use Prettier code style!` |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean (`$ eslint .`) |
| `pnpm test` | **359 web passed** (31 files) + **443 server passed** (28 files) |
| `pnpm --filter @mothership/server test:e2e` | **77 passed** (1 file) |
| `pnpm -r build` | clean (server emits `dist/index.js` + `dist/runner.js`; web built) |
| `git diff --check` | clean |

PLAN.md: R3 remains unchecked. All `/unslop` changes are unstaged and
uncommitted for review.

---

## 57. Typography migration — self-hosted Geist Sans + Geist Mono (17 Dec 2026)

### Implemented
* Installed approved `@fontsource/geist@5.3.1` and `@fontsource/geist-mono@5.3.1`
  in `@mothership/web`; removed `@fontsource/inter` and
  `@fontsource/jetbrains-mono`. Inspected the installed CSS and confirmed the
  declared families are `'Geist'` and `'Geist Mono'`.
* `apps/web/src/main.tsx` now imports `@fontsource/geist/{400,500,600}.css` and
  `@fontsource/geist-mono/{400,600}.css`; `index.css` maps `--font-sans` to
  `'Geist', ui-sans-serif, system-ui, sans-serif` and `--font-mono` to
  `'Geist Mono', ui-monospace, SFMono-Regular, monospace`.
* Updated `DESIGN.md` §3, `ARCHITECTURE.md` §2/§6, and `theme-tokens.test.ts`
  (exact family regexes + Geist import assertions + absence of old imports).
  The `/unslop` polish pass above remains intact and recorded in §56.

### Isolated browser verification
Fresh production build on `127.0.0.1:4380` with temp SQLite/workspace and
headless Helium SwiftShader WebGL; all temporary processes/ports stopped.

* **Fonts:** after `document.fonts.ready`, computed body family is
  `Geist, ui-sans-serif, system-ui, sans-serif`; `.font-mono` computed family is
  `"Geist Mono", ui-monospace, SFMono-Regular, monospace`;
  `document.fonts.check('400 16px Geist')` and `'400 16px "Geist Mono"'` both
  `true`; 4 Geist faces loaded. Network captured same-origin
  `geist-latin-{400,500,600}-normal-*.woff2` and
  `geist-mono-latin-400-normal-*.woff2`; build also emits the Geist Mono 600
  `woff2`. `externalRequests: []` (0 external font/network requests), 0 CSP
  violations, 0 console errors/exceptions (only expected anonymous
  `GET /api/v1/auth/me` 401 network log entries).
* **Login (1440×900 Dark & Light, 390×844 Dark):** unslopped showcase verified —
  single visible logo, `Operator sign in`, no `Welcome to Mothership Code`,
  input/button radii both `8px`, `400×400` desktop / `280×280` mobile
  silver-white globe (`opacity 1`) with cherry markers, `"Code"` weight `600`
  color `rgb(242, 244, 247)` with no gradient/filter, static backdrop
  (`animationName: none`), mono capability strip without overflow, `floatPills:
  0`; `scrollWidth = innerWidth` at `1440` and `390`.
* **Workspace (1440×900 Dark & Light, 390×844 Dark):** authenticated shell,
  `Geist` / `Geist Mono` computed families, `scrollWidth = innerWidth` at `1440`
  and `390`, no horizontal overflow.
* **Screenshots** (`/tmp/opencode/unslop-geist/shots/`):
  `login-dark-1440.png`, `login-light-1440.png`, `login-dark-390.png`,
  `workspace-dark-1440.png`, `workspace-light-1440.png`,
  `workspace-dark-390.png`.

### Verification (final)

| Command | Result |
| :--- | :--- |
| `pnpm format:check` | `All matched files use Prettier code style!` |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean (`$ eslint .`) |
| `pnpm test` | **359 web passed** (31 files) + **443 server passed** (28 files) |
| `pnpm --filter @mothership/server test:e2e` | **77 passed** (1 file) |
| `pnpm -r build` | clean (server emits `dist/index.js` + `dist/runner.js`; web built) |
| `git diff --check` | clean |

PLAN.md: R3 remains unchecked. All `/unslop` and Geist changes are unstaged and
uncommitted for review.

---

## 58. Composer unified focus surface — remove inner textarea pill (17 Dec 2026)

### Implemented
* Scoped the correction to the floating composer:
  * `FloatingComposer.tsx` adds `composer-surface` to the outer `<form>` and
    `composer-input` to the nested `<Textarea>` (shared `Textarea` primitive
    left untouched; no `outline-none` utility added).
  * `index.css` adds composer-specific rules: `.composer-surface .composer-input`
    removes the independent border/radius/background/box-shadow;
    `.composer-surface .composer-input:focus` / `:focus-visible` removes the
    nested outline; `.composer-surface:has(.composer-input:focus)` paints the
    approved `2px solid var(--ring)` outline with `2px` offset around the whole
    composer, including validation/error states. Outer `rounded-xl` and
    `focus-within:border-focusring` retained.
* Added `apps/web/src/lib/__tests__/composer-focus.test.ts` (3 tests):
  unified surface/no inner pill, outer accessible focus indication, shared
  `Textarea` primitive focus behavior intact, toolbar controls independently
  focusable, no forbidden tokens.

### Browser verification (isolated production build)
Measured computed styles before/after in Light and Dark, keyboard Tab,
multiline, mobile 390 and attachment states (`results.json` saved in each
screenshot folder):

| State | Before | After |
| :--- | :--- | :--- |
| Textarea focused radius / border / outline / shadow | `18px` / `0px` / `2px solid` / ring shadow | `0px` / `0px` / `0px none` / `none` |
| Outer form focused outline | `none` (`3px` width but `outline-style: none`) | `2px solid var(--ring)`, `outline-offset: 2px` |
| Outer form radius / border | `14px` / `1px` | `14px` / `1px` (unchanged) |
| Light/Dark unfocused vs focused textarea rect | `left 393..1287`, `top 747..791`, `height 44` | identical (`0` layout shift) |
| Form rect unfocused vs focused | `left 392..1288`, `top 746..856`, `width 896`, `height 110` | identical (`0` layout shift) |
| Command hint rect | `top 791..809` | identical (`0` overlap) |
| Keyboard Tab | textarea focused with inner outline | active `composer-input`; outer `2px solid` ring; next Tab focuses `Attach files` with its own `2px solid` ring (`2px` offset) |
| Multiline (5 lines) | inner pill around `124px` textarea | `124px` textarea, `172px` outer form, outer ring around full composer |
| Mobile 390 | inner pill | `scrollWidth = innerWidth = 390`; form `24..366` (`342px`) with outline inside viewport |
| With attachment (`notes.md`) | inner pill over chip area | chip present, form `height 182`, outer ring wraps attachments + textarea + toolbar |
* Console/CSP: 0 runtime console errors, 0 JS exceptions, 0 CSP violations;
  only expected anonymous `GET /api/v1/auth/me` 401 network log entries.
* **Screenshots** (`/tmp/opencode/composer-focus/before/` and `/after/`):
  `light-unfocused.png`, `light-clicked-focused.png`, `dark-unfocused.png`,
  `dark-clicked-focused.png`, `keyboard-tab-focus.png`,
  `multiline-prompt.png`, `mobile-390.png`, `with-attachments.png` (plus
  `results.json` in each folder).

### Verification (final)

| Command | Result |
| :--- | :--- |
| `pnpm format:check` | warns only on untracked `.impeccable/hook.cache.json` (left untouched); recheck with cache excluded: `All matched files use Prettier code style!` |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean (`$ eslint .`) |
| `pnpm test` | **362 web passed** (32 files) + **443 server passed** (28 files) |
| `pnpm --filter @mothership/server test:e2e` | **77 passed** (1 file) |
| `pnpm -r build` | clean (server emits `dist/index.js` + `dist/runner.js`; web built) |
| `git diff --check` | clean |

PLAN.md: R3 remains unchecked. All composer-focus changes are unstaged and
uncommitted for review.

---

## 59. Production UI/UX polish and interaction-correctness pass (17 Dec 2026)

### Implemented

**Correctness (P1)**
* **Workspace tabs** — added pure `apps/web/src/lib/workspace-tabs.ts` helpers; `workspace-store.tsx` now keeps `openWorkspaceIds` separate from `workspaces`, closes tabs non-destructively (adjacent active tab), reopens from the sidebar, and distinguishes **No open workspace** from **No repositories yet** in `WorkspaceDetails.tsx`. `TopWorkspaceBar.tsx` scrolls the active tab into view. `WorkspaceSubHeader.tsx` scopes rename drafts to the active session.
* **Health / capability honesty** — `workspace-store.refresh()` reads `GET /api/v1/health` alongside `/workspaces` and `GET /api/v1/system` via `Promise.allSettled`, tracks `healthLoading`, and never leaves `healthy` true after a failed health check; `refreshHealth()` rechecks on `online`/visibility. `capabilities.ts` adds explicit `unknown`/effective mode+permission helpers. `StatusBar.tsx`, `AgentFeed.tsx` quick starts (disabled shell swaps **Run the tests** for **Review the tests**), `SettingsDialog.tsx` (unknown shell, checking health, internal `D2.1` copy removed) and `WelcomeTourDialog.tsx` now report effective availability honestly.
* **Sidebar accessibility** — `LeftSidebar.tsx` now owns `id="mobile-sidebar"`, receives focus on open, traps Tab, restores focus to `#mobile-sidebar-trigger`, and reveals/focuses search on Ctrl/Cmd+K (opening the mobile drawer or expanding a collapsed desktop rail).
* **Inspector integrity** — `inspector-store.tsx` tracks per-resource request sequences and workspace/session scope, resets stale data on switches and discards late responses. `DiffViewerCard.tsx` now renders loading, error + Retry, unavailable + Retry, clean, changed and truncated states; clean is shown only after a successful zero-file diff, and stale snapshot responses are ignored. `ContextDrawer.tsx` and `VpsFilesDrawer.tsx` surface telemetry/files/plan errors with Retry.
* **History, queued actions, clipboard** — `AgentWorkspace.tsx` shows a history error with Retry instead of an empty thread, and queued prompts carry `queuedPromptSessionId` so they never fire in another session. Markdown code blocks and the VPS file preview show **Copy failed** feedback on clipboard failure.
* **Settings** — mobile section picker mirrors the search filter with an explicit placeholder; Escape yields to a nested confirm, closes an open inline form first, focus trap skips hidden nodes; provider/model/project mutations guard overlaps; API-key/PAT drafts clear from memory on close.
* **Composer / attachments** — IME composition guard (`isComposing`/229), `combobox`/`listbox` ARIA with `aria-activedescendant`, active-option scroll, effective `!` shell hint/submit guard, honest attachment failure announcement, and wrapped long error chips.

**Visual polish (P2)**
* Shared primitives aligned to `DESIGN.md` §4–5: `Card` (`rounded-lg`, 1px hairline, no resting shadow, compact 16px spacing), `DropdownMenu` (popover `rounded-lg`, single hairline, `shadow-popover`, `rounded-md` items), `Badge` (`rounded-sm`), `Dialog` (`rounded-xl`, hairline, modal shadow, no `outline-none`), `Toast` (`rounded-lg`, `shadow-popover`). `WorkspaceDetails` compacts the repository/facts/PR cards.
* Composer focus fallback added under `@supports not selector(:has(*))` without double-ringing modern browsers.

**Documentation** — updated `DESIGN.md` §5.2–5.5/§5.9 and `ARCHITECTURE.md` §4.1 for the tab strip, health state, composer fallback/palette, diff states, settings filtering/draft clearing and request scoping.

### Regression tests
Added `apps/web/src/lib/__tests__/production-polish.test.ts` (23 tests) covering workspace tab transitions, paginated collection, shell truth table, workspace/health/sidebar/history/queued-action/quick-start contracts, inspector stale guards and diff states, settings filtering/focus/drafts, composer IME/palette, attachment announcements, focus fallback, and primitive radii/hairlines/shadows.

### Isolated browser audit — before/after

Production builds of `HEAD` + composer-focus baseline (**before**) and the working tree (**after**) were served on isolated `127.0.0.1:4380`/`:4381` with temporary SQLite/workspaces (6 synthetic repositories, dirty + clean diffs, long filenames, messages, PR history, scripted provider key). Headless Helium, Dark/Light 1440×900 and mobile 390×844. Screenshots and raw `results.json`:

`/tmp/opencode/production-ui-polish/before/` and `/tmp/opencode/production-ui-polish/after/`

| Check | Before | After |
| :--- | :--- | :--- |
| Card radius / shadow / border | `26px`, `shadow-md`, `ring` 1px | `10px`, `none`, `1px` hairline |
| Dropdown radius / item radius / shadow | `22px` / `18px` / `shadow-lg` + ring | `10px` / `8px` / `0 8px 24px` + single hairline |
| Workspace tabs | close left tab visible; no-open rendered **No repositories yet** | close removes tab, repo stays in sidebar and reopens; all closed shows **No open workspace** + **No open tabs** |
| Diff on failed fetch | stale alpha diff remained visible after switching to beta | **Network request failed** + Retry; Retry recovers to clean |
| Quick starts with shell disabled | `Run the tests` | `Review the tests` |
| Composer palette | no role / `aria-expanded` / `aria-activedescendant` | `combobox`, `aria-expanded=true`, active id moves option 0 → 1 on ArrowDown |
| Attachment error announcement | `Attachments ready` | `1 attachment failed to upload`; long error chip wraps (`break-words`) |
| Copy failure | button stayed `Copy` | button shows `Copy failed` |
| Mobile sidebar | `id=""`, focus stayed on `BODY` | `id="mobile-sidebar"`, role `dialog`, focus inside, Escape restores `#mobile-sidebar-trigger` |
| Mobile settings search `shortcuts` | select still listed all 8 sections | select lists only `Shortcuts` (+ disabled placeholder when current section filtered out) |
| Overflow | `scrollWidth = innerWidth` at 1440/390 | `scrollWidth = innerWidth` at 1440/390 |
| Console / CSP / exceptions | 0 | 0 (only expected anonymous `auth/me` 401 network entries filtered) |

### Verification (final)

| Command | Result |
| :--- | :--- |
| `pnpm format:check` | warns only on untracked `.impeccable/hook.cache.json` (left untouched); recheck with cache excluded: `All matched files use Prettier code style!` |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean (`$ eslint .`) |
| `pnpm test` | **385 web passed** (33 files) + **443 server passed** (28 files) |
| `pnpm --filter @mothership/server test:e2e` | **77 passed** (1 file) |
| `pnpm -r build` | clean |
| `git diff --check` | clean |

PLAN.md: `R3` remains unchecked. All intended changes remain unstaged and uncommitted for review; `AGENTS.md`, `.cursor/`, `.kiro/`, `CLAUDE.md`, `.impeccable/` and operator data were not modified.

---

## 60. Independent-review correction pass — R1–R25 (17 Dec 2026)

### R1–R25 corrections and root causes

| # | Root cause found | Correction |
| :--- | :--- | :--- |
| **R1** | `discardChanges()` read `diff.snapshot_id` at confirmation time; the dialog was also unmounted by the early error branch. | Added `lib/diff-review.ts` and a `discardBinding { workspaceId, snapshotId, filesChanged }` captured on open. Confirmation invalidates permanently on refresh start, snapshot change, workspace change, error/unavailable/truncated state; latest invalidation reason is shown; handler re-checks and only submits the bound snapshot. Error/loading/unavailable branches keep recovery visible and close/invalidate the confirmation safely. |
| **R2** | `canShip` ignored loading/error/truncation/busy state; recovery was hidden behind early preview-error returns. | `canShipReview`/`canStartDiscard` guard both controls and handlers (workspace + current successful non-truncated review + valid snapshot + no refresh/error/conflict). D5 recovery is rendered even when the preview refresh fails, with a separate preview Retry, and retry still works on a clean tree. |
| **R3** | `reconcileOpenTabs` re-added every workspace absent from the open list. | Added known-vs-closed reconciliation in `lib/workspace-tabs.ts` + `workspace-store` (`knownWorkspaceIdsRef`): initial load opens all, later refreshes keep closed known repos closed, only genuinely new ids open, removed ids drop. Sidebar reopening still works. |
| **R4** | Removal could fall back to a closed repository; refresh read mutable `hasLoadedRef` inside a deferred state updater. | Reconciliation/active selection is computed from refs once outside state updaters; removal uses only `removeWorkspaceTabs` active tab and keeps active null when the last open tab is removed; `activeWorkspace` is derived only when its id is in `openWorkspaceIds`. |
| **R5** | Empty arrays + no error were treated as successful empty results; attachments failure became “No attachments”; Changed on VPS came from the depth-limited file tree. | Added `diffLoaded/planLoaded/filesLoaded/telemetryLoaded` flags; VpsFilesDrawer now shows error/unavailable/loading + Retry for files, diff, attachments and plan; Changed on VPS renders from the current successful diff (includes deleted paths and paths beyond tree depth); ContextDrawer distinguishes unavailable/loading from zero runs. |
| **R6** | `App.tsx` caught every auth/me failure as anonymous. | Added `lib/auth-state.ts`: only a genuine 401 becomes anonymous; offline/timeout/server errors produce a temporary connectivity screen with Retry; post-login verification uses the same path and protected content stays hidden. |
| **R7** | StatusBar read stored `activeSession.mode`, while the composer owned a local mode and optimistic permission. | Session store publishes `liveMode`/`livePermissionMode` from the mounted canvas; StatusBar, TopWorkspaceBar, composer hint, quick starts and submission validation all consume `shellState` from the same effective mode + confirmed permission. Failed permission saves revert the published state. |
| **R8** | `system?.run_command_enabled ?? false` collapsed unavailable system data into disabled; helper wording was awkward. | Explicit `unknown` capability is preserved and fails closed (`Shell unavailable`, `shell (unavailable)`); unified `shellState`/`shellStateFromCapability`; Settings/TopWorkspaceBar/StatusBar/composer/quick starts all use it; unknown `!` submissions are refused with an honest reason; empty-state copy adapts. |
| **R9** | StatusBar rendered `0 changed` when diff data was absent/loading/error. | Changed shortcut shows `diff loading…`/`diff unavailable`/`no workspace` until a successful current diff exists; DiffViewerCard header shows `—` until loaded. |
| **R10** | Health refresh/refreshHealth had no request identity; older successes could overwrite newer failures; offline had no handling. | Added `LatestRequest` tokens for health and list requests; `refresh()`/`refreshHealth()` share the health tracker; `offline` invalidates in-flight health and marks unavailable; `online`/visibility recheck. |
| **R11** | `closeSettings()` focused the stored trigger without checking visibility. | Focus restoration runs after the overlay closes; if the trigger is hidden (mobile sidebar Settings button), focus falls back to the visible `#mobile-sidebar-trigger`. Verified desktop StatusBar, desktop sidebar and mobile triggers. |
| **R12** | Tab selector included `tabIndex=-1` controls; Settings/drawer Escape handlers raced; inline confirmations weren't layered. | Added `lib/focus.ts` (`isVisibleElement`/`getTabbableElements`) used by Settings and mobile sidebar; roving Appearance radios keep one tab stop; added `lib/escape-stack.ts` + `use-escape-key` so only the topmost overlay handles Escape (nested dialog yields, provider confirm/connect form close first, underlying drawer stays open). |
| **R13** | Global modal check blocked Ctrl/Cmd+K while the mobile sidebar itself was open; open-focus rAF competed with search focus. | Ctrl/Cmd+K ignores only the mobile sidebar itself, blocks Settings/provider dialogs, sets an explicit search-focus request that wins over initial drawer focus, and expands a collapsed desktop rail before focusing. |
| **R14** | Settings Models Refresh stayed clickable during a request and could burst; provider progress used one id for both actions. | Added in-flight/loaded guards, `refreshAllModels()` with disabled/spinner state, partial-failure summary, and separate `providerActionKind` so Remove shows `Removing…` while Set default never shows `Saving…`. |
| **R15** | Copy/Insert were enabled with no successful preview; delayed copy feedback could land on a new file. | Preview state is bound to workspace/path/sequence; Copy requires a successful current preview; Insert requires preview + selected path + active session; open-file/workspace changes invalidate sequences/timers; copy result checks sequence; copy failure remains visible. |
| **R16** | Mention token regex limited queries to ASCII path characters. | `findFileMention` now accepts Unicode and spaces in the query while preserving `@` boundary rules; filter/insertion tested end-to-end with `docs/My Design Notes.md`, `src/日本語ファイル.ts`, nested paths and common prefixes. |
| **R17** | Diff fields/actions used viewport `sm:` breakpoints and could squeeze at 1024 with max sidebar + Context drawer. | Diff card is a `@container/diff`; fields use `@md/diff:grid-cols-3`, action row uses `@sm/diff:flex-row`, branch uses non-breaking `on` + `break-all`. Verified at 1024 with 380px sidebar + 360px Context (stacked) and 1440 (3 columns). |
| **R18** | Top bar showed last run's `tok/s` while ready. | `throughputActive = streaming && tokensPerSecond > 0`; WorkspacePage passes `streaming`; StatusBar retains historical telemetry readout. |
| **R19** | Composer resting border used `border-ink-secondary`; multiline textarea had `role="combobox"`. | Resting boundary is approved `border-input-border` with `focus-within:border-focusring`; unified outer `2px solid --ring` at `2px` offset preserved; native textarea keeps implicit textbox semantics with `aria-autocomplete="list"`, `aria-controls`, `aria-activedescendant`, describedby hint, IME guard. |
| **R20** | Shared primitives still carried opacity-disabled states and `alert` used `rounded-2xl`; alert destructive was not the error surface. | Button/Input/Textarea use semantic disabled colours (`bg-border`/`bg-sidebar`, readable secondary text); Alert is `rounded-lg` with `border-error-border bg-error-bg text-error-text`; global focus outline untouched. |
| **R21** | Login mobile used `text-ui` on the input (iOS zoom), large gaps on short screens, error-button hover leaked primary hover, long hostname could overflow. | Input is `text-base sm:text-ui`; mobile spacing/globe section tightened with `max-sm` utilities while preserving approved globe sizes/wordmark/copy; error button hover uses `bg-surface` + crimson text/border (contrast-safe); hostname breaks; verified 320/375/390/768/1024/1280/1440, short, landscape, 200% zoom, reduced motion, long hostname, invalid password. |
| **R22** | Preferences/Shortcuts repeated outlined card-within-card rows; mobile search could leave unrelated content displayed. | Grouped each into one `divide-y` hairline container with inner controls; mobile search excluding the active section shows a matching-section fallback and select placeholder; search clears on close; all eight sections checked Dark/Light. |
| **R23** | Several icon controls were ~16–22px hit areas; attachment chip clipped focus rings. | Attachment remove is 28px mobile / 24px desktop; rename save/cancel, session actions, sidebar sign out, preview actions and file rows have ≥24px targets; attachment chip no longer clips focus. Verified measured rects in browser. |
| **R24** | Provider modal body could clip Add Provider/footer at 320/zoom; focus restore could be overridden by UI-SDK dialog. | Provider modal middle body scrolls inside `90dvh`; long model labels/ids truncate with titles; explicit post-unmount focus restore for Provider and Clone dialogs; all modals verified at 320×568, 720×450 (200%) and 1440 with Escape/focus checks. |
| **R25** | Docs referenced a nonexistent system-info path instead of the real endpoint. | Corrected `ARCHITECTURE.md` §4.1 and `VERIFICATION.md` §59 to `GET /api/v1/system`; `GET /api/v1/health` remains the liveness endpoint; docs test added. |

### Files changed in this correction pass
* **New helpers/tests:** `apps/web/src/lib/diff-review.ts`, `auth-state.ts`, `latest-request.ts`, `escape-stack.ts`, `focus.ts`, `hooks/use-escape-key.ts`, `lib/__tests__/correction-pass.test.ts`.
* **Modified:** `App.tsx`, `pages/LoginPage.tsx`, `pages/WorkspacePage.tsx`, `components/canvas/{AgentFeed,AgentWorkspace,DiffViewerCard,MarkdownText,WorkspaceDetails}.tsx`, `components/composer/{AttachmentBar,FloatingComposer}.tsx`, `components/drawers/{ContextDrawer,SlideOverDrawer,VpsFilesDrawer}.tsx`, `components/layout/{LeftSidebar,StatusBar,TopWorkspaceBar,WorkspaceSubHeader}.tsx`, `components/modals/{CloneRepoModal,ModelProviderModal,WelcomeTourDialog}.tsx`, `components/settings/SettingsDialog.tsx`, `components/ui/{alert,button,dialog,dropdown-menu,input,textarea}.tsx`, `lib/{api,capabilities,composer-menus,workspace-tabs}.ts`, `store/{inspector-store,session-store,workspace-store}.tsx`, `lib/__tests__/{appearance-contract,g1-ui,g2-g3-ui,production-polish}.test.ts`, `DESIGN.md`, `ARCHITECTURE.md`, `VERIFICATION.md`.
* No dependency/lockfile/backend/API/DB/Docker/Caddy/AWS changes.

### Behavioural regression evidence
* `production-polish.test.ts` + `correction-pass.test.ts` now include pure behavioural tests for discard binding/invalidation (snapshot A→B, refresh, error, workspace switch, truncated), ship/discard guards, tab reconciliation (close B refresh, close all, discover D, reopen once, remove active/last open), auth 401 vs offline/500 classification and post-login verification, shell state truth table (enabled/disabled/unknown/Ask/Plan/read-only) + `!` submission errors, latest-request health races, mention Unicode/spaces/nested/common-prefix parsing/insertion, plus source contracts for focus/escape/modals/responsive diff/primitives/docs.
* `pnpm test`: **415 web passed** (34 files) + **443 server passed** (28 files); no backend/API/DB files changed.
* Isolated browser tests exercised real state transitions with delayed/blocked Fetch/Network responses: 51/51 browser checks passed (0 console errors, 0 exceptions, 0 CSP violations).

### Browser verification matrix (isolated production build on `127.0.0.1:4391`, synthetic fixtures)

**PASS 51 · FAIL 0 · NOT RUN 0** (raw results: `results-core.json`, `results-functional.json`, `results-extra.json`)

| Area | Checks | Result |
| :--- | :--- | :--- |
| Widths 320 / 375 / 390 / 768 / 1024 / 1280 / 1440 | Login + workspace layout, key controls in viewport, no document/internal overflow | PASS |
| Login short/landscape/zoom | 320×480, 844×390 landscape, 720×450 (200% zoom), invalid password hover/contrast, long hostname, reduced motion, Light/Dark/System, keyboard Tab/Shift+Tab | PASS |
| Workspace themes/RTL/motion | Dark/Light/System, RTL 1440 + 390, reduced motion, landscape 844×390, 200% zoom 720×450 | PASS |
| R1/R2 destructive/shipping | Snapshot A→B invalidates confirmation; failed refresh cannot confirm; workspace switch closes dialog; valid snapshot revert succeeds with bound id; controls disabled during refresh; D5 recovery preserved | PASS |
| R3/R4 tabs/refresh/removal | Closed tab survives PAT refresh; close-all survives refresh; new discovered workspace opens while closed stay closed; last open removal → No open workspace, active null, no closed repo activated | PASS |
| R5 false-empty states | Blocked files/diff/session-detail show errors + Retry (no false “No files/changed/attachments”); Retry recovers long/deleted paths beyond depth; attachments reload error state | PASS |
| R6 auth restoration | Offline auth/me → retryable error, no login/protected leak; post-login auth/me network failure → error then Retry → workspace | PASS |
| R7/R8 shell sync | Build/Plan/Ask + Read-Only immediately sync StatusBar/hint/quick starts/copy; failed permission PATCH reverts; deployment-disabled vs unknown distinct and fail closed; `!` blocked with honest reasons | PASS |
| R9/R10 counts & health | Diff loading shows `diff loading…` not `0 changed`; stale older health success cannot overwrite newer failure; reconnect recovers | PASS |
| R11/R12/R13 focus/Escape/Ctrl+K | Settings focus return (desktop StatusBar/sidebar, mobile trigger); real tab-order trap + roving Appearance; Escape closes topmost (drawer under Settings, provider confirm, connect form, nested Remove dialog); Ctrl+K desktop expanded/collapsed, mobile closed/open, blocked by Settings/provider dialog | PASS |
| R14 models/providers | Refresh disabled/deduped (one request/provider), partial failure message accurate, long model titles; remove shows Removing while Set default stays Set default | PASS |
| R15/R16 preview/mentions | Copy/Insert disabled while loading/failed; copy failure shown; delayed copy does not leak to another file; Insert requires session; Unicode/spaced/nested/common-prefix mentions insert correctly | PASS |
| R17 responsive diff | 1024 with 380px sidebar + 360px Context: fields/actions stacked, long branch wraps; docked VPS Files 340; 1440: 3 columns/row | PASS |
| R18 throughput | Top bar omits historical `tok/s` while ready; StatusBar keeps telemetry readout | PASS |
| R19/R20 composer/primitives | Unified 2px/2px composer ring, quiet input border, no inner pill, native textarea + listbox active descendant, primitive semantic disabled/input/button states | PASS |
| R21 login | All login matrix checks above | PASS |
| R22 Settings | All 8 sections render Dark/Light with no overflow; mobile search fallback/selected state accurate | PASS |
| R23 targets | Session actions, rename save/cancel, sidebar Settings/Sign out, tab close, preview Copy/Insert, attachment remove all ≥24px; focus not clipped | PASS |
| R24 modals | Provider modal (Add Provider open, 30 long models) reachable at 320×568 + 720×450, focus returns to trigger; Clone/Welcome/Discard/Remove Repo reachable at 320, Escape works, Clone/Provider focus restored | PASS |
| Stale/pagination/copy | Rapid workspace switch discards late diff; 105 sessions + 106 PRs load via pagination; Markdown copy failure shows `Copy failed` | PASS |
| Contrast (rendered, both themes) | See table below; all active text ≥4.5:1, boundaries/focus ≥3:1 (disabled text 3.83 light is WCAG-exempt disabled state) | PASS |

### Screenshot locations
`/tmp/opencode/production-ui-polish-r1/shots/` — 98 PNGs (e.g. `login-dark-320x568.png`, `login-light-390.png`, `login-error-390.png`, `login-landscape-844x390.png`, `login-zoom200-720x450.png`, `workspace-dark-320x568.png`…`workspace-dark-1440x900.png`, `workspace-light-1440.png`, `workspace-rtl-1440.png`, `workspace-rtl-390.png`, `workspace-reduced-motion-1440.png`, `discard-invalidated-snapshot-b.png`, `discard-valid-success.png`, `drawer-failures.png`, `drawer-recovered.png`, `mode-plan.png`, `mode-ask.png`, `shell-disabled.png`, `shell-unknown.png`, `diff-1024-sidebar380-context360.png`, `diff-1440-wide.png`, `settings-*-dark/light.png`, `settings-mobile-search-fallback.png`, `settings-mobile-search-selected.png`, `provider-modal-320-add-open.png`, `provider-modal-zoom200.png`, `provider-modal-many-models.png`, `clone-modal-320.png`, `welcome-tour-320.png`, `discard-modal-320.png`, `remove-repo-modal-320.png`, `preview-copy-failed.png`, `targets-attachment.png`, `composer-focus.png`, `composer-palette.png`, `pagination-overview.png`).

### Actual rendered contrast measurements (canvas-resolved computed colours)

| Pair | Dark | Light | Threshold |
| :--- | ---: | ---: | :--- |
| Body text on background | 17.78 | 19.72 | 4.5 |
| Secondary text on card/sidebar | 7.60 / 8.00 | 5.09 / 4.87 | 4.5 |
| Status bar text on sidebar | 8.00 | 4.87 | 4.5 |
| Input/composer normal boundary | 5.73 | 7.41 | 3 |
| Error input boundary (`--destructive` on card) | 6.16 | 4.77 | 3 |
| Focus ring (`--ring` on background) | 6.34 | 7.41 | 3 |
| Primary button text on primary | 8.43 | 8.43 | 4.5 |
| Error text on error surface | 6.41 | 5.76 | 4.5 |
| Login error button text (base / hover surface) | 6.41 | 5.76 (3.86 on old error-border hover was replaced; new surface hover 6.57) | 4.5 |
| Selected option text on elevated | 14.87 | 17.71 | 4.5 |
| Warning text on warning surface | 7.56 | 4.99 | 4.5 |
| Success text on success surface | 8.04 | 5.59 | 4.5 |
| Disabled text on disabled surface | 6.46 | 3.83 | 3 (WCAG-exempt disabled control; readable) |

### Verification (final, sequential)

| Command | Result |
| :--- | :--- |
| `pnpm format:check` | warns only on untouched operator `.impeccable/hook.cache.json` |
| `pnpm format:check '!.impeccable/hook.cache.json'` | `All matched files use Prettier code style!` (exit 0) |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm test` | **415 web passed** (34 files) + **443 server passed** (28 files) |
| `pnpm --filter @mothership/server test:e2e` | **77 passed** (1 file) |
| `pnpm -r build` | clean (server emits `dist/index.js` + `dist/runner.js`; web built) |
| `git diff --check` | clean |

### Remaining limitations
* `GET /api/v1/system` returns the VPS hostname, SSD usage information, and the shell capability field `run_command_enabled` (a boolean with no unknown value in the real API). The unknown capability state is exercised via deterministic fixture response and fails closed in UI.
* Login rate limiting (5 attempts/15 min) means repeated failed-password browser runs require restarting the isolated audit server; no product behavior change.
* Natural UI-SDK dialog animations are short; contrast and focus checks waited for transition settlement (450ms) before measuring.
* R3's newly discovered workspace policy opens newly discovered repos on refresh; if all tabs were closed and a new repo appears, the tab opens (active selection follows existing null-tab behavior until selected).
* Disabled text at 3.83:1 in Light is below 4.5 but disabled controls are WCAG-exempt; it remains above 3:1 and uses the documented `--muted-foreground`/`--border` tokens.

### Git state
All correction-pass changes remain **unstaged and uncommitted**. Operator files `AGENTS.md`, `.cursor/`, `.kiro/`, `CLAUDE.md`, `.impeccable/`, `.env*`, credentials and operator data were not modified. `PLAN.md` **R3 remains unchecked**.

---

## 61. Independent-review follow-up — R26–R31 and evidence corrections (17 Dec 2026)

### R26–R31 corrections and root causes

| # | Root cause found | Correction |
| :--- | :--- | :--- |
| **R26** | A non-retryable shipping recovery cleared `lastPayload`, but the recovery panel only rendered an action when `retryable` was true; ordinary review/ship/discard were blocked whenever recovery existed, leaving a permanent dead end. The failure explanation was not persisted. | `lib/ship-recovery.ts` now distinguishes terminal conflicts (`terminalConflict`, `stage`, safe `prUrl`), persists the failure explanation with terminal recovery (never a replayable payload), and merges new failures with existing confirmed recovery so branch/commit/PR link/rollback warning are never silently lost. `DiffViewerCard.tsx` keeps the recovery explanation, branch, full commit identity, safe PR link and separate **Rollback incomplete** warning; retryable recovery keeps its payload and Retry through offline failures; terminal recovery renders an explicit **Review current changes** action. That action fetches a fresh preview via `refreshDiff()`: failure preserves recovery with a meaningful error, a clean/no-snapshot result shows an honest “nothing available for a new review” state, and a verified fresh snapshot with changes supersedes recovery and restores editable review. Terminal payloads are never retained or replayed and terminal conflicts are never labelled as unknown pushes. |
| **R27** | `findFileMention` consumed everything after the first `@` until newline and `filterFileMentions` trimmed the query, so a completed selection with a trailing space reopened the menu, intercepted Enter, and merged multiple mentions on one line. | `lib/composer-menus.ts` now scans backward from the caret for the nearest boundary-valid `@` on the current line, supports multiple mentions per line, Unicode/spaced/nested paths, keeps text before/after insertion, and suppresses completed mention ranges until a new `@` starts a new query. Filtering no longer trims and ranks common prefixes by closest/shortest path. `FloatingComposer.tsx` tracks completed mentions, closes the listbox on selection, registers Escape on the shared stack, guards IME via composition ref + `isComposing`/229, preserves `Shift+Enter`, and keeps permission/attachment submission guards. |
| **R28** | Subheader/composer controls used viewport `sm:` breakpoints; with max sidebar + docked drawer the provider text clipped against the drawer, permission label wrapped into tall rows, and the absolute Jump-to-latest pill could overlay review fields/actions. | `WorkspacePage` main is `@container/canvas`; `WorkspaceSubHeader` uses `@2xl/canvas` for provider details, `@xl/canvas` for ring percentage/slash, bounded breadcrumb truncation and `h-11` (44px); `FloatingComposer` is `@container/composer` with provider details collapsing to a labelled icon trigger below `@2xl/composer` and two intentional compact rows below `@lg/composer`; `PermissionSelector` is non-wrapping/shrink-safe. `AgentWorkspace` renders **Jump to latest** in normal flow between the scroll area and composer, preserving sticky follow without overlap. Sidebar bounds, 340px/360px drawers and 960px/1200px timeline widths are unchanged. |
| **R29** | Reconciliation opened a newly discovered repo but left `activeId` null when all tabs were intentionally closed; the canvas then showed “All repository tabs are closed” and offered an unrelated repo, and StatusBar duplicated “no workspace”. | `reconcileOpenTabs` activates the first newly discovered repo (deterministic list order) when all tabs were closed, while keeping an existing active selection stable and keeping closed known repos closed on ordinary refresh. `WorkspaceDetails` never shows the all-closed state while open tabs exist (explicit open-tab chooser fallback). `StatusBar` shows `No open workspace` once and `—` for the changed shortcut. |
| **R30** | The window-capture Escape stack consumed Escape before visually topmost palettes, UI-SDK menus/dialogs and nested layers, and the mobile sidebar closed before Settings opened. | `lib/escape-stack.ts` now prioritises layers (drawer 10, mobile sidebar 15, composer palette 20, Settings 30), runs only the highest-priority handler, and yields while a visible native/UI-SDK dialog or menu is open (`data-ui-sdk-dialog`/`data-ui-sdk-menu` on `DialogContent`/`MenuContent`). Settings closes inline confirmations first and restores focus to the provider Remove trigger. The mobile sidebar stays open beneath Settings so Escape closes Settings, then the sidebar. Native/UI-SDK dialog focus/Escape behavior and dropdown keyboard navigation are preserved. |
| **R31** | `setSystem(infoResult...)` executed outside the request-current guard, so a stale system response could overwrite newer capability data. | Added `systemRequestRef` (`LatestRequest`) and `applyLatestSettled` in `lib/latest-request.ts`; `refresh()` applies system info only for its current token. Added token-protected `refreshSystem()` for reconnect; offline invalidates system and sets it null so capability fails closed as `Shell unavailable`; stale success/failure can never overwrite newer disabled/unknown/success states. |

### Files changed in this follow-up
* **New:** `apps/web/src/lib/__tests__/review-r2.test.ts`.
* **Modified:** `apps/web/src/lib/{workspace-tabs,latest-request,ship-recovery,composer-menus,escape-stack}.ts`, `apps/web/src/hooks/use-escape-key.ts`, `apps/web/src/store/{workspace-store,inspector-store}.tsx`, `apps/web/src/components/canvas/{DiffViewerCard,AgentWorkspace,WorkspaceDetails,ContextRing}.tsx`, `apps/web/src/components/composer/{FloatingComposer,PermissionSelector}.tsx`, `apps/web/src/components/layout/{WorkspaceSubHeader,LeftSidebar,StatusBar}.tsx`, `apps/web/src/pages/WorkspacePage.tsx`, `apps/web/src/components/drawers/SlideOverDrawer.tsx`, `apps/web/src/components/settings/SettingsDialog.tsx`, `apps/web/src/components/ui/{dialog,dropdown-menu}.tsx`, existing test contract files updated to the new behavior (`appearance-contract`, `correction-pass`, `composer-menus`, `auto-scroll`), `DESIGN.md`, `ARCHITECTURE.md`, `VERIFICATION.md`.
* No dependency/lockfile/backend/API/DB/Docker/Caddy/AWS changes; operator files untouched.

### Behavioural regression evidence
* `apps/web/src/lib/__tests__/review-r2.test.ts` (26 tests): terminal/retryable/rollback recovery classification, persistence without terminal payload, recovery merge identity/PR-link preservation, fresh-review/no-replay wiring; mention lifecycle (multiple mentions, Unicode/spaced/nested, completion suppression, new `@`, middle insertion, filter ordering, Escape/IME/submission guards); container-query layout contracts; reconciliation cases (ordinary refresh, D active, D/E deterministic, stable active B, remove last open, no false all-closed, no duplicate status wording); Escape priority and UI-SDK yield; deterministic delayed system response ordering in both orders for stale success/failure/unknown/invalidate plus store wiring.
* Existing behavioural tests preserved and updated for new layout/Escape/mention/reconciliation behavior; no regression checks weakened.
* `pnpm test`: **441 web passed** (35 files) + **443 server passed** (28 files); `pnpm --filter @mothership/server test:e2e`: **77 passed** (1 file).

### Isolated browser verification matrix (production build on `127.0.0.1:4392`, synthetic fixtures)

**PASS 8 · FAIL 0 · NOT RUN 0** — raw results: `/tmp/opencode/production-ui-polish-r2/results-r2.json`; 0 console errors, 0 exceptions. Existing r1 evidence remains preserved at `/tmp/opencode/production-ui-polish-r1/` (51 PASS / 0 FAIL / 0 NOT RUN).

| Scenario | Complete assertions | Result |
| :--- | :--- | :--- |
| **R26-terminal-recovery-mounted-flow** | Mounted UI with synthetic `/pr`/`/diff` fixtures: pushed commit → PR 502 retryable (one POST only, payload persisted); offline retry keeps recovery/branch/commit/Retry (second POST only); retry → non-retryable 409 remote moved shows full commit/branch, explanation, no Retry, **Review current changes**, terminal storage has no payload, no automatic retry (3 POSTs); reload preserves terminal explanation/identity with no replay; fresh review failure keeps recovery and disabled editing; fresh review with different snapshot clears recovery, restores editable branch/discard/ship, and issues no commit/push/revert/extra PR request. | PASS |
| **R26-incomplete-rollback-warning** | Synthetic `/pr` 502 with `retryable:false`, `rollback:incomplete`: separate **Rollback incomplete** warning, branch/commit, **Review current changes**, no Retry, persisted warning/no payload, one POST only. | PASS |
| **R27-mention-lifecycle-submission** | Actual input-to-submission sequence: `@src/app` → Enter selects `src/app.ts`, listbox closes, Enter submits exactly one POST; spaced filename + explanatory text + second mention on same line survives and submits once; Unicode via mouse and common-prefix via Tab; `Shift+Enter` newline; IME composition never submits/accepts; Escape dismisses suggestion then Enter submits once; middle-of-prompt edit preserves before/after text and submitted prompt body contains both. | PASS |
| **R28-narrow-desktop-canvas** | 13 combos: 1024×900 with sidebar 180/240/380 × no drawer / Files 340 / Context 360, plus 320×568, 390×844, 1280×900, 1440×900. Measured internal control rects/clipping: workspace/session breadcrumbs remain visible (56px/52px even at 284px central width), session/Context/Files/provider actions inside main, provider details hidden below 672px central and shown above, labelled icon trigger present, permission selector 32px high and inside composer, all composer controls inside bounds, narrow composer two intentional rows (146px; one row 110px wide), Send/Stop visible, drawer widths exact 340/360, sidebar widths exact, timeline Wide 1200px preserved; Jump to latest static/in-flow, non-overlapping scroll/diff/composer, click returns to bottom and re-engages follow. | PASS |
| **R29-newly-discovered-repository-state** | Close all → ordinary refresh stays closed, canvas/selected tab/sidebar/status bar agree, status has exactly one no-workspace phrase; discover D/E while closed → both tabs open, active `new-d` deterministically, canvas shows new-d repo, sidebar/status bar agree, no false all-closed; active B + discover F → B remains active/canvas/session/status; close all + ordinary refresh no reopen; remove last open repo while known closed repos exist → no open workspace, active null, sidebar intact, status one phrase. | PASS |
| **R30-escape-ownership-combinations** | All 10 combinations verified with first/second/third Escape ordering, lower layers open, focus restored, no accidental mutation: Context+slash palette, Context+file palette, Files+mode menu, Context+permission menu, drawer+Provider dialog, drawer+Clone dialog, drawer+Discard dialog, drawer+Settings+nested Remove Repo, Settings+inline provider confirm (focus returns to provider Remove trigger), mobile sidebar+Settings (Settings closes first with sidebar still open, second closes sidebar and focuses mobile trigger). | PASS |
| **R31-system-information-ordering** | Synthetic held `/system` responses on rapid `online` reconnect: newer disabled beats older enabled (status/hint remain disabled), newer success beats older failure, newer failure becomes unknown/fail-closed and older success cannot overwrite; shell hint/status assertions after each ordering. | PASS |
| **evidence-contrast-resting-focused** | Separate resting and focused composer measurements in Dark/Light with parsed RGB, resolved ratios, focused outline width/style/offset (`2px solid`, `2px` offset). | PASS |

### Screenshots and raw evidence locations
* `/tmp/opencode/production-ui-polish-r2/shots/` — 22 PNGs: `r26-retryable-recovery.png`, `r26-offline-retry-preserved.png`, `r26-terminal-recovery.png`, `r26-fresh-review-failed.png`, `r26-fresh-review-restored.png`, `r26-incomplete-rollback.png`, `r27-mention-submitted.png`, `r28-1024-sidebar180-after.png`, `r28-1024-sidebar380-files340-after.png`, `r28-1024-sidebar380-context360-after.png`, `r28-1280-after.png`, `r28-1440-after.png`, `r28-320-after.png`, `r28-390-after.png`, `r29-all-closed-refresh.png`, `r29-discover-d-e.png`, `r29-active-stable-discover-f.png`, `r29-remove-last.png`, `r30-mobile-settings-escape.png`, `r31-stale-enabled-ignored.png`, `r31-stale-success-ignored-unknown.png`, `r2-contrast-focused-light.png`.
* Before screenshots: `/tmp/opencode/production-ui-polish-r2/before/diff-1024-sidebar380-context360-before.png` (from preserved r1 `diff-1024-sidebar380-context360.png`) and `drawer-files-1024-sidebar380-before.png`.
* Raw evidence/scripts: `/tmp/opencode/production-ui-polish-r2/results-r2.json`, `matrix-r2.mjs`, `cdp-lib.mjs`, `setup-fixtures.sh`.

### Resting and focused contrast measurements (canvas-resolved computed colours)

The previous r1 5.73 dark / 7.41 light composer readings were the **focused** boundary (`--ring`); the resting boundary (`--input-border`) is measured separately here.

| State / pair | Dark | Light | Threshold |
| :--- | ---: | ---: | ---: |
| Resting composer border `--input-border` on card | **3.86** (`rgb(103,120,124)` on `rgb(21,24,29)`) | **4.85** (`rgb(107,115,117)` on white) | 3:1 boundary |
| Resting composer border on canvas | **4.27** | **4.85** | 3:1 |
| Focused composer border `--ring` on card | **5.73** (`rgb(139,147,157)`) | **7.41** (`rgb(73,88,92)`) | 3:1 |
| Focused composer border / focus ring on canvas | **6.34** | **7.41** | 3:1 |
| Focus indicator | `2px solid`, offset `2px`, `--ring` | `2px solid`, offset `2px`, `--ring` | Mandatory preserved |

All active text remains ≥4.5:1 and interactive boundaries/focus rings ≥3:1 in both themes (disabled Light text 3.83:1 remains WCAG-exempt disabled state).

### Verification (final, sequential)

| Command | Result |
| :--- | :--- |
| `pnpm format:check` | warns only on untouched operator `.impeccable/hook.cache.json` |
| `pnpm format:check '!.impeccable/hook.cache.json'` | `All matched files use Prettier code style!` (exit 0) |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean (`$ eslint .`) |
| `pnpm test` | **441 web passed** (35 files) + **443 server passed** (28 files) |
| `pnpm --filter @mothership/server test:e2e` | **77 passed** (1 file) |
| `pnpm -r build` | clean |
| `git diff --check` | clean |

### Remaining limitations
* `GET /api/v1/system` returns hostname, SSD usage information, and the shell capability field `run_command_enabled` (a boolean; the real API has no unknown value). Unknown capability is exercised via deterministic synthetic fixtures and fails closed.
* Terminal recovery’s **Review current changes** requires a successful preview with changes and a snapshot; a clean tree shows the honest no-current-changes state and preserves recovery identity.
* Multiple newly discovered repositories while all tabs are closed activate the first in the server’s list order (`updated_at DESC`), deterministically.
* Login rate limiting (5 attempts/15 min) requires restarting the isolated audit server for repeated failed-password runs; no product behavior change.
* Disabled text at 3.83:1 in Light is below 4.5 but disabled controls are WCAG-exempt; it remains above 3:1.

### Git state
All follow-up changes remain **unstaged and uncommitted**. Operator files `AGENTS.md`, `.cursor/`, `.kiro/`, `CLAUDE.md`, `.impeccable/`, `.env*`, credentials and operator data were not modified. `PLAN.md` **R3 remains unchecked**.

---

## 62. Independent-review follow-up — R32–R37 (17 Dec 2026)

### R32–R37 corrections and root causes

| # | Root cause found | Correction |
| :--- | :--- | :--- |
| **R32** | `ShipRecovery` required `branchName + commitSha`, but the real server emits `rollback: "incomplete"` with `retryable: true` and no `commit_sha` (push/commit failures), and validation conflicts can add `rollback: "incomplete"` without any shipment identity. Those failures became `recovery: null`, losing the warning, leaving stale preview actions enabled, and offering no fresh-review path. | `lib/ship-recovery.ts` treats incomplete rollback as a distinct checkout-safety state with optional real branch/commit identity, never fabricates identity, normalizes it non-retryable and strips any replayable payload even when the server sends `retryable: true`, and merges with existing recovery to preserve available branch/commit/PR link. `DiffViewerCard.tsx` renders the warning/explanation without requiring a SHA, shows identity only when supplied, keeps **Rollback incomplete — inspect the checkout** separate, blocks stale shipping/discard, persists across reload/refresh failure scoped to workspace, and provides **Review current changes**. Valid complete-rollback behavior (no recovery, changes remain) and legitimate retryable pushed-branch recovery are preserved. |
| **R33** | `reviewCurrentChanges()` grouped missing `snapshot_id` and zero files into one empty state, so truncated previews (server omits snapshot when truncated) were reported as clean. | Added `classifyFreshReview()` in `lib/diff-review.ts` with five outcomes (`error`, `clean`, `truncated`, `incomplete`, `complete`) including workspace identity validation. `DiffViewerCard.tsx` renders distinct instructions: clean zero-file preview, truncated preview (“too large… reduce the change set”, never called clean), changed-but-incomplete without a snapshot, failed/unavailable, and complete non-truncated current preview with a usable snapshot. Recovery and mutation controls remain blocked until `isCurrentReview` verifies the complete result for the exact workspace and current request sequence. |
| **R34** | `handleKeyDown` handled `Enter || Tab` in an open palette before checking `shiftKey`, so Shift+Enter accepted a suggestion/command instead of inserting a newline. | `FloatingComposer.tsx` now returns for `Enter + shiftKey` before palette handling, letting native multiline insertion occur while leaving plain Enter selection, Tab, arrows, Escape and IME guards unchanged. |
| **R35** | Selecting `/next` wrote `/next` back into the composer while leaving it matching the `/ne…` palette again, so the palette repeatedly intercepted Enter. | Added `slashCompleted` lifecycle: Enter/Tab/pointer selection completes `/next`, closes the palette without submitting, keeps `/next` as the draft, and the next unmodified Enter submits exactly `/next` through the existing guarded submission path. Editing or clearing clears suppression and re-enables suggestions. Other slash actions (`/compact`, `/diff`, `/clear`, mode changes) and the Files drawer Execute path retain their semantics. |
| **R36** | `completedMentions` accumulated absolute ranges without reconciliation, so edits before a mention left stale offsets and deleted ranges could suppress genuinely new mentions at the same offset. | Added `reconcileCompletedMentions()` in `lib/composer-menus.ts`: unchanged ranges are rebased across before-edits, ranges intersected by edits/deletions are invalidated, metadata clears on clear/replace/submit, and workspace changes clear it. `FloatingComposer.tsx` reconciles on draft changes and skips self-insertion; mention/session metadata remains scoped to the mounted composer. |
| **R37** | The previous R30 test used bare DOM `.click()` and did not assert exact trigger focus; recorded focus was the drawer close button for menus and empty for Discard. | Re-verified with real CDP pointer down/up and keyboard Enter activation in an isolated production build. Production behavior already passes every case: mode menu → exact Mode trigger, permission menu → exact permission trigger, Discard dialog → exact `Discard changes` trigger, Provider/Clone/Settings → exact triggers, and second Escape → exact drawer triggers. No production focus listener was added; only the evidence was corrected/strengthened. |

### Files changed in this follow-up
* **New:** `apps/web/src/lib/__tests__/review-r3.test.ts`.
* **Modified:** `apps/web/src/lib/{ship-recovery,diff-review,composer-menus}.ts`, `apps/web/src/components/canvas/DiffViewerCard.tsx`, `apps/web/src/components/composer/FloatingComposer.tsx`, `apps/web/src/lib/__tests__/{correction-pass,review-r2}.test.ts`, `DESIGN.md`, `ARCHITECTURE.md`, `VERIFICATION.md`.
* No backend/API/DB/dependency/lockfile/Docker/Caddy/AWS changes; operator files untouched.

### Actual server rollback response shapes tested
Synthetic intercepted responses matched the real `safeDetails`/`shipFailure` shapes in `apps/server/src/services/diff.service.ts` (not modified):
1. `502` push: `{stage:"push", branch_name:"feat/rollback-push", snapshot_id, retryable:true, rollback:"incomplete", steps:[...]}` — no `commit_sha`.
2. `502` commit: `{stage:"commit", branch_name:"feat/rollback-commit", snapshot_id, retryable:true, rollback:"incomplete"}` — no `commit_sha`.
3. `502` commit with SHA: same with real `commit_sha`.
4. `409` validation conflict: `{stage:"validate", rollback:"incomplete", steps:[...]}` — no branch/commit/retryable.
5. Existing `409` terminal conflict with full branch/commit identity.
6. Existing legitimate `502` pushed-branch `pull_request` recovery with branch/commit and `retryable:true`.
7. Complete rollback (`rollback` absent) preserved: recovery null, changes remain in workspace.

### Behavioural regression evidence
* `apps/web/src/lib/__tests__/review-r3.test.ts` (21 tests): actual rollback shapes with/without SHA/identity, no retry/payload, persistence/scoping, identity merge, complete rollback; five fresh-review outcomes + workspace mismatch + truncated/incomplete guard; Shift+Enter ordering; `/next` completion lifecycle; completed mention reconciliation (prefix edits, two-mention edit, deletion/reuse, clear/submit, middle edit, cycles, Unicode/spaces, workspace scope, insertion inside/at end).
* `pnpm test`: **462 web passed** (36 files) + **443 server passed** (28 files); `pnpm --filter @mothership/server test:e2e`: **77 passed** (1 file).

### Isolated browser matrix (production build on `127.0.0.1:4393`, synthetic fixtures)
**PASS 6 · FAIL 0 · NOT RUN 0** — raw results: `/tmp/opencode/production-ui-polish-r3/results-r3.json`; 0 console errors, 0 exceptions, 0 CSP violations.

| Scenario | Complete assertions | Result |
| :--- | :--- | :--- |
| **R32-actual-rollback-shapes-mounted** | Push 502 no SHA / commit 502 no SHA / commit 502 with SHA / 409 validation no identity: rollback warning, no fabricated identity, no retry/payload even with `retryable:true`, blocked stale controls, reload persistence, failed preview preserved, clean preview preserved, complete fresh preview restored controls; existing terminal conflict and legitimate retryable pushed recovery; no unintended POST/revert (PR count 1 per case, revert 0). | PASS |
| **R33-fresh-review-five-outcomes** | Failed, clean, truncated, incomplete, wrong-workspace and complete outcomes with distinct messages, blocked stale controls, recovery preserved for first five, complete fresh review cleared recovery and restored controls; delayed stale response across workspace switch did not clear recovery; no mutations (PR 1, revert 0). | PASS |
| **R34-shift-enter-palettes** | Real keyboard Shift+Enter with active `@file` and slash palettes at 1440 dark, 390 light, 320 dark, 1024 sidebar 380 + docked Context drawer light: newline inserted, palette closed, no selection/command/submission, drawer unchanged, normal multiline continuation submitted exact text once; plain Enter/Tab/arrows/Escape/IME preserved. | PASS |
| **R35-slash-completion-lifecycle** | `/ne` → Enter, Tab and real pointer selection each complete `/next` with palette closed, no submit, caret 5; next Enter submits exactly one request whose latest user UIMessage text is `/next`; editing/clearing reopens suggestions; `/compact` (1 compact, 0 chat), `/diff` drawer, `/plan`/`/ask`/`/build` mode changes, `/clear` (1 session create, 0 chat), mobile 390 light `/next` flow. | PASS |
| **R36-mention-metadata-mounted** | Keyboard flow: select mention then insert prefix/continue typing; two mentions delete first keeps second suppressed/re-based; delete mention and retype at same offset opens palette; clear/reuse; submit then new message same mention; middle-of-prompt edit with trailing text preserves before/after and submits; 3 select/delete cycles no stale suppression; workspace switch isolation. | PASS |
| **R37-escape-focus-real-input** | Real pointer down/up and keyboard Enter: Files drawer + Mode menu, Context drawer + Permission menu, Files drawer + Discard dialog, Provider dialog, Clone dialog, Settings, plus Light-theme Mode regression; first Escape closes upper layer only and focuses exact trigger, second closes drawer and focuses exact drawer trigger. | PASS |

### Exact R37 focus-restoration outcomes
Recorded `document.activeElement === original trigger` (visible, enabled) in all cases:
- Mode menu → **Mode: Build** trigger; second Escape → **Toggle VPS files drawer**.
- Permission menu → **VPS permission mode: Workspace Jail** trigger; second Escape → **Context usage 4.0%** trigger.
- Discard dialog → **Discard changes** trigger; second Escape → **Toggle VPS files drawer**.
- Provider dialog → **Choose provider, model and reasoning effort** trigger; second Escape → **Toggle VPS files drawer**.
- Clone dialog → **Clone Repo** trigger; second Escape → **Toggle VPS files drawer**.
- Settings → **Settings** trigger; second Escape → **Toggle VPS files drawer**.
- Light theme Mode menu → **Mode: Build** trigger; second Escape → **Toggle VPS files drawer**.

### Screenshots and raw evidence locations
`/tmp/opencode/production-ui-polish-r3/shots/` — 14 PNGs: `r32-push-incomplete.png`, `r32-validation-incomplete.png`, `r32-validation-incomplete-light.png`, `r32-fresh-review-restored.png`, `r33-truncated-outcome.png`, `r33-complete-restored.png`, `r33-complete-restored-light.png`, `r34-shift-enter-desktop-dark.png`, `r34-shift-enter-mobile-light.png`, `r35-slash-next-mobile-light.png`, `r36-mention-metadata.png`, `r37-mode-menu-focus.png`, `r37-permission-menu-focus.png`, `r37-discard-focus.png`.
Raw evidence/scripts: `/tmp/opencode/production-ui-polish-r3/results-r3.json`, `matrix-r3.mjs`, `cdp-lib.mjs`, `setup-fixtures.sh`. Earlier r1/r2 evidence directories remain preserved.

### Verification (final, sequential)
| Command | Result |
| :--- | :--- |
| `pnpm format:check` | warns only on untouched operator `.impeccable/hook.cache.json` (exit 1; cache left untouched) |
| `pnpm format:check '!.impeccable/hook.cache.json'` | `All matched files use Prettier code style!` (exit 0) |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean (`$ eslint .`) |
| `pnpm test` | **462 web passed** (36 files) + **443 server passed** (28 files) |
| `pnpm --filter @mothership/server test:e2e` | **77 passed** (1 file) |
| `pnpm -r build` | clean |
| `git diff --check` | clean |

### Remaining limitations / unverified assumptions
* Server rollback shapes were reproduced with intercepted responses matching `diff.service.ts`; no real GitHub mutation was executed.
* `GET /api/v1/system` returns hostname, SSD usage, and boolean `run_command_enabled` (no unknown value from the real endpoint); unknown capability remains fixture-tested and fail-closed.
* Incomplete rollback cannot be auto-repaired by the UI; it requires operator inspection and a fresh verified review.
* R37 production behavior passed unchanged; prior recorded focus discrepancy was a test-activation artifact from bare DOM `.click()`, corrected with real pointer/keyboard evidence.

### Git state
All changes remain **unstaged and uncommitted**. Operator files `AGENTS.md`, `.cursor/`, `.kiro/`, `CLAUDE.md`, `.impeccable/`, `.env*`, credentials and operator data were not modified. `PLAN.md` **R3 remains unchecked**.

---

## 63. Independent-review follow-up — R38–R40 (17 Dec 2026)

### R38–R40 corrections and root causes

| # | Root cause found | Correction |
| :--- | :--- | :--- |
| **R38** | `inspector-store.refreshDiff()` checked request sequence and active workspace but published the returned `DiffPreview` without validating `result.workspace_id === scopedWorkspaceId`; a mismatched response could enter the shared store and leak another workspace's branch, paths, diff, hashes, snapshot or counts to every consumer. | Added `isDiffForWorkspace()` in `lib/diff-review.ts` and validated workspace identity in `refreshDiff()` before `setDiff(result)`/`setDiffLoaded(true)`. A current mismatched response clears preview state, sets `diffError = "The diff response did not match the active workspace."`, returns `{ diff: null, error }`, and renders retryable unavailable/error states. Existing latest-request/active-workspace guards run first so genuinely stale responses from earlier workspaces are ignored without touching the new workspace. `refreshDiff()` now returns `{ diff, error }` so recovery fresh-review errors can report the real reason. Consumers remain gated on workspace/loaded/error state; VpsFilesDrawer diff error is visual-only so the card owns the single live alert. |
| **R39** | `selectFile()` appended `inserted.completed` and set `previousValueRef` to the inserted value, so the reconciliation effect skipped the insertion edit; existing later completed mentions could retain stale offsets. | Added production helper `selectFileMention()` in `lib/composer-menus.ts`, used by `FloatingComposer.selectFile()`: reconciles existing completed ranges from old → inserted value before appending the new range, removes overlaps/duplicates, sorts by position, and preserves caret/focus/guarded submission flow. `reconcileCompletedMentions()` now rebases valid range text occurrences even when prefix/suffix edits share boundary characters (e.g. inserting `@` before an existing mention), preserving valid earlier/later mentions while invalidating edited/deleted ones. |
| **R40** | Recovery failures produced overlapping live announcements and repeated instructions: preview-refresh alert + generic inline alert + recovery-specific alert; rollback warning repeated the recovery explanation; truncation repeated the reduce-change-set instruction; offline retry repeated inline and toast text; drawer diff error also announced the same failure. | Consolidated announcement ownership: ship/offline failures use the existing toast as the single live owner (recovery toast is concise; persistent recovery/rollback text is non-live and displayed once), fresh-review failure/outcome uses one inline `role="alert"`/`role="status"` with `freshReviewDetail` and suppresses the preview banner/generic error, truncated recovery suppresses the generic truncated banner, rollback incomplete renders one warning body (no duplicate recoveryMessage or `role=status`), generic ship error text is visual-only, and VpsFilesDrawer diffError is visual-only. All actions/outcomes/safety guards remain intact. |

### Files changed in this follow-up
* **New:** `apps/web/src/lib/__tests__/review-r4.test.ts`.
* **Modified:** `apps/web/src/lib/diff-review.ts`, `apps/web/src/store/inspector-store.tsx`, `apps/web/src/lib/composer-menus.ts`, `apps/web/src/components/composer/FloatingComposer.tsx`, `apps/web/src/components/canvas/DiffViewerCard.tsx`, `apps/web/src/components/drawers/VpsFilesDrawer.tsx`, `apps/web/src/lib/__tests__/g2-g3-ui.test.ts`, `DESIGN.md`, `ARCHITECTURE.md`, `VERIFICATION.md`.
* No backend/API/DB/dependency/lockfile/environment/Docker/Caddy/AWS changes; operator files untouched.

### Behavioural regression evidence
* `review-r4.test.ts` (13 tests): R38 workspace-identity validation, mismatch/null rejection, non-current/non-shippable/non-discardable guards, store boundary ordering and consumer gating; R39 `selectFileMention()` production scenarios A–G (prefix insert, spaced/Unicode insertion, third between two, longer/shorter/Unicode replacement, suppression at all caret positions, edited/new mention suggestions, duplicate avoidance, exact preserved prompt); R40 single-owner/duplicate-surface/action/toast contracts.
* `pnpm test`: **475 web passed** (37 files) + **443 server passed** (28 files); `pnpm --filter @mothership/server test:e2e`: **77 passed** (1 file).

### Isolated browser matrix (production build on `127.0.0.1:4394`, synthetic fixtures)
**PASS 3 · FAIL 0 · NOT RUN 0** — raw results: `/tmp/opencode/production-ui-polish-r4/results-r4.json`; 0 console errors, 0 exceptions, 0 CSP violations.

| Scenario | Complete assertions | Result |
| :--- | :--- | :--- |
| **R38-wrong-workspace-sentinel** | 1024 sidebar 380 + docked Files drawer: synthetic workspace B sentinel (branch `SENTINEL_BRANCH_9f3c`, path `SENTINEL_PATH_9f3c.ts`, diff `SENTINEL_DIFF_TEXT_9f3c`, snapshot `SENTINEL_SNAPSHOT_9f3c`, hash, counts `98765/54321/12345`) never appeared anywhere in DOM; card/drawer showed mismatch error + Retry, status `diff unavailable`, no recovery/stale controls; Retry with legitimate ws-alpha response recovered card, drawer and status consistently; repeated during terminal recovery preserved identity/Review action/blocked controls; delayed ws-alpha sentinel after A→B switch did not overwrite beta legit state; mobile 390 Light mismatch + Retry verified; zero unintended POST/revert/PR beyond expected terminal PR (1) and revert 0. | PASS |
| **R39-mention-insertion-reconciliation** | Real keyboard flow at 1440 Dark, 390 Light and 1024 sidebar 380 + docked Files drawer: A select @src/app.ts, move before, select @docs/My Design Notes.md → `@docs/My Design Notes.md @src/app.ts `; B insert @src/日本語ファイル.ts between two mentions → `@src/app.ts @src/日本語ファイル.ts and @docs/My Design Notes.md `; C replace first with longer Unicode path retaining later mention; D shorter path + Unicode second mention; E caret moved through every completed mention remained suppressed; F edited mention reopened suggestions and new mention showed options; G submitted exact `@src/app.ts compare with @docs/My Design Notes.md please review` with one POST and matching latest user UIMessage text; mobile submitted exact `@docs/My Design Notes.md check both @src/app.ts` once. | PASS |
| **R40-recovery-announcements** | Full seven-failure sequence in 3 configs (1440 Dark, 1024 sidebar 380 + docked Files drawer Light, 390 Dark): incomplete rollback, failed fresh review, truncated, incomplete-without-snapshot, wrong-workspace, retryable offline, valid fresh restore. Each had exactly one live owner: rollback/offline → hidden toast announcer only with zero live card alerts; failed fresh → one recovery alert; truncated/incomplete → one recovery status; wrong-workspace → one recovery alert; restore → zero announcements. Duplicate instruction phrases counted once; recovery actions/blocked controls preserved; keyboard focusable action; no accidental mutations; screenshots in all configs. | PASS |

### Wrong-workspace sentinel verification
- Sentinel tokens (`SENTINEL_BRANCH_9f3c`, `SENTINEL_PATH_9f3c.ts`, `SENTINEL_DIFF_TEXT_9f3c`, `SENTINEL_SNAPSHOT_9f3c`, `SENTINEL_HASH_9f3c`, `98765`, `54321`, `12345`) checked against full `document.documentElement.innerHTML` after mismatch, terminal recovery mismatch, stale A→B switch and mobile mismatch: **zero leaks**.
- Recovered consumers after legitimate Retry: card showed `src/legit-r4.ts` / `legit-branch-r4`, drawer showed changed list, status bar `1 changed`.

### Multi-mention insertion and submitted prompt evidence
- A: `@docs/My Design Notes.md @src/app.ts ` (caret 25, palette closed).
- B: `@src/app.ts @src/日本語ファイル.ts and @docs/My Design Notes.md `.
- C: `@src/日本語ファイル.ts and @docs/My Design Notes.md `.
- D: `@src/app.ts and @src/日本語ファイル.ts `.
- G submitted latest user UIMessage: `@src/app.ts compare with @docs/My Design Notes.md please review` — **1** POST, exact match, no duplicate request.
- Mobile Light submitted: `@docs/My Design Notes.md check both @src/app.ts` — **1** POST.

### Announcement ownership and screenshots
- Incomplete rollback: toast hidden announcer `Rollback incomplete. Open Changed files for recovery details.`; zero live card elements; single “Inspect the checkout” instruction in recovery panel.
- Failed fresh review: one recovery `role="alert"` (`Synthetic unavailable preview Recovery details are preserved.`); no toast announcer/preview duplicate.
- Truncated / incomplete: one recovery `role="status"`; single `Reduce the change set` / `no usable review snapshot` instruction.
- Wrong-workspace: one recovery `role="alert"` (`The diff response did not match the active workspace. Recovery details are preserved.`).
- Retryable offline: toast hidden announcer only (`Could not reach the VPS...`); zero live card elements; Retry pull request remains.
- Valid fresh restore: zero live announcements; recovery cleared, editable controls restored.
- `/tmp/opencode/production-ui-polish-r4/shots/` — **29 PNGs**: `r38-mismatch-sentinel-1024-drawer.png`, `r38-legit-recovered.png`, `r38-terminal-recovery-mismatch.png`, `r38-stale-alpha-ignored-beta.png`, `r38-mobile-mismatch-light.png`, `r39-mention-insertion-{desktop-dark,mobile-light,1024-drawer}.png`, and 21 `r40-{incomplete-rollback,failed-fresh-review,truncated-review,incomplete-review,wrong-workspace-review,retryable-offline,valid-fresh-restore}-{desktop-dark,1024-sidebar380-files-light,mobile-390-dark}.png`.
- Raw evidence/scripts: `/tmp/opencode/production-ui-polish-r4/results-r4.json`, `matrix-r4.mjs`, `cdp-lib.mjs`, `setup-fixtures.sh`. Earlier r1/r2/r3 evidence preserved.

### Verification (final, sequential)
| Command | Result |
| :--- | :--- |
| `pnpm format:check` | warns only on untouched operator `.impeccable/hook.cache.json` (exit 1; cache left untouched) |
| `pnpm format:check '!.impeccable/hook.cache.json'` | `All matched files use Prettier code style!` (exit 0) |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean (`$ eslint .`) |
| `pnpm test` | **475 web passed** (37 files) + **443 server passed** (28 files) on rerun |
| `pnpm --filter @mothership/server test:e2e` | **77 passed** (1 file) |
| `pnpm -r build` | clean |
| `git diff --check` | clean |

**Intermittent server failure observed and captured:** The first full `pnpm test` run at 14:09:36 passed all **475 web** tests but failed `apps/server/src/services/__tests__/ship-persistence.test.ts` before running its 7 tests (436 passed, 7 skipped) with `SqliteError: database is locked` at `src/db/migrations.ts:247` (`db.exec(migration.sql)`), called from `ship-persistence.test.ts:106` (`runMigrations`). Complete output is saved in `/tmp/opencode/production-ui-polish-r4/final-test.log`. No backend test, migration or schema was modified. An immediate isolated rerun `pnpm --filter @mothership/server test` passed **443/443** (28 files; log `/tmp/opencode/production-ui-polish-r4/server-rerun.log`), and the final sequential gate rerun below passed.

### Remaining limitations / unverified assumptions
* Wrong-workspace responses were exercised via intercepted synthetic fixtures; no backend change was made.
* Announcement ownership uses the existing UI-SDK toast announcer (`[data-ui-sdk-announcer]`) and inline `role="alert"`/`role="status"`; transient toast text remains visible while announced, but persistent recovery surfaces no longer duplicate the same instruction or live role.
* The intermittent `ship-persistence.test.ts` failure did not recur during this pass; backend tests/migrations were not modified.
* `GET /api/v1/system` returns hostname, SSD usage, and boolean `run_command_enabled`; unknown capability remains fixture-tested and fail-closed.

### Git state
All changes remain **unstaged and uncommitted**. Operator files `AGENTS.md`, `.cursor/`, `.kiro/`, `CLAUDE.md`, `.impeccable/`, `.env*`, credentials and operator data were not modified. `PLAN.md` **R3 remains unchecked**.

---

## 64. Independent-review follow-up — R41–R42 (17 Dec 2026)

### R41–R42 corrections and root causes

| # | Root cause found | Correction |
| :--- | :--- | :--- |
| **R41** | Completed mention ranges were reconciled by occurrence/nearest-offset matching without the actual edit boundaries. Independently completed identical mentions (for example `@src/app.ts ` twice, spaced names or Unicode names) shared the same text, so selecting a second identical mention could reassign or drop the first range, and typing/inserting/deleting around repeated mentions could lose survivors or leave the edited occurrence suppressed. | `selectFileMention()` now passes an explicit `TextEditRange` (`{ start: token.start, end: token.end }`) to `reconcileCompletedMentions()`, which maps ranges strictly before/after the edit and invalidates intersected ranges instead of guessing by text distance. Added `inferTextEdit()` using `InputEvent.inputType`/`data` and the resulting caret (with prefix/suffix fallback), wired through `pendingEditRef` in `FloatingComposer`'s textarea `onChange`, so ordinary typing/insert/delete reconciles against the real edit range. Independently completed identical mentions remain separate range-valid entries (sorted, overlap-deduplicated, suppressed until a genuinely new `@` query or edit). |
| **R42** | `DiffViewerCard` kept transient fresh-review outcomes (`clean`, `truncated`, `incomplete`, `error`) in local state that was not tied to the shared `refreshDiff()` request. An independent preview refresh from the Files drawer updated the shared diff while leaving the stale recovery message visible until another action. | `inspector-store.refreshDiff()` now exposes a monotonic `diffRequestId`, accepts optional `onRequestStart(requestId)`, and returns `{ diff, error, requestId, current }`. `DiffViewerCard` binds each explicit fresh review to `freshReviewRequestId`, clears only transient outcome/detail state when a newer shared `diffRequestId` arrives (leaving recovery identity, warnings and blocked controls untouched), derives `shownFreshReviewState` for every recovery surface, and ignores `current: false` stale/workspace-switched results. R38 workspace-identity rejection and R40 single live announcement ownership are preserved; only a complete valid explicit fresh review restores ordinary controls. |

### Files changed in this follow-up
* **New:** `apps/web/src/lib/__tests__/review-r5.test.ts` (14 tests).
* **Modified:** `apps/web/src/lib/composer-menus.ts`, `apps/web/src/components/composer/FloatingComposer.tsx`, `apps/web/src/store/inspector-store.tsx`, `apps/web/src/components/canvas/DiffViewerCard.tsx`, `apps/web/src/lib/__tests__/review-r2.test.ts`, `apps/web/src/lib/__tests__/review-r4.test.ts`, `DESIGN.md`, `ARCHITECTURE.md`, `VERIFICATION.md`.
* No backend/server-test/API/DB/migration/dependency/lockfile/environment/Docker/Caddy/AWS changes; operator files untouched.

### Behavioural regression evidence
* Reproduced both findings before implementation with failing focused tests in `review-r5.test.ts` (R41 identical mention flow lost/mis-associated the first completed range; R42 lacked request identity and stale outcome invalidation).
* `review-r5.test.ts` (14 tests): R41 selection of identical `@src/app.ts`, spaced and Unicode paths; insert before/between; three identical mentions/delete middle; edit one repeated occurrence; surrounding text; exact submitted prompt; `inferTextEdit()` insert/delete boundary cases; R42 store/card request binding, transient-state-only clearing, current-result guard and single-owner suppression.
* `pnpm test`: **489 web passed** (38 files) + **443 server passed** (28 files); `pnpm --filter @mothership/server test:e2e`: **77 passed** (1 file).

### Isolated browser matrix (production build on `127.0.0.1:4395`, synthetic fixtures)
**PASS 2 · FAIL 0 · NOT RUN 0** — raw results: `/tmp/opencode/production-ui-polish-r5/results-r5.json`; 0 console errors, 0 exceptions, 0 CSP violations.

| Scenario | Complete assertions | Result |
| :--- | :--- | :--- |
| **R41-identical-completed-mentions** | Full A–I keyboard/pointer flow in 3 configs (1440 Dark, 1024 sidebar 380 + docked Files drawer Light, 390 Light): A select `@src/app.ts` twice → `@src/app.ts @src/app.ts `; B spaced `@docs/My Design Notes.md` twice; C Unicode `@src/日本語ファイル.ts` twice; D insert identical path before existing; E insert identical path between two → three mentions; F delete middle survivor ranges preserved; G edit only first repeated mention → suggestions reopen only for edited occurrence, untouched second stays suppressed; H surrounding `prefix ` / ` suffix` edits preserve both mentions; I submit exact `@src/app.ts compare with @src/app.ts please review` with exactly one POST and matching latest user UIMessage. Every completed occurrence checked at multiple caret offsets and end-of-draft. | PASS |
| **R42-stale-recovery-after-shared-refresh** | Full A–I flow in 3 configs (1440 Dark, 1024 sidebar 380 + docked Files drawer Light, 390 Dark): A clean, B failed, C truncated, D incomplete-without-snapshot fresh-review outcomes each show one recovery live status/alert, then clear immediately after independent drawer refresh with zero live announcements and blocked controls intact; E failed independent refresh clears stale outcome and shows one card `Preview refresh failed` alert while drawer error stays visual-only; F delayed explicit vs independent refresh in both orders (older response ignored, newer outcome stays); G delayed explicit and independent responses across A→B workspace switch never leak into beta and return to alpha with recovery intact; H explicit valid Review removes recovery and restores branch input + Discard; I same stale-clearing and valid restoration repeated with incomplete-rollback recovery. PR/revert mutation counts asserted unchanged (`prCalls === 1`, `revertCalls === 0`) at every step. | PASS |

### Identical-mention and submission evidence
- All three configs produced identical final values: A/D `@src/app.ts @src/app.ts `; B `@docs/My Design Notes.md @docs/My Design Notes.md `; C `@src/日本語ファイル.ts @src/日本語ファイル.ts `; E `@src/app.ts @src/app.ts @src/app.ts `; F `@src/app.ts @src/app.ts `; G edited `@src/app.t @src/app.ts ` with only the edited first occurrence reopening suggestions; H `prefix @src/app.ts @src/app.ts  suffix`; I submitted `@src/app.ts compare with @src/app.ts please review` with **1** POST and exact matching latest user text in every config.

### Independent-refresh and recovery evidence
- Clean / fail / truncated / incomplete outcomes each had exactly one live owner inside `[data-ship-recovery]` (`role="status"` for clean/truncated/incomplete, `role="alert"` for fail) and zero live owners after the independent drawer refresh; no stale outcome phrase remained and the recovery panel still offered `Review current changes` with branch input disabled and `Discard changes` hidden.
- Failed independent refresh produced exactly one live `role="alert"` in the card (`Preview refresh failed: Synthetic unavailable preview. Your shipping recovery is preserved.`), while the drawer showed the same error visually with no live role and the stale fresh outcome was gone.
- Delayed-response ordering: when an older explicit request resolved after a newer independent refresh, its stale clean outcome was ignored; when an older independent failure resolved after a newer explicit clean outcome, the clean status stayed exactly once with no preview-failure banner.
- Workspace switch: beta never showed alpha recovery, branch, fresh preview or stale clean outcome after delayed alpha responses; returning to alpha restored persisted recovery without stale outcome text.
- Valid explicit Review and incomplete-rollback repeat both restored editable branch input and visible `Discard changes`, cleared the recovery panel, and produced zero live announcements with zero PR/revert mutations.
- `/tmp/opencode/production-ui-polish-r5/shots/` — **42 PNGs**: `r41-identical-mentions-{desktop-dark,1024-sidebar380-files-light,mobile-390-light}.png` and 39 R42 screenshots (`r42-{clean-outcome,clean-cleared,fail-cleared,truncated-outcome,truncated-cleared,incomplete-outcome,incomplete-cleared,failed-independent-refresh,delayed-orders,workspace-switch-beta,explicit-restore,rollback-cleared,rollback-restored}-{desktop-dark,1024-sidebar380-files-light,mobile-390-dark}.png`).
- Raw evidence/scripts: `/tmp/opencode/production-ui-polish-r5/results-r5.json`, `matrix-r5.mjs`, `cdp-lib.mjs`, `setup-fixtures.sh`, `run.log`, `server.log`. Earlier r1–r4 evidence preserved.

### Verification (final, sequential)
| Command | Result |
| :--- | :--- |
| `pnpm format:check` | warns only on untouched operator `.impeccable/hook.cache.json` (exit 1; cache left untouched) |
| `pnpm format:check '!.impeccable/hook.cache.json'` | `All matched files use Prettier code style!` (exit 0) |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean (`$ eslint .`) |
| `pnpm test` | **489 web passed** (38 files) + **443 server passed** (28 files) |
| `pnpm --filter @mothership/server test:e2e` | **77 passed** (1 file) |
| `pnpm -r build` | clean |
| `git diff --check` | clean |

### Intermediate failures / limitations
* Initial R41/R42 browser harness iterations failed before passing: R41 scenario G's synthetic caret move did not dispatch a document `selectionchange`, so the composer's React `onSelect` state stayed stale (fixed in the harness by dispatching `selectionchange`; production code unchanged); R42 scenario G's wait expected the `Changed files` section on beta, but a clean tree renders the clean paragraph without that section (wait corrected to accept the clean state). Both were harness issues; the final full matrix passed 2/2 with 0 console errors/exceptions.
* Probe runs triggered the dev server's login rate limiter (`429 RATE_LIMITED`, retry-after 520s); the isolated r5 server process was restarted with the same fixture data/workspaces to reset in-memory limits. No application code or settings changed.
* The known intermittent `ship-persistence.test.ts` `SqliteError: database is locked` flake did not recur during this pass; backend tests/migrations were not modified.
* R42 delayed/workspace behavior was exercised with intercepted synthetic responses on the production build; no backend change was made.

### Git state
All changes remain **unstaged and uncommitted**. Operator files `AGENTS.md`, `.cursor/`, `.kiro/`, `CLAUDE.md`, `.impeccable/`, `.env*`, credentials and operator data were not modified by this pass. `PLAN.md` **R3 remains unchecked**.

---

## 65. Production release verification — cbf45c5 (17 Dec 2026)

### Release identity and scope
* **Previous production commit:** `7c5cffa7657b3507af7cdf2f443fc72885a3fb261ed2f4d7f90d9c1e64cae50d` (branch `main`, origin `https://github.com/climin-ai/mother-ship-code.git`).
* **Deployed application commit:** `cbf45c513f886f9b455b724796cdc15c58fa353be80956b80c2a33984ddf1b62` — `fix(web): polish responsive workspace UI and harden composer, accessibility and recovery flows`.
* **Release date:** 17 December 2026.
* **Commit scope:** **62 files total** — 59 files under `apps/web/src`, plus 3 documentation files (`ARCHITECTURE.md`, `DESIGN.md`, and `VERIFICATION.md`); overall 48 modified and 14 new files. No backend/server-test/API/DB/migration/dependency/lockfile/environment/Docker/Caddy/AWS or operator-file changes were committed.
* Push succeeded normally (`7c5cffa..cbf45c5`); local HEAD, `origin/main`, and `git ls-remote origin refs/heads/main` matched the deployed commit. Production checkout fast-forwarded cleanly on `main`.
* All historical verification sections §1–§64 above are preserved unchanged; this section records the later release operations only.

### Automated verification (release gate)
| Command | Result |
| :--- | :--- |
| `pnpm format:check` | warns only on untouched operator `.impeccable/hook.cache.json` (exit 1; cache left untouched) |
| `pnpm format:check '!.impeccable/hook.cache.json'` | `All matched files use Prettier code style!` (exit 0) |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm test` | **489 web passed (38 files) + 443 server passed (28 files)** |
| `pnpm --filter @mothership/server test:e2e` | **77 passed (1 file)** |
| `pnpm -r build` | clean; production output includes `apps/web/dist/theme.js` |
| `git diff --check` | clean |

* **Total automated tests:** **1,009** (489 + 443 + 77).
* **Accepted warnings:** the standard format check only warns on the pre-existing operator-owned `.impeccable/hook.cache.json`; the cache was not modified. The Vite warning `<script src="/theme.js"> ... can't be bundled without type="module" attribute` is accepted and `theme.js` is present in the production build and served with a matching fingerprint.
* **Maintenance observation (separate from this release):** the known intermittent `apps/server/src/services/__tests__/ship-persistence.test.ts` `SqliteError: database is locked` failure previously observed during the R40 pass (captured in `/tmp/opencode/production-ui-polish-r4/final-test.log`) did not recur during this release gate. No server test, migration, database setting or parallelism change was made.

### Production build and asset fingerprint verification
* Production `index.html` matched the local build byte-for-byte:
  * SHA-256: `89d150149194e6ae704ec281da86208797dacdfe97b12e6536f90a40c033119a`.
* All production JS/CSS asset fingerprints matched the local build:
  * `ai-CZB8czAU.js` — `4247ecc3036c861e48612c895e74ad4e735d3142272ba9d4d77034d908b723e4`
  * `index-C_E2Uj8k.css` — `073055b024cbfecc321065fe60ffa609c62585d8f7be452866c3c8799866b62a`
  * `index-SfjY2hnr.js` — `4fc6113330a3a97dea296e57f71d458e65393051b76373a3512a4be41f827107`
  * `react-BJk0aYRV.js` — `6ae1348dc02b8551383d494aa2a87a0ff4086eb0b4d00c682f0e05108cac7ff6`
  * `vendor-CDkyp0sh.css` — `09a8c54761dd56af0a42a742eca5b56ced8b21e430dc8b6767c2ad34bc1deba9`
  * `vendor-DuY7amHp.js` — `7e021ef3e8ab1280057dc0d21dec084ba511fed5ee2d76dbca276e5c9307bdad`
  * `theme.js` — `5b519db9af98f2af8cb3b3530c0ce53cce83e4cbfd9503b261569ddc1084c79a`
* No stale frontend assets were observed; 44 asset responses and 16 font responses loaded successfully, with no failed requests, no external asset requests, and no unexpected error responses.

### Deployment service health
* Remote production checkout at `~/mother-ship-code` on `main` matched `cbf45c513f886f9b455b724796cdc15c58fa353be80956b80c2a33984ddf1b62` and was clean.
* `docker compose build` and `docker compose up -d` completed; `docker compose ps` reported:
  * `app`: running, healthy, restart count `0`, no published host ports.
  * `runner`: running, healthy, restart count `0`, no published host ports.
  * `caddy`: running, restart count `0`; only service publishing `80/tcp`, `443/tcp`, and `443/udp`.
* Hardened configuration preserved: `app` and `runner` have `read_only: true`, `cap_drop: [ALL]`, and `no-new-privileges:true`; `runner` mounts only `mothership_workspaces` and `mothership_cache` (no `mothership_data`) and has no `MOTHERSHIP_*` environment keys.
* Persistent `mothership_data` SQLite file and `/workspaces` directory were present; existing named volumes remained intact and no volumes were removed.

### Public HTTPS and health checks
* `GET https://mothership.zvirox.in/healthz` → `ok`.
* `GET https://mothership.zvirox.in/api/v1/health` → `{"status":"ok"}`.
* `HEAD https://mothership.zvirox.in` → HTTP/2 200 with valid TLS certificate, HSTS, and CSP headers (`default-src 'self'; ... frame-ancestors 'none'; base-uri 'self'; form-action 'self'`).

### Browser smoke verification
* Unauthenticated production login smoke passed in headless Chromium on 17 Dec 2026:
  * **Desktop 1440 Dark default:** login page rendered (`Ship code from any browser`, `Operator sign in`, password field, `Sign In`), root `.dark` class and `color-scheme: dark`, canvas background `rgb(10, 11, 13)`, `Geist` computed font, `document.fonts.status = loaded` with 4 loaded and 0 failed, no horizontal overflow.
  * **Desktop 1440 Light:** `mothership.appearance=light` applied (`darkClass=false`, `colorScheme=light`, background `rgb(255, 255, 255)`), no overflow.
  * **Mobile 390 Dark and Light:** login form visible, `scrollWidth = innerWidth = 390`, form `x=12`, `width=366`, no horizontal overflow; Dark default restored when the preference was cleared.
  * **Network/runtime:** 0 console errors, 0 JavaScript exceptions, 0 unexpected log errors; only the 4 expected anonymous `GET /api/v1/auth/me` 401 responses during unauthenticated loads.
* **Authenticated production checks: NOT RUN.** No authorized authenticated production session was available (the browser reached the operator sign-in page); workspace/sidebar rendering, composer focus, palettes, responsive drawer behavior, Settings, authenticated `/api/v1/system` capability/runner-shell checks, and authenticated Dark/Light workspace checks remain operator pre-record items in `docs/MARKETING.md` §3.
* Screenshots: `/tmp/opencode/release-r42/shots/prod-login-dark-desktop.png`, `prod-login-light-desktop.png`, `prod-login-mobile-390-dark.png`, `prod-login-mobile-390-light.png`.
* Raw evidence: `/tmp/opencode/release-r42/prod-smoke-results.json`, `prod-smoke.mjs`, `prod-index.html`, `prod-theme.js`, `prod-*.js`, `prod-*.css`, `test.log`, `e2e.log`, `build.log`, `format-check.log`, `format-check-scoped.log`, `typecheck.log`, `lint.log`, `diff-check.log`.

### Documentation reconciliation state
This section and the current-target updates in `PLAN.md` and `docs/MARKETING.md` are documentation-only follow-up changes committed separately from the application release; no source, test, configuration, deployment or infrastructure files were modified. The deployed application release remains `cbf45c5`, and `PLAN.md` **R3 remains unchecked**.

---

## 66. R3.3 production-readiness corrections — D1–D3 and D4 investigation (17 Dec 2026)

### R3.3 production smoke evidence and limitations
* Production `cbf45c5` public checks passed on 17 Dec 2026: `/healthz` returned `ok`, `/api/v1/health` returned `{"status":"ok"}`, HTTPS certificate validation succeeded, login assets/fonts loaded, Geist typography loaded, Dark default and Light preference worked, and mobile Dark logo rendering was confirmed complete after image decode and font loading (the earlier partial logo was screenshot timing, not a persistent defect).
* The authenticated production session contained no repositories, workspaces or sessions. Workspace tabs, composer focus/multiline/Shift+Enter/attachments, command/file palettes, file-tree/context telemetry content and authenticated workspace screenshots were therefore **NOT RUN**; no workspace was created or cloned. At the time of local verification on 17 Dec 2026, production was running `cbf45c5` with the previous Settings and Welcome Tour behavior. The D1–D5 corrections had been verified locally and were awaiting deployment.

### D1 — Settings Shell Policy helper copy
* **Root cause:** `SettingsDialog.tsx` varied the Shell Policy label with `shellCapability(system)` but rendered an unconditional helper line stating that `run_command` is refused before process spawn in production. This contradicted the enabled state (`Shell enabled`) and did not describe the unknown state.
* **Correction:** Added pure `shellPolicyHelper(system)` in `lib/capabilities.ts` using the existing `shellCapability(system)` classification, and rendered it in Settings with existing typography/spacing plus `break-words` for narrow wrapping. Deployment capability remains separate from effective session availability (`shellState()` still applies Ask/Plan/Read-Only SSD restrictions); no toggle, backend/API change or guarantee of successful command execution was added.
* **Final copy:**
  * Enabled — label `Shell enabled`; helper `Commands run in the isolated runner, subject to session permissions.`
  * Disabled — label `Shell disabled`; helper `Command execution is disabled by deployment policy.`
  * Unknown — label `Shell unavailable`; helper `Shell availability could not be confirmed.`

### D2 — Welcome Tour shell description
* **Root cause:** The third Welcome Tour card stated that production always disables shell execution and referenced a permanent `Shell disabled` badge; the nearby source comment also described D2.1 as permanently disabling production shell execution.
* **Correction:** Updated card 3 to capability-neutral wording while preserving its title `/next, @file & Sandboxed Tools`, all five tour titles, Previous/Next/Skip controls, keyboard navigation, dismissal persistence, replay and final action behavior. No API calls or state management were added.
* **Final card 3 body:** `Run the next PLAN.md task with /next and reference files with @file. When enabled, shell commands run in an isolated runner under deployment policy and session permissions.`

### D3 — Welcome Tour data-privacy description
* **Root cause:** The first Welcome Tour card implied all code and secrets remain on the operator's own box, omitting that relevant code and supported attachments are sent to the configured AI provider.
* **Correction:** Replaced that absolute claim with accurate storage/provider-processing wording while preserving the title `Welcome to Mothership Code`. Provider behavior, encryption, attachment processing and authentication were not changed.
* **Final card 1 body:** `Mothership Code is a self-hosted AI coding workspace. Your repositories and encrypted provider keys and GitHub PATs are stored on your VPS. Relevant code and supported attachments are sent to your configured AI provider.`

### D4 — Context drawer positioning investigation (investigation only; no drawer code changed)
* **Conclusion:** **A — reporting error.** Both Files and Context drawers are docked static flex children at `lg+` as specified by DESIGN.md §6.2/§6.3 and `SlideOverDrawer`; both overlay below `lg`. The earlier smoke report only recorded the Context drawer rectangle and did not record its computed position or the central workspace width change, leading to an incorrect overlay interpretation.
* **Isolated synthetic fixture measurements** (`/tmp/opencode/r3-3-corrections/d4-results.json`; local production build on `127.0.0.1:4396`):

| Viewport | Drawer | Accessible name | Computed position | Bounding rect (x, y, w, h) | Main width before → after | Overflow | Escape / focus restoration |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1912×941 | Files | VPS Files | `static` | 1572, 44, 340, 869 | 1672 → 1332 | false | closed; focus → `Toggle VPS files drawer` |
| 1912×941 | Context | Context & Telemetry | `static` | 1552, 44, 360, 869 | 1672 → 1312 | false | closed; focus → `Context usage 4.0%` |
| 1440×900 | Files | VPS Files | `static` | 1100, 44, 340, 828 | 1200 → 860 | false | closed; focus → `Toggle VPS files drawer` |
| 1440×900 | Context | Context & Telemetry | `static` | 1080, 44, 360, 828 | 1200 → 840 | false | closed; focus → `Context usage 4.0%` |
| 1024×768 | Files | VPS Files | `static` | 684, 44, 340, 696 | 784 → 444 | false | closed; focus → `Toggle VPS files drawer` |
| 1024×768 | Context | Context & Telemetry | `static` | 664, 44, 360, 696 | 784 → 424 | false | closed; focus → `Context usage 4.0%` |
| 390×844 | Files | VPS Files | `absolute` | 16, 88, 374, 728 | 390 → 390 | false | closed; focus → `Toggle VPS files drawer` |
| 390×844 | Context | Context & Telemetry | `absolute` | 16, 88, 374, 728 | 390 → 390 | false | closed; focus → `Context usage 4.0%` |
| 320×568 | Files | VPS Files | `absolute` | 16, 88, 304, 452 | 320 → 320 | false | closed; focus → `Toggle VPS files drawer` |
| 320×568 | Context | Context & Telemetry | `absolute` | 16, 88, 304, 452 | 320 → 320 | false | closed; focus → `Context usage 4.0%` |

* **Production recheck:** Repeated read-only through the existing authenticated browser session on deployed `cbf45c5` at 1912×941: Context drawer `position: static`, rect `1552, 44, 360, 869`, main width `1672 → 1312`, no horizontal overflow, Escape closed it and returned focus to `Context usage unavailable`. No production data was modified and no drawer code was changed.

### D5 — Welcome Tour keyboard focus restoration (subsequently corrected)
* **Original observation retained as historical evidence:** The R3.3 smoke and D1–D3 verification observed that closing the tour opened from Settings → Appearance → Product Tour or Settings → About → Replay Welcome Tour with Escape left `document.activeElement` on `BODY`; the tour itself correctly focused `Skip` while open. The original D1–D3 verification note above records that pre-correction behavior and is now superseded by the correction below.
* **Reproduced before fix:** `/tmp/opencode/r3-3-d5-focus/before-fix.json` — both Settings Appearance → Product Tour → Escape and Settings About → Replay Welcome Tour → Escape produced `tag: BODY`, `isBody: true`, while open focus was the `Skip` button inside `Welcome & Feature Tour`.
* **Root cause:** Settings `closeSettings()` scheduled a `requestAnimationFrame` focus restore to the Settings trigger as it closed, while opening the tour removed the Settings dialog and its Product Tour/Replay button. The UI SDK Dialog had no surviving `finalFocus` target (its prior focused trigger had been unmounted), so on tour close it fell back to `body`; Settings had already consumed its one-shot restore.
* **Correction:** Added reusable focus-target helpers in `lib/focus.ts` (`isUsableFocusTarget`, `pickUsableFocusTarget`, `findUsableFocusTarget`) using existing `isTabbableElement`/`getTabbableElements` visibility, connectedness, disabled and inert checks and never returning `body`. `WorkspaceDetails` passes the actual Product Tour button; `WorkspacePage` records the opener and resolves surviving targets (explicit trigger, original Settings opener, visible `#mobile-sidebar-trigger` fallback, then first tabbable control in `<main>` for the automatic first-login tour). `SettingsDialog.closeSettings({ restoreFocus: false })` suppresses its own restore while handing the original Settings opener to the tour, while normal Settings closing still restores to a visible tabbable opener/fallback. `WelcomeTourDialog` uses the existing UI SDK `finalFocus` prop with `suppressRestoreRef` set when `onFinish` opens CloneRepoModal (`finalFocus="none"` so focus remains inside the clone dialog), with no timeout/rAF delay; Escape, Skip, Close button, Get Started and Clone Your First Repo paths preserve five-card copy/navigation/dismissal/replay.
* **Focus restoration matrix** (all flows run in Desktop Dark 1440×900, Desktop Light 1440×900, Mobile 390×844 and Mobile 320×568; 42 PASS / 0 FAIL / 2 NOT RUN where the mobile-only sidebar flow is not applicable on desktop):

| Flow | Expected surviving target | Actual target after dismissal | Result |
| :--- | :--- | :--- | :--- |
| Normal Settings close (no tour) | original Settings opener | `Settings` desktop / `Settings / About` mobile | PASS (4/4) |
| WorkspaceDetails → Product Tour → Escape | actual Product Tour button | `Product Tour` button in main | PASS (4/4) |
| Settings → Appearance → Product Tour → Skip | original Settings opener | `Settings` desktop / `Settings / About` mobile | PASS (4/4) |
| Settings → About → Replay Welcome Tour → Escape | original Settings opener | `Settings` desktop / `Settings / About` mobile | PASS (4/4) |
| Settings → About → Replay Welcome Tour → Close | original Settings opener | `Settings` desktop / `Settings / About` mobile | PASS (4/4) |
| Settings replay → Get Started (existing workspace) | original Settings opener | `Settings` desktop / `Settings / About` mobile | PASS (4/4) |
| Automatic first-login tour → Skip (empty workspace) | visible enabled workspace control in `<main>` | `Context usage unavailable` button in main | PASS (4/4) |
| Automatic first-login tour → Clone Your First Repo | focus retained inside Clone GitHub Repo dialog | `INPUT` inside `Clone GitHub Repo` dialog | PASS (4/4) |
| Mobile sidebar → Settings → Replay → Escape | visible original sidebar Settings opener | `Settings` button inside `Projects and sessions` | PASS (2/2 mobile; NOT RUN desktop 2/2) |
| Repeated replay + Escape/Skip | original Settings opener each time | `Settings` desktop / `Settings / About` mobile | PASS (4/4) |
| Rapid Product Tour close → Settings replay close | new Settings opener (no stale restore) | `Settings` desktop / `Settings / About` mobile | PASS (4/4) |

* Every restoration target was connected, visible and non-body; Tab navigation was checked from each restored target (last-element Tab exits to body where no next tabbable exists; otherwise it advanced to the next tabbable element). D1–D3 approved copy remained exact in browser checks; 0 console errors, 0 exceptions, 0 CSP violations, 0 failed requests.
* Browser evidence: `/tmp/opencode/r3-3-d5-focus/d5-browser-results.json`, `verify-d5.log`, before-fix `/tmp/opencode/r3-3-d5-focus/before-fix.json`, and sanitized screenshots in `/tmp/opencode/r3-3-d5-focus/shots/` (44 PNGs including `before-*` and `d5-*`).

### Regression tests
* Added 6 focused frontend tests for D1–D3 across `capabilities.test.ts`, `g1-ui.test.ts`, and `production-polish.test.ts`: enabled/disabled/unknown labels and truthful helper copy, malformed/missing capability fail-closed behavior, deployment-vs-session separation (Ask/Plan/Read-Only SSD), no unconditional production refusal/availability claims, all five tour titles preserved, optional runner execution wording, accurate provider data-processing wording, and removal of the exclusive-VPS claim. Existing assertions were not weakened.
* Added 6 focused D5 tests across `g1-ui.test.ts` and `production-polish.test.ts`: opener capture/wiring for Product Tour and Settings, surviving target resolution with mobile/main fallbacks, UI SDK `finalFocus` suppression for CloneRepoModal, existing focus-helper tabbability/connectedness checks, first-usable candidate priority and null instead of body when no target is usable. Existing source assertions were updated to the stronger new wiring where the callback changed.
* Final web total: **501 web tests passed across 38 files** (489 baseline + 6 D1–D3 + 6 D5).

### Isolated browser verification
* Production build on synthetic local fixtures (`127.0.0.1:4396`), system capability intercepted for enabled/disabled/unknown states:
  * Enabled: label/helper exact; no contradictory refusal; no overflow/clipping; at 320px helper wrapped cleanly (`scrollWidth = clientWidth = 262`, card width `288`, dialog width `320`).
  * Disabled: label/helper exact; no unconditional availability/refusal contradiction; no overflow/clipping.
  * Unknown (missing `run_command_enabled`): label/helper exact; fail-closed copy; no overflow/clipping.
* Welcome Tour cards 1 and 3 verified in Desktop Dark (1440×900), Desktop Light (1440×900), Mobile 390×844 and Mobile 320×568: exact titles/bodies, Previous disabled on card 1, Next advances to card 2, Previous returns to card 1, keyboard ArrowRight/ArrowLeft navigation reaches/returns from card 3, Skip and Escape close, Settings → About → Replay Welcome Tour reopens, dialog stays within viewport with no horizontal overflow or text clipping. WorkspaceDetails `Product Tour` trigger restores focus to that button after Escape; Settings replay initially fell back to body in the D1–D3 observation and is now corrected by D5 above.
* 0 console errors, 0 exceptions, 0 CSP violations, 0 failed requests; 2 expected local initial anonymous auth/me 401 log entries ignored.
* Evidence: `/tmp/opencode/r3-3-corrections/copy-verify-results.json`, `d4-results.json`, `copy-verify.log`, `d4-run.log`, and sanitized screenshots in `/tmp/opencode/r3-3-corrections/shots/` (`settings-shell-{enabled,disabled,unknown}.png`, `settings-shell-enabled-320.png`, `tour-card{1,3}-{desktop-dark,desktop-light,mobile-390,mobile-320}.png`).

### Full verification (final, sequential)
| Command | Result |
| :--- | :--- |
| `pnpm format:check` | warns only on untouched operator `.impeccable/hook.cache.json` (exit 1; cache left untouched) |
| `pnpm format:check '!.impeccable/hook.cache.json'` | `All matched files use Prettier code style!` (exit 0) |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm test` | **501 web passed (38 files) + 443 server passed (28 files)** |
| `pnpm --filter @mothership/server test:e2e` | **77 passed (1 file)** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |

**Intermittent server test lock observed (historical D1–D3 gate):** The first full `pnpm test` run at 16:20:28 passed 495 web tests (the D1–D3 count before D5 tests) but failed `apps/server/src/services/__tests__/ship.service.test.ts` before running its 52 tests (391 passed, 52 skipped) with `SqliteError: database is locked` at `src/db/migrations.ts:255` (`sqliteTransaction`) called from `ship.service.test.ts:145`. Complete output is retained in `/tmp/opencode/r3-3-corrections/gate/test.log`. No test, migration, database setting or parallelism was modified. An immediate full rerun passed **495 web tests (38 files) + 443 server tests (28 files)**; rerun log: `/tmp/opencode/r3-3-corrections/gate/test-rerun.log`. The final D5 gate passed **501 web + 443 server + 77 E2E = 1,021** without the lock recurring; logs: `/tmp/opencode/r3-3-d5-focus/gate/`.

### Remaining untested production workflows and state
* At the time of local verification on 17 Dec 2026, the corrected Settings/Tour copy and Welcome Tour focus restoration had been verified locally and were awaiting deployment; production was still running `cbf45c5` with the previous copy and focus behavior.
* Authenticated production workspace tabs, composer focus/multiline/attachments, command/file palettes, file-tree/context content and workspace screenshots remain **NOT RUN** because production has no workspaces/sessions and creating or cloning one was prohibited.
* Live runner shell execution, Nexus Auto inference, recording and HackerSquad submission remain deferred to R3.4/recording and were not performed. `PLAN.md` **R3 remains unchecked**.

---

## 67. R3.3 production release verification — 8cf6568 (17 Dec 2026)

### Release identity and scope
* **Previous production application commit:** `cbf45c513f886f9b455b724796cdc15c58fa353be80956b80c2a33984ddf1b62` (`cbf45c5`).
* **Current production application commit:** `8cf65689ca54963f4e306a2c05d22b1c1c61ceae6e90f4ed3eae874d646927d3` (`8cf6568`) — `fix(web): clarify shell and provider disclosures and restore welcome tour focus`.
* **Release date:** 17 December 2026.
* **Commit scope:** **10 approved committed files**, **422 insertions and 41 deletions**:
  * `VERIFICATION.md`
  * `apps/web/src/components/canvas/WorkspaceDetails.tsx`
  * `apps/web/src/components/modals/WelcomeTourDialog.tsx`
  * `apps/web/src/components/settings/SettingsDialog.tsx`
  * `apps/web/src/lib/__tests__/capabilities.test.ts`
  * `apps/web/src/lib/__tests__/g1-ui.test.ts`
  * `apps/web/src/lib/__tests__/production-polish.test.ts`
  * `apps/web/src/lib/capabilities.ts`
  * `apps/web/src/lib/focus.ts`
  * `apps/web/src/pages/WorkspacePage.tsx`
* Normal push updated `origin/main` from `29405aa` to `8cf6568`; local `HEAD`, `origin/main`, and `git ls-remote origin refs/heads/main` all matched `8cf65689ca54963f4e306a2c05d22b1c1c61ceae6e90f4ed3eae874d646927d3`.
* All historical verification sections §1–§66 above are preserved unchanged; this section records the later release verification only.

### D1–D5 corrections and D4 clarification
* **D1 — Settings Shell Policy helper copy:** `SettingsDialog` now uses `shellPolicyHelper(system)` from `lib/capabilities.ts`, showing `Shell enabled` with `Commands run in the isolated runner, subject to session permissions.` when enabled, `Shell disabled` with `Command execution is disabled by deployment policy.` when disabled, and `Shell unavailable` with `Shell availability could not be confirmed.` when unknown. Deployment capability remains separate from effective session availability; no toggle, backend/API change or guarantee of successful command execution was added.
* **D2 — Welcome Tour shell description:** Card 3 was changed to capability-neutral wording while preserving its title `/next, @file & Sandboxed Tools`, all five tour titles, navigation controls, dismissal persistence and replay behavior.
* **D3 — Welcome Tour data-privacy description:** Card 1 now states that repositories and encrypted provider keys and GitHub PATs are stored on the VPS and that relevant code and supported attachments are sent to the configured AI provider.
* **D4 — Context drawer positioning (reporting clarification only; no drawer code changed):** The earlier observation was a reporting error. Both Files and Context drawers dock as static flex children at `lg+` and overlay below `lg`; isolated fixture measurements and a read-only production recheck confirmed the docked layout, central workspace width change and Escape focus restoration.
* **D5 — Welcome Tour keyboard focus restoration:** Added surviving-target helpers in `lib/focus.ts`; wired the actual Product Tour trigger through `WorkspaceDetails`; resolved tour return targets in `WorkspacePage`; handed the original Settings opener from `SettingsDialog` to the tour without competing restore; and used the UI SDK `finalFocus` prop in `WelcomeTourDialog`, with CloneRepoModal restore suppression and no timeout/rAF delay. Normal Settings close still restores to a visible tabbable opener/fallback.

### Automated verification (release gate)
| Command | Result |
| :--- | :--- |
| `pnpm format:check` | warns only on untouched operator `.impeccable/hook.cache.json` (exit 1; cache left untouched) |
| `pnpm format:check '!.impeccable/hook.cache.json'` | `All matched files use Prettier code style!` (exit 0) |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm test` | **501 web passed (38 files) + 443 server passed (28 files)** |
| `pnpm --filter @mothership/server test:e2e` | **77 passed (1 file)** |
| `pnpm -r build` | clean; production output includes `apps/web/dist/theme.js` |
| `git diff --check` | clean |

* **Total automated tests:** **1,021** (501 web + 443 server + 77 E2E).
* **Accepted warnings:** the standard format check warns only on the pre-existing operator-owned `.impeccable/hook.cache.json`; the cache was not modified. The Vite warning `<script src="/theme.js"> ... can't be bundled without type="module" attribute` is accepted; `theme.js` is present in the production build and served with a matching fingerprint.
* **Historical SQLite lock observation:** during the earlier D1–D3 gate (before the D5 tests were added), the first full `pnpm test` run passed 495 web tests but failed `apps/server/src/services/__tests__/ship.service.test.ts` before running its 52 tests (391 passed, 52 skipped) with `SqliteError: database is locked` at `src/db/migrations.ts:255` (`sqliteTransaction`) called from `ship.service.test.ts:145`; the complete output is retained at `/tmp/opencode/r3-3-corrections/gate/test.log`. No test, migration, database setting or parallelism was modified. An immediate rerun passed 495 web + 443 server, and the final D5/release gate passed **501 web + 443 server + 77 E2E = 1,021** with the lock not recurring; final logs are under `/tmp/opencode/r3-3-release/gate/`.

### Production deployment and service health
* **Deployment method:** authorized SSH/VPS runbook from `docs/SETUP.md`. The AWS MCP documentation/skill call failed because the AWS session had expired; no AWS API or infrastructure changes were made.
* Production checkout on `main` fast-forwarded `cbf45c5..8cf6568` and was clean at `8cf65689ca54963f4e306a2c05d22b1c1c61ceae6e90f4ed3eae874d646927d3`; `docker compose build`, `docker compose up -d`, and `docker compose ps` completed.
* `docker compose ps`: `app` running and healthy; `runner` running and healthy; `caddy` running (Caddy has no Docker healthcheck). `docker-compose.yml` configures Caddy as the only service publishing HTTP/HTTPS ports 80/443. The saved EC2 report confirms that `app` and `runner` have no published host ports. Caddy's actual runtime port bindings were not independently enumerated in that report.
* Recorded container hardening: `app` and `runner` have `read_only: true`, `cap_drop: [ALL]`, and `no-new-privileges:true`; `runner` has no `MOTHERSHIP_*` environment keys; named volumes remained intact; the SQLite file and `/workspaces` directory were present.
* **Runner mount evidence boundary:** the saved `8cf6568` EC2 report (`/tmp/opencode/r3-3-release/ec2-verification.txt`) confirms the named volumes exist, the `runner` is healthy, the hardening flags remain configured and `MOTHERSHIP_*` environment keys are absent. It does not independently enumerate the current runner's actual volume mount destinations. Original C2 live isolation verification on `c080af0` remains preserved in §51; the previous `cbf45c5` structural recheck remains in §65. R3.4 pre-record checks must verify actual runner mounts include only approved workspace/cache named volumes alongside required temporary filesystems, no `mothership_data` mount, `/app/data` absent, no application credentials exposed to the runner, a harmless shell command completing through an actual Mothership C2 `Shell` tool card, and accurate disclosure of the documented sibling-workspace read limitation under `RUNNER_SANDBOX=off`.

### Public HTTPS, health and asset fingerprint verification
* `GET https://mothership.zvirox.in/healthz` returned `ok`; `GET https://mothership.zvirox.in/api/v1/health` returned `{"status":"ok"}`.
* `HEAD https://mothership.zvirox.in` returned HTTP/2 200 with HSTS, CSP, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and `Referrer-Policy: no-referrer`.
* Eight saved production assets matched the local build byte-for-byte (SHA-256):
  * `index.html` — `910a826d76ca86a4eab36a327eb59bd3efa845d3c4948ca7e18ccfacc843c238`
  * `theme.js` — `5b519db9af98f2af8cb3b3530c0ce53cce83e4cbfd9503b261569ddc1084c79a`
  * `ai-CZB8czAU.js` — `4247ecc3036c861e48612c895e74ad4e735d3142272ba9d4d77034d908b723e4`
  * `index-C_E2Uj8k.css` — `073055b024cbfecc321065fe60ffa609c62585d8f7be452866c3c8799866b62a`
  * `index-qIcMp_Ja.js` — `088f16f0708236212f0cfd866cccdbf85f6aa0ed25b2d4532da45a3eeb4d2ddb`
  * `react-BJk0aYRV.js` — `6ae1348dc02b8551383d494aa2a87a0ff4086eb0b4d00c682f0e05108cac7ff6`
  * `vendor-CDkyp0sh.css` — `09a8c54761dd56af0a42a742eca5b56ced8b21e430dc8b6767c2ad34bc1deba9`
  * `vendor-DuY7amHp.js` — `7e021ef3e8ab1280057dc0d21dec084ba511fed5ee2d76dbca276e5c9307bdad`
* Evidence: `/tmp/opencode/r3-3-release/asset-verification.json`, `prod-index.html`, `prod-theme.js`, `prod-*.js`, and `prod-*.css`.

### Public browser smoke results
* Unauthenticated production login smoke passed on 17 Dec 2026 in headless Chromium:
  * **Desktop 1440 Dark default:** login page rendered (`Ship code from any browser`, `Operator sign in`, password field, `Sign In`), root `.dark` class and `color-scheme: dark`, canvas background `rgb(10, 11, 13)`, computed `Geist` font, `document.fonts.status = loaded` with 4 loaded and 0 failed, theme-aware Dark logo decoded at 512×512, no horizontal overflow.
  * **Desktop 1440 Light:** `mothership.appearance=light` applied (`darkClass=false`, `colorScheme=light`, background `rgb(255, 255, 255)`), Light logo decoded at 512×512, no horizontal overflow.
  * **Mobile 390 Dark and Light:** login form visible, `scrollWidth = innerWidth = 390`, theme-aware logo decoded at 512×512, no horizontal overflow, and Dark default restored when the preference was cleared.
  * **Network/runtime:** 0 console errors, 0 JavaScript exceptions, 0 CSP violations, 0 failed requests; one expected anonymous `GET /api/v1/auth/me` 401 response recorded.
* Evidence: `/tmp/opencode/r3-3-release/public-smoke-results.json`, `public-smoke.log`, and `shots/prod-login-*.png`.

### Authenticated production smoke results
* An existing authenticated operator session on `8cf6568` was used; no fresh production authentication or credential-validation flow was performed. The session contained no repositories, workspaces or sessions; no workspace was created or cloned. Preferences and viewport were restored after checks (`appearance=light`, `tourDismissed=true`, `showWelcomeTour=false`, viewport `1912×941`).
* `GET /api/v1/system` returned HTTP 200 with `run_command_enabled: true`. The enabled capability boolean confirms advertised availability; it does not establish successful runner command execution.
* Settings → Server & Security displayed `Shell Policy`, `Shell enabled`, and `Commands run in the isolated runner, subject to session permissions.`
* Welcome Tour cards 1 and 3 matched the §66 corrected copy, and all five titles were present: `Welcome to Mothership Code`; `BYO Providers & Nexus Auto`; `/next, @file & Sandboxed Tools`; `Snapshot Diffs & One-Click PRs`; and `Attachments, Vision & Themes`.
* **Seven authenticated focus flows passed:**
  1. Normal Settings close restored focus to the Settings sidebar opener.
  2. Settings → Appearance → Product Tour → Skip restored the original Settings opener; card 1 copy was verified.
  3. Settings → About → Replay Welcome Tour → Escape restored the original Settings opener; card 3 copy was verified.
  4. Settings → About → Replay Welcome Tour → Close restored the original Settings opener.
  5. WorkspaceDetails → Product Tour → Escape restored the actual Product Tour button in `<main>`.
  6. Repeated Settings replay followed by Escape/Skip restored the original Settings opener each time.
  7. Mobile 390 sidebar → Settings → About → Replay Welcome Tour → Escape restored the Settings opener inside the sidebar.
* Responsive checks: desktop 1440×900 and mobile 390×844 had no horizontal overflow; the mobile 390 focus flow also had no horizontal overflow.
* Authenticated browser console capture detached during the session; no runtime errors were observed during the completed flows. The separate public smoke recorded zero console errors, exceptions, CSP violations and failed requests.
* Evidence: `/tmp/opencode/r3-3-release/production-smoke-results.json`, `shots/tour-card1-prod.png`, `shots/tour-card3-prod.png`, and `ec2-verification.txt`.

### Explicit NOT RUN and deferred workflows
* Authenticated workspace and session workflows were **NOT RUN**: workspace tabs and active identity, composer focus/multiline input/attachments, `@file` and slash-command palettes, file tree/previews/Context telemetry, and authenticated workspace screenshots. No workspace was created or cloned.
* CloneRepoModal final focus handoff was not executed in production to avoid creating a workspace/repository.
* Historical Nexus Auto image-input verification was documented during G2 on 16 December 2026 (§46); the prior `cbf45c5` application release verification recorded authenticated checks as **NOT RUN** (§65). End-to-end screenshot vision on the current application release `8cf6568` remains an R3.4 pre-record verification requirement.
* Actual C2 runner shell command execution, actual Nexus Auto inference and screenshot vision, complete `/next` workflow, reviewed diff, disposable GitHub PR and shipped history remain pending before recording.
* **Subsequent recording and submission sequence:** (1) complete R3.4 live verification and rehearsal; (2) record the final 90-second demonstration; (3) upload the video and submit the HackerSquad Startup Track entry with the live URL and GitHub repository; (4) confirm successful submission before marking R3 complete.
* **R3.4 pre-record requirement (not performed in this docs-only reconciliation):** verify actual runner mounts include only approved workspace/cache named volumes alongside required temporary filesystems; no `mothership_data` mount; `/app/data` absent; no application credentials exposed to the runner; a harmless shell command completes through an actual Mothership C2 `Shell` tool card; and the documented sibling-workspace read limitation under `RUNNER_SANDBOX=off` remains disclosed accurately.

### Documentation reconciliation state
This section and the recording-target updates in `PLAN.md` and `docs/MARKETING.md` are documentation-only follow-up work for application release `8cf6568`. No application, test, configuration, deployment or infrastructure files were modified. `PLAN.md` **R3 remains unchecked**.

---

## 68. Visual UI, provider metadata and About/attribution polish pass (17 Dec 2026)

### Implemented
* **Dialog header close alignment:** `ModelProviderModal`, `WelcomeTourDialog` and `CloneRepoModal` now pass `showCloseButton={false}` to `DialogContent` and render the close control inside a horizontal `DialogHeader` row (`flex flex-row items-center justify-between gap-2 border-b border-border px-4 py-3`) using `DialogClose` + `Button variant="ghost" size="icon-sm"` + `X`, keeping the button centered above the hairline.
* **Provider `/models` metadata:** extended `providerModelOptionSchema` and `ModelCatalogEntry` with optional `supported_inputs`, `supports_reasoning` and `reasoning_levels` (plus `supportedInputs` catalog defaults on `fireworks/auto`). Expanded `parseContextLimit` to read `context_length`, `contextLength`, `max_context_length`, `context_window` and `max_model_len`; added capability parsing for modalities, vision/image flags, tool flags/parameters, reasoning flags/parameters and valid effort arrays; inherited fetched `context_limit`/`reasoning_levels` into `fireworks/auto` from either `auto` or `accounts/fireworks/routers/nexus`. F4 `isVisionSupported` remains strictly gated by explicit `MODEL_CATALOGS` opt-in (`fireworks/auto`), and fetched `/models` claims never enable server-side image bytes.
* **Provider modal info rail:** added Reasoning summary (`Supported` + API-advertised levels, `Model-managed`, `Unverified`), clean Model Capacity formatting (`1M context`, `128k context`, `Router-managed`, `unavailable`), and Supported Inputs neutral pills (`Text`, `Image`, `Tools`; `Text` fallback). API-advertised reasoning levels are marked with a subtle neutral dot and title.
* **Workspace sub-header:** replaced the duplicated provider/model/effort readout with a compact `Setup Provider` trigger (`Cpu` icon, label visible at `@2xl/canvas`, `aria-label="Setup provider"`, `title="Setup provider"`) that still opens the provider modal; the composer retains active provider/model/effort details.
* **Login and About attribution:** added the Fireworks Nexus trademark/attribution note to the login showcase and the About footer; enriched About with a Maintainer & Agentic AI Builder card (`/zvirox-logo.png`, `@zvirox`, bio and links) and a Native AI Gateway card (framed `/climin-logo.png`, `Climin AI Gateway`, `climin-ai-gateway`, description and link). Logos were resized with existing `sharp`: `zvirox-logo.png` 280×142, `climin-logo.png` 256×256, both transparent PNGs served same-origin.
* Updated `DESIGN.md` (§6.1–§6.4), `ARCHITECTURE.md` (§2 public assets), `docs/API.md` (§3.2), provider service tests, and `g5-ui.test.ts`/`g8-ui.test.ts`.

### Browser verification (isolated production build)
Served the production build from `apps/server` at `http://127.0.0.1:4398` with synthetic local fixtures and a mocked `/api/v1/providers/:id/models` response; headless Helium/Chromium at `1440×900` Dark and Light:

* **LoginPage:** attribution note visible in both themes, exact text `Nexus Auto is a trademark of Fireworks AI, Inc. Used for API integration attribution; Mothership Code is an independent project.`, color `rgb(163, 170, 180)`, `10.5px`, rect `x=73 y=807 w=576 h=28`, no horizontal overflow (`scrollWidth=innerWidth=1440`).
* **WorkspaceSubHeader:** `Setup Provider` button present with `aria-label`/`title` `Setup provider`, header text `ui-polish / UI polish verification — Setup Provider`, no duplicate `Nexus Auto`/provider/model readout in the sub-header, no overflow.
* **ModelProviderModal:** close button inside header, `buttonBottomBeforeHeaderBottom=true`, `centerDelta=0.5px`, `position=static` (header `top=46 bottom=103 height=57`, button `top=58 bottom=90 height=32` in both themes). Metadata: Nexus Auto `Reasoning = Supported · Low · Medium · High`, `Model Capacity = 1M context`, `Supported Inputs = Text, Image, Tools`, 3 API-advertised reasoning markers; 128k model `128k context`, `Supported · Low · High`, `Text, Image`; bare model `unavailable`, `Unverified`, `Text` fallback. Six Reasoning Effort buttons preserved.
* **WelcomeTourDialog:** close button inside header, `buttonBottomBeforeHeaderBottom=true`, `centerDelta=0.5px`, `position=static` (header `top=318 bottom=375 height=57`, button `top=330 bottom=362 height=32` in both themes).
* **SettingsDialog → About:** both logos loaded (`naturalWidth=280×142` Zvirox, `256×256` Climin; rendered `70.98×36` and `32×32`), `@zvirox` maintainer card, `Climin AI Gateway` native gateway card, links and trademark/copyright footer verified in Dark and Light, no horizontal overflow.
* **Runtime/CSP:** 0 unexpected console errors, 0 JavaScript exceptions, 0 CSP violations, 0 failed requests; 6 expected anonymous `GET /api/v1/auth/me` 401 responses during public login loads.
* **Screenshots:** `/tmp/opencode/ui-polish-58/shots/` — `login-{dark,light}-1440.png`, `subheader-{dark,light}-1440.png`, `provider-modal-{dark,light}-1440.png`, `welcome-tour-{dark,light}-1440.png`, `settings-about-{dark,light}-1440.png`.
* **Evidence:** `/tmp/opencode/ui-polish-58/results.json`, `verify.log`, `setup-fixtures.sh`, `verify.mjs`, `cdp-lib.mjs`.

### Verification (final, sequential)
| Command | Result |
| :--- | :--- |
| `pnpm format:check` | warns only on untouched operator `.impeccable/hook.cache.json` (exit 1; cache left untouched) |
| `pnpm format:check '!.impeccable/hook.cache.json'` | `All matched files use Prettier code style!` (exit 0) |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm test` | **507 web passed (38 files) + 445 server passed (28 files)** |
| `pnpm --filter @mothership/server test:e2e` | **77 passed (1 file)** |
| `pnpm -r build` | clean; production output includes `apps/web/dist/theme.js` and new public logos |
| `git diff --check` | clean |

* **Total automated tests:** **1,029** (507 web + 445 server + 77 E2E); added 6 web tests and 2 server tests for the new UI/API metadata and attribution contracts.
* All changes remain unstaged and uncommitted for review; no application dependencies, configuration, infrastructure or operator files were modified. `PLAN.md` **R3 remains unchecked**.

---

## 69. Login right-column copy update (17 Dec 2026)

### Implemented
* Updated `apps/web/src/pages/LoginPage.tsx` right-column header to `Welcome to Mothership Code`, added the tagline `Find your vibe. Ship your code.`, added `Super user sign in`, and kept the mono host domain subtitle beneath it.
* Changed the password field label from `Admin Password` to `Super Password`.
* Kept all authentication logic, `Sign In` button, loading/error states, left showcase globe, Fireworks Nexus trademark note, zero fake OAuth and zero `text-white` invariants unchanged.
* Updated `g8-ui.test.ts` login assertions and `DESIGN.md` §6.1 copy spec.

### Browser verification (isolated production build)
Served the production build behind `apps/server` at `http://127.0.0.1:4399` with synthetic local config; headless Helium/Chromium:

* **1440×900 Dark:** all four strings found, visible and within the viewport; `scrollWidth = innerWidth = 1440`; no horizontal overflow.
* **1440×900 Light:** all four strings found, visible and within the viewport; `scrollWidth = innerWidth = 1440`; no horizontal overflow.
* **390×844 Dark:** all four strings found, visible and within the viewport; `scrollWidth = innerWidth = 390`; no horizontal overflow.
* **Real password login:** submitted the isolated admin password through the form; authenticated shell/sidebar and Settings control rendered, password input removed, no overflow.
* **Runtime/CSP:** 0 unexpected console errors, 0 JavaScript exceptions, 0 CSP violations, 0 failed requests; 5 expected anonymous `GET /api/v1/auth/me` 401 responses during public login loads.
* **Screenshots:** `/tmp/opencode/login-copy/shots/login-1440-dark.png`, `login-1440-light.png`, `login-390-dark.png`, `login-authenticated-shell.png`.
* **Evidence:** `/tmp/opencode/login-copy/results.json`, `verify.log`, `setup.sh`, `verify.mjs`, `cdp-lib.mjs`.

### Verification (final, sequential)
| Command | Result |
| :--- | :--- |
| `pnpm format:check '!.impeccable/hook.cache.json'` | `All matched files use Prettier code style!` (exit 0) |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm test` | **507 web passed (38 files) + 445 server passed (28 files)** |
| `pnpm --filter @mothership/server test:e2e` | **77 passed (1 file)** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |

* **Total automated tests:** **1,029** (507 web + 445 server + 77 E2E).
* All changes remain unstaged and uncommitted for review; no dependencies, configuration, infrastructure or operator files were modified. `PLAN.md` **R3 remains unchecked**.

---

## 70. Slice G9 — Dual-Mode Workspace, docked Document Canvas and Markdown export (17 Dec 2026)

### Implemented
* **Shared contract:** added `SESSION_KINDS` / `sessionKindSchema` / `SessionKind`, extended `SESSION_MODES` with `chat` (`chat: 'Chat'`), kept `CODE_SESSION_MODES` for the Code composer, updated `sessionCreateSchema` with `kind: 'code' | 'chat'` (`code` requires `workspace_id`; `chat` forbids a workspace), made `SessionDto.workspace_id` nullable with `kind`, and allowed `workspace_id` omitted/null in `chatRequestSchema`.
* **SQLite migration `013_dual_mode_chat_sessions`:** idempotently rebuilds `sessions` and `attachments` with foreign keys paused outside the transaction and re-enabled in `finally`; adds `sessions.kind`, nullable `sessions.workspace_id` and nullable `attachments.workspace_id`, widens `sessions.mode` CHECK to include `'chat'`, copies existing rows as `kind = 'code'`, recreates `idx_sessions_workspace_active`, `idx_sessions_title`, `idx_sessions_kind_activity`, `idx_attachments_session_created` and `idx_attachments_status_updated`, and checks `PRAGMA foreign_key_check`.
* **Queries/routes/services:** session listing accepts `kind` (`code` | `chat`, invalid returns `400`); `POST /api/v1/sessions` creates repo-free Chat Mode sessions with `workspace_id: null`, `mode: 'chat'`, `permission_mode: 'read_only'`, `title: 'New chat'`; `PATCH` locks Chat Mode to `chat`/`read_only` and rejects widening; `POST /api/v1/chat` rejects Chat Mode workspace targeting (`400`) and `/next`/coding modes (`409`), resolves F4 attachments with a null workspace, auto-titles `New session`/`New chat`, and calls the toolless chat prompt; `/compact` skips workspace lookup/diff for Chat Mode and copies `kind: 'chat'`, `workspace_id: null`, `mode: 'chat'`, `permission_mode: 'read_only'`; attachment ownership handles nullable Chat workspace IDs.
* **Chat agent:** added `buildChatSystemPrompt()` (explicitly no repository/workspace tools; clean Markdown authoring including `- [ ] **Title**` PLAN slices); `runAgentTurn` accepts `workspace: null`, omits `tools`/`stopWhen`, skips `readRepoInstructions` and `buildToolSet`, and preserves run metrics, reasoning effort, `sendReasoning`, abort finalisation and F4 text/vision attachments.
* **Frontend shell:** persisted `appMode` (`mothership.appMode`), extended drawers with `document`, derived `codeSessions`/`chatSessions`, added repo-free `createChatSession()`, synced selection/mode without workspace refresh overwriting Chat Mode, added LeftSidebar Code/Chat switcher below Automations, `+ New chat`/Chat Sessions list, Chat Mode StatusBar/TopBar states, `ChatModeWelcome`, `Export .md` transcript download, docked `DocumentDrawer` (`440px` on `lg+`), per-session Document Canvas drafts with safe `.md` filenames, and `Send to Document` on assistant replies and Markdown code blocks. Chat Mode composer hides coding mode/permission controls, disables `@`/`#`/`!`, offers only `/compact`/`/clear`, and keeps attachments/provider/model/effort/send.
* Updated `PRD.md`, `ARCHITECTURE.md`, `DESIGN.md`, `docs/DATABASE.md`, `docs/API.md`, `PLAN.md` (G9 `[x]`, R3 still `[ ]`), migration/e2e tests, `chat-export.test.ts`, and `g9-ui.test.ts`.

### Isolated production browser verification (`NODE_ENV=production`)
Booted the production build behind `apps/server` at `http://127.0.0.1:4400` with an isolated SQLite/workspaces directory and a local mock OpenAI-compatible SSE provider at `http://127.0.0.1:4401` (no live `/workspaces`, production DB or external provider touched).

* **Zero-repository start:** Code Mode loaded with no repositories; the Code Mode / Chat Mode switcher rendered directly below `Automations /next`, and Chat Mode activated with `Start New Chat`.
* **Chat session/composer:** `+ New chat` created a Chat session; placeholder `Message the model…`, hint `/ commands · attach files or images`, no Build/Plan/Ask mode dropdown, no `VPS permission mode` selector, no `Workspace Jail`, no `@ files`/`# skills`/`! shell` hints, no `Changed files`/`DiffViewerCard`, and Document/Export controls present.
* **Live turn:** mock SSE stream showed the live activity indicator, updated `ContextRing` to `Context usage 1.1%`, recorded `324 tok/s` in the footer (`ready Chat Mode (no repo) 324 tok/s API OK Settings / About`), rendered user + assistant turns, and kept sticky auto-scroll at bottom (`bottomDistance: 0`, `scrollTop: 247`, `scrollHeight: 905`, `clientHeight: 658`).
* **Document Canvas:** assistant `Send to Document` opened the docked drawer (`position: static`, `width: 440px`, `height: 828px`, no overflow); `Preview` ↔ `Edit` worked; `PLAN.md` preset selected; footer `Copy` showed `Copied ✓`; Document `Export .md` downloaded `PLAN.md` (2,523 bytes).
* **Transcript export:** SubHeader `Export chat as Markdown` downloaded `Draft a PLAN.md for G9.md` (2,734 bytes) containing `Mode: Chat Mode`, `## You`, `## Mothership`, the user prompt and assistant response.
* **Responsive Dark/Light:** `1440×900` Dark/Light and `390×844` Dark/Light all had `scrollWidth === innerWidth` (1440/390) both before and with the Document Canvas open; 0 unexpected console errors, 0 exceptions, 0 CSP violations, 0 failed requests (2 expected anonymous `GET /api/v1/auth/me` 401 entries).
* **Code Mode regression:** after adding an isolated local repo/code-session fixture, Code Mode rendered `Build`, `Workspace Jail`, `Toggle VPS files drawer`, `Changed files`/DiffViewerCard, `g9-code` and `G9 Code session`.
* **Screenshots:** `/tmp/opencode/g9/shots/chat-mode-empty-1440-dark.png`, `chat-mode-response-1440-dark.png`, `chat-mode-1440-dark.png`, `chat-mode-1440-light.png`, `chat-mode-390-dark.png`, `chat-mode-390-light.png`, `code-mode-repo-1440-dark.png`.
* **Evidence:** `/tmp/opencode/g9/results.json`, `verify.log`, `setup.sh`, `mock-provider.mjs`, `seed-code.mjs`, `verify.mjs`, `downloads/PLAN.md`, `downloads/Draft a PLAN.md for G9.md`. Temporary app/mock servers were stopped and the headless browser closed.

### Verification (final, sequential)
| Command | Result |
| :--- | :--- |
| `pnpm format:check` | warns only on untouched operator `.impeccable/hook.cache.json` (exit 1; cache left untouched) |
| `pnpm format:check '!.impeccable/hook.cache.json'` | `All matched files use Prettier code style!` (exit 0) |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm test` | **523 web passed (40 files) + 447 server passed (28 files)** |
| `pnpm --filter @mothership/server test:e2e` | **79 passed (1 file)** |
| `pnpm -r build` | clean; production output includes `apps/web/dist/theme.js` |
| `git diff --check` | clean |

* **Total automated tests:** **1,049** (523 web + 447 server + 79 E2E).
* All changes remain unstaged and uncommitted for review; no new npm packages, configuration, infrastructure or operator files were modified. `PLAN.md` G9 is marked `[x]`; **R3 remains unchecked**.

---

## 71. Security A — Git trust boundary, canonical repository identity and credential hardening (18 Dec 2026)

### Audit findings verified
* **SEC-01 (trusted Git configuration):** the H1 preflight cached approval by `.git/config` mtime/size, could follow untrusted `include.path`, did not fail closed on `.git` files/symlinks, bare-repository markers, linked-worktree metadata, alternates or metadata symlinks, and exposed the offending config key in a suggested shell command.
* **SEC-02 (canonical repository identity):** shipping verified the GitHub API target from `workspaces.repo_url` but pushed through mutable workspace `origin` configuration; production preflight also accepted local paths/file URLs, so a workspace-controlled remote could redirect the reviewed commit or PR target.
* **SEC-07 (credential and error safety):** the PAT was passed in Git argv via `-c http.https://github.com/.extraheader=Authorization: Basic …`; raw Git stderr/command text could reach `UPSTREAM_ERROR` messages.

### Corrections implemented
* **SEC-01 — `apps/server/src/services/git.service.ts`:**
  * Removed timestamp/size authorization caching entirely. Every server-side Git helper (`runGit`, `runGitRaw`, `runGitBuffer`) runs a fresh metadata + local-config preflight on each call.
  * Fails closed on `.git` file/symlink, bare-repository markers at workspace root, `commondir`, `config.worktree`, object alternates, symlinks in `HEAD`/`index`/`refs`/`objects`/`logs`, unreadable or oversized config, and unexpected metadata types.
  * Reads local config with `git config --file <verified-config> --no-includes --list -z` from a neutral cwd, so untrusted `include.path` is never followed. Blocked keys include filters, textconv/external diff, merge drivers, credential helpers, includes, URL rewrites, HTTP/proxy, protocols, submodules, signing, aliases, editors/pagers, `extensions.*`, `core.worktree`, `core.bare=true`, `core.alternateRefsCommand` and remote upload/receive-pack overrides.
  * Preserved command-line hardening on every call: `core.hooksPath=/dev/null`, `core.fsmonitor=false`, `credential.helper=`, disabled commit/tag/push signing, `protocol.ext.allow=never`, `core.sshCommand=/bin/false`; environment remains allowlisted with global/system config disabled and prompts disabled.
  * Errors no longer interpolate the offending key or suggest a shell command; they return safe `stage`, `classification` and `retryable` fields.
* **SEC-02 — `git.service.ts`, `diff.service.ts`, `routes/workspaces.routes.ts`:**
  * Added one canonical GitHub parser (`owner/name`, case-insensitive identity key, canonical HTTPS clone URL) from trusted workspace `repo_url`; workspace creation stores/uses the canonical URL.
  * Clone uses the canonical HTTPS URL, verifies canonical `origin` after clone, and allows a local bare fixture only through an explicit dependency-injected command-line URL rewrite.
  * Shipping validates the workspace's Git config before any mutation/recovery: exactly one remote (`origin`), one fetch URL, no divergent/multiple push URL, and every URL must resolve to the approved GitHub repository. Extra remotes, ambiguous URLs and local/file remotes fail closed.
  * Remote verification (`ls-remote`), initial push, retry/re-push and reconciliation all pass the explicit approved remote URL (never `origin` from mutable config); PR creation and URL validation use the same canonical `owner/name`. Pending recovery state records the canonical repository key.
  * Preserved verified commit SHA, original reviewed HEAD, snapshot binding, unknown/confirmed/conflicted recovery semantics, terminal conflict handling and no-force-push rules.
* **SEC-07 — `git.service.ts`, `diff.service.ts`:**
  * Removed `githubAuthConfigArg` and all `-c http…extraheader` / PAT-in-argv usage.
  * Authenticated Git calls use a short-lived `GIT_ASKPASS` helper created in a private `0700` temp directory (script contains no secret) plus a child-only token environment variable; the helper directory is removed in `finally`. No PAT is written to Git config, remote URLs, repository files, logs or tool output.
  * `runGit` failures return only allowlisted diagnostics (`stage`, `operation`, `classification`, `exit_code`, `retryable`); raw stderr, command lines, remote URLs and credentials are never returned. Ship/review errors remain wrapped in safe stage details.
* **Regression coverage:**
  * `git-hardening.test.ts` (21): normal operations, planted hooks/config, all helper preflights, immediate config revalidation, include FIFO non-following, unreadable config, metadata layouts/symlinks, bare-root fail-closed, canonical URL parsing, remote consistency/ambiguity, local-fixture-only transport, clone fixture workflow, askpass argv-free auth and sanitized failure diagnostics.
  * `ship.service.test.ts` (56): existing snapshot/rollback/idempotency/recovery suites preserved, plus mismatched/inconsistent/multiple remote refusal before mutation, no local transport without dependency injection, and credential-free ship argv.
  * `ship-persistence.test.ts` (7), `diff.service.test.ts` (16), `files.service.test.ts` (14), and full E2E (79) preserve legitimate clone, preview, discard and shipping/recovery behavior.
* **Synthetic credential verification:** a fake `git` executable captured subprocess argv, askpass script content, username and password output. Argv contained no PAT, no base64 `x-access-token` value, no `Authorization`/`extraheader`; askpass script contained no PAT and was deleted after the call; username was `x-access-token` and password was the synthetic PAT. A separate failure test emitted sentinel stderr + PAT + remote URL and confirmed the returned error contained none of them and only allowlisted diagnostics. A local `git credential fill` check with the same askpass pattern returned the synthetic username/password. No real GitHub or production credentials were contacted.

### Remaining limitations and approval-required architecture proposal
* Workspace `.git` remains on the shared `mothership_workspaces` volume and is writable by the runner shell when shell execution is enabled. The metadata/config preflight is not atomic with the Git call, so a concurrent metadata rewrite race remains; command-line hardening, explicit canonical remote URLs and argv-free askpass reduce impact but do not provide full Git isolation.
* **Proposed architecture change (not implemented; requires approval):** create an application-owned Git metadata boundary inaccessible to the runner (for example a separate `mothership_git` volume mounted read-write only in the app container, with server Git operations using app-owned `--git-dir`/worktree or a dedicated trusted Git service, while the runner gets only the worktree or a read-only `.git` view). This requires Docker Compose/volume/mount/UID changes and changes the agent shell's Git capability; it was not implemented in Security A.

### Verification (final, sequential)
| Command | Result |
| :--- | :--- |
| `pnpm format:check` | warns only on untouched operator `.impeccable/hook.cache.json` (exit 1; cache left untouched) |
| `pnpm format:check '!.impeccable/hook.cache.json'` | `All matched files use Prettier code style!` (exit 0) |
| `pnpm -r typecheck` | clean |
| `pnpm lint` | clean |
| `pnpm test` | **523 web passed (40 files) + 472 server passed (29 files)** |
| `pnpm --filter @mothership/server test:e2e` | **79 passed (1 file)** |
| `pnpm -r build` | clean |
| `git diff --check` | clean |

* **Focused Security A suites:** **100 passed** (`git-hardening` 21, `ship.service` 56, `ship-persistence` 7, `diff.service` 16); **113 passed** including `files.service` (14).
* **Total automated tests:** **1,074** (523 web + 472 server + 79 E2E).
* All changes remain unstaged and uncommitted for independent review; no new npm packages, schema changes, migrations, lockfile changes or operator files were modified. `PLAN.md` checkbox states were not changed; **R3 remains unchecked**.

### Security A follow-up — independent review corrections A-R1 through A-R7 (18 Dec 2026)

* **Baseline correction (A-R7):** the previous report combined an earlier 113-test targeted run (20 hardening + 56 shipping + 7 persistence + 16 diff + 14 files) with a later 100-test focused run (21 hardening + 56 shipping + 7 persistence + 16 diff). This follow-up records one measured five-suite invocation below.
* **A-R1 explicit Git execution context:** `git.service.ts` now has explicit workspace, isolated scratch and clone-staging contexts. Workspace contexts require a validated checkout and pin `GIT_DIR`/`GIT_WORK_TREE`; missing metadata fails closed with `metadata_missing`; scratch/clone contexts reject repository markers and set `GIT_CEILING_DIRECTORIES` to prevent parent repository discovery. Every production `runGit`/`runGitRaw`/`runGitBuffer` call uses an explicit context; `diffFromCapturedContent` uses the scratch context and `cloneRepository` uses the clone-staging context.
* **A-R2 complete metadata/config validation:** replaced silent depth-limited symlink checks with explicit supported layouts and fail-closed bounded traversals (`refs`, `logs`, `hooks`, `info`, `branches`, object fanout/`info`/`pack`, top-level metadata types). Traversal depth/count limits now throw `metadata_unreadable` instead of accepting unchecked metadata; object fanout contents are treated as opaque content-addressed data to avoid rescanning repository history. Added Git-semantics boolean parsing (`true/yes/on/1`, `false/no/off/0`, explicit empty vs implicit true, invalid fail-closed) for `core.bare` and publishing settings. Config remains read with `--file ... --no-includes` and no timestamp/size authorization cache.
* **A-R3 single-ref reviewed publishing:** every push (initial and recovery re-push) passes `--no-follow-tags --recurse-submodules=no` with only `${commitSha}:refs/heads/${branch}` and never force. Hardening args set `push.followTags=false`, `push.recurseSubmodules=no` and `http.followRedirects=false`; incompatible publishing config (`push.followTags`, `push.recurseSubmodules`, `remote.*.push`, `remote.*.tagOpt`, `remote.*.mirror`, `remote.pushDefault`, `branch.*.pushRemote`) is rejected before mutation. Local fixture tests assert only the intended destination branch changes while existing branches/tags remain unchanged.
* **A-R4 credential destination and redirect policy:** `GitCredential` validates the exact remote argument against the approved canonical GitHub HTTPS destination (local path/file only when `allowLocalTransport` is set by dependency-injected tests); unexpected/other URL-like arguments are refused. Askpass answers only approved GitHub HTTPS username/password prompts and exits nonzero for unexpected prompts. Authenticated Git calls set `http.followRedirects=false`; GitHub API calls use `fetch(..., { redirect: 'error' })`. Temporary askpass cleanup is tested on success, failure, timeout and abort.
* **A-R5 consistent canonical identity and PR URL validation:** canonical parser is idempotent across canonical/clone URL forms, preserves case-insensitive identity comparison and rejects repeated `.git` suffixes/invalid identities. Added one shared `validateGitHubPullRequestUrl` requiring approved HTTPS origin, exact repository, `/pull/<positive number>` path and matching positive PR number. Applied to PR creation, reconciliation, conflict responses, recovered records and `GET /workspaces/:id/prs` mapping; unvalidated upstream URLs are never returned.
* **A-R6 atomic clone ownership and cleanup:** `cloneRepository` clones into an operation-owned `.clone-*` staging directory under the destination parent, validates metadata/remote and detects the default branch there, then publishes with one atomic rename. Cleanup removes only that staging directory and never an existing `localPath`. Concurrent same-slug clones yield exactly one winner and one `CONFLICT`; existing workspaces remain untouched; failed clones clean only their staging directory.
* **A-R7 documentation:** `docs/SECURITY.md` updated to state only implemented guarantees and explicit residual limitations: no complete Git metadata isolation, no atomic protection against concurrent metadata mutation, no complete credential isolation without runtime validation, and no complete host resource starvation prevention. The architecture proposal remains an unimplemented approval-required proposal.
* **Measured five-suite invocation:** `git-hardening.test.ts` **33**, `ship.service.test.ts` **60**, `ship-persistence.test.ts` **8**, `diff.service.test.ts` **16**, `files.service.test.ts` **14** = **131 passed** in one invocation (`/tmp/opencode/security-a/five-suite-final.log`).
* **Intermittent SQLite lock evidence:** one repeat of the five-suite invocation failed before tests in `ship-persistence.test.ts` with `SqliteError: database is locked` during `runMigrations` (`/tmp/opencode/security-a/five-repeat-2.log`); the subsequent clean five-suite run and the full `pnpm test` passed with no lock failure. No database settings or unrelated tests were changed.
* **Full verification (final, sequential):**
  * `pnpm format:check` — exit 1 only on untouched operator `.impeccable/hook.cache.json`
  * `pnpm format:check '!.impeccable/hook.cache.json'` — passed
  * `pnpm -r typecheck` — passed
  * `pnpm lint` — passed
  * `pnpm test` — **523 web passed (40 files) + 489 server passed (29 files)**
  * `pnpm --filter @mothership/server test:e2e` — **79 passed (1 file)**
  * `pnpm -r build` — passed
  * `git diff --check` — passed
  * **Total automated tests:** **1,091** (523 web + 489 server + 79 E2E).
* All changes remain unstaged and uncommitted for independent review; no new dependencies, schema/migration changes, Docker/Compose/Caddy/environment changes, staging/commit/push/deployment or Security B work. `PLAN.md` checkbox states were not changed; **R3 remains unchecked**.

### Security A follow-up — independent review corrections A-R8 through A-R11 (18 Dec 2026)

* **A-R8 bounded metadata directory inspection:** replaced `readdir` materialization with incremental `fs.promises.opendir` iteration. Entry budgets are enforced inside the iteration loop, over-budget directories stop immediately, and directory handles close on normal completion, validation rejection and filesystem errors. Depth limits remain fail-closed. Deterministic tests cover exact-limit acceptance, next-entry exhaustion, handle closure on success/rejection, valid standard repositories, existing metadata rejection and depth-limit rejection. Loose object fanout directories remain opaque content-addressed data and are not rescanned or fully validated; this is bounded metadata inspection, not complete object-store validation or atomic protection from concurrent mutation.
* **A-R9 exact remote reference reconciliation:** `remoteBranchSha` now validates the complete `git ls-remote` response: a successful empty response is absence; exactly one `<40/64-hex object-id>\trefs/heads/<branch>` record is required. Malformed, unexpected, duplicate, all-zero or ambiguous responses throw and `resolveRemoteOutcome` maps them to `unknown`, preserving the local commit, branch and recovery identity and preventing rollback, automatic publishing or PR creation from ambiguous evidence. Tests cover valid 40/64-hex matches/differences/absence, malformed/unexpected/duplicate/ambiguous responses and ship-level unknown preservation. Existing push recovery, timeout, restart and terminal conflict tests remain intact.
* **A-R10 fail-closed PR reconciliation:** `findOpenPullRequest` now validates runtime response shape and requires an array; only a successfully validated empty array authorizes creation. Non-empty lookups must contain exactly one entry with positive integer PR number, exact canonical repository-aware URL, supported head commit SHA, expected head branch and repository, and expected base branch and repository. Missing, malformed, conflicting or ambiguous lookups return safe retryable `UPSTREAM_ERROR` without echoing upstream URLs/bodies and preserve recovery. Confirmed matching PRs reconcile with zero creation attempts; confirmed different commits retain non-retryable `CONFLICT`. Tests assert lookup/create call counts for valid empty creation, matching reconciliation, different-commit conflict, missing URL/number/head, malformed shape, conflicting repository/head/base, ambiguous responses and recovery after an incomplete response.
* **A-R11 clone ownership through database registration:** clone now creates an exclusive destination reservation (`mkdir`) after staging, verifies reservation/checkout device+inode ownership and publishes by atomic rename, preventing replacement of pre-existing empty or populated directories. `cloneRepository` returns an ownership proof; route registration cleanup uses `cleanupOwnedClone` and removes a destination only when its device/inode identity still matches the failed operation. Unique constraints are distinguished from other database/registration failures; all registration errors return sanitized `CONFLICT`/`INTERNAL_ERROR` responses with no raw SQLite/filesystem messages or credentials. New route-level integration tests (`workspaces.routes.test.ts`, 7 cases) cover existing empty/populated directories, concurrent same-slug creation, one winner/one conflict, successful workspace preservation, non-unique registration failure cleanup, uniqueness conflict cleanup, destination ownership replacement preservation, soft-delete slug reservation, no credential/raw diagnostic disclosure and no abandoned operation-owned artifacts.
* **Credential contract and runtime verification:** production authenticated Git calls now require an explicit `remoteUrl` on `GitCredential`; authorization is never inferred from a URL found in argv. Explicit dependency-injected local test transports remain supported. Because the hardened runtime mounts `/tmp` noexec, the transient `GIT_ASKPASS` helper is created in a private `0700` directory on the app-only data volume (falling back to OS temp only for isolated unit fixtures without a data directory). An isolated disposable container using the existing local `mothership-code:local` image (`--read-only`, `--network none`, non-root `10001:10001`, `--cap-drop ALL`, `no-new-privileges`, `/tmp` noexec tmpfs, disposable `/app/data` bind mount) verified synthetic-credential askpass execution, GitHub prompt binding, unexpected-prompt refusal, `0700` permissions and cleanup. The initial `/tmp` attempt failed with `EACCES` because of tmpfs noexec and motivated the data-volume helper root. No production containers, volumes, deployment configuration or real credentials were accessed.
* **Focused suites:** existing five suites measured together: `git-hardening.test.ts` **37**, `ship.service.test.ts` **71**, `ship-persistence.test.ts` **8**, `diff.service.test.ts` **16**, `files.service.test.ts` **14** = **146 passed**; new route-level `workspaces.routes.test.ts` **7 passed**; combined six-suite invocation **153 passed** (`/tmp/opencode/security-a/six-suite-final.log`).
* **Final full gate:** `pnpm format:check` exit 1 only on untouched operator `.impeccable/hook.cache.json`; scoped format check passed; `pnpm -r typecheck`, `pnpm lint`, `pnpm -r build`, `git diff --check` passed; `pnpm --filter @mothership/server test:e2e` **79 passed (1 file)**. The first final `pnpm test` run hit an intermittent SQLite migration lock in `ship-persistence.test.ts` (`SqliteError: database is locked`, `/tmp/opencode/security-a/gate-final-ar8-11/test.log`); the immediate rerun passed with **523 web passed (40 files) + 511 server passed (30 files)** (`/tmp/opencode/security-a/test-rerun-after-lock.log`). Total **1,113** tests. Historical intermittent SQLite migration lock evidence also remains `/tmp/opencode/security-a/five-repeat-2.log`; no database settings or unrelated tests were changed.
* All changes remain unstaged and uncommitted for independent review; no new dependencies, schema/migrations, Docker/Compose/Caddy/environment changes, staging/commit/push/deployment, metadata-volume architecture or Security B work. `PLAN.md` was not modified; **R3 remains unchecked**.

### Security A follow-up — focused corrections A-R12 and A-R13 (18 Dec 2026)

* **A-R12 — consistent shipping evidence validation:**
  * **Remote reference grammar:** `parseRemoteReferenceOutput` now distinguishes genuinely empty stdout (absence) from malformed output. It accepts exactly one `<object-id>\trefs/heads/<branch>` record, optionally terminated by one LF or CRLF (or no trailing newline), and rejects leading/trailing blank records, multiple line endings, duplicates, extra fields, wrong refs, malformed IDs and all-zero IDs. Rejected responses become `unknown` in `resolveRemoteOutcome`, preserving local commit, branch, pending recovery identity and preventing rollback, automatic re-push or PR creation.
  * **Shared object-ID validator:** added typed `parseGitObjectId` in `git.service.ts`, used by remote-reference parsing, remote outcome comparison, PR lookup and PR creation. It accepts 40/64 hex case-insensitively, normalizes case, rejects missing/malformed/all-zero values, and does not claim repository-wide SHA-256 snapshot/blob support.
  * **Shared PR identity validation:** `validatePullRequestIdentity` validates runtime PR lookup and creation payloads for positive number, canonical repository-aware URL, supported non-zero head SHA, expected head branch/repository and expected base branch/repository, returning only trusted canonical fields. Lookup conflicts remain non-retryable only for a valid different commit; malformed/all-zero/ambiguous evidence is retryable `UPSTREAM_ERROR`. Incomplete/inconsistent creation evidence preserves the pushed commit and pending `pull_requests` row; retries reconcile first and do not create another PR until a verified empty lookup authorizes creation.
  * **Measured scenarios:** valid creation → lookup 1, create 1, one DB row with PR #11 and matching commit; matching existing PR → lookup 1, create 0, reconciled true; incomplete creation evidence → create 1, pending row `pr_number=NULL/pr_url=NULL`, retry reconciles with lookup 1/create 0, one commit retained; blank/malformed remote evidence → `unknown` with branch/commit/pending state preserved and only one push attempted; all-zero PR head → retryable `UPSTREAM_ERROR`, zero creation attempts.
* **A-R13 — fail-closed credential helper storage and application-integrated runtime verification:**
  * `credentialHelperRoot` no longer falls back to `os.tmpdir()`. It requires `config.dataDir` to be a real, non-symlink, accessible writable/executable directory, rejects workspace-shared, `/cache` and filesystem-root locations, and otherwise returns a sanitized `UPSTREAM_ERROR` with `stage: git`, `operation: auth`, `classification: credential_transport`, `exit_code: null`, `retryable: true`.
  * Helper directories/files are explicitly `0700` under the approved data directory; cleanup errors are swallowed without exposing credentials, raw diagnostics or internal paths. Unit tests cover normal data directory, missing directory, invalid directory type, inside-workspaces directory, unavailable directory, and cleanup after success/failure/timeout/abort.
  * **Earlier standalone container evidence scope:** the previous `runtime-askpass-check2.cjs` verified only a duplicated standalone askpass implementation inside the hardened container; it was partial evidence and not an application integration test.
  * **Application-integrated runtime verification:** built a temporary harness outside the repository at `/tmp/opencode/security-a-final/runtime-harness-entry.ts` using esbuild from the current working-tree `config.ts` and `git.service.ts`, producing `/tmp/opencode/security-a-final/runtime-harness.mjs`. Source/bundle hashes: `git.service.ts` `6eddadfd200874259f513f9fdc97fdc7cc9989261962f15e4ac8f6e52c660e9e`, `diff.service.ts` `1d7a92859a0ea8b7ecda585585694853dbc6fc5085bbbe8633e512f04c028376`, harness entry `e053ee4116abd46e8665b7cd5c47b25e49b0a43cd2235ba1917c776b308b465e`, bundled harness `1648d0d4c2c04d6eb24d5e54b9b2206d57dd9c0e7e352792112edc5482297340`. Executed the bundled current implementation in an isolated disposable container from existing local `mothership-code:local` with `--read-only`, `--tmpfs /tmp:mode=1777` (noexec), `--user 10001:10001`, `--cap-drop ALL`, `--security-opt no-new-privileges:true`, `--network none`, `--add-host github.com:127.0.0.1`, and a disposable writable `/app/data` bind mount. The harness ran a local HTTPS Git fixture on loopback port 443 with synthetic Basic auth and `git update-server-info` dumb-HTTP refs. Result JSON (`/tmp/opencode/security-a-final/runtime-harness-output.log`): `ok: true`; authenticated `ls-remote` succeeded with 2 authenticated requests; actual helper observed under `/app/data/.git-auth-*` with directory and helper modes `700`; helper artifacts removed after success; unexpected prompt refused with sanitized `UPSTREAM_ERROR` (`classification: exit`, zero authenticated requests, helper removed); invalid `/app/data/not-a-directory` failed with `classification: credential_transport`, zero Git requests and no helper artifacts. No production containers, volumes, deployment config, external network or real credentials were accessed.
* **Six focused suites together:** `git-hardening.test.ts` **41**, `ship.service.test.ts` **76**, `ship-persistence.test.ts` **8**, `diff.service.test.ts` **16**, `files.service.test.ts` **14**, `workspaces.routes.test.ts` **7** = **162 passed** (`/tmp/opencode/security-a-final/gate/six-suite.log`).
* **Final full gate:** `pnpm format:check` exit 1 only on untouched operator `.impeccable/hook.cache.json`; scoped format check passed; `pnpm -r typecheck`, `pnpm lint`, `pnpm -r build`, `git diff --check` passed; `pnpm test` **523 web passed (40 files) + 520 server passed (30 files)**; `pnpm --filter @mothership/server test:e2e` **79 passed (1 file)**. Total **1,122** tests (`/tmp/opencode/security-a-final/gate-final/`). No intermittent SQLite lock occurred in this final gate; earlier evidence remains preserved in `/tmp/opencode/security-a/gate-final-ar8-11/test.log` and `/tmp/opencode/security-a/five-repeat-2.log`.
* All changes remain unstaged and uncommitted for independent review; no new dependencies, lockfile/schema/migration changes, Dockerfile/Compose/Caddy/environment edits, staging/commit/push/deployment, metadata-volume architecture or Security B work. `PLAN.md` was not modified; **R3 remains unchecked**.

## 72. Security B1 — `write_file` containment (18 Dec 2026)

* **Baseline and scope:** Security A was committed locally on `main` as `288271dc9b9b03bc6844b741aa42c683b8fcd40a0754b6c98c996da8ea43c1b3` (parent `e6f36b8b67f27f54910210e452ebc8f796240a513a14262f703fc43f3af315ee`) with the exact requested message; nothing was pushed. Security B1 is implementation/verification only and remains unstaged and uncommitted. No broader read-path hardening, auth/provider changes, runner architecture changes, Git metadata storage, Docker/Compose/Caddy edits, package installs, schema/migrations or external/production operations were started. `PLAN.md` was not modified and **R3 remains unchecked**.
* **Implemented write path:** `apps/server/src/agent/tools/write-file.ts` now uses a dedicated containment path:
  * Resolves configured roots through the shared `allowedRoots` helper (exported from `sandbox-core.ts`/`sandbox.ts`), requires an accessible real root, checks lexical and canonical containment, and rejects `.git`/`.env` protected segments before filesystem lookup and again on the resolved canonical target. `.env.example`/`.env.sample` remain allowed.
  * Opens the root and walks parent components with `O_DIRECTORY | O_NOFOLLOW`, anchoring each child through `/proc/self/fd/<parent-fd>/<name>` to the validated directory descriptor rather than re-traversing a mutable pathname. Intermediate symlinks and non-directories are rejected; missing parents never auto-create directories.
  * Classifies the final entry with `lstat` (non-following) under the open parent: only verified `ENOENT` is treated as a new file; symlinks (including dangling), directories, FIFOs/special entries and multi-link files (`nlink > 1`) are refused.
  * Creates new files with atomic `O_CREAT | O_EXCL | O_NOFOLLOW` (mode `0666` subject to umask); a concurrent symlink/file plant fails closed with no follow/overwrite. Existing regular files open with `O_NOFOLLOW | O_NONBLOCK` and no `O_TRUNC`; the opened handle is validated with `fstat` for regular type, single link and matching device/inode identity before truncation and full-buffer positional writes. Existing file permissions and UTF-8 byte counts are preserved.
  * Maps filesystem failures to sanitized tool errors without raw absolute paths or errno diagnostics; best-effort cleanup removes a failed newly created file only when its device/inode still matches.
* **Regression coverage:** new `apps/server/src/agent/tools/__tests__/write-containment.test.ts` has **20 passing cases**: UTF-8/Unicode content and byte counts, shorter/empty updates, executable-mode preservation, `read_only` refusal and env templates; protected `.git`/`.env` and nested paths; dangling/existing/final and parent symlinks; multi-link files and directories; FIFO special entries; missing/invalid/unavailable roots and sanitized permission errors including locked existing-file preservation; deterministic concurrent destination symlink/regular-file planting, destination inode swap and parent-directory pathname swap; failed-create cleanup. Fixtures use only disposable temporary directories/sentinels; no real workspace, environment file or credential was read.
* **Protection-neutralization mutation checks (all restored):** original `write-file.ts` SHA-256 `c06b79d90ee3e5cafe66ff13e3fdd8f0a08fe904bfdaf94e565a041de668be50` was backed up outside the repo and restored byte-for-byte after each check (hash verified equal after every restore):
  * **M1 — disabled multi-link checks** (both `nlink !== 1` guards neutralized): focused suite failed **2 of 20** (protected hard-link and multi-link cases) (`/tmp/opencode/security-b1/mutations/mutation1-hardlink.log`).
  * **M2 — removed `O_EXCL` and `O_NOFOLLOW` from creation flags:** focused suite failed **4 of 20** (destination symlink/regular-file race, parent swap and failed-create cleanup cases) (`/tmp/opencode/security-b1/mutations/mutation2-exclusive-nofollow.log`).
  * **M3 — disabled destination device/inode identity check:** focused suite failed **1 of 20** (destination inode swap race) (`/tmp/opencode/security-b1/mutations/mutation3-destination-identity.log`).
  * **Restored run:** **20 passed** (`/tmp/opencode/security-b1/mutations/restored.log`); final `write-file.ts` SHA-256 `c06b79d90ee3e5cafe66ff13e3fdd8f0a08fe904bfdaf94e565a041de668be50`, test file SHA-256 `36836e632904b6b5c5272865c9b0016232852c1a39326f516ea8a5bbfa4255dd`.
* **Focused suites together:** `write-containment.test.ts` **20**, `tools.test.ts` **45**, `sandbox.test.ts` **55**, `files.service.test.ts` **14** = **134 passed** (`/tmp/opencode/security-b1/focused.log`).
* **Full verification (final, sequential):** `pnpm format:check` exited 1 only on the untouched pre-existing operator `.impeccable/hook.cache.json`; `pnpm format:check '!.impeccable/hook.cache.json'` passed; `pnpm -r typecheck`, `pnpm lint`, `pnpm -r build` and `git diff --check` passed; `pnpm test` passed with **523 web passed (40 files) + 540 server passed (31 files)**; `pnpm --filter @mothership/server test:e2e` passed with **79 passed (1 file)**. Total **1,142** automated tests (`/tmp/opencode/security-b1/gate/`). No SQLite lock occurred in this gate; earlier Security A lock evidence remains preserved under `/tmp/opencode/security-a/`.
* **Residual limitations:** `write_file` containment relies on Linux `/proc/self/fd` and `O_NOFOLLOW`/`O_DIRECTORY`; it does not convert read tools, the VPS Files preview or shell execution to this path, and it is not complete filesystem isolation. A process sharing workspace write access can still mutate/rename files before or after the write or replace the workspace root pathname before it is opened; anchoring prevents a parent-path swap after the parent descriptor is open from redirecting the final write. Legitimate files with `nlink > 1` are refused. This does not replace C2 runner isolation or the unimplemented app-owned Git metadata volume.
* **Final state:** Security A local commit only on `main`, no push/tag/PR; all Security B1 changes unstaged and uncommitted; index expected empty; operator-owned `AGENTS.md`, `.cursor/`, `.kiro/`, `CLAUDE.md` untouched; `.env.example`/`docker-compose.yml` untouched since the Security A commit; `PLAN.md` unchanged and **R3 unchecked**.

### Security B1 follow-up — independent review corrections B1-R1 through B1-R3 (18 Dec 2026)

* **Baseline/scope:** HEAD remains the accepted local Security A commit `288271dc9b9b03bc6844b741aa42c683b8fcd40a0754b6c98c996da8ea43c1b3`; Security B1 corrections remain unstaged and uncommitted. No new dependencies, schema/migrations, Docker/Compose/Caddy changes, authentication/provider controls, Git metadata storage, pushes or external operations were introduced. `PLAN.md` was not modified; **R3 remains unchecked**.
* **B1-R1 root cause and correction:** the previous implementation selected `ctx.workspaceRoot`, called `fs.realpath()` on it and opened that result, which established existence but not that the directory was the application-authorized `${config.workspacesDir}/${workspaceSlug}` workspace. A symlink or replacement at the workspace-root pathname could redirect the root before acquisition. `write-file.ts` now requires a valid server-authorized `workspaceSlug` and requires `ctx.workspaceRoot` to be absolute and resolve lexically to `${config.workspacesDir}/${slug}`. It opens the configured workspaces root with `O_DIRECTORY | O_NOFOLLOW`, validates `lstat`/`fstat` device+inode identity for that root, validates direct and descriptor-anchored `lstat` entries for the slug child, opens the slug child through the trusted root descriptor with `O_DIRECTORY | O_NOFOLLOW`, and compares the acquired workspace handle's `fstat` identity against both trusted entries before using that handle for parent traversal. Missing, inaccessible, non-directory, symbolic-link, contradictory-path/slug and identity-mismatched roots fail closed before mutation with sanitized `SANDBOX_VIOLATION` results and no unresolved-lexical fallback. Explicitly provisioned elevated roots use their own operator-configured root identity check; unavailable elevated modes were not enabled. The documented distinction between protecting an opened directory from pathname redirection and preventing another process from later moving/replacing it on the shared workspace volume is preserved in `docs/SECURITY.md` §3.9.
* **B1-R2 root cause and correction:** the previous `removeCreatedFile()` did a pathname `lstat` identity comparison and then a separate pathname `fs.unlink()`. A replacement entry between those calls could be deleted. Node.js 22 exposes no ownership-safe unlink-by-handle primitive, so the pathname deletion cleanup was removed. Failed creation after exclusive `open` now preserves the artifact (which may be empty or partially written), reports a sanitized error explicitly stating that a newly created file may remain because ownership-safe cleanup is unavailable, and closes the file handle on every exit path (including when close itself fails). No recursive/force deletion or pathname-based cleanup remains. The previous B1 test expectation that a failed create is removed was deliberately changed to expect the empty artifact to remain (`leaves a failed newly created file in place instead of deleting by pathname`); this is stronger data-integrity protection because it never deletes an unrelated replacement entry, at the cost of a recoverable empty/partial artifact. New behavioral coverage verifies failure during creation open, handle validation, partial content writing, close failure and a deterministic ownership-change case where an unrelated replacement entry and its filesystem identity remain intact while no `unlink` is attempted and the failed handle is closed.
* **B1-R3 root cause and correction:** the original M2 mutation result was not behavioral evidence. The old `interceptOpen` predicate required `O_EXCL`, so removing `O_EXCL` prevented the fixture action from executing and all four recorded failures were only `expect(triggered()).toBe(true)` at the interception assertion. The old log is preserved at `/tmp/opencode/security-b1/mutations/mutation2-exclusive-nofollow.log` and is labelled **historical invalid/harness-only evidence** (not a security behavior result). The fixture now identifies the target final write open by path suffix plus `O_WRONLY` intent, independently of `O_EXCL`/`O_NOFOLLOW`; the test reaches its synchronization point in both normal and mutated implementations. In the corrected M2 run, the trigger assertions passed and the failures were observable filesystem outcomes: the planted symlink target sentinel became `race-write\ne-sentinel\n` instead of `outside-race-sentinel\n`, and the planted regular file became `race-write\ntinel\n` instead of `planted-sentinel\n`.
* **Corrected mutation evidence (new logs under `/tmp/opencode/security-b1-r/mutations/`; previous `/tmp/opencode/security-b1/mutations/` evidence preserved):** original `write-file.ts` SHA-256 before mutation `8786239aec9c3e9953729e74c3c12b434d2fbbfe0549d8910bb2fd04e44bf368`; restored byte-for-byte after every check with the same SHA-256 verified:
  * **M1 — disabled multi-link checks** (`nlink !== 1` guards neutralized): **2 failed | 31 passed** (protected hard-link and multi-link cases) (`mutation1-hardlink.log`).
  * **M2 — removed `O_EXCL` and `O_NOFOLLOW` from creation flags:** **2 failed | 31 passed**; fixture synchronization executed in both runs (trigger assertions passed at lines 488 and 510), and failures were the sentinel content assertions above (`mutation2-exclusive-nofollow.log`).
  * **M3 — disabled destination device/inode identity check:** **1 failed | 32 passed** (destination inode swap race) (`mutation3-destination-identity.log`).
  * **Restored run:** **33 passed** (`restored.log`); final `write-file.ts` SHA-256 `8786239aec9c3e9953729e74c3c12b434d2fbbfe0549d8910bb2fd04e44bf368`, final `write-containment.test.ts` SHA-256 `83aff9cb9a1d3ecfe0597c9656816e61663e63dd533ca0502bbcc61938256347`.
* **Regression coverage:** `write-containment.test.ts` now has **33 passing cases** (20 original B1 cases plus 13 B1-R1/R2 behavioral cases): 8 root-trust cases covering valid authorized writes, contradictory path/slug, missing/non-directory/inaccessible/symlink roots and deterministic identity swaps for existing updates and new creates; failed-create coverage for creation-open failure, handle-validation failure, partial write, close failure, empty-artifact preservation and deterministic ownership-change preservation. All new root tests use disposable synthetic directories/sentinels and run through `runTool`; rejected cases verify unchanged sentinel content, unchanged unrelated files, absence of unexpected entries and no mutation.
* **Before/after behavioral baseline:** running the new 33-case suite against the previous B1 `write-file.ts` (historical SHA-256 `c06b79d90ee3e5cafe66ff13e3fdd8f0a08fe904bfdaf94e565a041de668be50`, backed up outside the repo) failed **9 cases and passed 24** (`/tmp/opencode/security-b1-r/before-correction.log`): contradictory roots, symbolic-link root redirection, both workspace-root identity-swap races, failed-create artifact preservation and ownership-change preservation, handle-validation artifact preservation, partial-write artifact preservation and close-failure cleanup. The final implementation was restored byte-for-byte (`8786239aec9c3e9953729e74c3c12b434d2fbbfe0549d8910bb2fd04e44bf368`) and passes all **33** cases (`/tmp/opencode/security-b1-r/mutations/restored.log`).
* **Focused suites together:** `write-containment.test.ts` **33**, `tools.test.ts` **45**, `sandbox.test.ts` **55**, `files.service.test.ts` **14** = **147 passed** (`/tmp/opencode/security-b1-r/focused-final.log`).
* **Full verification (final, sequential):** `pnpm format:check` exited 1 only on the untouched pre-existing operator `.impeccable/hook.cache.json`; `pnpm format:check '!.impeccable/hook.cache.json'` passed; `pnpm -r typecheck`, `pnpm lint`, `pnpm -r build` and `git diff --check` passed; `pnpm test` passed with **523 web passed (40 files) + 553 server passed (31 files)**; `pnpm --filter @mothership/server test:e2e` passed with **79 passed (1 file)**. Total **1,155** automated tests (`/tmp/opencode/security-b1-r/gate/`). No SQLite lock occurred in this gate; earlier Security A lock evidence remains preserved under `/tmp/opencode/security-a/`.
* **Final state:** Security A local commit only on `main`, no push/tag/PR; all Security B1 corrections remain unstaged and uncommitted; index expected empty; operator-owned `AGENTS.md`, `.cursor/`, `.kiro/`, `CLAUDE.md` untouched; `.env.example`/`docker-compose.yml` untouched since the Security A commit; `PLAN.md` unchanged and **R3 unchecked**.

## 73. Security B2 — Filesystem read containment (18 Dec 2026)

* **Baseline/scope:** HEAD remains local Security A/B1 commits (`4a3eaca` on top of `288271d`); Security B2 changes remain unstaged and uncommitted. No `write_file` containment changes, Git publishing/askpass changes, authentication/session middleware changes, C2 runner architecture changes, Docker/Compose/Caddy edits, database schema/migrations, package/lockfile changes, frontend changes, operator-file changes or `PLAN.md` edits were made. **R3 remains unchecked.**
* **Confirmed root causes fixed:**
  * **Agent read tools:** `read_file` checked protected segments only against raw `args.path`, so internal symlinks to `.env`/`.git/config` bypassed it; `fs.stat` + pathname `createReadStream` accepted FIFOs/special files and left a check/open race; raw fs/stream errors could escape. `list_files` checked ignored segments only on children, not the resolved start path, followed pathname recursion, and threw raw errors on missing/non-directory starts. `search_code` did not block protected search roots before spawning `rg`, omitted `--with-filename` for single-file targets, and relied on fragile line-prefix filtering. `git_diff` could include tracked protected files such as a committed `.env`.
  * **Workspace readers/routes:** `listWorkspaceFiles` used `assertInsideWorkspaces(path.join(root, options.path))`, which allowed traversal/symlink escapes to sibling workspaces inside `WORKSPACES_DIR`, protected starts and raw filesystem errors. `readWorkspaceFile`/`readRepoInstructions` used pathname `lstat`/`stat` then plain `fs.open('r')` without non-blocking/no-follow handle validation. `readPlan`/`detectPlanMd` used sync `existsSync`/`realpathSync`/`statSync` then pathname reads, lacked consistent protected/workspace boundaries and leaked paths/raw error text. `captureReviewedFile` used pathname `stat` then unbounded `readFile` without descriptor `fstat` validation or allocation ceiling.
  * **Root trust/error sanitization:** `assertInsideRoot`/`resolveSandboxPath` accepted symlinked workspace roots (including sibling-workspace redirection), did not bind `workspaceRoot` to `workspaceSlug`/`config.workspacesDir` when a slug was present, and exposed absolute roots/resolved paths in `ApiError` messages/details; `agent/tools/index.ts` returned raw unexpected error messages.
* **Implementation summary:**
  * Added `apps/server/src/services/read-containment.ts`: shared protected-segment helpers, async/sync trusted root validation (real non-symlink root, `lstat`/`fstat` identity, slug binding to `${config.workspacesDir}/${slug}` when supplied, optional missing-root handling), canonical descriptor opening with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`, handle `fstat` regular/identity validation and `/proc/self/fd` actual-path containment/protected checks, strict no-symlink anchored `O_DIRECTORY | O_NOFOLLOW` traversal, bounded handle reads, and a shared synchronous bounded `PLAN.md` reader.
  * Hardened `sandbox-core.ts`/`sandbox.ts`: `assertInsideRoot` and `resolveSandboxPath` now validate real non-symlink roots with identity checks, reject symlinked target roots, sanitize messages/details, and the server wrapper binds `ctx.workspaceRoot` to `workspaceSlug` when present. `sandbox.test.ts` (no slug) and `diff.service.test.ts` (nested fixture root) remain supported; elevated roots retain separate bounds.
  * Agent tools: `read_file` uses canonical protected checks, non-blocking descriptor open, handle `fstat` validation and bounded line streaming from the opened handle with guaranteed close; internal non-protected symlinks remain allowed, while outside/sibling/dangling/protected-target symlinks are `SANDBOX_VIOLATION`; FIFOs/special files are refused without blocking. `list_files` rejects protected/symlink/missing/non-directory/special starts, hides protected children (`.env*` except templates) and `.git`/`node_modules`, and avoids following symlinked directories. `search_code` fails closed before spawn on protected/escaped search roots, always passes `--with-filename`, keeps ripgrep's default no-follow behavior, re-resolves and filters result paths against protected/containment rules, safely strips root prefixes and sanitizes errors. `git_diff` validates root trust and uses `--name-only -z` to filter protected paths before generating the diff. `agent/tools/index.ts` preserves Zod guidance but reduces unexpected errors to a safe generic message.
  * Workspace services/routes: `files.service.ts` enforces per-repository containment/protected starts/children, clean `NOT_FOUND`/`VALIDATION_ERROR`/`SANDBOX_VIOLATION` mapping, status-map fallback, strict all-symlink refusal with anchored descriptor traversal for `readWorkspaceFile`/`readRepoInstructions`, and preserves the 50 KB/500-line/NUL and 16 KB/200-line contracts. `plan.service.ts` and `git.service.ts` share `readPlanFileSync`, allowing only intra-repository non-protected `PLAN.md` symlinks, refusing outside/sibling/protected/directory/FIFO/>1 MB cases with non-blocking descriptor `fstat` validation and sanitized errors; `detectPlanMd` returns `false` on any invalid shape. `diff.service.ts` keeps intra-repo non-protected symlinks allowed, refuses outside/sibling/protected/non-regular entries with `SANDBOX_VIOLATION`/`CONFLICT`, reads via descriptor `fstat` validation and applies a 16 MB defensive ceiling. `workspaces.routes.ts` validates read-endpoint `local_path` against the stored slug and rejects symlink/contradictory roots; orchestrator/chat `/next` pass the slug into read helpers. During verification, the existing chat abort regression exposed a latent request-signal collection issue (dependent Request signals could be collected before client abort); `chat.routes.ts` now retains the active request signal until stream finish/abort/error so abort semantics remain deterministic. No auth/session middleware was modified.
* **Regression coverage:** new `read-containment.test.ts` **11 cases** (protected direct/nested/symlink targets across `read_file`, `list_files`, `search_code`, `git_diff`; internal symlink/template preservation; escape/sibling/dangling/FIFO refusals; deterministic symlink/FIFO swap races; bounded descriptor close; root symlink/contradictory/missing rejection); `files.service.test.ts` **19 cases** (+5: per-repo `listWorkspaceFiles`, protected starts/children, strict symlink/FIFO/root-symlink/race cases, sanitized errors); `plan-read.test.ts` **14 cases** (+4: FIFO, internal/outside/sibling/protected PLAN symlinks, `detectPlanMd` boundary parity, sync race); `diff.service.test.ts` **19 cases** (+3: symlink-root, symlink/FIFO races); `workspaces.routes.test.ts` **9 cases** (+2: HTTP `/files`, `/file`, `/plan`, `/diff` containment/sanitization). All fixtures use disposable temp directories and synthetic sentinels; FIFO tests complete in under 2 seconds; rejected cases verify sentinel preservation and sanitized errors.
* **Protection-neutralization mutation checks (logs under `/tmp/opencode/security-b2/mutations/`; restored byte-for-byte with SHA-256 matches):**
  * **M1 — removed `--with-filename` from `search_code`:** focused suite failed **1 of 11** (`filters protected lines and keeps filenames for single-file and directory searches`; single-file `.env.example` became `No matches found`) (`m1-search-with-filename.log`).
  * **M2 — replaced per-root `resolveSandboxPath` in `listWorkspaceFiles` with raw `path.resolve(rootPath, requested)`:** `files.service.test.ts` failed **1 of 19** (sibling traversal returned `../b2-files-sibling/secret.txt` instead of `SANDBOX_VIOLATION`) (`m2-list-workspace-containment.log`).
  * **M3 — neutralized final/opened regular-file and `readHandleBytes` `isFile` checks:** `files.service.test.ts` failed **2 of 19** (FIFO `readWorkspaceFile` returned empty preview instead of rejecting; FIFO `readRepoInstructions` returned an object instead of `null`) (`m3-regular-file-fifo-validation.log`).
  * **Hashes:** `search-code.ts` `707858c1a21ea22f244fdca23821c3d1e28ea5e21e1787462b27db946717df48`, `files.service.ts` `373c65c854b05d3d780ee6f4ae49ccb92f0901813dc9ea8ef3b340ef8c9cb914`, `read-containment.ts` `075de416cfade500d15c47adada5c997651158c3008d99fa989aadfee58d6121`; all restored hashes matched; restored focused run **30 passed** (`read-containment` 11 + `files.service` 19) (`restored.log`).
* **Focused suites together:** `read-containment.test.ts` **11**, `tools.test.ts` **45**, `sandbox.test.ts` **55**, `files.service.test.ts` **19**, `plan-read.test.ts` **14**, `diff.service.test.ts` **19**, `workspaces.routes.test.ts` **9**, `runner.test.ts` **12** = **184 passed** (`/tmp/opencode/security-b2/focused-final-2.log`).
* **Intermediate gate failures preserved:** the first full gate (`/tmp/opencode/security-b2/gate/`) recorded (1) one transient `ship-persistence.test.ts` commit failure, which passed 8/8 on isolated rerun (`/tmp/opencode/security-b2/ship-persistence-rerun.log`), and (2) the D6 cancellation E2E failure caused by the request-signal collection issue described above (`/tmp/opencode/security-b2/e2e-rerun2.log`); after retaining the request signal, the E2E suite passed **79/79** twice (`/tmp/opencode/security-b2/e2e-fixed-1.log`, `e2e-fixed-2.log`). No database settings or unrelated tests were changed.
* **Full verification (final, sequential):** `pnpm format:check` exited 1 only on the untouched pre-existing operator `.impeccable/hook.cache.json`; `pnpm format:check '!.impeccable/hook.cache.json'` passed; `pnpm -r typecheck`, `pnpm lint`, `pnpm -r build` and `git diff --check` passed; `pnpm test` passed with **523 web passed (40 files) + 578 server passed (32 files)**; `pnpm --filter @mothership/server test:e2e` passed with **79 passed (1 file)**. Total **1,180** automated tests (`/tmp/opencode/security-b2/gate-final/`). No SQLite lock occurred in the final gate.
* **Remaining read-path limitations (also documented in `docs/SECURITY.md` §3.10):** Linux `/proc/self/fd`/`O_NOFOLLOW`/`O_DIRECTORY` dependency and procfs requirement; shared workspace volume can still be mutated/moved by another process around reads; no persisted historical inode identity; `list_files`/`listWorkspaceFiles` recursion and `search_code`/`git_diff` invocations remain subject to namespace changes after root validation; symlink contracts differ intentionally per surface; `read_file` internal non-protected symlinks remain allowed while `readWorkspaceFile`/`readRepoInstructions` refuse all symlinks; `captureReviewedFile` has a 16 MB defensive ceiling; runner shell sibling-workspace reads under `RUNNER_SANDBOX=off` and the unimplemented app-owned Git metadata volume remain unchanged.
* **Final state:** all Security B2 changes remain unstaged and uncommitted; index expected empty; operator-owned `AGENTS.md`, `.cursor/`, `.kiro/`, `CLAUDE.md`, `.impeccable/hook.cache.json` untouched; `PLAN.md` unchanged and **R3 unchecked**.


## 74. Security B3 — Batch 1 auth, rate-limit, header and error hardening (18 Dec 2026)

* **Baseline/scope:** Starting HEAD `d1ca4170b7f5feeee33172f8a2d67c363e44f7287c7627d63932e4fc52fffd2c` on `main` (ahead of `origin/main` by 3 commits). All Security B3 Batch 1 changes remain unstaged and uncommitted. No new npm dependencies, SQLite schema/migrations, operator-owned files (`AGENTS.md`, `CLAUDE.md`, `.cursor/`, `.kiro/`, `.impeccable/hook.cache.json`) or `PLAN.md` edits were made. **R3 remains unchecked.**
* **Confirmed root causes fixed:**
  * **Rate-limit spoofing and unbounded buckets:** `createRateLimiter` trusted the leftmost `X-Forwarded-For` entry (`split(',')[0]`) and `Caddyfile` used default `reverse_proxy` forwarding, which appends the peer to the right of client-supplied XFF and leaves forged `X-Real-IP` intact. An unauthenticated attacker could send a unique leftmost IP on every `POST /api/v1/auth/login` attempt to bypass the 5/15-minute limit and grow the in-memory bucket map without bound.
  * **Missing sliding rotation and header reflection/injection:** `requireAdmin` only verified `jwtVerify` and never inspected remaining lifetime or issued a rotated cookie despite `docs/AUTH_SECURITY.md` §2; login called async `setSessionCookie` without `await`; `sameOriginGuard` reflected raw untrusted `Origin`/`Host` strings in 403 details; `GET /api/v1/sessions/:id/export` interpolated the raw `:id` route parameter into `Content-Disposition`.
  * **Raw error leakage:** `chat.routes.ts` streamed `Upstream error: ${error.message}`; `system.routes.ts` returned `{ cause: error.message }` on statfs failures (potential `WORKSPACES_DIR` disclosure); `run-command.ts` returned `Runner request failed: ${error.message}` on fetch failures (potential runner URL/network details); `orchestrator.ts` recorded raw `error.message` for unexpected non-`ApiError` tool throws.
* **Implementation summary:**
  * **Rate limiting/proxy:** `Caddyfile` now sets `header_up X-Forwarded-For {remote_host}` and `header_up X-Real-IP {remote_host}` inside `reverse_proxy app:3000`, overwriting client-supplied forwarding headers with the connecting peer. `middleware/rate-limit.ts` extracts the rightmost non-empty XFF hop, then rightmost non-empty `X-Real-IP`, then the Node `incoming.socket.remoteAddress`, then `local`, with key-part length caps. `createRateLimiter` now accepts `maxBuckets` (default `DEFAULT_MAX_RATE_LIMIT_BUCKETS = 10_000`) and evicts expired buckets first, then the oldest Map entry, before inserting a new bucket; `Retry-After` and fixed-window semantics are preserved.
  * **Sliding auth/headers:** `auth/middleware.ts` verifies HS256 tokens with `sub === 'admin'`, `role === 'admin'`, and a numeric `exp`; valid tokens with `exp - now < 6h` (strictly below `SESSION_ROTATION_THRESHOLD_SECONDS = 21_600`) get a fresh 24h token and `mothership_session` cookie with the same `HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=86400` attributes; invalid/expired/tampered/wrong-role/missing/exp-less tokens still return `401 UNAUTHORIZED` without a cookie; logout skips rotation so it only clears the cookie. `routes/auth.routes.ts` awaits `setSessionCookie`. `same-origin.ts` returns fixed `{ reason: 'origin_host_mismatch' }` details instead of raw Origin/Host values. `routes/sessions.routes.ts` adds `sanitizeExportSessionId` allowing only `[A-Za-z0-9_-]` (max 128 chars, fallback `session`) for the export filename.
  * **Error sanitization/log hygiene:** `routes/chat.routes.ts` returns fixed `Upstream error` and logs `redactForLog(error)` on the server. `routes/system.routes.ts` logs redacted diagnostics and returns fixed `{ cause: 'statfs_failed' }` while preserving `500 INTERNAL_ERROR` and the `VPS metrics are unavailable` message. `agent/tools/run-command.ts` returns fixed `Runner request failed` / `Failed to start command` summaries and logs redacted diagnostics. `agent/orchestrator.ts` records/threw `Tool failed unexpectedly` for unexpected non-`ApiError` tool failures (preserving `ApiError` messages and D6 error accounting) and logs redacted diagnostics. `lib/redact.ts` now also redacts URLs, configured secrets, key-value-style secrets, provider/Bearer tokens, image/base64 payloads and configured `DATA_DIR`/`WORKSPACES_DIR` paths, with the existing 500-char cap.
* **Regression coverage (new focused files):** `apps/server/src/middleware/__tests__/rate-limit.test.ts` **7** (spoofed multi-hop leftmost XFF shares the rightmost proxy bucket: first 5 login attempts 401, 6th `429 RATE_LIMITED` with `Retry-After`; single-XFF compatibility; X-Real-IP/local fallbacks; empty-hop handling; oldest-entry bucket-cap eviction with `maxBuckets: 2`; finite default cap; extraction helper); `apps/server/src/auth/__tests__/session-rotation.test.ts` **7** (`<6h` rotation with strict cookie flags and fresh 24h exp; no rotation at exactly 6h and above; rotation on a generic `requireAdmin` API call; expired/tampered/wrong-role/wrong-sub/no-exp/missing token 401 without cookie; awaited login cookie flags and bad-password rejection; logout clears cookie without rotating near-expiry token; issued token validity); `apps/server/src/middleware/__tests__/same-origin.test.ts` **3** (403 details sanitized against untrusted Origin/Host/secret, invalid Origin not echoed, matching/missing/safe-method preserved); `apps/server/src/routes/__tests__/sessions.routes.test.ts` **3** (normal export filename, hostile `:id` with quote/semicolon/CRLF/backslash sanitized in `Content-Disposition`, helper allowlist/truncation); `apps/server/src/routes/__tests__/system.routes.test.ts` **1** (statfs failure response fixed cause and redacted console diagnostics against synthetic token, `http://runner:3001`, host paths and errno); `apps/server/src/routes/__tests__/chat-error-sanitization.test.ts` **1** (SSE error fixed summary and redacted log against synthetic token/URL/paths); `apps/server/src/agent/tools/__tests__/error-sanitization.test.ts` **1** (runner fetch failure fixed output/redacted log against synthetic token/URL/paths/errno); `apps/server/src/agent/__tests__/orchestrator-tool-error.test.ts` **1** (unexpected non-`ApiError` tool throw records/throws safe summary and redacts log). New tests total **24**. Existing `attachments.routes.test.ts` (24), `tools.test.ts` (45), `orchestrator.test.ts` (7), `orchestrator-usage.test.ts` (5) and `attachments.service.test.ts` (36) all remain compatible (focused run **141 passed** across 13 files).
* **Full verification (final, sequential):** `pnpm format:check` exited 1 only on the untouched pre-existing operator `.impeccable/hook.cache.json`; `pnpm format:check '!.impeccable/hook.cache.json'` passed; `pnpm -r typecheck`, `pnpm lint`, `pnpm -r build` and `git diff --check` passed; `pnpm test` passed with **523 web passed (40 files) + 602 server passed (40 files)**; `pnpm --filter @mothership/server test:e2e` passed with **79 passed (1 file)**. Total **1,204** automated tests. Logs under `/tmp/opencode/security-b3/gate/`.
* **Remaining limitations / assumptions (also in `docs/SECURITY.md` §3.11):** stateless logout has no server-side revocation (copied token remains valid until `exp` or `MOTHERSHIP_JWT_SECRET` rotation; rotation does not invalidate the old token); rate-limit IP trust depends on Caddy overwriting `X-Forwarded-For`/`X-Real-IP` and the app port remaining unpublished (a different edge or direct exposure changes the assumption); limiters are in-memory per process (no shared store across restarts/replicas); bounded bucket eviction protects heap but can evict active counters under extreme unique-key floods; `redactForLog` is best-effort pattern redaction; no SQLite session/revocation table was added per `docs/API.md` §1.4 Flag 1; `Content-Disposition` filename id is truncated to 128 allowlisted chars while the JSON body retains the actual session id.
* **Final state:** all Security B3 Batch 1 changes remain unstaged and uncommitted; index expected empty; operator-owned `AGENTS.md`, `.cursor/`, `.kiro/`, `CLAUDE.md`, `.impeccable/hook.cache.json` untouched; `PLAN.md` unchanged and **R3 unchecked**.


## 75. Security B3 — Batch 2 SSRF, Git/revert hardening and PR URL UI validation (18 Dec 2026)

* **Baseline/scope:** Starting HEAD `0440648019a11847f6f70aeb290ec89071f86c322ca2ff27d926d4cad2a82ea8` on `main`. All Security B3 Batch 2 changes remain unstaged and uncommitted. No new npm dependencies/upgrades, SQLite schema/migrations, operator-owned files (`AGENTS.md`, `CLAUDE.md`, `.cursor/`, `.kiro/`, `.impeccable/hook.cache.json`) or `PLAN.md` edits were made. **R3 remains unchecked.**
* **Confirmed root causes fixed:**
  * **AUD-04 provider SSRF:** `providerBaseUrlSchema` only checked URL syntax and the http(s) scheme, allowing link-local metadata endpoints, IPv6 IMDS/mapped forms, metadata hostnames and internal Docker service hostnames. `orchestrator.ts` and `compact.service.ts` passed `provider.base_url` directly to `createOpenAICompatible` without revalidating the destination or refusing HTTP redirects.
  * **AUD-05 Git/revert:** `BRANCH_NAME_PATTERN` allowed leading `-`, enabling Git option confusion in `checkout -b`/`branch -D`; `POST /workspaces/:id/revert` and `DELETE /workspaces/:id?purge_files=true` did not bind `local_path` to the stored slug/reject symlinked roots like the read routes did; `removeReviewedUntrackedFile` used lexical `lstat` then pathname `unlink`, which could follow a parent directory swapped for a symlink.
  * **AUD-06 UI PR URL:** `DiffViewerCard.tsx` validated `recovery.prUrl` but rendered both `shipped.url` anchors without `isPullRequestUrl`.
* **Implementation summary:**
  * **Provider SSRF (AUD-04):** `packages/shared/src/provider.schema.ts` now canonicalizes via `new URL(...)` through a browser/Node-safe structural parser, restricts to `http:`/`https:`, rejects userinfo credentials, and blocks `169.254.0.0/16` (URL-normalized decimal/octal/hex/shortened IPv4), `fe80::/10`, `fd00:ec2::254`, IPv4-mapped/compatible link-local IPv6, metadata hostnames (`metadata.google.internal`, `metadata.goog`, `metadata.azure.com`, etc.), and internal stack hostnames (`runner`, `caddy`, `app`). Loopback (`localhost`, `127.0.0.1`, `[::1]`) and ordinary custom/private gateways remain allowed. New `apps/server/src/services/provider-destination.ts` adds runtime validation including the exact configured `config.runnerUrl` hostname (excluding loopback runner hosts), `dns.lookup(hostname, { all: true })` resolution checks (fail closed on any blocked resolved address; ENOTFOUND/EAI_NONAME ignored for no-DNS test/custom-fetcher hostnames, other lookup errors fail closed), and `createSafeProviderFetch` with per-request validation, `redirect: 'error'` and defensive 3xx refusal. `provider-models.service.ts`, `orchestrator.ts`, and `compact.service.ts` all validate before provider client construction/request; provider create/update routes also perform server runtime validation. Upstream errors remain redacted through `redactForLog`.
  * **Git branch/revert/purge (AUD-05):** `BRANCH_NAME_PATTERN` now rejects leading `-` (negative lookahead `(?![-/])`); `shipPullRequest` revalidates `branchNameSchema` before any mutation and all checkout/branch Git calls use `--` disambiguation (`checkout -b <branch> --`, `branch -D -- <branch>`, `checkout <branch> --`). `workspaces.routes.ts` calls `assertReadableWorkspaceRoot(existing)` on POST `/revert`, passes `workspaceSlug` to `revertWorkspaceChanges`, and passes `existing.slug` to `purgeWorkspaceFiles` on DELETE. `revertWorkspaceChanges` validates root trust bound to `workspaceSlug`; `purgeWorkspaceFiles(localPath, workspaceSlug)` uses `assertTrustedReadRootSync(..., { allowMissing: true })`, preserving idempotent `false` for genuinely missing directories while refusing symlinked/contradictory roots. `removeReviewedUntrackedFile` now traverses parent segments through anchored `/proc/self/fd/<dirfd>` `O_DIRECTORY | O_NOFOLLOW` descriptors, rejects symlink components/final symlinks/non-regular/protected paths, validates final file identity with `fstat`/`lstat`, and unlinks through the open parent descriptor; missing final entries remain a no-op.
  * **UI PR URL (AUD-06):** `DiffViewerCard.tsx` stores `url: isPullRequestUrl(result.pr_url) ? result.pr_url : null` and both shipped badge sites render an anchor only when `shipped.url && isPullRequestUrl(shipped.url)`, otherwise a `role="status"` non-link badge with `PR #<number> Opened ✓`; `showShippedSummary` accepts nullable url. `recovery.prUrl` already validated with `isPullRequestUrl`.
* **Regression coverage:** `provider-schema.test.ts` **32** (including metadata IPv4 decimal/octal/hex/shortened, IPv6 mapped/fe80/fd00:ec2::254, metadata/internal hostnames, canonicalization, credentials, allowed loopback/gateways); new `workspace-schema.test.ts` **9** (leading-hyphen branch rejection and valid branches); new `provider-destination.test.ts` **10** (runtime runner hostname, loopback preservation, DNS blocked/allowed/ENOTFOUND/EAI_AGAIN, safe fetch preflight/redirect); `provider-models.service.test.ts` **19** (+8 SSRF metadata/internal/DNS/redirect tests); new `compact-provider-destination.test.ts` **6**; new `orchestrator-provider-destination.test.ts` **5**; `diff.service.test.ts` **22** (+3 nested untracked, parent-symlink unlink race, workspace-slug revert root binding); `ship.service.test.ts` **77** (+1 leading-hyphen branch rejection); `workspaces.routes.test.ts` **13** (+4 symlink/contradictory revert+purge, missing purge idempotency, missing revert 404); new web `diff-viewer-shipped-url.test.ts` **2** (valid GitHub PR URLs vs unsafe/non-GitHub URLs and guarded rendering/store source contract). Focused run **193 server passed (9 files) + 29 web passed (3 files) = 222 passed**.
* **Full verification (final, sequential):** `pnpm format:check` exited 1 only on the untouched pre-existing operator `.impeccable/hook.cache.json`; `pnpm format:check '!.impeccable/hook.cache.json'` passed; `pnpm -r typecheck`, `pnpm lint`, `pnpm -r build` and `git diff --check` passed; `pnpm test` passed with **525 web passed (41 files) + 673 server passed (44 files)**; `pnpm --filter @mothership/server test:e2e` passed with **79 passed (1 file)**. Total **1,277** automated tests. Logs under `/tmp/opencode/security-b3-batch2/gate/`.
* **Remaining limitations / assumptions (also in `docs/SECURITY.md` §3.12):** DNS rebinding between the validation lookup and fetch's own lookup is not eliminated (no pinned-IP HTTP agent); use trusted DNS/static IP gateways where needed; ENOTFOUND test/custom-fetcher hostnames are ignored while other DNS failures fail closed; custom fetcher injection is a test seam and still destination-validated with defensive 3xx checks. Untracked unlink protects against parent-path symlink redirection but not a concurrent final-entry replacement in the same unfollowed parent between identity check and unlink (no unlink-by-handle primitive in Node), and depends on Linux `/proc/self/fd`; tracked reverts still use Git. Shared-volume namespace races and the unimplemented app-owned Git metadata volume remain unchanged. UI validation is defense in depth; server remains authority.
* **Final state:** all Security B3 Batch 2 changes remain unstaged and uncommitted; index expected empty; operator-owned `AGENTS.md`, `.cursor/`, `.kiro/`, `CLAUDE.md`, `.impeccable/hook.cache.json` untouched; `PLAN.md` unchanged and **R3 unchecked**.


## 76. Security B4 — Dependency maintenance and security audit (18 Dec 2026)

* **Baseline/scope:** Starting HEAD `700417c7cea16e3614ab648546a7611d4f40d90aaa43dd6cd9ce1c7feccaf719` on `main`. All Security B4 changes remain unstaged and uncommitted. No operator-owned files (`AGENTS.md`, `CLAUDE.md`, `.cursor/`, `.kiro/`, `.impeccable/hook.cache.json`), `PLAN.md`, `.env*` or SQLite migrations were modified. **R3 remains unchecked.**
* **Direct package upgrades:** `packages/shared` and `apps/server` `zod` `^3.25.76` -> `^4.6.7` (resolved 4.6.7); `apps/server` `@hono/node-server` `^1.14.0` -> `^2.1.13` (resolved 2.1.13); `apps/server` `esbuild` `^0.24.2` -> `^0.25.0` (resolved 0.25.12; `tsx@4.23.16` retains patched `esbuild@0.28.2`); `apps/server` and `apps/web` `vitest` `^2.1.8` -> `^4.1.12` (resolved 4.1.12); `apps/web` `vite` `^6.0.7` -> `^6.4.6` (resolved 6.4.6 and deduped for server via Vitest). `ai@5.0.299`, `@ai-sdk/react@2.0.302` and `@ai-sdk/openai-compatible@1.0.65` remain unchanged on their v5/v2/v1 lines.
* **Compatibility fixes:** Zod v4 required `z.record(z.string(), z.unknown())` in `packages/shared/src/errors.schema.ts`; added shared `formatZodIssuePath` and applied it in config/route/runner validation helpers so Zod v4 `PropertyKey[]` issue paths retain identical string/number formatting and safely describe symbol segments. No validation assertions were weakened. `apps/web/public/csp-eval-guard.js` remains for Zod v4's strict-CSP `allowsEval` probe; production build verified `csp-eval-guard.js`, `theme.js`, self-hosted Geist fonts and CSP behavior. `@hono/node-server` v2 `serve`/`serveStatic`/`mountSpa` static paths and `c.env.incoming.socket.remoteAddress` were verified with new `static.test.ts` (3 cases: asset/shell/API serving, encoded traversal refusal, real Node listener socket-address extraction). The Node 26 FileHandle GC strictness exposed by Vitest 4 in `write-containment.test.ts` was fixed in the close-failure fixture by closing the real FileHandle before throwing the simulated close failure; all existing assertions remain intact.
* **`pnpm audit` before/after (`/tmp/opencode/security-b4-deps/audit-before.json`, `audit-after.json`):** before **36 advisories** (low 4, moderate 20, high 8, critical 4); after **18 advisories** (low 3, moderate 9, high 6, critical 0). All direct runtime (`zod`, `@hono/node-server`) and dev/test (`esbuild`, `vite`, `vitest`, `@vitest/mocker`, `tinypool`) advisories were cleared.
* **Retained transitive advisories:** all 18 are `undici@5.29.0` (16: 5 high, 8 moderate, 3 low) and `@fastify/busboy` (2: 1 high, 1 moderate), through `@ai-sdk/provider-utils@3.0.48` under `ai@5`/`@ai-sdk/openai-compatible`/`@ai-sdk/react`. Audit marks `dev=false` because those AI SDK packages are production deps, but reachability is outbound-only: provider-utils declares `undici: ^5.29.0` and uses `nodeRequire("undici")` `Agent`/`fetch` in its validated-download fetch helper (not inbound HTTP/SQLite/filesystem/auth/static; server provider fetch wrappers pass custom fetch for chat/model/compact). `@fastify/busboy` is undici 5's multipart parser, unused by the app (Hono/Node built-in `Request.formData` parses attachments). All patched versions are undici 6.x (>=6.23.0 through >=6.29.1); no patched 5.x exists and a forced v6 override was not applied to preserve `ai@5` compatibility. `undici@7.30.5` (shadcn) and `undici@8.14.1` (vite-plugin-mkcert) are not flagged.
* **Manifest/lock/script audit:** direct manifest diffs are only the five version bumps above; `pnpm-workspace.yaml` is byte-for-byte unchanged and no `allowBuilds` entry was added or widened. Lockfile changes resolve the upgraded packages and their patched transitive graph (vitest 4 ecosystem + @hono/node-server 2; removed old vitest 2/esbuild 0.24/vite 5/zod 3 entries); no new direct package was introduced. `pnpm install --frozen-lockfile` passes.
* **Regression coverage:** new `apps/server/src/__tests__/static.test.ts` **3** cases; `workspace-schema.test.ts` **10** (added Zod v4 issue-path formatting case); full gate **525 web passed (41 files) + 677 server passed (45 files) + 79 e2e passed = 1,281 tests**. Logs under `/tmp/opencode/security-b4-deps/gate/`.
* **Final verification (sequential):** `pnpm format:check` exited 1 only on untouched pre-existing operator `.impeccable/hook.cache.json`; `pnpm format:check '!.impeccable/hook.cache.json'` passed; `pnpm -r typecheck`, `pnpm lint`, `pnpm -r build`, `pnpm test`, `pnpm --filter @mothership/server test:e2e` and `git diff --check` passed.
* **Final state:** all Security B4 changes remain unstaged and uncommitted; index expected empty; operator-owned `AGENTS.md`, `.cursor/`, `.kiro/`, `CLAUDE.md`, `.impeccable/hook.cache.json` untouched; `PLAN.md` unchanged and **R3 unchecked**.

## 77. Production release verification — b89eab5 (18 Dec 2026)

* **Scope and baseline:** Stage 2A production release of local `main` at `b89eab5654cd2547a0369cee0a54040a2469bf6f7268e3ddf178005378618143` (`b89eab5`) to `https://mothership.zvirox.in`. No secrets, `.env` values, passwords, cookies, PATs, auth headers or `RUNNER_SHARED_SECRET` were printed or recorded. Operator-owned `AGENTS.md`, `CLAUDE.md`, `.cursor/`, `.kiro/` and `.impeccable/hook.cache.json` were untouched. **R3 remains unchecked**; Stage 2B rehearsal was not run.
* **Push:** normal fast-forward `git push origin main` updated `e6f36b8..b89eab5`; local `HEAD`, `origin/main` and `git ls-remote origin refs/heads/main` all equal `b89eab5654cd2547a0369cee0a54040a2469bf6f7268e3ddf178005378618143`.
* **VPS deployment:** `/home/ubuntu/mother-ship-code` fast-forwarded cleanly `e6f36b8..b89eab5`; `docker compose build` and `docker compose up -d` succeeded with `mothership-code-app-1` healthy, `mothership-code-runner-1` healthy and `mothership-code-caddy-1` running. Evidence: `/tmp/opencode/release-b89eab5/vps-pull.log`, `vps-compose-deploy.log`.
* **Hardening and port exposure:** `app` and `runner` both have `user=10001:10001`, `read_only=true`, `cap_drop=["ALL"]`, `security_opt=["no-new-privileges:true"]`, empty `HostConfig.PortBindings` and no published host ports (only internal `3000/tcp`). Only `caddy` publishes host ports: `0.0.0.0`/`::` ports 80/tcp, 443/tcp and 443/udp (plus unpublished internal 2019/tcp). Evidence: `vps-hardening.log`, `vps-post-recreate-status.log`.
* **Runner mounts, tmpfs, secrets and sandbox:** runner mounts only named volumes `mothership-code_mothership_cache` -> `/cache` and `mothership-code_mothership_workspaces` -> `/workspaces`, plus tmpfs `/app` (`mode=1777`) and `/tmp` (`mode=1777`); `mothership_data` is not mounted and `/app/data` is absent (`APP_DATA_PRESENT=no`). Runner environment key names contain zero `MOTHERSHIP_*` keys in both Compose config and `/proc/1/environ`; app `RUN_COMMAND_ENABLED=true`, runner `RUNNER_SANDBOX=off`. A single non-destructive `bwrap` probe inside the running runner exited `1` with `bwrap: No permissions to create new namespace, likely because the kernel does not allow non-privileged user namespaces.`; bubblewrap namespaces are unavailable under the hardened container on this kernel, and the documented sibling-workspace read limitation under `RUNNER_SANDBOX=off` remains accurate. Evidence: `vps-mounts-tmpfs.log`, `vps-hardening.log`.
* **Caddy stale-container remediation:** after initial `docker compose up -d`, `caddy` was still running an older container whose bind-mounted `/etc/caddy/Caddyfile` hash was `ec9790a6d5cb95ef4a2752a791cccc87ac02950c5b0d5b308a3e13edf43348be` and lacked the B3 `header_up X-Forwarded-For {remote_host}` / `header_up X-Real-IP {remote_host}` lines. Only `caddy` was force-recreated with `docker compose up -d --force-recreate caddy`; the live container `/etc/caddy/Caddyfile` hash is now `4a58cf59756adee7327a9eb1ea03cb6e7553881e9ddfab54c0937a4851d5b637`, matching local `Caddyfile` byte-for-byte and including both `header_up` overwrite lines. Evidence: `caddy-live-Caddyfile`, `vps-caddy-recreate.log`.
* **HTTPS health and headers (re-checked after Caddy recreate):** `GET /healthz` -> HTTP 200 `ok`; `GET /api/v1/health` -> HTTP 200 `{"status":"ok"}`; `GET /` -> HTTP 200. Responses include `Strict-Transport-Security: max-age=31536000; includeSubDomains`, strict `Content-Security-Policy: default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and HTTP/2 with `alt-svc: h3=":443"`. Evidence: `https-post-caddy-recreate.log`, `root.headers`, `api-health.headers`, `healthz.headers`.
* **Asset fingerprints:** live production responses match local `apps/web/dist` SHA-256 byte-for-byte for `index.html` (`864c268e07afdf8b07ed29d99371fd56d28fe95d0b1ce8daeddc0ec2909c04c5`), `theme.js` (`5b519db9af98f2af8cb3b3530c0ce53cce83e4cbfd9503b261569ddc1084c79a`), `csp-eval-guard.js` (`ebe125e2ae01b0ae8fadb5bb2c06f9287f5a3a3b36076061f7d2cd03db6fa0c0`), `index-dZ7CjGz-.js` (`7b8ed2a8bc4a097c43fb0bfc446bd1415931c2ccda76121d42ac2372d8d81194`), `react-BJk0aYRV.js` (`6ae1348dc02b8551383d494aa2a87a0ff4086eb0b4d00c682f0e05108cac7ff6`), `vendor-CUz_AHK7.js` (`a76ba9cc348e2c6e81da3347b8bf6b848dbac2def3adb24ee2e94b39872c711e`), `ai-D7tjdVWZ.js` (`4c6545d6b7e0c88c727d9a9174638c6aed07db9c64fc7c16e981383f2d402e4f`), `vendor-CDkyp0sh.css` (`09a8c54761dd56af0a42a742eca5b56ced8b21e430dc8b6767c2ad34bc1deba9`) and `index-6Hw5xC3X.css` (`fc5f121ee4f37807fc671da0f766dc80c6759a4755a3538d294163730d16fd6c`). Evidence: `assets-compare-post-caddy.log`, `assets-live/`.
* **Public browser smoke:** headless Chromium CDP smoke on `https://mothership.zvirox.in/` at desktop 1440x900 and mobile 390x844 in Dark and Light themes. All four scenarios rendered `Welcome to Mothership Code`, `Super user sign in`, `Super Password` and `Sign In`; `html.dark`/`colorScheme` matched theme; dark background `rgb(10, 11, 13)`, light `rgb(255, 255, 255)`; `document.fonts.status === loaded` with 4 loaded / 0 failed fonts and both `16px Geist` and `16px "Geist Mono"` available; no horizontal overflow; 0 unexpected console/CSP/network errors (only expected anonymous `GET /api/v1/auth/me` 401 HTTP/log entries). Evidence: `browser-smoke-results.json`, `browser-smoke.log`, `shots/public-*.png`.
* **Authenticated isolated browser smoke:** a fresh disposable browser profile performed exactly one login with the operator credential (no failed attempts, no brute-force triggering). Session cookie metadata: `mothership_session`, domain `mothership.zvirox.in`, path `/`, `HttpOnly=true`, `Secure=true`, `SameSite=Strict`, non-session cookie. `GET /api/v1/system` returned HTTP 200 with `run_command_enabled: true` (advertised availability only). Initial shell rendered Code/Chat modes, Settings, `No repositories cloned yet.`, Dark theme, Geist loaded and no overflow. Clicking Chat Mode switched `aria-pressed` and rendered the Chat Mode shell; opening the docked **Document Canvas** (440px drawer) showed title, Preview, Edit, filename input and `Export .md`, with no overflow. Light and Dark workspace shells both rendered without errors/overflow. Logout `POST /api/v1/auth/logout` returned HTTP 200 `{"authenticated":false}`, cookies and localStorage/sessionStorage were cleared, the app returned to the login form, and the temporary browser profile was removed; no permanent workspace was created. Evidence: `browser-smoke-results.json`, `shots/auth-*.png`.
* **Documentation reconciliation (unstaged):** `PLAN.md` R3 Build target updated `8cf6568` -> `b89eab5` with G9/Document Canvas/Markdown export and Security A–B4 notes; **R3 checkbox remains unchecked**. `docs/MARKETING.md` §§1–3 updated for `b89eab5`, G9 dual-mode Code/Chat, Document Canvas, Markdown export, R3.3, C2 posture, Security A–B4, exact `bwrap`/`RUNNER_SANDBOX=off` status and R3.4 (Stage 2B) pending checks. No Stage 2B rehearsal, recording or submission was performed.
* **Verification commands:** `pnpm format:check '!.impeccable/hook.cache.json'` passed; `git diff --check` passed. Stage 2A documentation edits remain unstaged and uncommitted; `git status` shows only `PLAN.md`, `docs/MARKETING.md`, `VERIFICATION.md` plus pre-existing operator-owned files.

## 78. Stage 2A docs release and Stage 2B R3.4 live rehearsal — b89eab5 / b7a27b7 (18 Dec 2026)

* **Stage 2A documentation release:** verified starting `HEAD` and `origin/main` `b89eab5654cd2547a0369cee0a54040a2469bf6f7268e3ddf178005378618143`, empty staging area, and exact SHA-256 hashes for `PLAN.md` (`a30fbb247b171c43e9ac50638086a0d435e1cda8bd977b2cc2fec503bcefef38`), `docs/MARKETING.md` (`634596485bef61ae24fa36739b03312c2bb366882fdcef1027e4fdca67d8bdce`) and `VERIFICATION.md` (`739143303f4dc7b72f6b5f7df23ebc46a12f91a04ebd6b25ebae00e6784ebdf6`). `pnpm format:check '!.impeccable/hook.cache.json'` and `git diff --check` passed. Staged only those three `M` paths, confirmed `PLAN.md` R3 remained `- [ ]`, and committed locally as `b7a27b776f5d5f2fd1fe8a945fcd37e61301494fa2a0dc7d94ad05f1751421ad` (`docs(release): reconcile b89eab5 production verification and recording target`). Normal fast-forward `git push origin main` updated `b89eab5..b7a27b7`; local `HEAD`, `origin/main` and `git ls-remote origin refs/heads/main` match `b7a27b776f5d5f2fd1fe8a945fcd37e61301494fa2a0dc7d94ad05f1751421ad`. VPS `/home/ubuntu/mother-ship-code` fast-forwarded `b89eab5..b7a27b7` without rebuilding images; `app` healthy, `runner` healthy, `caddy` running.
* **Stage 2B scope/credentials:** live site `https://mothership.zvirox.in` on the `b89eab5` application build, disposable public repo `https://github.com/climin-ai/orbit-status-demo` at baseline `d3a1b2847d7be257cdcb0ac79392e803b07854ce`, repository-scoped PAT from the operator environment, and `design-notes.md` + `status-reference.png` from `/home/zvirox/Projects/Mother Ship/orbit-status-demo-assets/`. No secrets, `.env` contents, passwords, provider keys, PATs, cookies, JWTs or `RUNNER_SHARED_SECRET` were printed, committed or logged. Operator-owned files were untouched and **`PLAN.md` R3 remains `- [ ]` unchecked**.
* **Pre-existing soft-deleted workspace tombstone:** before cloning, `POST /api/v1/workspaces` returned `409 CONFLICT` because a soft-deleted `orbit-status-demo` workspace row from 17 Dec 2026 still reserved the slug (`GET /api/v1/workspaces` showed `total: 0`). After a VPS-side pre-rehearsal SQLite backup, only that soft-deleted tombstone row (`cc80f7f2-95fd-426d-b3f6-0c9d019341e2`) and its cascaded soft-deleted test session were removed; the fresh clone then succeeded via the UI. The backup was removed during cleanup. This tombstone cleanup is recorded as an environment precondition, not an application behavior change.
* **Settings, providers and Welcome Tour (verified):** fresh isolated browser profile signed in once with the admin credential (no failed attempts; session cookie `mothership_session` `HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/`). Fireworks Nexus (`prov_fireworks`) is configured default with `default_model: "auto"`, `has_api_key: true`; `/api/v1/providers/prov_fireworks/models` returned HTTP 200 `source: "live"`, 66 models. **Settings → Models** showed `All (66)`, `Free (0)`, `Paid (0)`, honest empty states for Free/Paid (live Fireworks entries publish no pricing tier), and Refresh completed. **Provider & Model** showed `+ Add Provider` toggle, `Nexus Auto` with `Vision` badge and `auto` selected, Fireworks Nexus API key `configured` (no key exposed), and `Use selection`; provider and model were explicitly re-selected. **Settings → Providers** showed Fireworks Nexus configured/default and presets. Initial Welcome Tour rendered all five cards (`Welcome to Mothership Code`, `BYO Providers & Nexus Auto`, `/next, @file & Sandboxed Tools`, `Snapshot Diffs & One-Click PRs`, `Attachments, Vision & Themes`); **Settings → About → Replay Welcome Tour** reopened the tour and, after dismissal, focus returned to the sidebar `Settings` button (`BUTTON`, `aria-label="Settings"`, outside `main`).
* **Clone, workspace and VPS Files (verified):** cloned `https://github.com/climin-ai/orbit-status-demo` through the Clone Repo modal with the masked PAT (the PAT was stored encrypted; `has_github_pat: true`). Workspace API returned one active workspace (`orbit-status-demo`, `default_branch: main`, `local_path: /workspaces/orbit-status-demo`, `has_plan_md: true`, `default_permission_mode: workspace_jail`). UI showed the active tab, sidebar `orbit-status-demo` with `plan` badge, status bar `orbit-status-demo@main`, and workspace details with `PLAN.md detected`. `VPS Files` tree listed `scripts/verify.mjs`, `AGENTS.md`, `index.html`, `PLAN.md`, `README.md`, `styles.css`; clicking `PLAN.md` rendered a line-numbered preview with Copy and Insert @path controls; `PLAN.md Queue` showed `Add a service status badge to the dashboard header`, `verify: node scripts/verify.mjs`, `0/1 slices complete`, and `Execute /next Slice`.
* **Composer and attachments (verified):** composer focus produced the unified outer `2px` solid ring (`rgb(139, 147, 157)`) while the inner textarea had border `0px`, border-radius `0px`, `box-shadow: none`, transparent background (no inner pill). `Shift+Enter` produced `line one\nline two` with no submission. `@` opened the `File mentions` listbox (six files), Escape dismissed it, `@ind` filtered to `@index.html`, and Enter inserted `@index.html `; `/` opened `Slash commands` (`/next`, `/compact`, `/diff`, `/clear`, `/build`, `/plan`, `/ask`), Escape dismissed it, `/ne` filtered and Enter selected `/next`. Uploading `design-notes.md` and `status-reference.png` returned HTTP `201` twice; composer chips showed `design-notes.md 615 B` and `status-reference.png 151.7 KB` with the required disclosure sentence. Session metadata: text `text/markdown`, `615` bytes, `derived: { truncated:false, characters:613, originalCharacters:613 }`; image `image/png`, `155383` original bytes, `derived: { width:1265, height:1358, preview:"preview" }`; the served raw preview was a `118705`-byte PNG with chunks `IHDR`, `pHYs`, `IDAT`…`IEND` and no `eXIf`/`tEXt`/`iTXt`/`zTXt` (metadata stripped). `VPS Files` attachments showed both items with `Download design-notes.md` and `Download status-reference.png` links; persistent feed `AttachmentCard`s after send showed `ready`, image preview and `Download` links.
* **BLOCKER 1 — live Nexus Auto screenshot vision fails before provider call:** in the session with both attachments, **Fireworks Nexus → Nexus Auto**, **Build** and **Workspace Jail**, sending exact `/next` created the user message with text + both attachment parts and then failed with `Run failed: An error occurred.` Run row: `status: "failed"`, `error_code: "UPSTREAM_ERROR"`, `input_tokens: 0`, `output_tokens: 0`, `duration_ms: 23`, no assistant content, no file edits, `diff.files_changed: 0`. App log: `[agent] upstream error AI_DownloadError: Failed to download data:image/…[redacted]: Error: Cannot find module 'undici'`; `Require stack: - /app/dist/index.js`; `[chat] upstream stream error Error: An error occurred.` Production inspection: `/app/node_modules/undici` is absent; `undici@5.29.0` exists only at `/app/node_modules/.pnpm/undici@5.29.0/node_modules/undici`, which is not resolvable by `@ai-sdk/provider-utils` `nodeRequire("undici")` from `/app/dist/index.js` when the AI SDK downloads a `data:` image URL. A diagnostic `NODE_PATH=/app/node_modules/.pnpm/undici@5.29.0/node_modules` inside a one-off `docker compose exec` resolved `undici.fetch`/`Agent`, but that workaround was **not** applied to the production service because it is outside the `b89eab5` deployment. **Live screenshot vision is not verified on `b89eab5`; this is a release blocker.**
* **Live Nexus Auto inference and C2 runner verified via text-only fallback:** because the failed image message remains in session history and would trigger the same download again, a new session in the same workspace attached only `design-notes.md` (HTTP `201`) and sent exact `/next` in Build + Workspace Jail on Fireworks Nexus → Nexus Auto. The run completed in ~10.1 s with live streaming and a UI sample of **841 tok/s**; recorded run: `model_id: "auto"`, `status: "completed"`, `input_tokens: 97832`, `output_tokens: 6641`, `cache_read_tokens: 68996`, `context_tokens: 21314`, `context_limit: null`, `tokens_per_sec: 841.1652944901837`, `duration_ms: 8058`, `error_code: null`. The feed showed grouped read-only tool batches (`Explored 2 files & searches. · PLAN.md`; `Read 2 files index.html · styles.css`) and an actual C2 runner **Shell** card with `node scripts/verify.mjs`, `EXIT 0`, output `PASS dashboard structure preserved...` through `PASS verification complete`. Only `index.html` (+4) and `styles.css` (+29) changed; `index.html` gained `<p class="header-status-badge" role="status"><span class="header-status-dot" aria-hidden="true"></span> All systems operational </p>` in the header and `styles.css` gained pill/dot/mobile rules using existing status tokens; `node scripts/verify.mjs` passed all checks. The assistant explicitly stated that the design notes referenced a screenshot but no image was included, confirming this fallback is **not** vision evidence.
* **Context telemetry and `/compact` (verified):** Context & Telemetry drawer showed Session `/next`, Messages `2`, Provider `Fireworks Nexus`, Model `auto`, Context Limit `unavailable`, Total Tokens `104,473`, Usage % `unavailable`, Cache Tokens `68,996`, Total Cost `unavailable`, Raw Message Log with 2 rows, Export JSON, and Context Ring `Context usage unavailable` (model publishes no context limit). Clicking **Compact** completed in ~2.1 s and created code session `Compact: /next` with one assistant message containing `## Goal`, `## Completed Work`, `## Files Changed`, `## Remaining Next Steps`, accurately summarizing the badge change and verification and noting the missing-image caveat.
* **Diff review and Discard Cancel (verified):** the inline **Changed files** card showed `2` files, `+33` (`index.html` M +4, `styles.css` M +29), snapshot `ff8f03c2cbeef22c6042c625f8bdc565fd1f5f472d4fe5bd5c3508160d3e07f7`, and the full header-badge diff. **Discard changes** opened `Discard uncommitted changes?` with the two-file warning; **Cancel** closed the dialog and left the diff/files intact.
* **BLOCKER 2 — PR shipping blocked by read-only PAT:** filling branch `rehearsal/status-badge-20261218T065650Z`, commit message and PR title `Add service status badge to dashboard header`, then clicking **Commit & Open PR** failed at the push stage and rolled back cleanly: UI showed `The branch could not be pushed. Your changes are still in the workspace.`; workspace remained on `main` at `d3a1b28` with `M index.html` and `M styles.css`, no local rehearsal branch remained, and no `pull_requests` row/PR/branch was created. A local `git push --dry-run` against `https://github.com/climin-ai/orbit-status-demo.git` using the same PAT and Git hardening returned HTTP `403` `Permission to climin-ai/orbit-status-demo.git denied to zvirox` (both with and without `http.followRedirects=false`). The PAT can read/clone and call the GitHub API (`GET` repo HTTP 200) but lacks push/write permission. **PR creation and Shipped PR history are not verified; a write-capable repository-scoped PAT is required.**
* **Appearance (verified):** Settings → Appearance defaulted to Dark (`aria-checked=true`); switching to Light re-rendered the active workspace in Light (`html.dark=false`, `colorScheme=light`) at desktop `1440x900` and mobile `390x844` with no horizontal overflow (`scrollWidth === innerWidth`), then switching back to Dark restored `html.dark=true`, `colorScheme=dark`, `storedTheme="dark"`. Across all Stage 2B scripts: 0 unexpected console/network errors, 0 CSP violations, 0 horizontal overflow; only expected anonymous `GET /api/v1/auth/me` 401s appeared before login.
* **Cleanup verification (mandatory, completed):** via authenticated API, deleted the rehearsal workspace with `DELETE /api/v1/workspaces/14b54e3e-5ef4-4b67-add2-a7fd7949da83?purge_files=true` -> HTTP 200 `{ deleted:true, files_purged:true }`; deleted the two pre-existing chat test sessions (`hi`, `New chat`) via `DELETE /api/v1/sessions/:id` -> HTTP 200; confirmed `GET /api/v1/workspaces` and `GET /api/v1/sessions` both returned `total: 0`; logged out via `POST /api/v1/auth/logout` -> HTTP 200 `{authenticated:false}`, cleared cookies/localStorage/sessionStorage, returned to the login page, and removed the temporary browser profile directory. Because the app reserves soft-deleted workspace slugs, the new soft-deleted `orbit-status-demo` tombstone and the two soft-deleted chat session rows were hard-deleted from production SQLite after verifying `deleted_at IS NOT NULL`; active workspaces `0`, active sessions `0`, `orbit-status-demo` tombstones `0`, attachments for the rehearsal workspace `0`, and pre-existing unrelated soft-deleted workspace history was left untouched. Container filesystem: `/workspaces/orbit-status-demo` absent (`ORBIT_PRESENT=no`), `/app/data/attachments` empty, zero `.git-auth-*` helper directories. GitHub: `climin-ai/orbit-status-demo` `refs/heads/main` remains `d3a1b2847d7be257cdcb0ac79392e803b07854ce`, branches only `main`, pull requests `[]`. VPS `/tmp/mothership-db-pre-rehearsal.sqlite` backup removed; local git probe directory and browser profile removed.
* **Evidence artifacts (sanitized, no secrets):** `/tmp/opencode/rehearsal-b89eab5/` contains `vps-docs-ff.log`, `step1-login-inspect.{json,log}`, `step2-settings-tour.{json,log}`, `step3-workspace-composer.{json,log}`, `step3b.log`, `step4-attachments.{json,log}`, `step4b-drawer-attachments.{json,log}`, `step5-next-run.{json,log}`, `step5-progress.log`, `step5b-textonly-next.{json,log}`, `step5b-progress.log`, `step6-context-compact.{json,log}`, `step7-diff-pr.{json,log}` (script log + screenshots), `step8-appearance.{json,log}`, `step9-cleanup.{json,log}`, `git-probe-hardened.log`, `git-probe-plain.log`, and `shots/01…31-*.png`.
* **Final state:** Stage 2A docs commit `b7a27b7` is pushed and VPS checkout aligned; Stage 2B rehearsal was blocked by production image-vision packaging (`undici` not resolvable from `/app/dist/index.js`) and read-only PAT push permission (`403`), with production and demo repo cleaned back to baseline. Stage 2B documentation updates to `docs/MARKETING.md` and this `VERIFICATION.md` §78 remain unstaged and uncommitted for independent review; `PLAN.md` was not modified and **R3 remains unchecked**.

## 79. Blocker 1 fix — inline data-URL vision media without `undici` (18 Dec 2026)

* **Baseline/scope:** `main` at `b7a27b776f5d5f2fd1fe8a945fcd37e61301494fa2a0dc7d94ad05f1751421ad` with the Stage 2B rehearsal record in §78 preserved and the existing unstaged `docs/MARKETING.md` Stage 2B status edits retained. No npm dependencies were added; `pnpm-lock.yaml`, `Dockerfile`, `PLAN.md` and operator-owned files (`AGENTS.md`, `CLAUDE.md`, `.cursor/`, `.kiro/`, `.impeccable/hook.cache.json`) were not modified. **R3 remains `- [ ]` unchecked.** Changes remain unstaged and uncommitted; no push or deployment was performed.
* **Root cause:** `buildModelMessages` emitted vision image parts as `url: "data:image/png;base64,..."`. `convertToModelMessages` produced model `file` parts whose `data` was still that data-URL string. Inside `ai@5.0.299` `streamText`, `downloadAssets` parsed the string with `new URL(...)` and, because `@ai-sdk/openai-compatible` does not declare `data:` URLs as model-supported, invoked `@ai-sdk/provider-utils`'s `fetchWithValidatedRedirects` → `nodeRequire("undici")`. In the production esbuild bundle deployed by `pnpm deploy --prod`, `createRequire` resolves from `/app/dist/index.js`, where `undici@5.29.0` is only nested under `/app/node_modules/.pnpm/...` and not resolvable, causing `AI_DownloadError: Failed to download data:image/…: Cannot find module 'undici'` before any provider request.
* **Fix in `apps/server/src/agent/orchestrator.ts`:**
  * Added exported `decodeDataUrlToBytes(value: string | URL)` (and `DecodedInlineDataUrl`) that parses `data:<mediaType>;base64,<payload>` natively with `Buffer.from(payload, 'base64')` into `Uint8Array`, returns the parsed media type, returns `null` for non-`data:` values, and throws on malformed or non-base64 data URLs without any I/O.
  * Added exported `inlineDataUrlModelParts(messages: ModelMessage[])` that normalizes user and assistant `file` and `image` parts: inline base64 data URLs (strings or `URL` objects) become `Uint8Array` bytes while preserving `part.mediaType` (or the parsed MIME subtype when absent); external URLs are left untouched; original converted messages are not mutated.
  * Added exported `safeInlineMediaDownload` and passed it as `experimental_download` to `streamText(...)`. It decodes inline `data:...;base64,...` URLs in-process with `Buffer.from` and throws `External media URL downloads are disabled` for any non-`data:` URL (http/https/file/etc.). It does not import or invoke `undici` or `@ai-sdk/provider-utils` download helpers.
  * Vision opt-in (`isVisionSupported(provider.slug, modelId)`), EXIF stripping/normalized previews, attachment ownership checks, redacted error logging and the six-tool sandbox remain unchanged.
* **Unit regression coverage (`apps/server/src/agent/__tests__/orchestrator-provider-destination.test.ts`):** added assertions that `streamText` receives `experimental_download: safeInlineMediaDownload`; `decodeDataUrlToBytes` decodes strings and `URL` objects identically, returns `null` for https URLs, and rejects malformed/non-base64 data URLs; `inlineDataUrlModelParts` converts user `image`/`file` and assistant `file` data URLs to `Uint8Array` while preserving `mediaType`/`filename`, leaves external URLs untouched, and does not mutate the input; `safeInlineMediaDownload` decodes data URLs (including `isUrlSupportedByModel: true`) and rejects `http://`, `https://` and `file://` with `External media URL downloads are disabled`.
* **Production-bundle regression (`apps/server/src/agent/__tests__/vision-bundle.test.ts`):** builds the real server entry with esbuild into an isolated temp tree whose `node_modules` contains only `better-sqlite3` and `sharp` symlinks and no `undici`. A child-process probe confirms `createRequire(<temp>/server-bundle/dist/index.js).resolve('undici')` fails and no `node_modules/undici` exists. It starts the bundle with `NODE_ENV=production` on a loopback port, logs in, seeds a workspace/session, uploads a PNG via `/api/v1/sessions/:id/attachments`, fetches the normalized preview from `/api/v1/attachments/:id/raw`, and sends a vision-enabled `/api/v1/chat` turn against a loopback mock OpenAI-compatible server. The test asserts HTTP `200`, a completed SSE stream with no `AI_DownloadError`/`Cannot find module 'undici'`, and that the mock provider receives `image_url.url` starting `data:image/png;base64,` whose payload exactly equals the normalized preview PNG bytes. Focused run: `orchestrator-provider-destination.test.ts`, `vision.test.ts`, `vision-bundle.test.ts` = **19 passed (3 files)**; existing `pnpm --filter @mothership/server test:e2e` = **79 passed (1 file)**.
* **Docs reconciliation:** `docs/SECURITY.md` §3.8/§3.13 and the security-control table document the inline media guard and clarified `undici` reachability; `docs/MARKETING.md` records Blocker 1's local root-cause fix as **awaiting commit/deploy/re-verification** (not claiming live production vision) and keeps the live-vision pre-record item unchecked; `VERIFICATION.md` §78 remains the historical Stage 2B rehearsal record on `b89eab5`. `PLAN.md` was untouched.
* **Full sequential verification gate (logs under `/tmp/opencode/fix-vision-bundle/gate/`):** `pnpm format:check` exited `1` only on the untouched pre-existing operator `.impeccable/hook.cache.json`; `pnpm format:check '!.impeccable/hook.cache.json'` passed; `pnpm -r typecheck` passed; `pnpm lint` passed; `pnpm -r build` passed; `pnpm test` passed with **525 web passed (41 files) + 682 server passed (46 files)**; `pnpm --filter @mothership/server test:e2e` passed with **79 passed (1 file)**; `git diff --check` passed. Total **1,286** automated tests. Staging area expected empty; modified/created files remain unstaged/uncommitted for independent review.

## 80. Blocker 1 fix deployment — df31feb (18 Dec 2026)

* **Push and VPS alignment:** local `main` at `df31feb20e81c19a7ec23e0e214b10a98e2f13fef10c2c15d2e26b3e89048abb` with `origin/main` at `b7a27b776f5d5f2fd1fe8a945fcd37e61301494fa2a0dc7d94ad05f1751421ad`; staging area empty and only pre-existing operator-owned paths (`AGENTS.md`, `.cursor/`, `.kiro/`, `CLAUDE.md`) present. Normal fast-forward `git push origin main` updated `b7a27b7..df31feb`; local `HEAD`, `origin/main` and `git ls-remote origin refs/heads/main` all match `df31feb20e81c19a7ec23e0e214b10a98e2f13fef10c2c15d2e26b3e89048abb`. VPS `/home/ubuntu/mother-ship-code` was clean on `main` at `b7a27b7`, fast-forwarded to `df31feb`, and `HEAD` matched `df31feb`. Evidence: `/tmp/opencode/release-df31feb/local-pre-push.log`, `push.log`, `post-push-refs.log`, `vps-pre-pull.log`, `vps-pull.log`.
* **VPS rebuild:** `docker compose build` and `docker compose up -d` succeeded; `mothership-code-app-1` and `mothership-code-runner-1` were recreated and became `healthy`, while `mothership-code-caddy-1` remained `running`. Live `/etc/caddy/Caddyfile` SHA-256 `4a58cf59756adee7327a9eb1ea03cb6e7553881e9ddfab54c0937a4851d5b637` matches local `Caddyfile` byte-for-byte. Evidence: `vps-compose-deploy.log`, `caddy-live-hash.log`.
* **Hardening and runtime checks:** `app` and `runner` run as `10001:10001` with `read_only=true`, `cap_drop=["ALL"]`, `security_opt=["no-new-privileges:true"]` and empty `PortBindings`; only `caddy` publishes host ports 80/443 TCP and 443 UDP. Runner mounts are only `mothership-code_mothership_cache` -> `/cache` and `mothership-code_mothership_workspaces` -> `/workspaces`, plus tmpfs `/app` and `/tmp` (`mode=1777`); `/app/data` absent (`APP_DATA_PRESENT=no`) and zero `MOTHERSHIP_*` env key names in both container config and runner `env`. `/app/dist/index.js` contains both `External media URL downloads are disabled` and `Only base64 data URLs are supported` guard strings. App startup log is clean (`listening`, database/workspaces paths) and runner startup log is clean (`listening`, `sandbox off`, `auth configured`). Evidence: `vps-runtime-verify.log`.
* **HTTPS and baseline state:** `GET /healthz` -> HTTP 200 `ok`; `GET /api/v1/health` -> HTTP 200 `{"status":"ok"}`; responses carry HSTS, strict CSP, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` and HTTP/2 `alt-svc`. All nine checked production HTML/asset fingerprints match local `apps/web/dist` byte-for-byte. `/workspaces/orbit-status-demo` is absent (`STALE_ORBIT=no`) and `/app/data/attachments` is empty (`ATTACHMENTS_COUNT=0`). Evidence: `https-health-headers.log`, `assets-compare.log`, `vps-runtime-verify.log`.
* **Docs reconciliation (unstaged):** `PLAN.md` line 394 contains no commit SHA, so `PLAN.md` was left untouched and **R3 remains `- [ ]` unchecked**. `docs/MARKETING.md` current release target references updated to `df31feb` with the Blocker 1 fix noted as deployed, while Stage 2B live screenshot vision and write-capable PAT PR verification remain explicitly pending re-verification on `df31feb`. `VERIFICATION.md` §78 and §79 preserved; this §80 records deployment/runtime verification only. No Stage 2B rehearsal, PR creation, or doc commit was performed.

## 81. Final Stage 2B live R3.4 verification — df31feb (18 Dec 2026)

* **Scope and pre-flight (08:29Z):** production `https://mothership.zvirox.in` on `df31feb20e81c19a7ec23e0e214b10a98e2f13fef10c2c15d2e26b3e89048abb`. Health `/healthz` returned `ok`; `climin-ai/orbit-status-demo` was clean at baseline `d3a1b2847d7be257cdcb0ac79392e803b07854ce` with 0 open PRs and only `main`. The updated temporary repository-scoped PAT passed GitHub API checks and `git push --dry-run` (`exit 0`) without exposing the credential. A pre-existing active `orbit-status-demo` workspace/tombstone from 08:22Z was purged via API (`?purge_files=true`, `files_purged: true`), its soft-deleted tombstone was removed after a verified VPS-side SQLite backup (backup then deleted), and `GET /api/v1/workspaces` + `GET /api/v1/sessions` returned `total: 0` with `/workspaces/orbit-status-demo` absent and `/app/data/attachments` empty.
* **Fresh browser, clone, attachments (08:29–08:30Z):** fresh isolated browser profile signed in once; cloned `https://github.com/climin-ai/orbit-status-demo` through the Clone Repo modal with the masked write-capable PAT. Workspace `orbit-status-demo` selected; sidebar `plan` badge; `VPS Files` tree and `PLAN.md Queue` showed `Add a service status badge to the dashboard header`, `verify: node scripts/verify.mjs`, `0/1 slices complete`. Composer selected **Fireworks Nexus → Nexus Auto (`auto`)**, **Build**, **Workspace Jail**. Uploaded `design-notes.md` + `status-reference.png` in the same turn: both POSTs returned HTTP `201`; metadata `615 B` / 613 characters for text, `1265x1358` normalized PNG preview for image; served preview was `118,705` bytes with `IHDR/pHYs/IDAT/IEND` chunks and no `eXIf`/`tEXt`/`iTXt`/`zTXt`; composer disclosure and persistent `Download` cards verified.
* **Live screenshot vision `/next` and C2 runner (08:30:48–08:31:04Z):** exact `/next` with both attachments streamed and completed (`status: completed`, `model_id: "auto"`, `duration_ms: 13568`, **`582.3494246002092 tok/s`** (UI status bar `582 tok/s`), `input_tokens: 220558`, `output_tokens: 7793`, `cache_read_tokens: 174716`, `context_tokens: 23794`, `context_limit: null`, `error_code: null`). No `AI_DownloadError`, no `Cannot find module 'undici'`; app logs after the run contained no errors. Feed showed grouped read-only batches (`Explored 2 files & searches. · PLAN.md`; `Read 2 files index.html · styles.css`) and actual C2 runner **Shell** cards executing `node scripts/verify.mjs` (`EXIT 0`, `PASS verification complete`). Diff was limited to `index.html` (+4) and `styles.css` (+28), snapshot `92d716fe12df413f4813ac37da8d16fc66c05ed3b29953013a930cae3d82b77f`, adding the `All systems operational` `role="status"` badge with `aria-hidden` dot and matching pill/dot/mobile CSS consistent with `status-reference.png`.
* **Diff review, PR, Shipped history (08:31:24Z):** **Changed files** showed `2` files `+32`; **Discard changes** opened the confirmation dialog and **Cancel** preserved the diff. **Commit & Open PR** with branch `feat/status-badge`, commit/PR title `Add service status badge to dashboard header` opened **PR #1** in 3.5 s: `https://github.com/climin-ai/orbit-status-demo/pull/1` (head `feat/status-badge` `5ed2e749846ed4c4342138bcb0348f73edd712c4`, base `main` `d3a1b2847d7be257cdcb0ac79392e803b07854ce`, 1 commit, 2 files `index.html` +4 / `styles.css` +28). Workspace **Shipped Pull Requests** history displayed `PR #1 · Add service status badge to dashboard header open · Dec 18, 2026, 08:31 AM UTC` with an `Open PR` link.
* **Responsive checks (08:31–08:32Z):** desktop `1440` Dark (`scrollWidth=1440`, `340px` VPS Files drawer, composer present), desktop `1440` Light, mobile `390` Light (`scrollWidth=390`, sidebar closed, composer present), mobile `390` sidebar open, mobile `390` Dark (`scrollWidth=390`), mobile VPS Files drawer open, and final desktop `1440` Dark (`storedTheme: "dark"`). All checks had `0` unexpected console/network errors, `0` CSP violations, and `0` horizontal overflow.
* **Cleanup back to baseline (08:32:59–08:33:20Z):** closed PR #1 (HTTP `200`, state `closed`) and deleted remote branch `feat/status-badge` (HTTP `204`); GitHub `main` remains `d3a1b2847d7be257cdcb0ac79392e803b07854ce`, open PRs `0`, branches only `main`. Deleted rehearsal session (`HTTP 200`) and workspace via `DELETE /api/v1/workspaces/67e097ad-84ed-4d77-84ab-18afc31f4d77?purge_files=true` (`HTTP 200`, `files_purged: true`); logged out (`HTTP 200` `{authenticated:false}`), cleared cookies/localStorage/sessionStorage, returned to login, removed temporary browser profile. Removed the soft-deleted `orbit-status-demo` tombstone after a verified VPS SQLite backup (backup deleted); active workspaces `0`, active sessions `0`, orbit tombstone rows `0`, `/workspaces/orbit-status-demo` absent (`ORBIT_PRESENT=no`), `/app/data/attachments` empty (`ATTACHMENTS_COUNT=0`), and `GIT_AUTH_HELPERS=0`.
* **Docs/evidence:** `docs/MARKETING.md` §§2–3 updated to record verified `df31feb` vision, C2 runner shell, PR #1 + Shipped PR history, responsive checks and cleanup, while leaving operator-only items (spending-limit confirmation, rotating/replacing the temporary PAT for the actual recording, screen-capture hygiene, and the 90-second dry-run) accurately pending. `VERIFICATION.md` §78–§80 preserved; `PLAN.md` untouched with **R3 `- [ ]` unchecked**. Evidence under `/tmp/opencode/rehearsal-df31feb/`: `preflight.log`, `pat-write-probe-line2.log`, `preflight-tombstone-clean.log`, `step1-login-clean-preflight.{json,log}`, `step2-clone-vision-next.{json,log}`, `step2-progress.log`, `step3-diff-pr.{json,log}`, `step4-shipped-responsive.{json,log}`, `step4b-shipped-history.{json,log}`, `step5-cleanup.{json,log}`, `github-pr-verify.log`, `github-cleanup.log`, `cleanup-db.log`, `cleanup-fs.log`, `app-logs-post-run.log`, and `shots/01…19-*.png`.

## 82. Option B — active-row workspace uniqueness and safe re-cloning (18 Dec 2026)

* **Authoritative specifications amended:** `docs/DATABASE.md` §2.2 removes inline `UNIQUE` from `workspaces.slug`/`workspaces.local_path` and documents partial unique indexes (`WHERE deleted_at IS NULL`) so historical soft-deleted workspaces retain their rows and linked `pull_requests`/`sessions`/`runs` under the old workspace ID while freeing slug/path after purge; §5 documents `idx_workspaces_active_slug` and `idx_workspaces_active_path`; §7 documents `014_workspaces_partial_unique_active`. `docs/API.md` §3.3 updates `POST /api/v1/workspaces` `409 CONFLICT` to active-row ownership or existing `/workspaces/<slug>` on disk and `DELETE /api/v1/workspaces/:id` to retain historical records while freeing slug/path after purge. `docs/FEATURES.md` §4 updates the workspace deletion/re-clone acceptance criterion. Provider soft-delete rules were not changed.
* **Migration `014_workspaces_partial_unique_active` (`apps/server/src/db/migrations.ts`):** updated `002_create_workspaces` (no inline `UNIQUE` on `slug`/`local_path`, keeping `NOT NULL` and `id TEXT PRIMARY KEY`) and `008_create_indexes` (added partial unique indexes `idx_workspaces_active_slug` on `workspaces(slug) WHERE deleted_at IS NULL` and `idx_workspaces_active_path` on `workspaces(local_path) WHERE deleted_at IS NULL`). Registered `014_workspaces_partial_unique_active` in `MIGRATIONS`/`MIGRATION_IDS` and added `migrateWorkspacesActiveUniqueness(db)` called from `runMigrations(db)` after migration 013. The guard inspects `PRAGMA index_list(workspaces)` plus index columns/definitions and is a no-op when both partial unique indexes exist (`unique=1`, `partial=1`, `origin='c'`, `WHERE deleted_at IS NULL`) and no non-partial `origin='u'` unique constraints remain (preserving `id` primary key `origin='pk'`). Legacy databases with inline `UNIQUE` constraints are rebuilt with `PRAGMA foreign_keys = OFF` outside the transaction: copy every active and soft-deleted row into `workspaces_new`, swap via `DROP TABLE`/`RENAME`, recreate `idx_workspaces_active`, `idx_workspaces_active_slug` and `idx_workspaces_active_path`, run `PRAGMA foreign_key_check` (throwing on any violation), and restore `PRAGMA foreign_keys = ON` in `finally`. Missing/invalid partial indexes without legacy constraints are repaired idempotently.
* **Seed safety:** `seedDatabase()` now guards the optional `ws_mothership` demo seed with `slug = ? OR id = 'ws_mothership'` (including soft-deleted history) and inserts its seed session only when `ws_mothership` is still active (`deleted_at IS NULL`), so a deleted demo workspace is not silently resurrected on reboot.
* **Queries/routes/UI:** `apps/server/src/db/queries.ts` `findWorkspaceBySlugOrPath` now selects active rows only with explicit parentheses (`WHERE (slug = ? OR local_path = ?) AND deleted_at IS NULL LIMIT 1`) and `updateWorkspacePlanFlag` scopes updates to `id = ? AND deleted_at IS NULL`; historical rows with the same slug but a different ID remain untouched. `apps/server/src/routes/workspaces.routes.ts` comments updated to describe active-row uniqueness, disk-directory conflict refusal via `cloneRepository` (`fs.existsSync`/exclusive `mkdirSync`), and partial-index race handling through `isWorkspaceUniqueConflict`; SQLite still emits `UNIQUE constraint failed: workspaces.slug`/`workspaces.local_path` from the partial unique indexes, which the existing conflict mapper handles. `apps/web/src/components/modals/CloneRepoModal.tsx` 409 copy now reads `That repository is already cloned or its /workspaces folder still exists on this VPS.`
* **Focused tests:** `migrations.test.ts` **8 passed** (including 014 registration; fresh DB partial unique indexes with no `origin='u'` and preserved `pk`; legacy inline-UNIQUE rebuild preserving active/soft-deleted workspaces plus linked sessions/runs/pull_requests/attachments with zero `PRAGMA foreign_key_check` errors; re-inserting active row with same slug/path as soft-deleted row succeeds; duplicate active slug/local_path fails `SQLITE_CONSTRAINT_UNIQUE`; repeated `runMigrations` idempotent; deleted `ws_mothership` seed not resurrected). `workspaces.routes.test.ts` covers purge + re-clone (`201` new ID, old soft-deleted workspace and historical `pull_requests` preserved under old ID, subsequent active duplicate `409`), unpurged directory re-clone refusal (`409`, directory untouched), and sanitized partial-index uniqueness conflicts for both `slug` and `local_path` with owned-clone/staging cleanup. Focused five-file run (`migrations.test.ts`, `workspaces.routes.test.ts`, `git-hardening.test.ts`, `files.service.test.ts`, `diff.service.test.ts`) = **104 passed (5 files)**; logs under `/tmp/opencode/option-b-reclone/focused/`.
* **Full sequential gate (logs under `/tmp/opencode/option-b-reclone/gate/`):** `pnpm format:check` exited `1` only on untouched pre-existing operator `.impeccable/hook.cache.json`; `pnpm format:check '!.impeccable/hook.cache.json'` passed; `pnpm -r typecheck` passed; `pnpm lint` passed; `pnpm -r build` passed; `pnpm test` passed with **525 web passed (41 files) + 687 server passed (46 files)**; `pnpm --filter @mothership/server test:e2e` passed with **79 passed (1 file)**; `git diff --check` passed. Total **1,291** automated tests.
* **Final state:** all Option B changes remain unstaged and uncommitted for independent review; `PLAN.md` untouched with **R3 `- [ ]` unchecked**; operator-owned files untouched; existing unstaged Stage 2B doc updates in `docs/MARKETING.md` and `VERIFICATION.md` §§78–81 preserved.

## 83. Release 51ca00b — push, rebuild, live migration 014 and UI purge/re-clone verification (18 Dec 2026)

* **Push and VPS alignment:** pre-push local `HEAD` was `51ca00b3adae887bb9ac6c58ca5195bb94ae8ece55beeba04e1c37d191087ab5` with `origin/main` at `df31feb20e81c19a7ec23e0e214b10a98e2f13fef10c2c15d2e26b3e89048abb`, staging area empty, and only pre-existing operator-owned paths (`AGENTS.md`, `.cursor/`, `.kiro/`, `CLAUDE.md`) present. Normal fast-forward `git push origin main` updated `df31feb..51ca00b` (including `33abd18`); local `HEAD`, `origin/main` and `git ls-remote origin refs/heads/main` all equal `51ca00b3adae887bb9ac6c58ca5195bb94ae8ece55beeba04e1c37d191087ab5`. VPS `/home/ubuntu/mother-ship-code` was clean on `main` at `df31feb` and fast-forwarded to `51ca00b`; post-pull `HEAD` matched `51ca00b`. Evidence: `/tmp/opencode/release-51ca00b/local-pre-push.log`, `push.log`, `post-push-refs.log`, `vps-pull.log`.
* **Pre-migration DB safety and VPS rebuild:** took a temporary VPS-side SQLite consistency backup of `/app/data/mothership.db` before restarting `app` (`/tmp/mothership-db-pre-014.sqlite`, mode `600`, removed after migration verification). `docker compose build` and `docker compose up -d` succeeded; `mothership-code-app-1` and `mothership-code-runner-1` were recreated and became `healthy`, while `mothership-code-caddy-1` remained `running`. Live `/etc/caddy/Caddyfile` SHA-256 `4a58cf59756adee7327a9eb1ea03cb6e7553881e9ddfab54c0937a4851d5b637` matches local `Caddyfile` byte-for-byte. Evidence: `vps-db-backup.log`, `vps-compose-deploy.log`, `backup-removed.log`, `caddy-live-hash.log`.
* **Hardening, runtime and HTTPS checks:** `app` and `runner` run as `10001:10001` with `read_only=true`, `cap_drop=["ALL"]`, `security_opt=["no-new-privileges:true"]` and empty `PortBindings`; only `caddy` publishes host ports 80/443 TCP and 443 UDP. Runner mounts are only `mothership-code_mothership_cache` -> `/cache` and `mothership-code_mothership_workspaces` -> `/workspaces`, plus tmpfs `/app` and `/tmp` (`mode=1777`); `/app/data` is absent (`APP_DATA_PRESENT=no`) and zero `MOTHERSHIP_*` env key names exist in runner config or `env`. App startup log is clean (`listening`, database/workspaces paths) and runner startup log is clean (`listening`, `sandbox off`, `auth configured`). `GET /healthz` -> HTTP 200 `ok`; `GET /api/v1/health` -> HTTP 200 `{"status":"ok"}`; responses carry HSTS, strict CSP, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` and HTTP/2 `alt-svc`. All nine checked production HTML/asset fingerprints match local `apps/web/dist` byte-for-byte. Evidence: `vps-runtime-verify.log`, `https-health-headers.log`, `assets-compare.log`.
* **Live migration `014_workspaces_partial_unique_active` on `/app/data/mothership.db`:** `PRAGMA index_list(workspaces)` returned `idx_workspaces_active_path` (`unique=1`, `partial=1`, `origin='c'`, column `local_path`, SQL `CREATE UNIQUE INDEX idx_workspaces_active_path ON workspaces(local_path) WHERE deleted_at IS NULL`), `idx_workspaces_active_slug` (`unique=1`, `partial=1`, `origin='c'`, column `slug`, SQL `CREATE UNIQUE INDEX idx_workspaces_active_slug ON workspaces(slug) WHERE deleted_at IS NULL`), non-unique `idx_workspaces_active`, and `sqlite_autoindex_workspaces_1` (`origin='pk'`, column `id`). `origin_u_count: 0`, `pk_indexes: ["sqlite_autoindex_workspaces_1"]`, and `PRAGMA foreign_key_check` returned `fk_violations: 0`. Temporary pre-migration backup deleted after verification. Evidence: `migration-014-inspect.log`, `backup-removed.log`.
* **Live UI purge + re-clone end-to-end (09:09Z):** fresh isolated Helium headless profile logged in once without logging the credential. Preflight `GET /api/v1/workspaces` and `/api/v1/sessions` both returned `total: 0`; no active `orbit-status-demo` workspace or `/workspaces/orbit-status-demo` directory existed. Cloned public `https://github.com/climin-ai/orbit-status-demo` through the **Clone GitHub Repo** modal with no PAT: `POST /api/v1/workspaces` HTTP `201`, `id_1 = 7b0b6834-8078-4cc1-ab0a-ab35676df8d3`; UI tab showed `orbit-status-demo`, Workspace Details showed the repository URL and `PLAN.md detected`, with no conflict copy, 0 unexpected console/network errors, 0 CSP violations and 0 horizontal overflow. Opened Workspace Details -> **Remove Repo**, checked **Also delete repository files from `/workspaces`**, confirmed: `DELETE /api/v1/workspaces/7b0b6834-8078-4cc1-ab0a-ab35676df8d3?purge_files=true` HTTP `200` `{deleted:true, files_purged:true}`, dialog closed and UI returned to `No repositories yet` / `No open workspace` with no workspace name remaining. Immediately re-cloned `https://github.com/climin-ai/orbit-status-demo` through the UI Clone modal without touching SQLite: `POST /api/v1/workspaces` HTTP `201`, `id_2 = fa5c8730-a43c-4662-9e99-617dbedfcbe0` (`id_2 !== id_1`), workspace opened cleanly with the same details, no `That repository is already cloned...` 409 copy, 0 unexpected errors/CSP/overflow. Evidence: `live-verify.mjs`, `live-verify.json`, `live-verify.log`, `live-verify-console.log`, `shots/01-cloned-id1.png`, `shots/02-removed-id1.png`, `shots/03-recloned-id2.png`.
* **Cleanup back to clean baseline (09:09–09:10Z):** removed `id_2` via UI **Remove Repo** with the purge checkbox: `DELETE /api/v1/workspaces/fa5c8730-a43c-4662-9e99-617dbedfcbe0?purge_files=true` HTTP `200` `{deleted:true, files_purged:true}`, UI returned to `No repositories yet` / `No open workspace`. No sessions were created; `GET /api/v1/sessions` returned `total: 0`; `GET /api/v1/workspaces` returned `total: 0` after both removals. Logout `POST /api/v1/auth/logout` HTTP `200` `{authenticated:false}`, cleared cookies/localStorage/sessionStorage, returned to login, cookies after logout `[]`, temporary browser profile removed. VPS post-cleanup checks: `/workspaces/orbit-status-demo` absent (`ORBIT_PRESENT=no`), `/app/data/attachments` empty (`ATTACHMENTS_COUNT=0`), `GIT_AUTH_HELPERS=0` (zero `.git-auth-*` helper dirs), active workspaces `0`, active sessions `0`; read-only DB inspection preserved both historical soft-deleted rows under their old IDs (`7b0b6834-8078-4cc1-ab0a-ab35676df8d3` deleted `2026-12-18T09:09:54.352Z`; `fa5c8730-a43c-4662-9e99-617dbedfcbe0` deleted `2026-12-18T09:09:58.511Z`), with partial unique indexes intact (`origin_u_count: 0`, `pk` preserved, `fk_violations: 0`). Pre-existing historical workspace directories (`audio-labs-pro`, `net-watch-pro`, `screen-studio-pro`) and prior soft-deleted rows were left untouched; app/runner logs after the live run remained clean. Evidence: `post-cleanup-verify.log`, `post-live-logs.log`, `shots/04-removed-id2.png`, `shots/05-logged-out.png`.
* **Docs reconciliation (unstaged):** `docs/MARKETING.md` current production release targets updated to `51ca00b` (including header, recording target, C2 posture, checklist and smoke-test entries) while retaining verified `df31feb` Stage 2B evidence accurately and noting `51ca00b` adds Option B active-only workspace re-cloning verified live after purged deletion. `PLAN.md` was not modified and line 394 remains `- [ ] **R3 Record the demo and submit on HackerSquad (was 6.2)**`. `pnpm format:check '!.impeccable/hook.cache.json'` passed and `git diff --check` passed. Doc updates remain unstaged/uncommitted for review; no application code, operator-owned files, packages or lockfiles were modified.
* **Evidence directory:** `/tmp/opencode/release-51ca00b/` contains the sanitized logs and screenshots listed above (`local-pre-push.log`, `push.log`, `post-push-refs.log`, `vps-pull.log`, `vps-db-backup.log`, `vps-compose-deploy.log`, `vps-runtime-verify.log`, `migration-014-inspect.log`, `backup-removed.log`, `caddy-live-hash.log`, `caddy-live-Caddyfile`, `https-health-headers.log`, `assets-compare.log`, `preflight-files.log`, `preflight-db-state.log`, `live-verify.mjs`, `live-verify.json`, `live-verify.log`, `live-verify-console.log`, `post-cleanup-verify.log`, `post-live-logs.log`, and `shots/`).

## 84. Slice G10 — Markdown nested fences, per-row session delete and SSRF-hardened `web_fetch` (18 Dec 2026)

* **Authoritative specifications amended:** `PRD.md` §4 expands the locked tool contract from 6 to **7 core tools** and adds `web_fetch { url }` (HTTP/HTTPS only; private/loopback/link-local/cloud-metadata SSRF blocklist with DNS resolution and pinned connection lookup; manual redirect hop validation; 10s timeout; 2 MB raw cap; 50 KB extracted output cap; HTML stripped to plain text/Markdown; strictly tagged as untrusted external data). It records that Chat Mode attaches **only `web_fetch`** (zero workspace/filesystem/shell tools; no open-ended search without an explicit URL), documents migration `014_add_web_fetch_tool`, and documents the LeftSidebar per-row `Trash` delete controls + `Delete session?` confirmation dialog for both `Chat Sessions` and `VPS Projects`. `ARCHITECTURE.md` §2/§3 adds `agent/tools/web-fetch.ts`, the 7-tool contract, Chat Mode `tools: { web_fetch }` + `stepCountIs(5)`, the SSRF/pinned-DNS/redirect/cap flow, migration `014_add_web_fetch_tool`, and the sidebar delete controls. `DESIGN.md` §5.3/§6.2 adds the quiet `Web Fetch` row/blocked-details treatment, grouped clean `Web Fetch` calls, and per-row delete controls/dialog. `docs/DATABASE.md` §2.6 widens `tool_calls.tool_name` CHECK to include `'web_fetch'` and documents `014_add_web_fetch_tool` in the migration order. `docs/SECURITY.md` adds the `web_fetch` control row, updated output/time caps, and §3.12.1 residual network assumptions. `docs/API.md` §3.4 documents the UI per-row session delete/kind-safe next selection and §3.5 updates Chat Mode (`tools: { web_fetch }`, `stopWhen: stepCountIs(5)`, no open-ended search) plus the `web_fetch` tool contract. `PLAN.md` adds G10 as `[x]` under Phase G while **R3 remains `- [ ]` unchecked**.
* **Markdown nested/variable fences (`apps/web/src/lib/markdown.ts`):** replaced the fixed triple-backtick matcher with opening fence parsing for variable-length backtick (` ``` `, ` ```` `) and tilde (` ~~~ `) fences; closing fences require the same character, length `>=` opening length, and optional trailing whitespace only. Triple-backtick blocks now track `nestedDepth`: an interior opening fence with a non-empty info string is appended as nested content, and a bare closing fence while `nestedDepth > 0` decrements depth and stays inside the outer block instead of terminating it. 4+ backtick blocks keep inner triple backticks until their matching 4+ closing fence; unclosed blocks still render through EOF. `markdown.test.ts` adds the nested ` ```markdown ` + inner ` ```bash\ngit clone ...\n``` ` regression, the 4-backtick regression, unclosed-EOF rendering, and tilde variable-length coverage.
* **LeftSidebar per-row session delete (`session-store.tsx`, `LeftSidebar.tsx`, `WorkspaceSubHeader.tsx`):** `session-store.tsx` exports `pickNextActiveSessionAfterDelete()` and `deleteSession()` uses it so deleting an active Chat session selects the next remaining Chat session (or `null`), and deleting an active Code session selects the next Code session in the same `workspace_id` (or `null`) — never jumping between Chat and Code. `LeftSidebar.tsx` renders a sibling `Trash` button (`aria-label="Delete <title>"`, `title="Delete session"`, 28×28, hover/focus reveal on desktop and always visible below `lg`) on every row in both `VPS Projects` and `Chat Sessions`, with the main session button kept as `min-w-0 flex-1` and existing active cherry styling intact. Clicking the trash opens a solid `Delete session?` `<Dialog>` naming the session, explaining soft-delete + attachment purge, with `Cancel` and a crimson `Delete session` button with `CircleNotch` spinner, guarded against closing mid-request; errors render with `role="alert"` and `WorkspaceSubHeader` catches thrown delete errors into a crimson toast. `g10-ui.test.ts` covers both rows, dialog/guard copy, kind/workspace-safe selection, `Web Fetch` rendering/grouping, and `tool-web_fetch` grouping.
* **SSRF-hardened `web_fetch` (7th tool):**
  * **Shared schema/limits (`packages/shared/src/tools.schema.ts`):** added `'web_fetch'` to `TOOL_NAMES`, `TOOL_LIMITS` (`WEB_FETCH_TIMEOUT_MS: 10_000`, `WEB_FETCH_MAX_RAW_BYTES: 2 * 1024 * 1024`, `WEB_FETCH_MAX_BYTES: 50 * 1024`, `WEB_FETCH_MAX_REDIRECTS: 5`), `webFetchArgsSchema = z.object({ url: z.string().trim().min(1).max(2048) }).strict()`, `toolArgsSchemas.web_fetch`, and `WebFetchArgs`; `sandbox-core.ts` includes `web_fetch` in `ToolName` and `READ_ONLY_TOOLS` (allowed in `read_only`, `workspace_jail`, `plan`, `ask`, and Chat Mode).
  * **Migration `014_add_web_fetch_tool` (`apps/server/src/db/migrations.ts`):** registered in `MIGRATIONS`/`MIGRATION_IDS`; inspects `sqlite_master` and skips cleanly when `'web_fetch'` is already in the `tool_calls` DDL; otherwise pauses `foreign_keys` outside the transaction, creates `tool_calls_new` with the 7-tool CHECK, copies all rows, drops/renames, recreates `idx_tool_calls_run_created`, runs `PRAGMA foreign_key_check`, and restores `foreign_keys = ON` in `finally`. `migrations.test.ts` covers registration, fresh-database `web_fetch` insertion/idempotency, and legacy `tool_calls` row preservation + rejection before upgrade + acceptance after rebuild.
  * **Executor (`apps/server/src/agent/tools/web-fetch.ts`):** exports `executeWebFetch`, pure `isBlockedIp`, `stripHtmlToText`, and the test-only `setWebFetchTransportForTests` seam. Rejects non-http(s) schemes, userinfo credentials, empty/blocked hostnames (`localhost`, `*.localhost`, `*.local`, `*.internal`, metadata hostnames), and all listed IPv4 ranges (`0/8`, `10/8`, `100.64/10`, `127/8`, `169.254/16`, `172.16/12`, `192.0.0/24`, `192.0.2/24`, `192.168/16`, `198.18/15`, `224/4`, `240/4`) plus IPv6 `::`, `::1`, `fc00::/7`, `fe80::/10`, `ff00::/8`, non-global addresses, and IPv4-mapped/compatible forms (including `::ffff:169.254.169.254` and `::ffff:7f00:1`). Non-IP hostnames resolve via `dns.lookup(..., { all: true, verbatim: true })`; empty or any blocked answer fails closed with `blocked: 'sandbox_violation'`. `node:http`/`node:https` connections use a pinned custom `lookup` returning the verified address/family. Redirects (301/302/303/307/308, max 5) resolve relative `Location` and re-run full URL/DNS/IP validation on every hop before connecting. Enforces 10s timeout + `ctx.abortSignal` abort, 2 MB raw byte cap (stream destroyed/fails cleanly), text/JSON/XML/HTML content types only, `<script>/<style>/<noscript>/<svg>/<template>` stripping, 50 KB final output cap with `truncated: true`, and the exact untrusted-external-data boundary header. `tools/index.ts` registers `web_fetch: executeWebFetch`.
  * **Orchestrator/prompts/pruning:** `orchestrator.ts` refactors the audited tool wrapper and exports `buildChatToolSet({ runId, sessionId, writer, timing, abortSignal })` registering **only `web_fetch`** with a read-only repo-free context, reusing `insertToolCall`/`completeToolCall`/doom-loop policy/approval logic; `buildToolSet` adds `web_fetch` alongside the six workspace tools; Chat Mode `streamText` passes `tools: chatTools` and `stopWhen: stepCountIs(5)`. `prompts.ts` updates `TOOL_CONTRACT` to “You have seven tools and no others”, lists `web_fetch { url }` with the 10s/50 KB/private-IP note and untrusted fetched-data rule, and `buildChatSystemPrompt()` states only `web_fetch { url }` is available, no repository/filesystem/shell/open-ended search tools, explicit URL only, never fabricate search results, and fetched content is untrusted reference data. `prune.ts` adds `'tool-web_fetch'` to `PRUNABLE_TOOL_TYPES`. `prompts.test.ts` asserts seven tools + `web_fetch` + Chat Mode contract; `web-fetch.test.ts` covers protocol/credential/hostname/IP/private-DNS/any-blocked-answer/redirect-hop/pinned-address/binary MIME/script-strip/50 KB truncation/2 MB raw cap/timeout/abort paths; `e2e.agent.test.ts` verifies Chat Mode `providerBody.tools` contains only `web_fetch`, executes/audits a clean fetch with pinned DNS (`status: success`), and audits `http://169.254.169.254/latest/meta-data` as `blocked` with no transport call.
  * **Frontend tool UI:** `ToolCallCard.tsx` imports `Globe`, maps `web_fetch` to `Web Fetch`/royal, targets `record.url`, and includes `web_fetch` in quiet inline rows (blocked/failed remain expandable with `BLOCKED`/`ERROR`); `feed-parts.ts` includes `'tool-web_fetch'` in `READ_ONLY_TOOL_TYPES` so clean consecutive read/fetch calls group while single calls render `Web Fetch  https://...`.
* **Isolated production browser verification (`NODE_ENV=production`, no live `/workspaces` or production DB touched):** booted `apps/server` on `http://127.0.0.1:4400` with isolated SQLite/workspace fixtures under `/tmp/opencode/g10-browser/run/` and a local mock OpenAI-compatible SSE provider on `127.0.0.1:4401`, using Helium headless with a fresh profile. **Markdown fix:** `MARKDOWN_CHECK` streamed ` ```markdown ` containing inner ` ```bash\ngit clone https://github.com/climin-ai/orbit-status-demo.git\n``` `; the assistant article had `preCount: 1`, `gitCloneInPre: true`, `gitCloneOutsidePre: false`, `doneOutsidePre: false` (one `CodeBlock`, zero paragraph split). **LeftSidebar delete:** Code Mode `Delete G10 Code delete` and Chat Mode `Delete G10 Chat delete` buttons were present (28×28, `title="Delete session"`, opacity `1` after focus), each opened `Delete session?` naming the session with soft-delete + attachment-purge copy, confirmed `DELETE /api/v1/sessions/:id` HTTP `200`, removed the row, kept `G10 Code keep`/`G10 Chat keep`, and preserved Code Mode / Chat Mode respectively (`hasVpsProjects`/`hasChatSessions` stayed in-family). **Web Fetch UI:** Chat Mode `FETCH_GOOD` rendered a quiet `Web Fetch https://example.com/g10-page` row (no `<details>`, no `BLOCKED`) and `FETCH_BLOCKED` rendered an expandable `Web Fetch http://169.254.169.254/latest/meta-data` row with `BLOCKED`; the fake transport was called exactly once with `url: https://example.com/g10-page`, `address: 93.184.216.34`, `family: 4`, and never for the blocked URL. **Responsive/theme:** Dark and Light at `1440×900` and `390×844` all had `scrollWidth === innerWidth` (1440/390), Web Fetch/clean URL/BLOCKED content visible, `0` unexpected console/network errors, `0` CSP violations (2 expected anonymous `GET /api/v1/auth/me` 401s before login). Screenshots: `/tmp/opencode/g10-browser/shots/01-code-delete-1440-dark.png`, `02-chat-delete-1440-dark.png`, `03-markdown-1440-dark.png`, `04-web-fetch-1440-dark.png`, `05-web-fetch-1440-dark.png`, `06-web-fetch-1440-light.png`, `07-web-fetch-390-light.png`, `08-web-fetch-1440-dark-final.png`, `09-web-fetch-390-dark.png`. Evidence: `/tmp/opencode/g10-browser/results.json`, `verify.log`, `verify-console.log`, `harness.ts`, `run/web-fetch-calls.json`. Temporary app/mock servers were stopped and the temporary browser profile removed.
* **Final verification gate (sequential, logs under `/tmp/opencode/g10/gate-final/`):**
  * `pnpm format:check '!.impeccable/hook.cache.json'` — `All matched files use Prettier code style!` (exit 0)
  * `pnpm -r typecheck` — clean (exit 0)
  * `pnpm lint` — clean (exit 0)
  * `pnpm test` — **534 web passed (42 files) + 754 server passed (47 files)** (exit 0)
  * `pnpm --filter @mothership/server test:e2e` — **80 passed (1 file)** (exit 0)
  * `pnpm -r build` — clean (exit 0)
  * `git diff --check` — clean (exit 0)
  * **Total automated tests:** **1,368** (534 web + 754 server + 80 E2E). Focused runs: web 6 files / 86 tests; server 3 files / 127 tests.
* **Final state:** all G10 changes remain unstaged and uncommitted for independent review; `PLAN.md` G10 is `[x]` and **R3 remains `- [ ]`**; no new npm packages, lockfile changes, application config changes or operator-owned file edits were made. Existing unstaged `docs/MARKETING.md` and `VERIFICATION.md` §83 release reconciliation remain preserved.

## 85. Final login copy, security/bug audit and `/unslop` polish (18 Dec 2026)

* **Login copy polish:** `apps/web/src/pages/LoginPage.tsx` now renders the exact `h2` `Welcome to Mothership Code!`, tagline `"Find your vibe. Ship your code."` (with surrounding double quotes), and subheading `Super User Sign in!`, while preserving `Super Password`, the mono domain subtitle, `Sign In`, `Self-hosted VPS · HTTP-only JWT session`, the globe showcase, trademark note, and zero `text-white`. `DESIGN.md` §6.1 and `apps/web/src/lib/__tests__/g8-ui.test.ts` were synchronized to these exact strings.
* **Security audit fixes (`apps/server/src/agent/tools/web-fetch.ts`):**
  * `isBlockedIp(rawIp)` now fails closed: empty/whitespace hostnames and malformed/non-IP inputs return `true` instead of `false`.
  * `resolveDestination(rawUrl)` now allows only standard HTTP/HTTPS ports: `url.port === ''`, `http:` on `80`, or `https:` on `443`; non-standard or mismatched ports (`:22`, `:6379`, `https://example.com:80`, `http://example.com:443`) return `blocked: true` with `Only standard HTTP (80) and HTTPS (443) ports are allowed`.
  * `web-fetch.test.ts` adds fail-closed empty/malformed `isBlockedIp` cases, blocked port cases, and allowed `https://example.com:443` / `http://example.com:80` cases. `docs/SECURITY.md` §3.12.1 and the `PRD.md` §4 `web_fetch` row briefly document standard ports `(80/443)`.
* **Bug audit and `/unslop` polish:**
  * `LeftSidebar.tsx` Automations `/next` now calls `setAppMode('code')` before `void refreshPlan(); setDrawer('files');` when a workspace exists, so opening Automations from Chat Mode switches to Code Mode and opens `VPS Files` instead of leaving Chat Mode where `/next` is rejected. `g10-ui.test.ts` asserts the ordering.
  * `runMigrations(db)` now calls `apply.immediate();` instead of deferred `apply();` so `busy_timeout` waits cleanly during concurrent DB openings instead of failing with `SQLITE_BUSY` on deferred lock upgrades.
  * 4px grid polish: LeftSidebar Chat session model chip `max-w-[90px]` → `max-w-[96px]`; FloatingComposer model label `max-w-[110px]` → `max-w-[112px]`.
* **Isolated production browser verification (`NODE_ENV=production`, temp SQLite/workspaces under `/tmp/opencode/final-audit/browser/run/`, port `127.0.0.1:4400`):** fresh headless Helium profile verified in Dark and Light at `1440×900` and `390×844`:
  * Login screen rendered `Welcome to Mothership Code!`, `"Find your vibe. Ship your code."`, `Super User Sign in!`, and `Super Password` in all four theme/viewport combinations with `scrollWidth === innerWidth` (1440/390) and zero overflow.
  * After login with a cloned fixture workspace, clicking **Automations `/next`** while in **Chat Mode** switched cleanly to **Code Mode** (`codeModePressed: true`, `chatModePressed: false`, `appModeStorage: code`) and opened **VPS Files** (`automationsExpanded: true`, `README.md` and `PLAN.md Queue` visible) in Light and Dark at both `1440×900` and `390×844`, with zero horizontal overflow.
  * `0` unexpected console/network errors, `0` CSP violations (4 expected anonymous `GET /api/v1/auth/me` 401s during login/reload checks). Screenshots: `/tmp/opencode/final-audit/browser/shots/01-login-1440-dark.png`, `02-login-390-dark.png`, `03-login-390-light.png`, `04-login-1440-light.png`, `05-automations-1440-light.png`, `06-automations-open-1440-light.png`, `07-automations-open-390-light.png`, `08-automations-open-1440-dark.png`, `09-automations-open-390-dark.png`. Evidence: `/tmp/opencode/final-audit/browser/results.json`, `verify.log`, `harness.ts`. Temporary app server stopped and browser profile removed.
* **Final sequential gate (logs under `/tmp/opencode/final-audit/gate/`):**
  * `pnpm format:check '!.impeccable/hook.cache.json'` — `All matched files use Prettier code style!` (exit 0)
  * `pnpm -r typecheck` — clean (exit 0)
  * `pnpm lint` — clean (exit 0)
  * `pnpm test` — **535 web passed (42 files) + 766 server passed (47 files)** (exit 0)
  * `pnpm --filter @mothership/server test:e2e` — **80 passed (1 file)** (exit 0)
  * `pnpm -r build` — clean (exit 0)
  * `git diff --check` — clean (exit 0)
  * **Total automated tests:** **1,381** (535 web + 766 server + 80 E2E). Focused audit runs: `web-fetch.test.ts` 75 passed; web `g8-ui` + `g10-ui` + `appearance-contract` 62 passed.
* **Final state:** all changes remain unstaged and uncommitted for commit; `PLAN.md` G10 remains `[x]` and **R3 remains `- [ ]`**; existing unstaged `docs/MARKETING.md` and prior `VERIFICATION.md` §§83–84 preserved; no new npm packages, lockfile changes, or operator-owned file edits were made.


## 86. HackerSquad Startup Track submission confirmed (19 Dec 2026)

* **Submission record:** The `mother-ship-code` HackerSquad Startup Track entry was submitted on **Sat, 19 Dec 2026 at 05:42:11 GMT** and is now locked. **Submission ID:** `8d69ec12-41dd-4d15-a562-7666ba080c34`. The read-only project submission page shows `Project submitted`, the live URL <https://mothership.zvirox.in>, the public GitHub repository <https://github.com/climin-ai/mother-ship-code>, the uploaded demo video (`Watch demo`), and the judge demo password field. The demo password is intentionally not recorded in this repository.
* **Evidence:** Submission review screenshot `/home/zvirox/Pictures/Screenshots/Screenshot_20261219_152902.png` and locked submission screenshot `/home/zvirox/Pictures/Screenshots/Screenshot_20261219_152919.png`. The locked entry states the submission time and `This entry is locked.` with the submission ID above.
* **Documentation updated:** `PLAN.md` R3 marked `[x]` with the submission confirmation note. `docs/MARKETING.md` header and submission status updated, and the post-submit confirmation checklist items marked complete. `VERIFICATION.md` §86 records the submission evidence without secrets. No application code, tests, configuration, deployment, operator files or credentials were modified by this documentation update.
