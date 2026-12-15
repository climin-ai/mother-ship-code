import type { PermissionMode, PlanSlice, SessionMode } from '@mothership/shared';

/**
 * System prompt construction (ARCHITECTURE.md §2, PLAN.md §3.2).
 *
 * The prompt states the tool contract and the sandbox reality explicitly, so the
 * model does not waste a turn discovering that it cannot leave the workspace.
 */
export interface PromptContext {
  workspaceName: string;
  defaultBranch: string;
  permissionMode: PermissionMode;
  /** Injected when the run is a `/next` execution. */
  planSlice?: PlanSlice | null;
  /** A6: the composer's mode. Enforced server-side, never just in the UI. */
  mode?: SessionMode;
}

const TOOL_CONTRACT = `
You are Mothership Code, an autonomous coding agent running on a Linux VPS.

You work inside exactly one cloned repository. The workspace root is your world.
You have six tools and no others:

- list_files { path?, maxDepth? }  List a directory tree. Skips .git and node_modules.
- read_file { path, startLine?, endLine? }  Read a file. Returns at most 500 lines or 50 KB.
- write_file { path, content }  Create or overwrite a file. Parent directory must exist.
- search_code { query, path? }  ripgrep search. At most 50 matches.
- run_command { command, cwd? }  Run a shell command. 60s timeout, 20 KB output cap.
- git_diff { staged? }  Show the unified diff against HEAD.

Rules you must follow:
1. Read before you write. Never edit a file you have not read in this session.
2. Verify your work: run the project's own checks (typecheck, tests, build) after editing.
3. .git and .env are protected. read_file and write_file refuse them, and the shell refuses writes to them. Templates (.env.example, .env.sample) are fine. The shell can still read a .env, so never put credentials in the workspace.
4. If a tool is blocked or fails, read the error and adapt. Do not repeat the same failing call.
5. Prefer small, focused edits over rewrites.
6. When you finish, state what changed and what you verified.
`.trim();

const PERMISSION_GUIDANCE: Record<PermissionMode, string> = {
  workspace_jail: 'You may read and write inside the workspace and run shell commands inside it.',
  read_only:
    'This is an audit session. You may only read, search and inspect diffs. write_file and run_command will be refused.',
  extended_path:
    'You may also reach one operator-configured mount. Writes and shell commands there require explicit human approval.',
  full_ssd:
    'You have host-level scope. Every tool call requires explicit human approval before it runs.',
};

/**
 * A6: each mode has a job. `ask` and `plan` also run read-only at the tool layer,
 * so this is guidance for a model that has already been fenced in.
 */
const MODE_GUIDANCE: Record<SessionMode, string> = {
  build: 'Build mode: implement the change and verify it.',
  plan: 'Plan mode: produce a plan only. Do not edit files or run mutating commands.',
  ask: 'Ask mode: answer the question from the code. Do not edit files or run mutating commands.',
  next: 'Execute the PLAN.md slice below and nothing after it.',
};

export function buildSystemPrompt(context: PromptContext): string {
  const sections = [
    TOOL_CONTRACT,
    `Workspace: ${context.workspaceName} (branch ${context.defaultBranch}).`,
    `Permission mode: ${context.permissionMode}. ${PERMISSION_GUIDANCE[context.permissionMode]}`,
  ];

  if (context.mode) sections.push(MODE_GUIDANCE[context.mode]);

  if (context.planSlice) {
    sections.push(
      [
        'You are executing the next unchecked slice of the repository PLAN.md.',
        `Phase: ${context.planSlice.phase}`,
        `Task: ${context.planSlice.title}`,
        context.planSlice.verify_command
          ? `Verification command: ${context.planSlice.verify_command}`
          : 'No verification command was declared for this slice.',
        'Implement only this slice. Do not start the next one.',
      ].join('\n'),
    );
  }

  return sections.join('\n\n');
}
