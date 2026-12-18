import { ApiError, type ToolName, type ToolResult } from '@mothership/shared';
import { assertToolAllowed, deploymentBlockedReason, type SandboxContext } from './sandbox.js';
import { executeGitDiff } from './git-diff.js';
import { executeListFiles } from './list-files.js';
import { executeReadFile } from './read-file.js';
import { executeRunCommand } from './run-command.js';
import { executeSearchCode } from './search-code.js';
import { executeWebFetch } from './web-fetch.js';
import { executeWriteFile } from './write-file.js';

/**
 * The single entry point for tool execution.
 *
 * Sandbox gating happens here, and every failure is converted into a structured
 * `ToolResult` instead of an exception, so a blocked or failing call never
 * crashes the HTTP stream (ARCHITECTURE.md §4.2).
 */
type Executor = (ctx: SandboxContext, rawArgs: unknown) => Promise<ToolResult>;

const EXECUTORS: Record<ToolName, Executor> = {
  list_files: executeListFiles,
  read_file: executeReadFile,
  write_file: executeWriteFile,
  search_code: executeSearchCode,
  run_command: executeRunCommand,
  git_diff: executeGitDiff,
  web_fetch: executeWebFetch,
};

export async function runTool(
  tool: ToolName,
  ctx: SandboxContext,
  rawArgs: unknown,
): Promise<ToolResult> {
  // D2.1: deployment policy outranks every permission mode and every client.
  const policyBlock = deploymentBlockedReason(tool);
  if (policyBlock) {
    return { ok: false, output: policyBlock, blocked: 'sandbox_violation' };
  }

  try {
    // Permission mode is enforced server-side on every call, never from the UI.
    assertToolAllowed(ctx, tool);
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, output: error.message, blocked: 'sandbox_violation' };
    }
    return { ok: false, output: 'Tool blocked' };
  }

  try {
    return await EXECUTORS[tool](ctx, rawArgs);
  } catch (error) {
    if (error instanceof ApiError) {
      return {
        ok: false,
        output: error.message,
        ...(error.code === 'SANDBOX_VIOLATION' ? { blocked: 'sandbox_violation' as const } : {}),
      };
    }

    if (error instanceof Error && error.name === 'ZodError') {
      return { ok: false, output: `Invalid arguments for ${tool}: ${error.message}` };
    }

    // Unexpected filesystem/process errors can contain host paths or errno text.
    return { ok: false, output: `${tool} failed safely` };
  }
}

export * from './sandbox.js';
