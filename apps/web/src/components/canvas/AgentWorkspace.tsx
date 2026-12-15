import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport, type UIMessage } from 'ai';
import type { PermissionMode, SessionMode } from '@mothership/shared';
import { api } from '@/lib/api';
import { useInspectorStore } from '@/store/inspector-store';
import { toast } from '@/components/ui/toast';
import { useSessionStore } from '@/store/session-store';
import { useWorkspaceStore } from '@/store/workspace-store';
import { AgentFeed } from '@/components/canvas/AgentFeed';
import { DiffViewerCard } from '@/components/canvas/DiffViewerCard';
import { FloatingComposer } from '@/components/composer/FloatingComposer';

/**
 * The streaming agent surface: `useChat()` owns message state, tool-call status
 * and `stop()` (ARCHITECTURE.md §4.1). Everything else here is presentation.
 *
 * The component is mounted with `key={session.id}` by its parent so switching
 * sessions starts a clean thread.
 */
/** A stored row as a UIMessage. Rows without parts predate A7 and are text-only. */
function toUIMessage(row: {
  id: string;
  role: 'system' | 'user' | 'assistant';
  content: string;
  parts_json: string | null;
}): UIMessage {
  if (row.parts_json) {
    try {
      const parts = JSON.parse(row.parts_json) as UIMessage['parts'];
      if (Array.isArray(parts) && parts.length > 0) {
        return { id: row.id, role: row.role, parts };
      }
    } catch {
      // Fall through to the text-only shape.
    }
  }

  return { id: row.id, role: row.role, parts: [{ type: 'text', text: row.content }] };
}

export function AgentWorkspace() {
  const { activeWorkspace } = useWorkspaceStore();
  const {
    activeSession,
    selectedProvider,
    selectedModelId,
    reasoningEffort,
    openProviderModal,
    setTokensPerSecond,
    refreshSessions,
    queuedPrompt,
    setQueuedPrompt,
  } = useSessionStore();
  const { refreshDiff, refreshTelemetry } = useInspectorStore();

  const [input, setInput] = useState('');
  const [mode, setMode] = useState<SessionMode>(activeSession?.mode ?? 'build');
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(
    activeWorkspace?.default_permission_mode ?? 'workspace_jail',
  );
  const [error, setError] = useState<string | null>(null);
  const [runFailed, setRunFailed] = useState(false);

  /** Kept so a failed run can hand the prompt back instead of swallowing it. */
  const lastSubmittedRef = useRef('');

  /**
   * The transport is built once, so per-request context is read from a ref that
   * always holds the latest selection.
   */
  const contextRef = useRef({
    session_id: activeSession?.id ?? '',
    workspace_id: activeWorkspace?.id ?? '',
    provider_id: selectedProvider?.id ?? null,
    model_id: selectedModelId,
    mode,
    permission_mode: permissionMode,
    reasoning_effort: reasoningEffort,
  });

  contextRef.current = {
    session_id: activeSession?.id ?? '',
    workspace_id: activeWorkspace?.id ?? '',
    provider_id: selectedProvider?.id ?? null,
    model_id: selectedModelId,
    mode,
    permission_mode: permissionMode,
    reasoning_effort: reasoningEffort,
  };

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: '/api/v1/chat',
        prepareSendMessagesRequest: ({ messages }) => ({
          body: {
            ...contextRef.current,
            ...(contextRef.current.provider_id
              ? { provider_id: contextRef.current.provider_id }
              : {}),
            ...(contextRef.current.model_id ? { model_id: contextRef.current.model_id } : {}),
            messages,
          },
        }),
      }),
    [],
  );

  const { messages, sendMessage, setMessages, status, stop } = useChat({
    transport,
    onError: (caught) => {
      const message =
        caught instanceof Error
          ? `Run failed: ${caught.message}`
          : 'Run failed. Check the provider key and retry.';

      // The toast is the single announcement; a second role="alert" with the
      // same text would double-announce to a screen reader.
      setError(null);
      setRunFailed(true);
      toast.error(message);

      // Never lose the user's prompt: restore it unless they already retyped.
      setInput((current) => (current.trim().length > 0 ? current : lastSubmittedRef.current));
    },
  });

  const streaming = status === 'streaming' || status === 'submitted';

  /**
   * A7: the thread is restored from SQLite on mount. The component is keyed by
   * session id, so this runs once per session; a reload or a tab switch lands on
   * the conversation instead of an empty canvas.
   */
  const hydratedSessionRef = useRef<string | null>(null);

  useEffect(() => {
    const sessionId = activeSession?.id;
    if (!sessionId || hydratedSessionRef.current === sessionId) return;

    hydratedSessionRef.current = sessionId;
    let cancelled = false;

    void (async () => {
      try {
        const detail = await api.sessions.get(sessionId);
        if (cancelled || detail.messages.length === 0) return;
        setMessages(detail.messages.map(toUIMessage));
      } catch {
        // History is a convenience; a failure must not block a new prompt.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeSession?.id, setMessages]);

  // Real throughput comes from SQLite once the run is recorded, not from a guess.
  useEffect(() => {
    if (status !== 'ready' && status !== 'error') return;
    if (!activeSession?.id) return;

    let cancelled = false;

    void (async () => {
      try {
        const detail = await api.sessions.get(activeSession.id);
        if (cancelled) return;
        const latest = detail.runs[0] as { tokens_per_sec?: number } | undefined;
        if (typeof latest?.tokens_per_sec === 'number') {
          setTokensPerSecond(latest.tokens_per_sec);
        }

        // A finished run may have edited files, spent tokens, and named the
        // session from its first prompt, so the sidebar, review card and
        // telemetry drawer all need fresh data.
        await Promise.all([refreshDiff(), refreshTelemetry(), refreshSessions()]);
      } catch {
        // Telemetry is advisory; a failed refresh must not disturb the thread.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    status,
    activeSession?.id,
    setTokensPerSecond,
    refreshDiff,
    refreshTelemetry,
    refreshSessions,
  ]);

  const submit = useCallback(
    (text: string) => {
      if (!activeSession || !selectedProvider || !selectedModelId) {
        setError('Pick a provider and model before sending a prompt.');
        return;
      }

      setError(null);
      setRunFailed(false);
      lastSubmittedRef.current = text;
      setInput('');
      void sendMessage({ text } satisfies { text: string });
    },
    [activeSession, selectedProvider, selectedModelId, sendMessage],
  );

  /**
   * A6: the VPS Files drawer's Execute button submits the run. It used to fill
   * the composer and wait for a second click.
   */
  useEffect(() => {
    if (!queuedPrompt) return;
    const prompt = queuedPrompt;
    setQueuedPrompt(null);
    submit(prompt);
  }, [queuedPrompt, setQueuedPrompt, submit]);

  const disabled = !activeSession || !selectedProvider || !selectedModelId;

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <AgentFeed
          messages={messages as UIMessage[]}
          onQuickStart={disabled ? undefined : submit}
          disabled={disabled || streaming}
        />

        <div className="mx-auto w-full max-w-[896px] px-4 pb-4">
          <DiffViewerCard />
        </div>
      </div>

      <FloatingComposer
        value={input}
        onChange={setInput}
        onSubmit={submit}
        onStop={() => {
          stop();
        }}
        streaming={streaming}
        disabled={disabled}
        mode={mode}
        onModeChange={setMode}
        permissionMode={permissionMode}
        onPermissionChange={setPermissionMode}
        reasoningEffort={reasoningEffort}
        providerLabel={selectedProvider?.name ?? 'No provider'}
        modelLabel={selectedModelId?.split('/').pop() ?? '—'}
        onOpenProviderModal={(trigger) => openProviderModal(trigger)}
        error={error}
        failed={runFailed}
      />
    </>
  );
}
