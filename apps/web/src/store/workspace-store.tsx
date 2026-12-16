import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { WorkspaceDto } from '@mothership/shared';
import { ApiClientError, api, type SystemInfo } from '@/lib/api';

/**
 * UI shell state (ARCHITECTURE.md §4.1).
 *
 * One lightweight context owns everything that is not streaming chat state:
 * open workspace tabs, the active workspace, sidebar collapse, the slide-over
 * drawer and the clone modal. Server data stays plain typed fetches.
 */
export type DrawerKind = 'context' | 'files' | null;

interface WorkspaceStoreValue {
  workspaces: WorkspaceDto[];
  activeWorkspace: WorkspaceDto | null;
  system: SystemInfo | null;
  healthy: boolean;
  loading: boolean;
  error: string | null;
  sidebarCollapsed: boolean;
  /** E3: the off-canvas sidebar state, used below the `lg` breakpoint. */
  mobileSidebarOpen: boolean;
  drawer: DrawerKind;
  cloneModalOpen: boolean;
  /** Element that opened the clone modal, so focus can return to it on close. */
  cloneModalTrigger: HTMLElement | null;
  /** E4: Settings → Appearance. */
  settingsOpen: boolean;
  settingsTrigger: HTMLElement | null;
  refresh: () => Promise<void>;
  selectWorkspace: (id: string) => void;
  closeWorkspace: (id: string) => void;
  addWorkspace: (workspace: WorkspaceDto) => void;
  removeWorkspace: (id: string, purgeFiles?: boolean) => Promise<void>;
  toggleSidebar: () => void;
  openMobileSidebar: () => void;
  closeMobileSidebar: () => void;
  setDrawer: (drawer: DrawerKind) => void;
  openCloneModal: (trigger?: HTMLElement | null) => void;
  setCloneModalOpen: (open: boolean) => void;
  openSettings: (trigger?: HTMLElement | null) => void;
  setSettingsOpen: (open: boolean) => void;
}

const WorkspaceStoreContext = createContext<WorkspaceStoreValue | null>(null);

interface WorkspaceProviderProps {
  children: ReactNode;
  /** Called when any request comes back 401 so the shell can drop to /login. */
  onUnauthorized: () => void;
}

export function WorkspaceProvider({ children, onUnauthorized }: WorkspaceProviderProps) {
  const [workspaces, setWorkspaces] = useState<WorkspaceDto[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);
  const [system, setSystem] = useState<SystemInfo | null>(null);
  const [healthy, setHealthy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [drawer, setDrawer] = useState<DrawerKind>(null);
  const [cloneModalOpen, setCloneModalOpen] = useState(false);
  const [cloneModalTrigger, setCloneModalTrigger] = useState<HTMLElement | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTrigger, setSettingsTrigger] = useState<HTMLElement | null>(null);

  const openCloneModal = useCallback((trigger?: HTMLElement | null) => {
    setCloneModalTrigger(trigger ?? null);
    setCloneModalOpen(true);
  }, []);

  const openSettings = useCallback((trigger?: HTMLElement | null) => {
    setSettingsTrigger(trigger ?? null);
    setSettingsOpen(true);
  }, []);

  const handleFailure = useCallback(
    (caught: unknown): void => {
      if (caught instanceof ApiClientError && caught.isUnauthorized) {
        onUnauthorized();
        return;
      }
      setError(caught instanceof Error ? caught.message : 'Something went wrong');
    },
    [onUnauthorized],
  );

  const refresh = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);

    try {
      const [list, info] = await Promise.all([
        api.workspaces.list({ limit: 100 }),
        api.system.info(),
      ]);

      setWorkspaces(list.data);
      setSystem(info);
      setHealthy(true);

      setActiveWorkspaceId((current) => {
        if (current && list.data.some((workspace) => workspace.id === current)) return current;
        return list.data[0]?.id ?? null;
      });
    } catch (caught) {
      handleFailure(caught);
    } finally {
      setLoading(false);
    }
  }, [handleFailure]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const selectWorkspace = useCallback((id: string) => {
    setActiveWorkspaceId(id);
  }, []);

  const closeWorkspace = useCallback((id: string) => {
    setActiveWorkspaceId((current) => (current === id ? null : current));
  }, []);

  const addWorkspace = useCallback((workspace: WorkspaceDto) => {
    setWorkspaces((current) => [workspace, ...current.filter((item) => item.id !== workspace.id)]);
    setActiveWorkspaceId(workspace.id);
  }, []);

  const removeWorkspace = useCallback(
    async (id: string, purgeFiles = false): Promise<void> => {
      try {
        await api.workspaces.remove(id, purgeFiles);
        setWorkspaces((current) => {
          const next = current.filter((workspace) => workspace.id !== id);
          setActiveWorkspaceId((active) => (active === id ? (next[0]?.id ?? null) : active));
          return next;
        });
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new Event('mothership:workspace-removed'));
        }
      } catch (caught) {
        if (caught instanceof ApiClientError && caught.isUnauthorized) {
          onUnauthorized();
        }
        const message = caught instanceof Error ? caught.message : 'Could not remove workspace.';
        throw caught instanceof Error ? caught : new Error(message);
      }
    },
    [onUnauthorized],
  );

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((current) => !current);
  }, []);

  /**
   * E3: below `lg` the sidebar is off-canvas, so the same control opens and
   * closes a drawer instead of collapsing a column. Desktop keeps the collapse.
   */
  const openMobileSidebar = useCallback(() => setMobileSidebarOpen(true), []);
  const closeMobileSidebar = useCallback(() => setMobileSidebarOpen(false), []);

  const activeWorkspace = useMemo(
    () => workspaces.find((workspace) => workspace.id === activeWorkspaceId) ?? null,
    [workspaces, activeWorkspaceId],
  );

  const value = useMemo<WorkspaceStoreValue>(
    () => ({
      workspaces,
      activeWorkspace,
      system,
      healthy,
      loading,
      error,
      sidebarCollapsed,
      mobileSidebarOpen,
      drawer,
      cloneModalOpen,
      cloneModalTrigger,
      settingsOpen,
      settingsTrigger,
      refresh,
      selectWorkspace,
      closeWorkspace,
      addWorkspace,
      removeWorkspace,
      toggleSidebar,
      openMobileSidebar,
      closeMobileSidebar,
      setDrawer,
      openCloneModal,
      setCloneModalOpen,
      openSettings,
      setSettingsOpen,
    }),
    [
      workspaces,
      activeWorkspace,
      system,
      healthy,
      loading,
      error,
      sidebarCollapsed,
      mobileSidebarOpen,
      drawer,
      cloneModalOpen,
      cloneModalTrigger,
      settingsOpen,
      settingsTrigger,
      refresh,
      selectWorkspace,
      closeWorkspace,
      addWorkspace,
      removeWorkspace,
      toggleSidebar,
      openMobileSidebar,
      closeMobileSidebar,
      openCloneModal,
      openSettings,
    ],
  );

  return <WorkspaceStoreContext.Provider value={value}>{children}</WorkspaceStoreContext.Provider>;
}

export function useWorkspaceStore(): WorkspaceStoreValue {
  const value = useContext(WorkspaceStoreContext);

  if (!value) {
    throw new Error('useWorkspaceStore must be used inside <WorkspaceProvider>');
  }

  return value;
}
