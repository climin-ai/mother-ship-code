import { PERMISSION_MODE_LABELS } from '@mothership/shared';
import { cn, formatTokensPerSecond } from '@/lib/utils';
import { useInspectorStore } from '@/store/inspector-store';
import { useSessionStore } from '@/store/session-store';
import { useWorkspaceStore } from '@/store/workspace-store';

/**
 * G5 — 28px bottom IDE status bar (DESIGN.md §5.6).
 *
 * Shows the live/idle dot, workspace@branch, changed-files shortcut, production
 * shell policy, permission, throughput and a quick Settings/About trigger.
 * Toggleable from Settings → Preferences.
 */
export function StatusBar() {
  const { activeWorkspace, system, healthy, drawer, setDrawer, openSettings } = useWorkspaceStore();
  const { activeSession, streaming, tokensPerSecond } = useSessionStore();
  const { diff } = useInspectorStore();

  const changed = diff?.files_changed ?? 0;
  const shellDisabled = system ? !system.run_command_enabled : false;

  return (
    <footer
      aria-label="IDE status bar"
      className="flex h-7 shrink-0 items-center justify-between gap-2 overflow-hidden border-t border-line bg-sidebar px-2.5 py-0.5 font-mono text-micro leading-4 text-ink-secondary"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
        <span className="flex shrink-0 items-center gap-1.5">
          <span
            aria-hidden="true"
            className={cn(
              'h-1.5 w-1.5 rounded-full',
              streaming ? 'bg-emerald-text' : 'bg-ink-secondary',
            )}
          />
          <span className="text-ink-secondary">{streaming ? 'session streaming' : 'ready'}</span>
        </span>

        <span className="min-w-0 truncate" title={activeWorkspace?.repo_url}>
          {activeWorkspace
            ? `${activeWorkspace.slug}@${activeWorkspace.default_branch}`
            : 'no workspace'}
        </span>

        <button
          type="button"
          onClick={() => setDrawer(drawer === 'files' ? null : 'files')}
          aria-label={`Open VPS Files (${changed} changed files)`}
          className="shrink-0 rounded px-1 text-ink-secondary transition-colors duration-150 hover:bg-elevated hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {changed} changed
        </button>
      </div>

      <div className="flex min-w-0 shrink-0 items-center gap-2">
        {shellDisabled ? (
          <span
            className="hidden shrink-0 items-center gap-1.5 sm:inline-flex"
            title="Shell disabled"
          >
            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-amber-text" />
            <span className="text-ink-secondary">Shell disabled</span>
          </span>
        ) : null}
        {activeSession ? (
          <span className="hidden shrink-0 text-ink-secondary md:inline">
            {PERMISSION_MODE_LABELS[activeSession.permission_mode]}
          </span>
        ) : null}
        <span className="hidden shrink-0 text-ink-secondary sm:inline">
          {formatTokensPerSecond(tokensPerSecond)}
        </span>
        <span
          className="hidden shrink-0 items-center gap-1.5 sm:inline-flex"
          title={healthy ? 'API healthy' : 'API unavailable'}
        >
          <span
            aria-hidden="true"
            className={cn(
              'h-1.5 w-1.5 rounded-full',
              healthy ? 'bg-emerald-text' : 'bg-crimson-text',
            )}
          />
          <span className="text-ink-secondary">{healthy ? 'API OK' : 'API DOWN'}</span>
        </span>
        <button
          type="button"
          onClick={(event) => openSettings(event.currentTarget)}
          className="shrink-0 rounded px-1 text-ink-secondary transition-colors duration-150 hover:bg-elevated hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          Settings / About
        </button>
      </div>
    </footer>
  );
}
