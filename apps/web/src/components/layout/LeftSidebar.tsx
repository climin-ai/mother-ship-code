import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, FileCode2, Home, LogOut, Plus, Search } from 'lucide-react';
import type { SessionDto, WorkspaceDto } from '@mothership/shared';
import { cn, formatRelativeTime } from '@/lib/utils';
import { useSessionStore } from '@/store/session-store';
import { useWorkspaceStore } from '@/store/workspace-store';

/**
 * Zone 2 — Left collapsible sidebar (DESIGN.md §6.2).
 *
 * Quick actions, live session search, the PLAN.md automations entry and the VPS
 * projects accordion with nested chat sessions. Loading uses solid skeleton
 * rows; an empty project says so rather than rendering a blank panel.
 */
export function LeftSidebar({ onSignOut }: { onSignOut: () => void }) {
  const { workspaces, activeWorkspace, selectWorkspace, healthy, sidebarCollapsed } =
    useWorkspaceStore();

  const {
    sessions,
    activeSession,
    sessionsLoading,
    sessionQuery,
    setSessionQuery,
    selectSession,
    createSession,
    selectedProvider,
  } = useSessionStore();

  const [creating, setCreating] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  // DESIGN.md §7 — Ctrl/Cmd+K focuses session search.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        searchRef.current?.focus();
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const needle = sessionQuery.trim().toLowerCase();

  const sessionsByWorkspace = useMemo(() => {
    const grouped = new Map<string, SessionDto[]>();

    for (const session of sessions) {
      if (needle && !session.title.toLowerCase().includes(needle)) continue;
      const list = grouped.get(session.workspace_id);
      if (list) list.push(session);
      else grouped.set(session.workspace_id, [session]);
    }

    return grouped;
  }, [sessions, needle]);

  const visibleWorkspaces = useMemo<WorkspaceDto[]>(() => {
    if (!needle) return workspaces;

    // Keep a project visible when its name matches or it has a matching session.
    return workspaces.filter(
      (workspace) =>
        workspace.name.toLowerCase().includes(needle) ||
        (sessionsByWorkspace.get(workspace.id)?.length ?? 0) > 0,
    );
  }, [workspaces, needle, sessionsByWorkspace]);

  async function handleNewSession(): Promise<void> {
    if (creating || !activeWorkspace) return;
    setCreating(true);
    await createSession();
    setCreating(false);
  }

  if (sidebarCollapsed) return null;

  const mountPath = activeWorkspace?.local_path.replace(/\/[^/]+$/, '') ?? '/workspaces';
  const canCreateSession = Boolean(activeWorkspace && selectedProvider);

  return (
    <aside
      aria-label="Projects and sessions"
      className="flex w-sidebar shrink-0 flex-col border-r border-line bg-sidebar"
    >
      <div className="flex flex-col gap-1 p-2">
        <button
          type="button"
          className="flex items-center gap-2 rounded-md px-2 py-1.5 text-ui text-ink-secondary transition-colors duration-150 hover:bg-surface hover:text-ink"
        >
          <Home aria-hidden="true" className="h-3.5 w-3.5" />
          <span>Home</span>
        </button>

        <div className="relative">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
          />
          <input
            ref={searchRef}
            type="search"
            value={sessionQuery}
            onChange={(event) => setSessionQuery(event.target.value)}
            placeholder="Search sessions…"
            aria-label="Search sessions"
            className="w-full w-full rounded-md border border-ink-secondary bg-base py-1.5 py-1.5 pl-7 pr-2 text-ui text-ink placeholder:text-ink-secondary transition-colors duration-150 hover:border-ink focus:border-focusring"
          />
        </div>

        <button
          type="button"
          className="flex items-center justify-between rounded-md px-2 py-1.5 text-ui text-ink-secondary transition-colors duration-150 hover:bg-surface hover:text-ink"
        >
          <span className="flex items-center gap-2">
            <FileCode2 aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Automations</span>
          </span>
          <span className="rounded border border-royal-border bg-royal px-1.5 py-0.5 font-mono text-micro text-royal-text">
            /next
          </span>
        </button>

        <button
          type="button"
          onClick={() => void handleNewSession()}
          disabled={!canCreateSession || creating}
          className="mt-1 flex items-center justify-center gap-1.5 rounded-md border border-ink-secondary bg-surface px-2 py-1.5 text-ui text-ink transition-colors duration-150 hover:border-ink hover:bg-elevated disabled:cursor-not-allowed disabled:border-line disabled:bg-transparent disabled:text-ink-muted"
        >
          <Plus aria-hidden="true" className="h-3.5 w-3.5" />
          <span>{creating ? 'Creating…' : 'New session'}</span>
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        <p className="label-micro px-1 py-2">VPS Projects</p>

        {sessionsLoading && workspaces.length === 0 ? (
          <div className="flex flex-col gap-1.5 px-1" aria-hidden="true">
            <div className="h-4 w-3/4 animate-pulse rounded bg-elevated" />
            <div className="h-4 w-2/3 animate-pulse rounded bg-elevated" />
          </div>
        ) : visibleWorkspaces.length === 0 ? (
          <p className="px-1 py-3 text-ui text-ink-secondary">
            {workspaces.length === 0
              ? 'No repositories cloned yet.'
              : 'No sessions match that search.'}
          </p>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {visibleWorkspaces.map((workspace) => {
              const isActive = workspace.id === activeWorkspace?.id;
              const workspaceSessions = sessionsByWorkspace.get(workspace.id) ?? [];

              return (
                <li key={workspace.id}>
                  <details
                    className="group"
                    open={isActive || (needle.length > 0 && workspaceSessions.length > 0)}
                  >
                    <summary
                      className={cn(
                        'flex cursor-pointer list-none items-center gap-1.5 rounded-md px-1.5 py-1.5 text-ui transition-colors duration-150 hover:bg-surface',
                        isActive ? 'text-cherry-text' : 'text-ink-secondary hover:text-ink',
                      )}
                    >
                      <ChevronDown
                        aria-hidden="true"
                        className="h-3 w-3 shrink-0 -rotate-90 transition-transform duration-150 group-open:rotate-0"
                      />
                      <button
                        type="button"
                        onClick={() => selectWorkspace(workspace.id)}
                        className="min-w-0 flex-1 truncate text-left"
                        title={workspace.repo_url}
                      >
                        {workspace.name}
                      </button>
                      {workspace.has_plan_md ? (
                        <span
                          className="rounded border border-royal-border bg-royal px-1 py-0.5 font-mono text-micro text-royal-text"
                          title="This repository ships a PLAN.md"
                        >
                          PLAN
                        </span>
                      ) : null}
                    </summary>

                    {sessionsLoading && workspaceSessions.length === 0 ? (
                      <div className="ml-6 flex flex-col gap-1 py-1" aria-hidden="true">
                        <div className="h-3 w-2/3 animate-pulse rounded bg-elevated" />
                        <div className="h-3 w-1/2 animate-pulse rounded bg-elevated" />
                      </div>
                    ) : workspaceSessions.length === 0 ? (
                      <p className="px-6 py-1.5 text-code font-mono text-ink-secondary">
                        No sessions yet
                      </p>
                    ) : (
                      <ul className="ml-3 flex flex-col gap-0.5 border-l border-line pl-2">
                        {workspaceSessions.map((session) => {
                          const isCurrent = session.id === activeSession?.id;

                          return (
                            <li key={session.id}>
                              <button
                                type="button"
                                aria-current={isCurrent ? 'true' : undefined}
                                onClick={() => {
                                  selectWorkspace(session.workspace_id);
                                  selectSession(session.id);
                                }}
                                className={cn(
                                  'flex w-full flex-col rounded-md px-1.5 py-1 text-left transition-colors duration-150',
                                  isCurrent
                                    ? 'bg-cherry-surface text-cherry-text'
                                    : 'text-ink-secondary hover:bg-surface hover:text-ink',
                                )}
                                title={session.title}
                              >
                                <span className="truncate text-ui">{session.title}</span>
                                <span className="truncate font-mono text-code text-ink-secondary">
                                  {formatRelativeTime(session.last_activity_at)}
                                </span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </details>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="flex items-center justify-between gap-1 border-t border-line px-2 py-1.5">
        <span className="truncate font-mono text-code text-ink-secondary" title={mountPath}>
          {mountPath}
        </span>

        <div className="flex shrink-0 items-center gap-1">
          <span
            className={cn(
              'rounded border px-1.5 py-0.5 font-mono text-micro',
              healthy
                ? 'border-emerald-border bg-emerald-bg text-emerald-text'
                : 'border-crimson-border bg-crimson-bg text-crimson-text',
            )}
          >
            {healthy ? 'Docker OK' : 'Docker DOWN'}
          </span>

          <button
            type="button"
            onClick={onSignOut}
            aria-label="Sign out"
            title="Sign out"
            className="rounded p-1 text-ink-secondary transition-colors duration-150 hover:bg-surface hover:text-ink"
          >
            <LogOut aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </aside>
  );
}
