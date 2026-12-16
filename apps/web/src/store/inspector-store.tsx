import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  ApiClientError,
  api,
  type DiffPreview,
  type PlanSummaryDto,
  type SessionDetail,
  type WorkspaceFileEntry,
} from '@/lib/api';
import { useSessionStore } from '@/store/session-store';
import { useWorkspaceStore } from '@/store/workspace-store';

/**
 * Data for the inspection surfaces: the inline diff card, the VPS files drawer
 * and the context/telemetry drawer (docs/FEATURES.md Features 5–7).
 *
 * Kept out of the layout and session stores so each concern stays small, and
 * refreshed on demand rather than on a timer.
 */
interface InspectorStoreValue {
  diff: DiffPreview | null;
  diffLoading: boolean;
  diffError: string | null;
  plan: PlanSummaryDto | null;
  files: WorkspaceFileEntry[];
  filesLoading: boolean;
  telemetry: SessionDetail | null;
  telemetryLoading: boolean;
  refreshDiff: () => Promise<void>;
  refreshPlan: () => Promise<void>;
  refreshFiles: () => Promise<void>;
  refreshTelemetry: () => Promise<void>;
}

const InspectorStoreContext = createContext<InspectorStoreValue | null>(null);

export function InspectorProvider({
  children,
  onUnauthorized,
}: {
  children: ReactNode;
  onUnauthorized: () => void;
}) {
  const { activeWorkspace } = useWorkspaceStore();
  const { activeSession } = useSessionStore();

  const [diff, setDiff] = useState<DiffPreview | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [plan, setPlan] = useState<PlanSummaryDto | null>(null);
  const [files, setFiles] = useState<WorkspaceFileEntry[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [telemetry, setTelemetry] = useState<SessionDetail | null>(null);
  const [telemetryLoading, setTelemetryLoading] = useState(false);

  const handleFailure = useCallback(
    (caught: unknown): void => {
      if (caught instanceof ApiClientError && caught.isUnauthorized) {
        onUnauthorized();
      }
    },
    [onUnauthorized],
  );

  const workspaceId = activeWorkspace?.id ?? null;
  const sessionId = activeSession?.id ?? null;

  const refreshDiff = useCallback(async (): Promise<void> => {
    if (!workspaceId) {
      setDiff(null);
      return;
    }

    setDiffLoading(true);
    setDiffError(null);

    try {
      setDiff(await api.workspaces.diff(workspaceId));
    } catch (caught) {
      handleFailure(caught);
      setDiffError(caught instanceof Error ? caught.message : 'Could not read the diff');
    } finally {
      setDiffLoading(false);
    }
  }, [workspaceId, handleFailure]);

  const refreshPlan = useCallback(async (): Promise<void> => {
    if (!workspaceId) {
      setPlan(null);
      return;
    }

    try {
      setPlan(await api.workspaces.plan(workspaceId));
    } catch (caught) {
      handleFailure(caught);
    }
  }, [workspaceId, handleFailure]);

  const refreshFiles = useCallback(async (): Promise<void> => {
    if (!workspaceId) {
      setFiles([]);
      return;
    }

    setFilesLoading(true);

    try {
      const result = await api.workspaces.files(workspaceId, { max_depth: 5 });
      setFiles(result.files);
    } catch (caught) {
      handleFailure(caught);
    } finally {
      setFilesLoading(false);
    }
  }, [workspaceId, handleFailure]);

  const refreshTelemetry = useCallback(async (): Promise<void> => {
    if (!sessionId) {
      setTelemetry(null);
      return;
    }

    setTelemetryLoading(true);

    try {
      setTelemetry(await api.sessions.get(sessionId));
    } catch (caught) {
      handleFailure(caught);
    } finally {
      setTelemetryLoading(false);
    }
  }, [sessionId, handleFailure]);

  // Reset and reload whenever the active workspace changes.
  useEffect(() => {
    void refreshDiff();
    void refreshPlan();
  }, [refreshDiff, refreshPlan]);

  useEffect(() => {
    void refreshTelemetry();
  }, [refreshTelemetry]);

  const value = useMemo<InspectorStoreValue>(
    () => ({
      diff,
      diffLoading,
      diffError,
      plan,
      files,
      filesLoading,
      telemetry,
      telemetryLoading,
      refreshDiff,
      refreshPlan,
      refreshFiles,
      refreshTelemetry,
    }),
    [
      diff,
      diffLoading,
      diffError,
      plan,
      files,
      filesLoading,
      telemetry,
      telemetryLoading,
      refreshDiff,
      refreshPlan,
      refreshFiles,
      refreshTelemetry,
    ],
  );

  return <InspectorStoreContext.Provider value={value}>{children}</InspectorStoreContext.Provider>;
}

export function useInspectorStore(): InspectorStoreValue {
  const value = useContext(InspectorStoreContext);

  if (!value) {
    throw new Error('useInspectorStore must be used inside <InspectorProvider>');
  }

  return value;
}
