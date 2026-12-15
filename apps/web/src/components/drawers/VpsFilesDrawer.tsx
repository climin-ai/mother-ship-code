import { useEffect } from 'react';
import { ArrowsClockwise, CircleNotch, NotePencil, Play } from '@phosphor-icons/react';
import { cn } from '@/lib/utils';
import { useInspectorStore } from '@/store/inspector-store';
import { useSessionStore } from '@/store/session-store';
import { useWorkspaceStore } from '@/store/workspace-store';
import { SlideOverDrawer } from '@/components/drawers/SlideOverDrawer';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * VPS Files & PLAN.md drawer (DESIGN.md §6.3, docs/FEATURES.md Feature 6).
 *
 * Lists files changed on the VPS with their counts, then the `/next` queue card
 * showing the next unchecked slice and a one-click execute button.
 */
export function VpsFilesDrawer({
  open,
  onClose,
  onExecuteNextSlice,
}: {
  open: boolean;
  onClose: () => void;
  onExecuteNextSlice: (prompt: string) => void;
}) {
  const { setDrawer } = useWorkspaceStore();
  const { plan, files, filesLoading, refreshFiles, refreshPlan, diff } = useInspectorStore();
  const { activeSession } = useSessionStore();

  // Load the tree the first time the drawer opens.
  useEffect(() => {
    if (open) {
      void refreshFiles();
      void refreshPlan();
    }
  }, [open, refreshFiles, refreshPlan]);

  const changed = files.filter((file) => file.git_status !== 'clean' && file.type === 'file');

  function execute(): void {
    if (!plan?.next_slice) return;

    const slice = plan.next_slice;
    const prompt = [
      '/next',
      `Execute slice: ${slice.title}`,
      `Phase: ${slice.phase}`,
      slice.verify_command ? `Verify with: ${slice.verify_command}` : '',
      'Implement only this slice, then run its verification.',
    ]
      .filter(Boolean)
      .join('\n');

    onExecuteNextSlice(prompt);
    setDrawer(null);
    onClose();
  }

  return (
    <SlideOverDrawer open={open} onClose={onClose} title="VPS Files" width="files">
      <div className="flex items-center justify-between">
        <p className="label-micro">Changed on VPS</p>
        <button
          type="button"
          onClick={() => {
            void refreshFiles();
            void refreshPlan();
          }}
          aria-label="Refresh VPS files"
          className="rounded p-1 text-ink-secondary hover:bg-elevated hover:text-ink"
        >
          <ArrowsClockwise
            aria-hidden="true"
            className={cn('h-3 w-3', filesLoading && 'animate-spin')}
          />
        </button>
      </div>

      {filesLoading && files.length === 0 ? (
        <div className="mt-2 flex flex-col gap-1.5" aria-hidden="true">
          <Skeleton className="h-3 w-3/4" />
          <Skeleton className="h-3 w-2/3" />
          <Skeleton className="h-3 w-1/2" />
        </div>
      ) : changed.length === 0 ? (
        <p className="mt-2 text-ui text-ink-secondary">No files changed on the VPS.</p>
      ) : (
        <ul className="mt-2 flex flex-col gap-0.5">
          {changed.map((file) => (
            <li key={file.path} className="flex items-center gap-1.5">
              <NotePencil aria-hidden="true" className="h-3 w-3 shrink-0 text-amber-text" />
              <span
                className="min-w-0 flex-1 truncate font-mono text-code text-ink"
                title={file.path}
              >
                {file.path}
              </span>
              <span className="shrink-0 rounded border border-line bg-canvas px-1 font-mono text-micro text-amber-text">
                {file.git_status}
              </span>
            </li>
          ))}
        </ul>
      )}

      {diff && diff.files_changed > 0 ? (
        <p className="mt-2 font-mono text-code text-ink-secondary">
          +{diff.additions} / -{diff.deletions} across {diff.files_changed} file(s)
        </p>
      ) : null}

      <div className="mt-4 rounded-lg border border-royal-border bg-royal p-3">
        <p className="label-micro text-royal-text">PLAN.md Queue</p>

        {!plan?.has_plan_md ? (
          <p className="mt-1.5 text-ui text-royal-text">No PLAN.md found in repo root.</p>
        ) : plan.next_slice === null ? (
          <p className="mt-1.5 text-ui text-royal-text">
            All PLAN.md slices complete ✓ ({plan.completed_count}/{plan.total_count})
          </p>
        ) : (
          <>
            <p className="mt-1.5 font-mono text-code text-royal-text">{plan.next_slice.phase}</p>
            <p className="mt-1 text-ui font-medium text-ink">{plan.next_slice.title}</p>
            {plan.next_slice.verify_command ? (
              <p className="mt-1 break-all font-mono text-code text-royal-text">
                verify: {plan.next_slice.verify_command}
              </p>
            ) : null}
            <p className="mt-1 font-mono text-code text-royal-text">
              {plan.completed_count}/{plan.total_count} slices complete
            </p>

            <Button
              type="button"
              onClick={execute}
              disabled={!activeSession}
              className="mt-2.5 w-full"
            >
              <Play aria-hidden="true" data-icon="inline-start" />
              <span>{activeSession ? 'Execute /next Slice' : 'Start a session first'}</span>
            </Button>
          </>
        )}
      </div>

      {filesLoading ? (
        <p className="mt-2 flex items-center gap-1.5 text-code text-ink-secondary">
          <CircleNotch aria-hidden="true" className="h-3 w-3 animate-spin" />
          Reading VPS SSD…
        </p>
      ) : null}
    </SlideOverDrawer>
  );
}
