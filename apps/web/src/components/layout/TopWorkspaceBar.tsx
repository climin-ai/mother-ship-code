import { HardDrive, PanelLeft, Plus, X } from 'lucide-react';
import { cn, formatBytes, formatTokensPerSecond } from '@/lib/utils';
import { useWorkspaceStore } from '@/store/workspace-store';
import { MothershipMark } from '@/components/brand/MothershipMark';

interface TopWorkspaceBarProps {
  /** Live throughput from the streaming run; 0 when idle. */
  tokensPerSecond?: number;
}

/**
 * Zone 1 — Top horizontal workspace tab bar (DESIGN.md §5.5, §6.2).
 *
 * Each tab maps to one cloned repository on the VPS SSD. Tabs scroll
 * horizontally so a narrow laptop never breaks the 44px bar.
 */
export function TopWorkspaceBar({ tokensPerSecond = 0 }: TopWorkspaceBarProps) {
  const {
    workspaces,
    activeWorkspace,
    system,
    sidebarCollapsed,
    toggleSidebar,
    selectWorkspace,
    closeWorkspace,
    openCloneModal,
  } = useWorkspaceStore();

  const throughputActive = tokensPerSecond > 0;

  return (
    <header className="flex h-topbar shrink-0 items-center gap-2 border-b border-line bg-sidebar px-2.5">
      <button
        type="button"
        onClick={toggleSidebar}
        aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        aria-expanded={!sidebarCollapsed}
        className="rounded-md p-1.5 text-ink-secondary transition-colors duration-150 hover:bg-surface hover:text-ink"
      >
        <PanelLeft aria-hidden="true" className="h-4 w-4" />
      </button>

      <div className="flex shrink-0 items-center gap-1.5">
        <MothershipMark className="h-5 w-5" />
        <span className="hidden text-ui font-semibold text-ink lg:inline">Mothership</span>
      </div>

      <span
        className="hidden items-center gap-1.5 rounded border border-line bg-surface px-2 py-1 font-mono text-code text-ink-secondary xl:flex"
        title="VPS SSD usage of the workspaces volume"
      >
        <HardDrive aria-hidden="true" className="h-3 w-3" />
        {system
          ? `${system.hostname} · ${formatBytes(system.ssd.used_bytes)} / ${formatBytes(system.ssd.total_bytes)}`
          : 'VPS metrics unavailable'}
      </span>

      <nav
        aria-label="Open workspaces"
        className="flex min-w-0 flex-1 items-stretch gap-1 overflow-x-auto"
      >
        {workspaces.map((workspace) => {
          const isActive = workspace.id === activeWorkspace?.id;

          return (
            <div key={workspace.id} className="flex shrink-0 items-stretch">
              <button
                type="button"
                onClick={() => selectWorkspace(workspace.id)}
                aria-current={isActive ? 'page' : undefined}
                title={workspace.repo_url}
                className={cn(
                  'flex items-center gap-1.5 rounded-t-md border-b-2 px-2.5 text-ui transition-colors duration-150',
                  isActive
                    ? 'border-cherry bg-base font-medium text-ink'
                    : 'border-transparent text-ink-secondary hover:bg-surface hover:text-ink',
                )}
              >
                <span className="max-w-[180px] truncate">{workspace.name}</span>
              </button>

              <button
                type="button"
                onClick={() => closeWorkspace(workspace.id)}
                aria-label={`Close ${workspace.name} tab`}
                className={cn(
                  'ml-0.5 self-center rounded p-1 transition-colors duration-150',
                  isActive
                    ? 'text-ink-secondary hover:bg-elevated hover:text-ink'
                    : 'text-ink-muted hover:bg-surface hover:text-ink',
                )}
              >
                <X aria-hidden="true" className="h-3 w-3" />
              </button>
            </div>
          );
        })}

        <button
          type="button"
          onClick={(event) => openCloneModal(event.currentTarget)}
          className="ml-1 flex shrink-0 items-center gap-1 self-center rounded-md border border-ink-secondary bg-surface px-2 py-1 text-ui text-ink transition-colors duration-150 hover:border-ink hover:bg-elevated"
        >
          <Plus aria-hidden="true" className="h-3.5 w-3.5" />
          <span>Clone Repo</span>
        </button>
      </nav>

      <span
        className={cn(
          'hidden shrink-0 rounded border px-2 py-1 font-mono text-code md:inline',
          throughputActive
            ? 'border-emerald-border bg-emerald-bg text-emerald-text'
            : 'border-line bg-surface text-ink-secondary',
        )}
        aria-live="off"
      >
        {formatTokensPerSecond(tokensPerSecond)}
      </span>
    </header>
  );
}
