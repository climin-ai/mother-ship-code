import { HardDrives, TerminalWindow, Plus, SidebarSimple, X } from '@phosphor-icons/react';
import { shellIndicator } from '@/lib/capabilities';
import { cn, formatBytes, formatTokensPerSecond } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { MothershipMark } from '@/components/brand/MothershipMark';
import { useWorkspaceStore } from '@/store/workspace-store';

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
    mobileSidebarOpen,
    toggleSidebar,
    openMobileSidebar,
    closeMobileSidebar,
    selectWorkspace,
    closeWorkspace,
    openCloneModal,
  } = useWorkspaceStore();

  const throughputActive = tokensPerSecond > 0;

  return (
    <header className="flex h-[44px] shrink-0 items-center gap-2 overflow-hidden border-b border-line bg-sidebar px-2.5 ps-[max(0.625rem,env(safe-area-inset-left))] pe-[max(0.625rem,env(safe-area-inset-right))]">
      {/* E3: below `lg` the same control opens the off-canvas sidebar; above it,
          the original column collapse. Two buttons, so neither behaviour needs a
          viewport check at render time. */}
      <Button
        id="mobile-sidebar-trigger"
        variant="ghost"
        size="icon-sm"
        onClick={() => (mobileSidebarOpen ? closeMobileSidebar() : openMobileSidebar())}
        aria-label={mobileSidebarOpen ? 'Close sidebar' : 'Open sidebar'}
        aria-expanded={mobileSidebarOpen}
        aria-controls="mobile-sidebar"
        className="lg:hidden"
      >
        <SidebarSimple aria-hidden="true" />
      </Button>

      <Button
        variant="ghost"
        size="icon-sm"
        onClick={toggleSidebar}
        aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        aria-expanded={!sidebarCollapsed}
        className="hidden lg:inline-flex"
      >
        <SidebarSimple aria-hidden="true" />
      </Button>

      <div className="flex shrink-0 items-center gap-1.5">
        <MothershipMark className="h-5 w-5" />
        <span className="hidden text-ui font-semibold text-ink lg:inline">Mothership</span>
      </div>

      <span
        className="hidden items-center gap-1.5 rounded border border-line bg-surface px-2 py-1 font-mono text-code text-ink-secondary xl:flex"
        title="VPS SSD usage of the workspaces volume"
      >
        <HardDrives aria-hidden="true" className="h-3 w-3" />
        {system
          ? `${system.hostname} · ${formatBytes(system.ssd.used_bytes)} / ${formatBytes(system.ssd.total_bytes)}`
          : 'VPS metrics unavailable'}
      </span>

      {shellIndicator(system) ? (
        <>
          {/* Wide: label and icon. Narrow: an icon-only chip with the same
              accessible name, so the state is never hidden on a phone. */}
          <span
            className="hidden items-center gap-1.5 rounded border border-amber-border bg-amber-bg px-2 py-1 text-ui text-amber-text md:flex"
            title={shellIndicator(system)?.title}
          >
            <TerminalWindow aria-hidden="true" className="h-3 w-3" />
            {shellIndicator(system)?.label}
          </span>
          <span
            role="img"
            aria-label={shellIndicator(system)?.title}
            title={shellIndicator(system)?.title}
            className="flex items-center rounded border border-amber-border bg-amber-bg px-1.5 py-1 text-amber-text md:hidden"
          >
            <TerminalWindow aria-hidden="true" className="h-3.5 w-3.5" />
          </span>
        </>
      ) : null}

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
                    ? 'border-cherry bg-canvas font-medium text-ink'
                    : 'border-transparent text-ink-secondary hover:bg-surface hover:text-ink',
                )}
              >
                <span className="max-w-[180px] truncate">{workspace.name}</span>
              </button>

              <Button
                variant="ghost"
                size="icon-xs"
                onClick={() => closeWorkspace(workspace.id)}
                aria-label={`Close ${workspace.name} tab`}
                className="ms-0.5 self-center"
              >
                <X aria-hidden="true" />
              </Button>
            </div>
          );
        })}
      </nav>

      {/* E3-R3: pinned outside the tab strip, so open tabs cannot scroll it away. */}
      <Button
        variant="outline"
        size="sm"
        onClick={(event) => openCloneModal(event.currentTarget)}
        aria-label="Clone Repo"
        className="shrink-0"
      >
        <Plus aria-hidden="true" data-icon="inline-start" />
        <span className="max-sm:sr-only">Clone Repo</span>
      </Button>

      {/* Only shown while a run is live: an idle "-- tok/s" reads as broken. */}
      {throughputActive ? (
        <span
          className="hidden shrink-0 font-mono text-code text-emerald-text md:inline"
          aria-live="off"
        >
          {formatTokensPerSecond(tokensPerSecond)}
        </span>
      ) : null}
    </header>
  );
}
