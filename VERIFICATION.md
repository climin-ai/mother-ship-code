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
- **Capability display**: `GET /api/v1/system` returns a safe boolean `run_command_enabled`; the top
  bar shows a "Shell disabled" chip when it is false. No client-side switch can change it.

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
