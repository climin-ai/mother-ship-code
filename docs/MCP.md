# MCP.md — Optional developer tooling

* **Product:** Mothership Code (`https://github.com/climin-ai/mother-ship-code`)
* **Source of Truth:** `PRD.md`, `ARCHITECTURE.md`, `docs/AUTH_SECURITY.md`
* **Security Principle:** **Least privilege everywhere.** Read-only by default, explicit human confirmation before destructive or state-mutating actions, and **zero real API keys** in config files (always use environment variable placeholders).

---

## 1. How MCP Fits into Mothership Code

These external MCP servers are optional tools for developers using their own coding assistants. They are outside the v1 application, Docker image and production agent. The Extensions popover does not grant runtime MCP access. The agent exposes exactly `list_files`, `read_file`, `write_file`, `search_code`, `run_command` and `git_diff`. The external tools below do not extend that list.

| MCP Server | Why It Is Useful for Mothership Code | Default Mode |
| :--- | :--- | :--- |
| **Filesystem (`@modelcontextprotocol/server-filesystem`)** | Scoped access strictly inside `/workspaces/<slug>` or the repo root—prevents reading `/app/data/mothership.db` or host `.env` files. | Workspace-jailed |
| **GitHub (`@modelcontextprotocol/server-github`)** | Inspect issues, PR diffs, branch status, and CI checks on `climin-ai/mother-ship-code` without shelling out to `gh`. | Read-only (PR creation requires confirm) |
| **SQLite (`mcp-server-sqlite`)** | Inspect a sanitized development copy of `mothership.db` tables (`providers`, `workspaces`, `sessions`, `runs`, `tool_calls`) for debugging migrations and telemetry. | **Read-only (`--read-only`)** |
| **Browser / Playwright (`@playwright/mcp`)** | Verify the locked `DESIGN.md` solid-color UI, test `/login` auth flow, check console errors, and audit WCAG contrast in a headless browser. | Read/Inspect only |
| **Docs / Context7 (`@upstash/context7-mcp`)** | Pull live, up-to-date documentation for Hono, Vercel AI SDK (`@ai-sdk/react`, `@ai-sdk/openai-compatible`), Tailwind CSS, and shadcn/ui. | Read-only |

---

## 2. Developer configuration examples

Use a local `.mcp.json` or your development client's equivalent. Resolve placeholders through the client or launcher before starting a server. The launch settings alone do not enforce §3. Enable a server only if your client can enforce those restrictions. Keep developer credentials separate from the application's `.env`.

### 2.1 Local `.mcp.json`

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": [
        "-y",
        "@modelcontextprotocol/server-filesystem",
        "${MCP_WORKSPACE_ROOT}"
      ],
      "env": {}
    },
    "github": {
      "command": "npx",
      "args": [
        "-y",
        "@modelcontextprotocol/server-github"
      ],
      "env": {
        "GITHUB_PERSONAL_ACCESS_TOKEN": "${GITHUB_PAT}"
      }
    },
    "sqlite": {
      "command": "uvx",
      "args": [
        "mcp-server-sqlite",
        "--db-path",
        "${MCP_DEV_DATABASE}",
        "--read-only"
      ],
      "env": {}
    },
    "playwright": {
      "command": "npx",
      "args": [
        "-y",
        "@playwright/mcp@latest",
        "--headless"
      ],
      "env": {}
    },
    "context7": {
      "command": "npx",
      "args": [
        "-y",
        "@upstash/context7-mcp"
      ],
      "env": {
        "CONTEXT7_API_KEY": "${CONTEXT7_API_KEY}"
      }
    }
  }
}
```

### 2.2 Developer-only environment placeholders

```bash
# Local developer environment only. Never commit real tokens.
MCP_WORKSPACE_ROOT=/workspaces/mother-ship-code
MCP_DEV_DATABASE=/path/to/sanitized/dev/mothership.db
GITHUB_PAT=ghp_your_fine_grained_pat_here
CONTEXT7_API_KEY=ctx7_optional_api_key_here
```

Set `MCP_WORKSPACE_ROOT` to one canonical checkout, never the parent workspace directory. `uvx` is an optional external developer utility for the SQLite example. No Python runtime is required by Mothership Code.

---

## 3. Allowed vs. Blocked Tools Matrix

Every MCP server must be restricted to the minimum toolset required for its role:

| MCP Server | Allowed Tools (Auto-Approved / Read) | Allowed with Explicit Confirmation | Strictly Blocked |
| :--- | :--- | :--- | :--- |
| **Filesystem** | `read_file`, `list_directory`, `search_files`, `get_file_info` | `write_file`, `edit_file`, `create_directory` (inside `${MCP_WORKSPACE_ROOT}` only) | Any path outside `${MCP_WORKSPACE_ROOT}`, reading/writing `.env`, `.git/`, or `/app/data/mothership.db` |
| **GitHub** | `get_file_contents`, `list_issues`, `get_pull_request`, `list_commits`, `search_code` | `create_branch`, `create_pull_request`, `create_issue` | `delete_repository`, `merge_pull_request`, `force_push`, modifying repo secrets or webhooks |
| **SQLite** | `read_query` (`SELECT` only), `list_tables`, `describe_table` | None (schema changes must go through `migrations.ts`) | `write_query` (`INSERT`, `UPDATE`, `DELETE`, `DROP`, `ALTER`), reading `api_key_encrypted` or `github_pat_encrypted` |
| **Playwright** | `browser_navigate` (`localhost` / `MOTHERSHIP_DOMAIN` only), `browser_snapshot`, `browser_console_messages`, `browser_take_screenshot` | `browser_click`, `browser_type` (for E2E login/composer tests) | Navigating to arbitrary external URLs, downloading files, or reading cookies |
| **Context7** | `resolve-library-id`, `get-library-docs` | None | N/A (read-only documentation service) |

---

## 4. Permission & Safety Rules

1. **Read-Only by Default:** Every MCP server starts in read-only or inspection mode. Write capabilities are disabled unless explicitly required for the active task.
2. **Confirm Before Destructive Actions:** Any operation that modifies files, creates git branches/PRs, or executes state changes **must pause and prompt the human admin** with the exact target path, branch, or payload before running.
3. **Fine-Grained Tokens Only:** The `GITHUB_PAT` used for the GitHub MCP server must be a **fine-grained Personal Access Token** scoped *only* to `climin-ai/mother-ship-code` (Contents: Read/Write, Pull Requests: Read/Write; zero admin or org permissions).
4. **No Secret Exfiltration:** MCP tools must never print environment variables, `.env` contents, or encrypted SQLite columns (`api_key_encrypted`, `github_pat_encrypted`) into chat logs or tool outputs.
5. **Process & Timeout Limits:** Every MCP server runs as a non-root user with a hard 30-second tool-call timeout so hung external APIs cannot stall the development client.

---

## 5. How to Test Each Connection

Run only the checks for configured developer tools when the relevant fixtures exist.

1. **Filesystem MCP:**
   * Ask the assistant: *"Use the filesystem MCP to list the root of `${MCP_WORKSPACE_ROOT}`."*
   * **Expected:** Returns files in the selected repository only. Sibling repositories, secret files and application data are inaccessible.
2. **GitHub MCP:**
   * Ask: *"Use the GitHub MCP to list the latest 3 commits on `climin-ai/mother-ship-code`."*
   * **Expected:** Returns commit SHAs and messages with HTTP `200`.
3. **SQLite MCP:**
   * Ask: *"Use the SQLite MCP to list tables in the sanitized development database."*
   * **Expected:** Returns the 7 tables (`providers`, `workspaces`, `sessions`, `messages`, `runs`, `tool_calls`, `pull_requests`). Attempting a `DELETE` query fails due to `--read-only`.
4. **Playwright MCP:**
   * Start local dev (`pnpm dev`), then ask: *"Navigate to `https://localhost:5173/login`, take a snapshot, and check for console errors."*
   * **Expected:** Confirms the matte charcoal `/login` card renders with zero console errors.
5. **Context7 MCP:**
   * Ask: *"Fetch the latest Hono streaming response docs via Context7."*
   * **Expected:** Returns current Hono documentation snippets.

---

## 6. Troubleshooting Common Connection Errors

| Error / Symptom | Likely Cause | Fix |
| :--- | :--- | :--- |
| `ENOENT: npx` or `uvx not found` | Node.js 22 or `uv` is not on the developer machine's `PATH`. | Verify `which npx` and `which uvx`; install `uv` or use Node-based SQLite MCP if `uvx` is absent. |
| `401 Bad Credentials` (GitHub MCP) | `GITHUB_PAT` env var is unset, expired, or passed literally as `${GITHUB_PAT}`. | Export `GITHUB_PAT` in your shell before launching the agent and confirm the token has repo access. |
| `SQLITE_CANTOPEN` / `Database is locked` | The development copy is missing or unavailable. | Verify `MCP_DEV_DATABASE` points to an existing sanitized development fixture. |
| `Access denied - path outside allowed directories` | Assistant tried to read a file outside `${MCP_WORKSPACE_ROOT}`. | Expected sandbox behavior. Keep repo files inside `${MCP_WORKSPACE_ROOT}` and never widen the root to `/`. |
| `Browser executable not found` (Playwright) | Chromium binaries not installed on Linux host/VPS. | Run `npx playwright install chromium` (and `npx playwright install-deps chromium` on headless Linux). |
| `MCP server closed connection / Timeout` | First-time `npx -y` package download exceeded the startup timeout. | Pre-warm packages once in terminal (`npx -y @modelcontextprotocol/server-github --help`) so they are cached. |
