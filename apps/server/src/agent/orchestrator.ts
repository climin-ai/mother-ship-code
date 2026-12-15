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
  type ReasoningEffort,
  type SessionMode,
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
import { config } from '../config.js';
import { buildSystemPrompt, runCommandToolDescription, shellAvailability } from './prompts.js';
import {
  deploymentBlockedReason,
  requiresApproval,
  runTool,
  type SandboxContext,
} from './tools/index.js';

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
  /** A4: the composer's Reasoning Effort, forwarded to the provider. */
  reasoningEffort?: ReasoningEffort;
  /** A6: the composer's mode. `ask` and `plan` cannot mutate anything. */
  mode?: SessionMode;
  writer: UIMessageStreamWriter<UIMessage>;
  abortSignal: AbortSignal;
}

/**
 * A3: model throughput, excluding time the turn spent inside tools.
 *
 * `toolMs` is clamped so a run that was entirely tool time cannot divide by zero.
 */
/**
 * A4: the value the provider receives.
 *
 * `default` means "say nothing" so the provider applies its own policy. `max` is
 * not part of the OpenAI-compatible vocabulary, so it clamps to `high`; every
 * other level passes through unchanged.
 */
export function toProviderReasoningEffort(
  effort: ReasoningEffort | undefined,
): 'minimal' | 'low' | 'medium' | 'high' | undefined {
  if (!effort || effort === 'default') return undefined;
  if (effort === 'max') return 'high';
  return effort;
}

export function runThroughput(outputTokens: number, durationMs: number, toolMs: number): number {
  if (outputTokens <= 0) return 0;

  const modelMs = Math.max(1, durationMs - Math.max(0, toolMs));
  return outputTokens / (modelMs / 1000);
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
  /** B4: the approval is bound to the session, not to a filesystem path. */
  sessionId: string;
  writer: UIMessageStreamWriter<UIMessage>;
  /** Accumulates time spent inside tools, excluded from tok/s. */
  timing: { ms: number };
  /** D3: the description reflects the effective shell availability. */
  runCommandDescription: string;
}) {
  const { ctx, runId, sessionId, writer, timing, runCommandDescription } = params;

  const executeTool = (name: ToolName) => async (rawArgs: unknown) => {
    const callId = randomUUID();
    insertToolCall({
      id: callId,
      run_id: runId,
      tool_name: name,
      args_json: JSON.stringify(rawArgs ?? {}),
    });

    const startedAt = Date.now();

    /**
     * D2.1: a capability withheld by deployment policy is refused here, before
     * an approval could be requested — so it can never be approved into
     * existence. The call is still audited as blocked.
     */
    const policyBlock = deploymentBlockedReason(name);

    if (policyBlock) {
      completeToolCall({
        id: callId,
        status: 'blocked',
        exit_code: null,
        output_preview: policyBlock,
        duration_ms: Date.now() - startedAt,
      });

      return { ok: false, output: policyBlock, blocked: 'sandbox_violation' };
    }

    // Elevated modes pause for a single-use decision before anything runs.
    if (requiresApproval(ctx, name)) {
      const { approval, decision } = createApproval({
        runId,
        sessionId,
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

    // A5: the audit row must never stay `running`. Whatever happens — a throw, an
    // abort, a refusal — the call is finalised exactly once.
    let result: Awaited<ReturnType<typeof runTool>> | undefined;

    try {
      result = await runTool(name, ctx, rawArgs);
      return result;
    } finally {
      const durationMs = Date.now() - startedAt;
      timing.ms += durationMs;

      completeToolCall({
        id: callId,
        status: result?.blocked ? 'blocked' : result?.ok ? 'success' : 'error',
        exit_code: result?.exitCode ?? null,
        output_preview: (result?.output ?? 'Tool did not complete').slice(0, 4096),
        duration_ms: durationMs,
      });
    }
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
      description: runCommandDescription,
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

  /**
   * A6: `ask` and `plan` are read-only regardless of the permission selector.
   * The selector is a preference; the mode is a contract.
   */
  const readOnlyMode = input.mode === 'ask' || input.mode === 'plan';

  const ctx: SandboxContext = {
    workspaceRoot: input.workspace.local_path,
    mode: readOnlyMode ? 'read_only' : input.permissionMode,
    // A5: Stop must reach the tools, not just the stream.
    abortSignal: input.abortSignal,
  };

  /**
   * A3: shell and tool time is not model time. Accumulating it here keeps a long
   * `run_command` from diluting the tok/s the pitch is built on.
   */
  const toolTiming = { ms: 0 };

  /**
   * D3: the description the model sees follows the same decision the prompt does
   * — deployment policy, then mode, then permission.
   */
  const shell = shellAvailability({
    runCommandEnabled: config.runCommandEnabled,
    mode: input.mode,
    permissionMode: input.permissionMode,
  });

  const tools = buildToolSet({
    ctx,
    runId,
    sessionId: input.session.id,
    writer: input.writer,
    timing: toolTiming,
    runCommandDescription: runCommandToolDescription(shell),
  });
  const reasoningOption = toProviderReasoningEffort(input.reasoningEffort);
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
    /** Tokens in the window after the last step; defaults to the totals. */
    contextTokens?: number;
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
      context_tokens: params.contextTokens ?? params.inputTokens + params.outputTokens,
      tokens_per_sec: runThroughput(params.outputTokens, durationMs, toolTiming.ms),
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
      permissionMode: readOnlyMode ? 'read_only' : input.permissionMode,
      planSlice: input.planSlice ?? null,
      mode: input.mode,
      runCommandEnabled: config.runCommandEnabled,
    }),
    messages: modelMessages,
    tools,
    stopWhen: stepCountIs(25),
    abortSignal: input.abortSignal,
    // A4: without this the selector in ModelProviderModal was cosmetic.
    ...(reasoningOption
      ? { providerOptions: { mothership: { reasoningEffort: reasoningOption } } }
      : {}),
    onError: ({ error }) => {
      // An upstream failure never reaches `onFinish`, so the run would stay
      // `running` forever without this.
      console.error('[agent] upstream error', error);
      finalise({ status: 'failed', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, text: '' });
    },
    onFinish: ({ text, usage, totalUsage, finishReason }) => {
      finalise({
        status: input.abortSignal.aborted
          ? 'aborted'
          : finishReason === 'error'
            ? 'failed'
            : 'completed',
        // A3: `usage` is the LAST step only. `totalUsage` is the sum across every
        // step, which is what the run row, the session totals and tok/s mean.
        inputTokens: totalUsage.inputTokens ?? 0,
        outputTokens: totalUsage.outputTokens ?? 0,
        cacheReadTokens: totalUsage.cachedInputTokens ?? 0,
        // The context window holds the last request plus its output.
        contextTokens: (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0),
        text,
      });
    },
  });

  /**
   * A7: persist the assistant turn with every part, not just its final text.
   * Without the tool-call parts a replayed thread loses the cards that make the
   * execution legible, and the next turn cannot see what the agent already did.
   */
  input.writer.merge(
    result.toUIMessageStream({
      sendReasoning: true,
      originalMessages: input.uiMessages,
      onFinish: ({ messages }) => {
        const assistant = [...messages].reverse().find((message) => message.role === 'assistant');
        if (!assistant) return;

        insertMessage({
          id: randomUUID(),
          session_id: input.session.id,
          role: 'assistant',
          content: messageText(assistant),
          parts_json: JSON.stringify(assistant.parts),
        });
      },
    }),
  );
}
