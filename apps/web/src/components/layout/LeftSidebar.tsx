import { useEffect, useRef, useState } from 'react';
import { ChevronDown, FileCode2, Home, LogOut, Plus, Search } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useWorkspaceStore } from '@/store/workspace-store';

/**
 * Zone 2 — Left collapsible sidebar (DESIGN.md §6.2).
 *
 * Quick actions, session search, the PLAN.md automations entry and the VPS
 * projects accordion. Sessions are nested under each project once the sessions
 * resource lands; until then each project shows its empty state.
 */
export function LeftSidebar({ onSignOut }: { onSignOut: () => void }) {
  const { workspaces, activeWorkspace, selectWorkspace, healthy, sidebarCollapsed } =
    useWorkspaceStore();

  const [query, setQuery] = useState('');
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

  if (sidebarCollapsed) return null;

  const filtered = query.trim()
    ? workspaces.filter((workspace) =>
        workspace.name.toLowerCase().includes(query.trim().toLowerCase()),
      )
    : workspaces;

  const mountPath = activeWorkspace?.local_path.replace(/\/[^/]+$/, '') ?? '/workspaces';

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
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search sessions…"
            aria-label="Search sessions"
            className="w-full rounded-md border border-ink-secondary bg-base py-1.5 pl-7 pr-2 text-ui text-ink placeholder:text-ink-secondary transition-colors duration-150 hover:border-ink focus:border-focusring"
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
          disabled={!activeWorkspace}
          className="mt-1 flex items-center justify-center gap-1.5 rounded-md border border-ink-secondary bg-surface px-2 py-1.5 text-ui text-ink transition-colors duration-150 hover:border-ink hover:bg-elevated disabled:cursor-not-allowed disabled:border-line disabled:bg-transparent disabled:text-ink-muted"
        >
          <Plus aria-hidden="true" className="h-3.5 w-3.5" />
          <span>New session</span>
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        <p className="label-micro px-1 py-2">VPS Projects</p>

        {filtered.length === 0 ? (
          <p className="px-1 py-3 text-ui text-ink-muted">
            {workspaces.length === 0
              ? 'No repositories cloned yet.'
              : 'No projects match that search.'}
          </p>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {filtered.map((workspace) => {
              const isActive = workspace.id === activeWorkspace?.id;

              return (
                <li key={workspace.id}>
                  <details className="group" open={isActive}>
                    <summary
                      className={cn(
                        'flex cursor-pointer list-none items-center gap-1.5 rounded-md px-1.5 py-1.5 text-ui transition-colors duration-150 hover:bg-surface',
                        isActive ? 'text-cherry-text' : 'text-ink-secondary hover:text-ink',
                      )}
                    >
                      <ChevronDown
                        aria-hidden="true"
                        className="h-3 w-3 shrink-0 transition-transform duration-150 group-open:rotate-0 -rotate-90"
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

                    <p className="px-6 py-1.5 text-code font-mono text-ink-muted">
                      No sessions yet
                    </p>
                  </details>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="flex items-center justify-between gap-1 border-t border-line px-2 py-1.5">
        <span className="truncate font-mono text-code text-ink-muted" title={mountPath}>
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
