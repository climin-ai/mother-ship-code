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
                                  ├── SQLite        /app/data/mothership.db
                                  ├── workspaces    /workspaces/<slug>
                                  └── child procs   sh, git, pnpm, python
                                          │
                                          ├──▶ provider  (your API key, your code)
                                          └──▶ GitHub    (your PAT, your branches)
```

Every arrow is a place where data leaves the box or authority is exercised. The
agent is the least trusted component in this picture: it is driven by model output,
which is driven by repository content, which is attacker-controlled if you clone a
repository you did not write.

---

## 2. What holds

| Control | Where | What it stops |
| :--- | :--- | :--- |
| **Canonical path-jail** | `agent/tools/sandbox.ts`, `git.service.ts` | `..` traversal, absolute paths outside the workspace, null bytes, and symlinks that resolve outside the jail (`realpath` is checked for the target and its parent); every tool and the files drawer resolve through these |
| **Protected paths** | `packages/shared/tools.schema.ts` | reads, writes **and search hits** for `.git` and `.env` — `search_code` filters its own output with the same rule, so a search cannot return what `read_file` refuses; `.env.example` / `.env.sample` stay usable |
| **Data-volume guard** | `checkCommand` | `rm -rf /app/data`, `rm -rf /workspaces/*`, `rm -rf --no-preserve-root /`, and writes (not only deletes) into a sibling workspace or the data directory through `rm`, `mv`, `cp`, `tee`, `dd`, `ln`, `chmod`, `chown`, `touch`, `mkdir`, `truncate` |
| **Non-root, read-only rootfs** | `Dockerfile`, `docker-compose.yml` | privilege escalation, writes to the image, `cap_drop: [ALL]`, `no-new-privileges` |
| **Secrets never inherited** | `shell-env.ts`, `config.ts` | the encryption key, JWT secret and admin password are deleted from `process.env` after boot; children get an allowlist plus package caches only |
| **Provider URL scheme** | `packages/shared/provider.schema.ts` | `base_url` must be http(s): the server sends the stored key there, so `file:`, `gopher:` and `data:` are refused |
| **Encryption at rest** | `auth/crypto.ts` | provider keys and GitHub PATs are AES-256-GCM with a per-record IV; `GET` returns `has_api_key` booleans, never the value |
| **Output and time caps** | `TOOL_LIMITS` | a single call cannot flood the context window or hold the VPS: 500 lines / 50 KB read, 50 hits / 5 s search, 20 KB output, operator-set shell timeout (default 60 s, max 600 s) |
| **Process-tree kill** | `run-command.ts` | a timeout or Stop kills the whole group, so `sleep 31337` does not survive the shell |
| **Audit trail** | `runs`, `tool_calls`, `messages`, `pull_requests` | every call is a row with exit code, duration and output preview; a tool call cannot stay `running` after its run ends |
| **Review-bound shipping** | `services/diff.service.ts` | a stale or incomplete review cannot be pushed; only reviewed paths are staged, never `git add -A` |
| **One-time approvals** | `agent/approvals.ts` | a decision is bound to run, session, mode, tool and arguments; a timeout is a rejection; a replay is a conflict |

---

## 3. What does **not** hold — read this before you trust it with a secret

The sandbox is a set of strong defaults, not a container boundary between tenants.
These limits are real and should drive how you deploy it.

### 3.1 The shell is not confined to the workspace

`run_command` runs as the app user with the workspace as its working directory.
The path-jail governs the *file tools*; it does not chroot the shell. A shell
command can `cd /` and read `/etc/passwd`, another workspace's `.env`, or the
SQLite file itself.

- **Mitigation, already applied:** the encryption key and JWT secret are not in the
  child's environment, so `mothership.db` yields ciphertext, not keys.
- **Mitigation, already applied:** writes to the data directory, the workspaces
  root and sibling workspaces are refused by the denylist.
- **Residual risk:** reads are still possible. **Run one deployment per tenant.**
  A full isolation boundary (separate user, namespace or container per run) is
  tracked as `PLAN.md` C2 and is not in v1.0.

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

---

## 4. Operator checklist

Run through this before exposing the instance:

- [ ] Four secrets are freshly generated on the VPS: `MOTHERSHIP_ADMIN_PASSWORD`,
      `MOTHERSHIP_ENCRYPTION_KEY`, `MOTHERSHIP_JWT_SECRET` (32 random bytes as 64
      hex characters), and `.env` is not in Git.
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

## 5. Reporting

This is a self-hosted buildathon project, not a hosted service. If you find a
vulnerability, open a private report on the repository rather than a public issue,
and include the smallest reproduction you can — the sandbox tests in
`apps/server/src/agent/tools/__tests__/` are the fastest way to show a boundary
that does not hold.
