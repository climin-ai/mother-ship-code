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
