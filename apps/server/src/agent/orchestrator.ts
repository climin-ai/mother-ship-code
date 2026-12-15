import { randomUUID } from 'node:crypto';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import {
  convertToModelMessages,
  stepCountIs,
  streamText,
  tool,
  type UIMessage,
  type UIMessageStreamWriter,
} from 'ai';
import {
  getContextLimit,
  gitDiffArgsSchema,
  listFilesArgsSchema,
  readFileArgsSchema,
  runCommandArgsSchema,
  searchCodeArgsSchema,
  writeFileArgsSchema,
  type PermissionMode,
  type PlanSlice,
  type ToolName,
} from '@mothership/shared';
import { decryptSecret } from '../auth/crypto.js';
import {
  addSessionUsage,
  completeRun,
  completeToolCall,
  insertMessage,
  insertRun,
  insertToolCall,
  type ProviderRow,
  type SessionRow,
  type WorkspaceRow,
} from '../db/queries.js';
import { createApproval, discardRunApprovals } from './approvals.js';
import { buildSystemPrompt } from './prompts.js';
import { requiresApproval, runTool, type SandboxContext } from './tools/index.js';

/**
 * The streaming agent turn (ARCHITECTURE.md §3.2).
 *
 * Validate the incoming `UIMessage[]`, await `convertToModelMessages()`, then
 * stream. Tool calls are audited to `tool_calls`, the turn is recorded in `runs`
 * and rolled into the session totals, and elevated calls pause for a one-time
 * approval before they execute.
 */
export interface RunAgentTurnInput {
  session: SessionRow;
  workspace: WorkspaceRow;
  provider: ProviderRow;
  modelId: string;
  permissionMode: PermissionMode;
  uiMessages: UIMessage[];
  planSlice?: PlanSlice | null;
  writer: UIMessageStreamWriter<UIMessage>;
  abortSignal: AbortSignal;
}

/** Extract the text of a UI message for storage and search. */
function messageText(message: UIMessage): string {
  return message.parts
    .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
    .map((part) => part.text)
    .join('\n');
}

function buildToolSet(params: {
  ctx: SandboxContext;
  runId: string;
  writer: UIMessageStreamWriter<UIMessage>;
}) {
  const { ctx, runId, writer } = params;

  const executeTool = (name: ToolName) => async (rawArgs: unknown) => {
    const callId = randomUUID();
    insertToolCall({
      id: callId,
      run_id: runId,
      tool_name: name,
      args_json: JSON.stringify(rawArgs ?? {}),
    });

    const startedAt = Date.now();

    // Elevated modes pause for a single-use decision before anything runs.
    if (requiresApproval(ctx, name)) {
      const { approval, decision } = createApproval({
        runId,
        sessionId: ctx.workspaceRoot,
        toolName: name,
        permissionMode: ctx.mode,
        target: ctx.workspaceRoot,
        summary: `${name} in ${ctx.mode} mode`,
      });

      writer.write({ type: 'data-approval-request', data: approval });

      const outcome = await decision;

      if (outcome !== 'approve') {
        completeToolCall({
          id: callId,
          status: 'blocked',
          exit_code: null,
          output_preview: 'Rejected by the operator',
          duration_ms: Date.now() - startedAt,
        });

        return { ok: false, output: 'Rejected by the operator', blocked: 'approval_required' };
      }
    }

    const result = await runTool(name, ctx, rawArgs);

    completeToolCall({
      id: callId,
      status: result.blocked ? 'blocked' : result.ok ? 'success' : 'error',
      exit_code: result.exitCode ?? null,
      output_preview: result.output.slice(0, 4096),
      duration_ms: Date.now() - startedAt,
    });

    return result;
  };

  return {
    list_files: tool({
      description: 'List a directory tree inside the workspace. Skips .git and node_modules.',
      inputSchema: listFilesArgsSchema,
      execute: executeTool('list_files'),
    }),
    read_file: tool({
      description: 'Read a file. Returns at most 500 lines or 50 KB.',
      inputSchema: readFileArgsSchema,
      execute: executeTool('read_file'),
    }),
    write_file: tool({
      description: 'Create or overwrite a file. The parent directory must exist.',
      inputSchema: writeFileArgsSchema,
      execute: executeTool('write_file'),
    }),
    search_code: tool({
      description: 'Search the workspace with ripgrep. At most 50 matches.',
      inputSchema: searchCodeArgsSchema,
      execute: executeTool('search_code'),
    }),
    run_command: tool({
      description: 'Run a shell command inside the workspace. 60s timeout, 20 KB output cap.',
      inputSchema: runCommandArgsSchema,
      execute: executeTool('run_command'),
    }),
    git_diff: tool({
      description: 'Show the unified diff against HEAD.',
      inputSchema: gitDiffArgsSchema,
      execute: executeTool('git_diff'),
    }),
  };
}

export async function runAgentTurn(input: RunAgentTurnInput): Promise<void> {
  const startedAt = Date.now();
  const runId = randomUUID();
  const contextLimit = getContextLimit(input.provider.slug, input.modelId) ?? null;

  insertRun({
    id: runId,
    session_id: input.session.id,
    provider_id: input.provider.id,
    model_id: input.modelId,
    context_limit: contextLimit,
  });

  // Persist the newest user turn before streaming so a crash cannot lose it.
  const lastUserMessage = [...input.uiMessages]
    .reverse()
    .find((message) => message.role === 'user');

  if (lastUserMessage) {
    insertMessage({
      id: randomUUID(),
      session_id: input.session.id,
      role: 'user',
      content: messageText(lastUserMessage),
      parts_json: JSON.stringify(lastUserMessage.parts),
    });
  }

  const apiKey = input.provider.api_key_encrypted
    ? decryptSecret(input.provider.api_key_encrypted)
    : undefined;

  const compatible = createOpenAICompatible({
    name: 'mothership',
    baseURL: input.provider.base_url,
    ...(apiKey ? { apiKey } : {}),
    includeUsage: true,
  });

  const ctx: SandboxContext = {
    workspaceRoot: input.workspace.local_path,
    mode: input.permissionMode,
  };

  const tools = buildToolSet({ ctx, runId, writer: input.writer });
  const modelMessages = await convertToModelMessages(input.uiMessages);

  /**
   * Exactly one finaliser runs per turn. `streamText`'s `onFinish` never fires
   * when the stream is aborted, so an abort listener finalises the run instead —
   * otherwise the row would stay `running` forever.
   */
  let finalised = false;

  const finalise = (params: {
    status: 'completed' | 'aborted' | 'failed';
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    text: string;
  }): void => {
    if (finalised) return;
    finalised = true;

    const durationMs = Date.now() - startedAt;

    completeRun({
      id: runId,
      status: params.status,
      input_tokens: params.inputTokens,
      output_tokens: params.outputTokens,
      cache_read_tokens: params.cacheReadTokens,
      context_tokens: params.inputTokens + params.outputTokens,
      tokens_per_sec:
        durationMs > 0 && params.outputTokens > 0 ? params.outputTokens / (durationMs / 1000) : 0,
      // Cost estimation needs a price table the specification does not define,
      // so this reports 0 rather than inventing rates.
      cost_usd: 0,
      duration_ms: durationMs,
      error_code:
        params.status === 'aborted'
          ? 'ABORTED'
          : params.status === 'failed'
            ? 'UPSTREAM_ERROR'
            : null,
    });

    addSessionUsage(input.session.id, params.inputTokens + params.outputTokens, 0);

    if (params.text.trim().length > 0) {
      insertMessage({
        id: randomUUID(),
        session_id: input.session.id,
        role: 'assistant',
        content: params.text,
        parts_json: null,
      });
    }

    discardRunApprovals(runId);
  };

  input.abortSignal.addEventListener(
    'abort',
    () => {
      // Partial token usage is not available once the stream is cut, so the run
      // records its duration and the fact it was aborted.
      finalise({
        status: 'aborted',
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        text: '',
      });
    },
    { once: true },
  );

  const result = streamText({
    model: compatible(input.modelId),
    system: buildSystemPrompt({
      workspaceName: input.workspace.name,
      defaultBranch: input.workspace.default_branch,
      permissionMode: input.permissionMode,
      planSlice: input.planSlice ?? null,
    }),
    messages: modelMessages,
    tools,
    stopWhen: stepCountIs(25),
    abortSignal: input.abortSignal,
    onError: ({ error }) => {
      // An upstream failure never reaches `onFinish`, so the run would stay
      // `running` forever without this.
      console.error('[agent] upstream error', error);
      finalise({ status: 'failed', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, text: '' });
    },
    onFinish: ({ text, usage, finishReason }) => {
      finalise({
        status: input.abortSignal.aborted
          ? 'aborted'
          : finishReason === 'error'
            ? 'failed'
            : 'completed',
        inputTokens: usage.inputTokens ?? 0,
        outputTokens: usage.outputTokens ?? 0,
        cacheReadTokens: usage.cachedInputTokens ?? 0,
        text,
      });
    },
  });

  input.writer.merge(result.toUIMessageStream({ sendReasoning: true }));
}
