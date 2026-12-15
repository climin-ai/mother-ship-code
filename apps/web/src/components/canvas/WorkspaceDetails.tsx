import { Key, ShieldCheck } from '@phosphor-icons/react';
import { PERMISSION_MODE_LABELS } from '@mothership/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { useWorkspaceStore } from '@/store/workspace-store';

/**
 * Repository summary shown when no session is selected (DESIGN.md §6.2).
 *
 * One card per fact, so the empty state still tells the operator what the
 * workspace is and whether `/next` is available.
 */
export function WorkspaceDetails() {
  const { activeWorkspace, openCloneModal } = useWorkspaceStore();

  if (!activeWorkspace) {
    return (
      <div className="mx-auto w-full max-w-[896px] px-4 py-10">
        <Card>
          <CardContent className="flex flex-col items-center gap-2 p-6 text-center">
            <h1 className="text-page-title text-ink">No repositories yet</h1>
            <p className="max-w-sm text-body text-ink-secondary">
              Clone a GitHub repository onto the VPS SSD to give the agent something to work on.
            </p>
            <Button type="button" onClick={(event) => openCloneModal(event.currentTarget)}>
              Clone Your First Repo
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <section
      aria-label="Workspace details"
      className="mx-auto flex w-full max-w-[896px] flex-col gap-3 px-4 py-6"
    >
      <Card>
        <CardContent className="p-4">
          <p className="label-micro">Repository</p>
          <p className="mt-1 break-all font-mono text-code text-ink">{activeWorkspace.repo_url}</p>
          <p className="mt-2 break-all font-mono text-code text-ink-secondary">
            {activeWorkspace.local_path}
          </p>
        </CardContent>
      </Card>

      <div className="grid gap-3 sm:grid-cols-3">
        <Card>
          <CardContent className="p-3">
            <p className="label-micro">Branch</p>
            <p className="mt-1 font-mono text-code text-ink">{activeWorkspace.default_branch}</p>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-3">
            <p className="label-micro">Permission</p>
            <p className="mt-1 flex items-center gap-1.5 text-code text-ink">
              <ShieldCheck aria-hidden="true" className="h-3 w-3 text-ink-secondary" />
              {PERMISSION_MODE_LABELS[activeWorkspace.default_permission_mode]}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-3">
            <p className="label-micro">GitHub PAT</p>
            <p className="mt-1 flex items-center gap-1.5">
              <Key aria-hidden="true" className="h-3 w-3 text-ink-secondary" />
              <Badge variant={activeWorkspace.has_github_pat ? 'secondary' : 'outline'}>
                {activeWorkspace.has_github_pat ? 'configured' : 'not configured'}
              </Badge>
            </p>
          </CardContent>
        </Card>
      </div>

      {activeWorkspace.has_plan_md ? (
        <Card className="border-royal-border bg-royal">
          <CardContent className="p-3">
            <p className="label-micro text-royal-text">PLAN.md detected</p>
            <p className="mt-1 text-ui text-royal-text">
              <code className="font-mono">/next</code> can execute the next unchecked slice in this
              repository.
            </p>
          </CardContent>
        </Card>
      ) : null}
    </section>
  );
}
