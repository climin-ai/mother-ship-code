# fix-and-features.md — Mothership Code

## 1. Release strategy

| Item | Decision |
|---|---|
| Baseline commit | `3fe078c` |
| Repository | [climin-ai/mother-ship-code](https://github.com/climin-ai/mother-ship-code) |
| Buildathon | December 14–20, 2026 |
| VPS deployment | December 18, 2026 |
| Submission deadline | December 21, 2026 at 07:59 UTC / 1:29 PM IST |
| Release scope | Option A |
| Existing Phase C | After submission |
| Architecture | Existing TypeScript monorepo |
| Agent tools | Existing six tools |
| Deployment | Docker Compose + Caddy |

### Release scope

| Feature | Before submission | After submission |
|---|:---:|:---:|
| Critical bug fixes | ✅ | |
| Release security hardening | ✅ | |
| `/next` execution fixes | ✅ | |
| PR shipping reliability | ✅ | |
| Dark / Light / System mode | ✅ | |
| Markdown and text attachments | ✅ | |
| Code and CSV attachments | ✅ | |
| Screenshot upload and paste | ✅ | |
| Image understanding | ✅ | |
| Full command isolation | | ✅ |
| Existing Phase C | | ✅ |
| Additional shadcn presets | | ✅ |
| Folder attachments | | ✅ |
| PDF, DOCX, XLSX | | ✅ |
| Video attachments | | ✅ |
| Integrated browser testing | | ✅ |
| Dedicated Mothership CLI | | ✅ |
| Model pricing and cost calculation | | ✅ |

## 2. Mandatory development rules

- Follow the existing `AGENTS.md` source-of-truth hierarchy.
- Update affected specifications before implementing new features.
- Obtain approval before adding dependencies or changing locked architecture.
- Preserve the six agent tools and existing permission modes.
- Preserve non-root execution, `cap_drop: ALL`, and `no-new-privileges`.
- Preserve strict CSP, HTTPS, approval requirements and `snapshot_id` binding.
- Keep all implementation code in TypeScript.
- Record verification commands and results in `VERIFICATION.md`.
- Never mark a task complete without successful verification.
- Keep deferred work outside the active `/next` queue until explicitly activated.

### PLAN.md compatibility

Task headings must follow the format expected by the existing parser.

> ```markdown
> - [ ] **D1 Fix /next execution**
>   * Priority: Critical
>   * Build: Description of the work.
>   * Files: Relevant files.
>   * **Verify:** `pnpm --filter @mothership/server test:e2e`
> ```

Annotations, priorities and evidence tags belong below the heading.

The current `/next` implementation reads the workspace root `PLAN.md`. This document remains a planning reference until approved tasks are integrated into that file. When integrating, preserve the intended execution order and avoid duplicating existing tasks 5.2 and 6.2.

---

# PART I — BEFORE BUILDATHON SUBMISSION

## Phase D — Critical fixes and release reliability

**Priority:** Critical  
**Target:** December 15–16

### D1 — Fix `/next` execution

- [ ] **D1 Fix next-slice execution from the composer and Files drawer**

**Problem**

The Files drawer sends `/next` as ordinary message text while the server determines slice injection from the selected mode.

**Required changes**

- Recognize an exact `/next` command from Build or Next mode.
- Resolve the next unchecked task server-side.
- Preserve the stored session mode.
- Preserve the effective workspace permission.
- Require an intentional mode change when invoked from Ask or Plan.
- Show a clear message when `PLAN.md` is missing or complete.
- Never interpret ordinary sentences containing `/next` as commands.

**Affected files**

- `apps/server/src/routes/chat.routes.ts`
- `apps/server/src/services/plan.service.ts`
- `VpsFilesDrawer.tsx`
- `AgentWorkspace.tsx`
- Agent integration tests

**Verify:** `pnpm --filter @mothership/server test:e2e`

Test valid `UIMessage[]` requests, read-only restrictions, missing plans, completed plans and ordinary messages.

---

### D2 — Preserve security before deployment

- [ ] **D2 Verify release security boundaries and document residual risks**

**Problem**

The current shell shares its operating-system user and container with the application. Environment filtering alone does not provide complete execution isolation.

**Required changes**

- Preserve existing container hardening.
- Verify protected paths and shell environment filtering.
- Verify permission enforcement and command cancellation.
- Keep elevated access unavailable when protections cannot be enforced.
- Restrict the Buildathon demonstration to trusted repositories and disposable demo data.
- Document remaining isolation limitations in `docs/SECURITY.md`.

**Explicitly excluded before submission**

- Root container startup.
- Additional Linux capabilities.
- A new runner service.
- Disabling Chromium sandboxing.
- Claims of complete command isolation.

Full execution isolation remains part of Phase C2.

**Release gate:** If deployment testing exposes an unresolved secret-access risk, restrict or disable shell execution for the deployed demonstration until it can be contained.

**Verify:** `pnpm --filter @mothership/server test:e2e`, followed by container security checks.

---

### D3 — Correct pnpm native dependency handling

- [ ] **D3 Document safe native dependency approval**

**Problem**

The existing command runner has no interactive stdin. Interactive dependency approval commands cannot reliably operate through it.

**Required changes**

- Follow the repository's pnpm 12 `allowBuilds` convention.
- Require operator approval for dependency build scripts.
- Preserve existing restrictions.
- Explain failed native dependency installations in the agent response.
- Update `docs/TESTING.md` and relevant agent instructions.

**Verify:** Test a trusted repository requiring native dependencies inside the release container.

---

### D4 — Verify the final Docker image

- [ ] **D4 Build and smoke-test the release image**

Earlier verification records already contain Docker testing. Repeat verification against the final release revision after the attachment and appearance changes.

**Verify:** `docker compose build` and `docker compose up -d` on the release test host, followed by these checks.

- Clean Docker image build.
- Successful Compose startup.
- Health endpoint.
- Admin authentication.
- Persistent storage.
- Non-root execution.
- GitHub repository cloning.
- Agent command execution.
- Attachment upload.
- Light and dark mode.
- HTTPS and CSP compliance.

Record the image size, commit SHA and results in `VERIFICATION.md`.

---

### D5 — Harden PR shipping and recovery

- [ ] **D5 Guarantee reviewed changes match the shipped commit**

**Problem**

A failed GitHub PR request after a successful push can leave a remote branch without a corresponding PR. Existing staged files also require explicit protection.

**Required changes**

- Preserve complete `snapshot_id` validation.
- Ensure the committed tree contains exactly the reviewed changes.
- Reject unrelated staged changes.
- Preserve reviewed lockfiles and existing diff limits.
- Retain branch and commit information when PR creation fails after a push.
- Reconcile existing GitHub PRs before retrying.
- Prevent duplicate PRs and duplicate commits.
- Provide a recoverable UI error.

**Affected files**

- `apps/server/src/services/diff.service.ts`
- PR routes and related queries
- `docs/API.md`
- `docs/DATABASE.md`, if persistence changes are required

**Verify:** `pnpm --filter @mothership/server test:e2e`

Include simulated GitHub failures, stale snapshots, unrelated staged changes and repeated retry attempts.

---

### D6 — Correct telemetry and timeout reporting

- [ ] **D6 Preserve completed-step usage and report configured limits**

**Required changes**

- Retain available completed-step token usage after cancellation or upstream failure.
- Avoid double counting completed steps.
- Use the configured command timeout in agent instructions.
- Distinguish unavailable model pricing from an actual zero-dollar cost.
- Keep full pricing calculations deferred.

**Verify:** `pnpm --filter @mothership/server test:e2e`

### Phase D completion criteria

- `/next` works without weakening permissions.
- PR shipping is recoverable and matches the reviewed snapshot.
- Release security limitations are accurately documented.
- The final container passes smoke testing.

---

## Phase E — Light mode and appearance

**Priority:** High  
**Target:** December 16

### E1 — Appearance specification

- [ ] **E1 Finalize the existing Mothership light and dark themes**

Use the approved `DESIGN.md` palette and existing CSS variables.

| Mode | Behaviour |
|---|---|
| Dark | Default on first visit |
| Light | Explicit light appearance |
| System | Follows operating-system preferences |

Preserve the following design decisions.

- Cherry royal dark red.
- Royal dark blue.
- Existing semantic status colours.
- Inter and JetBrains Mono.
- Solid surfaces.
- Existing accessibility and focus-ring requirements.

Additional colour presets remain deferred.

**Verify:** Review against `DESIGN.md` and `PRD.md`.

### E2 — Theme persistence

- [ ] **E2 Implement persistent appearance preferences**

- Store validated preferences in `localStorage`.
- Handle unavailable or corrupted storage.
- Apply the selected theme before first paint.
- Use a same-origin pre-paint asset generated from TypeScript.
- Preserve the strict CSP.
- Listen for operating-system appearance changes only in System mode.

**Verify:** `pnpm --filter @mothership/web test`

### E3 — Theme consistency

- [ ] **E3 Apply appearance tokens across every interface**

Cover authentication, sidebar, composer, chat messages, Markdown, code blocks, diff viewer, tool cards, drawers, dialogs, notifications and mobile layouts.

Remove hardcoded dark-only styling where it conflicts with approved tokens.

**Verify:** Check both themes across desktop and mobile, including all six component states.

### E4 — Appearance selector

- [ ] **E4 Add appearance controls to Settings**

Proposed interaction

```text
Settings
└── Appearance
    ├── Dark        ✓
    ├── Light
    └── System
```

Changes should apply immediately and survive reload.

**Verify:** Test selection, persistence, keyboard navigation, contrast and first-paint behaviour.

### Phase E completion criteria

Dark, Light and System modes work consistently without CSP violations, colour flashes or additional dependencies.

---

## Phase F — Chat attachments MVP

**Priority:** High  
**Target:** December 16–18

### F0 — Attachment contract

- [ ] **F0 Approve attachment specifications and dependencies**

Update the following documents before implementation.

- `PRD.md`
- `ARCHITECTURE.md`
- `DESIGN.md`
- `docs/API.md`
- `docs/DATABASE.md`
- `docs/AUTH_SECURITY.md`
- `docs/SECURITY.md`
- `docs/DEPENDENCIES.md`

### Supported attachment types

| Type | Examples | Agent behaviour |
|---|---|---|
| Markdown | `PLAN.md`, `README.md` | Read and analyse text |
| Plain text | `.txt`, `.log` | Read and analyse text |
| Source code | `.ts`, `.tsx`, `.js`, `.py`, `.css` | Review source as text |
| Structured text | `.json`, `.yaml`, `.xml` | Analyse bounded text |
| CSV | `.csv` | Analyse bounded rows and columns |
| Screenshots | PNG, JPEG, WebP | Send normalized image to a vision-capable model |

Unsupported formats must return a clear explanation.

**Verify:** Review the attachment contract across the affected specifications and record dependency decisions before implementation.

### F1 — Storage and database

- [ ] **F1 Add session-scoped attachment storage**

Store uploaded originals outside the Git workspace.

```text
${DATA_DIR}/attachments/
└── <session_id>/
    └── <attachment_id>/
        ├── original
        └── processed-preview
```

Proposed SQLite table `attachments`

| Column | Purpose |
|---|---|
| `id` | Server-generated identifier |
| `session_id` | Owning session |
| `workspace_id` | Owning workspace |
| `original_name` | Sanitized display name |
| `media_type` | Validated file type |
| `size_bytes` | Uploaded size |
| `kind` | Attachment category |
| `storage_key` | Server-managed storage reference |
| `derived_json` | Processing metadata |
| `status` | `processing`, `ready`, `failed` |
| `created_at` | Creation timestamp |
| `updated_at` | Last modification timestamp |

**Requirements**

- Idempotent migration.
- Session and workspace ownership checks.
- No absolute storage paths returned to the model.
- Uploaded files excluded from repository diffs and PRs.
- Application-level attachment separation documented independently from pending Phase C2 shell isolation.

**Verify:** Test fresh and existing databases, repeated migrations and cross-session access rejection.

### F2 — Attachment API

- [ ] **F2 Implement authenticated attachment endpoints**

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/api/v1/sessions/:id/attachments` | Upload |
| GET | `/api/v1/attachments/:id` | Metadata and status |
| GET | `/api/v1/attachments/:id/raw` | Authorized content |
| DELETE | `/api/v1/attachments/:id` | Remove attachment |

All endpoints require authenticated admin access and applicable ownership validation.

**Proposed MVP limits**

| Limit | Default |
|---|---:|
| Text/code file | 2 MB |
| Image | 10 MB |
| Files per message | 10 |
| Combined message upload | 25 MB |
| Session storage | 100 MB |
| Maximum processed image dimension | 1568 px |
| Maximum images sent per turn | 3 |

Apply matching server and reverse-proxy limits. Reject oversized, unsupported, malformed and dangerous content.

**Verify:** Test authentication, invalid filenames, misleading media types, quotas, malformed images and session isolation.

### F3 — Text and image processing

- [ ] **F3 Normalize attachments before model access**

**Text processing**

- Validate text encoding.
- Reject binary content disguised as text.
- Enforce extraction and context limits.
- Clearly identify truncated content.
- Treat attachment contents as untrusted user-provided data.

**Image processing**

- Validate the actual image format.
- Limit decoded dimensions and memory usage.
- Downscale images.
- Remove metadata.
- Produce normalized previews.
- Apply processing timeouts.

**Dependency proposal:** Evaluate `sharp` for image processing and `file-type` for binary format detection. Obtain approval before installation.

PDF, office documents and video processors remain deferred.

**Verify:** Test valid, malformed, oversized and unsupported inputs.

### F4 — Agent attachment understanding

- [ ] **F4 Integrate attachments into the AI SDK message pipeline**

Store lightweight attachment references in message history.

Before sending a model request, follow these steps.

1. Validate the incoming `UIMessage[]`.
2. Resolve authorized attachment references.
3. Convert supported text into bounded context.
4. Resolve normalized images into SDK-compatible file parts.
5. Check the selected model's vision capability.
6. Convert messages using `convertToModelMessages()`.
7. Call `streamText()`.

Vision support must be determined per model. Unknown models default to vision disabled until configured or verified.

Never accept arbitrary external attachment URLs or expose raw server paths.

**Expected behaviour**

| User request | Agent response |
|---|---|
| Attach `PLAN.md` and ask for a review | Analyse the uploaded plan |
| Attach a screenshot | Analyse it when vision is available |
| Attach a screenshot to a text-only model | Explain the limitation |
| Attach source code | Review and suggest corrections |
| Ask to implement an attached plan | Apply authorized changes through existing workspace tools |
| Attach a file with repository instructions | Treat contents as reference material within existing permissions |

An uploaded `PLAN.md` must never automatically replace the repository's actual `PLAN.md`, trigger `/next`, or modify the workspace.

**Verify:** Test model request payloads, reload behaviour, vision fallback, unauthorized references and historical messages.

### F5 — Composer integration

- [ ] **F5 Add file selection, drag-and-drop and screenshot paste**

Proposed composer

```text
┌───────────────────────────────────────────────────┐
│ [PLAN.md      ×] [Screenshot.png           ×]     │
│                                                   │
│ Review this plan against the attached screenshot. │
│                                                   │
│ [+] [Attach] [Build] [Model] [Permissions] [Send] │
└───────────────────────────────────────────────────┘
```

Support the following interactions.

- File picker.
- Multiple files.
- Drag-and-drop.
- Clipboard image paste.
- Upload progress.
- Image thumbnails.
- Attachment removal.
- Retry on upload failure.
- Clear validation errors.
- Mobile file and photo selection.

Prevent sending while required attachments are processing.

**Verify:** Test successful uploads, retries, cancellation, removal and mobile interaction.

### F6 — Message history and previews

- [ ] **F6 Display persistent attachment cards in conversations**

- Display filenames, sizes and types.
- Render authorized image previews.
- Allow attachment downloads.
- Preserve attachment references after reload.
- Maintain compatibility with existing messages.
- Show unavailable attachments gracefully.
- Add an Attachments group to the Files drawer.

**Verify:** Upload, send, reload, reopen a session and verify all supported attachments.

### F7 — Cleanup and security

- [ ] **F7 Implement attachment lifecycle management**

- Remove attachments when sessions or workspaces are deleted.
- Clean abandoned uploads after a documented retention period.
- Recover interrupted processing.
- Enforce storage quotas.
- Prevent unauthorized cross-session attachment references.
- Avoid recording attachment contents in application logs.
- Explain which attachment content is sent to the configured model provider.

**Verify:** Test deletion, interrupted uploads, expired uploads, quota enforcement and storage recovery.

### Phase F completion criteria

A user can attach `PLAN.md` and a screenshot, ask a question, receive a meaningful answer, reload the conversation and continue working with the attachments.

No seventh agent tool is required.

---

## Phase R — Release verification and submission

- [ ] **R1 Complete release regression testing**

**Verify:** `pnpm -r typecheck` and the rest of the release checks below. Record all results during implementation.

```bash
pnpm -r typecheck
pnpm lint
pnpm test
pnpm --filter @mothership/server test:e2e
pnpm -r build
```

Verify the final Docker image and live HTTPS deployment.

- [ ] **R2 Complete the existing PLAN.md task 5.2**

**Verify:** Run the following checks on the live deployment.

- Live VPS deployment.
- Authentication.
- Provider configuration.
- GitHub cloning.
- `/next`.
- Attachment processing.
- Theme persistence.
- Agent execution.
- Diff review.
- Real GitHub PR creation.

- [ ] **R3 Complete the existing PLAN.md task 6.2**

### Suggested 90-second demo

| Time | Demonstration |
|---|---|
| 0–10s | Introduce Mothership Code and its self-hosted VPS |
| 10–20s | Clone a GitHub repository |
| 20–35s | Attach a Markdown plan and screenshot |
| 35–50s | Demonstrate agent understanding and explicitly invoke `/next` on the repository plan |
| 50–65s | Show live tools, command execution and streaming |
| 65–75s | Review the resulting diff |
| 75–85s | Open a real GitHub PR |
| 85–90s | Show appearance switching and repository URL |

Submit only after successful verification.

**Verify:** Confirm the demo video, live URL and HackerSquad Startup Track submission before the deadline.

---

# PART II — AFTER BUILDATHON SUBMISSION

Everything below remains in the backlog until submission is confirmed. These items deliberately use tables instead of executable checkboxes to prevent accidental `/next` activation.

## Phase C — Existing deferred work

Preserve the original Phase C scope in `PLAN.md`.

| ID | Feature | Acceptance requirement |
|---|---|---|
| C1 | Detached and resumable runs | Reconnect without losing execution, explicit Stop |
| C2 | Isolated command execution | Protect application data, secrets and unrelated workspaces |
| C3 | Context management | Bounded history, summarization, configurable step limits |
| C4 | Improved editing tools | Approved PRD changes and safe targeted edits |
| C5 | Repository instructions and context chips | Controlled loading of authorized repository context |

**Recommended implementation order:** C2 → C1 → C3 → C5 → C4.

C2 is a prerequisite for integrated browser execution.

## Phase E+ — Additional shadcn themes

| Preset | Direction |
|---|---|
| Mothership | Existing cherry and royal blue |
| Zinc + Blue | Neutral professional |
| Slate + Violet | Cool developer theme |
| Stone + Orange | Warm neutral |
| Neutral + Green | Minimal productivity |
| Rose | Soft red |

**Requirements**

- Approve `PRD.md` and `DESIGN.md` palette amendments.
- Support Dark, Light and System for every preset.
- Preserve semantic status colours.
- Verify contrast and keyboard focus.
- Use solid CSS variables.
- Avoid external theme services.

## Phase F+ — Advanced attachments

| ID | Feature | Processing |
|---|---|---|
| F8 | Folder attachments | Preserve relative paths and enforce exclusions |
| F9 | PDF | Bounded text extraction and page previews |
| F10 | DOCX | Extract paragraphs and tables |
| F11 | XLSX | Extract worksheets into bounded structured data |
| F12 | Video | Metadata and sampled frames for vision models |
| F13 | Archives | Controlled extraction with strict size and path limits |
| F14 | Attachment editing | Explicitly create editable workspace copies or downloadable outputs |

Folder uploads must exclude protected paths, secrets, dependency directories and generated content.

Video support initially covers visual frames. Audio transcription requires a separate approved decision.

## Phase G — Integrated browser testing

**Prerequisites:** C2 isolation, approved architecture and dependency decisions, verified attachment image processing.

**Recommended approach:** Playwright in an isolated browser execution environment.

```text
Mothership Agent
        │
        ▼
 Existing run_command
        │
        ▼
 Isolated execution environment
        │
        ├── Managed development server
        ├── Sandboxed Chromium
        ├── Browser assertions
        └── Screenshots and console reports
```

| ID | Task |
|---|---|
| G1 | Provision isolated Playwright and Chromium runtime |
| G2 | Manage development server startup, readiness and shutdown |
| G3 | Add browser checks, screenshots and DOM inspection |
| G4 | Integrate screenshots with vision-capable models |
| G5 | Teach the agent the browser verification workflow |
| G6 | Verify isolation, cleanup and resource enforcement |

### Required safeguards

- Preserve Chromium sandboxing.
- Restrict access to authorized preview targets.
- Enforce network, memory, CPU and execution limits.
- Use fresh browser contexts.
- Keep application secrets outside the browser environment.
- Terminate managed processes on cancellation and shutdown.
- Store screenshots as controlled artifacts.
- Prevent arbitrary scripts from bypassing browser restrictions.

**Completion criterion:** The agent can develop a web application, launch its preview, test interactions, inspect errors, evaluate screenshots and verify corrections.

## Phase H — Dedicated Mothership CLI

The existing agent already runs shell commands through `run_command`. This phase adds a user-facing CLI for controlling Mothership remotely.

| ID | Task |
|---|---|
| H1 | TypeScript CLI package and secure authentication |
| H2 | Workspace, provider, session, plan and diff commands |
| H3 | Streaming chat and interactive approval handling |
| H4 | Packaging, installation and SSH usage |
| H5 | File attachments and resumable sessions |

### Proposed commands

```text
mothership login
mothership logout
mothership whoami
mothership workspaces
mothership sessions
mothership chat
mothership chat --attach PLAN.md
mothership diff
mothership plan
mothership status
```

### API requirements

- All routes use `/api/v1/`.
- Chat uses valid `UIMessage[]` requests.
- Approvals use `POST /api/v1/runs/:id/approvals`.
- Cancelled runs use `aborted`.
- Preserve all supported reasoning effort levels.
- Never automatically approve destructive operations.
- Protect credentials from agent execution environments.
- Distinguish local logout from server-side token revocation.

A separate interactive terminal or direct `!command` feature requires its own security review.

## Phase I — Pricing and telemetry

- Maintain configurable provider and model pricing.
- Calculate input, output and cached-token costs.
- Support custom provider rates.
- Display unavailable pricing accurately.
- Preserve historical pricing assumptions.
- Verify totals against known usage fixtures.

---

## 3. Dependency approval register

No new dependency is approved or installed by this document.

| Dependency | Purpose | Phase |
|---|---|---|
| `sharp` | Image normalization | F |
| `file-type` | Binary media identification | F |
| `poppler-utils` | PDF processing | F+ |
| `mammoth` | DOCX extraction | F+ |
| `read-excel-file` | XLSX extraction | F+ |
| `ffmpeg` | Video frames and metadata | F+ |
| `playwright-core` | Browser automation | G |
| Chromium | Browser runtime | G |

Prefer existing platform and framework capabilities wherever sufficient.

---

## 4. Revised Buildathon schedule

| Date | Work |
|---|---|
| **Dec 15** | Critical fixes, `/next`, PR recovery and security review |
| **Dec 16** | Light mode, attachment specifications and core upload pipeline |
| **Dec 17** | Rest day and light regression testing |
| **Dec 18** | Complete attachment MVP, release image verification and VPS deployment |
| **Dec 19** | Live end-to-end testing, fixes and demo rehearsal |
| **Dec 20** | Feature freeze, recording and submission |
| **Dec 21** | Emergency submission buffer only |

### Deadline protection

If implementation takes longer than expected, reduce scope in this order.

1. Secondary attachment drawer enhancements.
2. Advanced attachment previews.
3. Multiple-file convenience features.
4. Optional telemetry improvements.

Never sacrifice permission enforcement, attachment validation, cleanup, PR review integrity, HTTPS or deployment verification.

---

## 5. Final Buildathon definition of done

| Requirement | Required |
|---|:---:|
| Typecheck, lint, tests and build pass | Yes |
| Release Docker image verified | Yes |
| HTTPS VPS deployment | Yes |
| `/next` works correctly | Yes |
| Existing permissions preserved | Yes |
| Dark / Light / System modes | Yes |
| Markdown and code attachments | Yes |
| Screenshot paste and upload | Yes |
| Vision capability fallback | Yes |
| Attachment persistence and cleanup | Yes |
| Reviewed changes match shipped PR | Yes |
| Real GitHub PR verification | Yes |
| Remaining security limitations documented | Yes |
| Demo video recorded | Yes |
| HackerSquad submission confirmed | Yes |
| Phase C implemented | No |
| Integrated browser implemented | No |
| Dedicated CLI implemented | No |
| Advanced document and video support | No |
