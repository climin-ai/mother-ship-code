import { useState } from 'react';
import { GitBranch, KeyRound, Loader2, ShieldCheck } from 'lucide-react';
import { PERMISSION_MODE_LABELS } from '@mothership/shared';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { WorkspaceProvider, useWorkspaceStore } from '@/store/workspace-store';
import { TopWorkspaceBar } from '@/components/layout/TopWorkspaceBar';
import { LeftSidebar } from '@/components/layout/LeftSidebar';
import { CloneRepoModal } from '@/components/modals/CloneRepoModal';

interface WorkspacePageProps {
  domain: string;
  onSignedOut: () => void;
}

/**
 * Zone shell for the authenticated workspace (DESIGN.md §6.2).
 *
 * Slice 1.4 delivers zones 1 and 2 plus the clone flow. The execution canvas
 * (zone 3) and floating composer (zone 5) arrive with the streaming agent.
 */
function WorkspaceShell({ onSignedOut }: { onSignedOut: () => void }) {
  const { activeWorkspace, loading, error, workspaces, refresh } = useWorkspaceStore();

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-base">
      <TopWorkspaceBar />
      <div className="flex min-h-0 flex-1">
        <LeftSidebar onSignOut={onSignedOut} />

        <main className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-subheader shrink-0 items-center justify-between border-b border-line bg-base px-3">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate text-ui text-ink">
                {activeWorkspace ? activeWorkspace.name : 'No workspace selected'}
              </span>
              {activeWorkspace ? (
                <span className="flex shrink-0 items-center gap-1 rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-code text-ink-secondary">
                  <GitBranch aria-hidden="true" className="h-3 w-3" />
                  {activeWorkspace.default_branch}
                </span>
              ) : null}
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto w-full max-w-canvas px-4 py-10">
              {loading ? (
                <div className="flex items-center gap-2 text-ui text-ink-secondary">
                  <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                  <span role="status">Loading workspaces…</span>
                </div>
              ) : error ? (
                <div
                  role="alert"
                  className="rounded-lg border border-crimson-border bg-crimson-bg px-3.5 py-2.5"
                >
                  <p className="text-ui text-crimson-text">{error}</p>
                  <button
                    type="button"
                    onClick={() => void refresh()}
                    className="mt-2 rounded-md border border-crimson-border px-2.5 py-1 text-ui text-crimson-text hover:bg-surface"
                  >
                    Retry
                  </button>
                </div>
              ) : !activeWorkspace ? (
                <div className="rounded-xl border border-line bg-surface p-6 text-center">
                  <h1 className="text-page-title text-ink">No repositories yet</h1>
                  <p className="mx-auto mt-2 max-w-sm text-body text-ink-secondary">
                    Clone a GitHub repository onto the VPS SSD to give the agent something to work
                    on. {workspaces.length > 0 ? 'Pick a tab above.' : 'Start with + Clone Repo.'}
                  </p>
                </div>
              ) : (
                <section aria-label="Workspace details" className="flex flex-col gap-3">
                  <div className="rounded-lg border border-line bg-surface p-4">
                    <p className="label-micro">Repository</p>
                    <p className="mt-1 break-all font-mono text-code text-ink">
                      {activeWorkspace.repo_url}
                    </p>
                    <p className="mt-2 break-all font-mono text-code text-ink-muted">
                      {activeWorkspace.local_path}
                    </p>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-3">
                    <div className="rounded-lg border border-line bg-surface p-3">
                      <p className="label-micro">Branch</p>
                      <p className="mt-1 font-mono text-code text-ink">
                        {activeWorkspace.default_branch}
                      </p>
                    </div>

                    <div className="rounded-lg border border-line bg-surface p-3">
                      <p className="label-micro">Permission</p>
                      <p className="mt-1 flex items-center gap-1.5 text-code text-ink">
                        <ShieldCheck aria-hidden="true" className="h-3 w-3 text-royal-text" />
                        {PERMISSION_MODE_LABELS[activeWorkspace.default_permission_mode]}
                      </p>
                    </div>

                    <div className="rounded-lg border border-line bg-surface p-3">
                      <p className="label-micro">GitHub PAT</p>
                      <p
                        className={cn(
                          'mt-1 flex items-center gap-1.5 text-code',
                          activeWorkspace.has_github_pat
                            ? 'text-emerald-text'
                            : 'text-ink-secondary',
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
                        <code className="font-mono">/next</code> can execute the next unchecked
                        slice in this repository.
                      </p>
                    </div>
                  ) : null}
                </section>
              )}
            </div>
          </div>
        </main>
      </div>

      <CloneRepoModal />
    </div>
  );
}

export function WorkspacePage({ onSignedOut }: WorkspacePageProps) {
  const [signingOut, setSigningOut] = useState(false);

  async function handleSignOut(): Promise<void> {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await api.auth.logout();
    } catch {
      // A failed logout still drops the local session; the cookie expires on its own.
    } finally {
      setSigningOut(false);
      onSignedOut();
    }
  }

  return (
    <WorkspaceProvider onUnauthorized={onSignedOut}>
      <WorkspaceShell onSignedOut={() => void handleSignOut()} />
    </WorkspaceProvider>
  );
}
