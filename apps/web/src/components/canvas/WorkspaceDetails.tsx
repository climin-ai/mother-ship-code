import { KeyRound, ShieldCheck } from 'lucide-react';
import { PERMISSION_MODE_LABELS } from '@mothership/shared';
import { cn } from '@/lib/utils';
import { useWorkspaceStore } from '@/store/workspace-store';

/**
 * Repository summary shown when no session is selected (DESIGN.md §6.2).
 *
 * A solid card per fact, so the empty state still tells the operator what the
 * workspace is and whether `/next` is available.
 */
export function WorkspaceDetails() {
  const { activeWorkspace, setCloneModalOpen } = useWorkspaceStore();

  if (!activeWorkspace) {
    return (
      <div className="mx-auto w-full max-w-[896px] px-4 py-10">
        <div className="rounded-xl border border-line bg-surface p-6 text-center">
          <h1 className="text-page-title text-ink">No repositories yet</h1>
          <p className="mx-auto mt-2 max-w-sm text-body text-ink-secondary">
            Clone a GitHub repository onto the VPS SSD to give the agent something to work on.
          </p>
          <button
            type="button"
            onClick={() => setCloneModalOpen(true)}
            className="mt-4 rounded-md border border-ink-secondary bg-cherry px-3.5 py-1.5 text-ui font-semibold text-white transition-colors duration-150 hover:border-ink hover:bg-cherry-hover"
          >
            Clone Your First Repo
          </button>
        </div>
      </div>
    );
  }

  return (
    <section
      aria-label="Workspace details"
      className="mx-auto flex w-full max-w-[896px] flex-col gap-3 px-4 py-6"
    >
      <div className="rounded-lg border border-line bg-surface p-4">
        <p className="label-micro">Repository</p>
        <p className="mt-1 break-all font-mono text-code text-ink">{activeWorkspace.repo_url}</p>
        <p className="mt-2 break-all font-mono text-code text-ink-secondary">
          {activeWorkspace.local_path}
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-lg border border-line bg-surface p-3">
          <p className="label-micro">Branch</p>
          <p className="mt-1 font-mono text-code text-ink">{activeWorkspace.default_branch}</p>
        </div>

        <div className="rounded-lg border border-line bg-surface p-3">
          <p className="label-micro">Permission</p>
          <p className="mt-1 flex items-center gap-1.5 text-code text-ink">
            <ShieldCheck aria-hidden="true" className="h-3 w-3 text-ink-secondary" />
            {PERMISSION_MODE_LABELS[activeWorkspace.default_permission_mode]}
          </p>
        </div>

        <div className="rounded-lg border border-line bg-surface p-3">
          <p className="label-micro">GitHub PAT</p>
          <p
            className={cn(
              'mt-1 flex items-center gap-1.5 text-code',
              activeWorkspace.has_github_pat ? 'text-emerald-text' : 'text-ink-secondary',
            )}
          >
            <KeyRound aria-hidden="true" className="h-3 w-3" />
            {activeWorkspace.has_github_pat ? 'configured' : 'not configured'}
          </p>
        </div>
      </div>

      {activeWorkspace.has_plan_md ? (
        <div className="rounded-lg border border-royal-border bg-royal p-3">
          <p className="label-micro text-royal-text">PLAN.md detected</p>
          <p className="mt-1 text-ui text-royal-text">
            <code className="font-mono">/next</code> can execute the next unchecked slice in this
            repository.
          </p>
        </div>
      ) : null}
    </section>
  );
}
