import { useEffect, useState } from 'react';
import {
  ArrowsClockwise,
  CircleNotch,
  DownloadSimple,
  NotePencil,
  Play,
} from '@phosphor-icons/react';
import type { AttachmentMetadata } from '@mothership/shared';
import { api } from '@/lib/api';
import { attachmentPreviewUrl } from '@/lib/attachments';
import { formatAttachmentSize } from '@/lib/attachment-drafts';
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

  /**
   * F6: the session's attachments. Loaded from the session detail when the
   * drawer opens and reset on a session change, so another session's
   * attachments can never be shown.
   */
  const [attachments, setAttachments] = useState<AttachmentMetadata[]>([]);
  const [attachmentsLoading, setAttachmentsLoading] = useState(false);

  useEffect(() => {
    const sessionId = activeSession?.id;
    setAttachments([]);
    if (!open || !sessionId) return;

    let cancelled = false;
    setAttachmentsLoading(true);

    void (async () => {
      try {
        const detail = await api.sessions.get(sessionId);
        if (!cancelled) setAttachments(detail.attachments ?? []);
      } catch {
        if (!cancelled) setAttachments([]);
      } finally {
        if (!cancelled) setAttachmentsLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, activeSession?.id]);

  // Load the tree the first time the drawer opens.
  useEffect(() => {
    if (open) {
      void refreshFiles();
      void refreshPlan();
    }
  }, [open, refreshFiles, refreshPlan]);

  const changed = files.filter((file) => file.git_status !== 'clean' && file.type === 'file');
  const hasPlanFile = files.some((file) => file.path === 'PLAN.md' && file.type === 'file');

  /**
   * A6: the server owns the slice. Sending `/next` is enough — the route reads
   * PLAN.md and injects the task, so the client no longer composes the prompt.
   */
  function execute(): void {
    if (!plan?.next_slice) return;

    onExecuteNextSlice('/next');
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

      {/* F6: session attachments, separate from the Git changed-files list. */}
      <div className="mt-4">
        <p className="label-micro">Attachments</p>

        {attachmentsLoading && attachments.length === 0 ? (
          <div className="mt-2 flex flex-col gap-1.5" aria-hidden="true">
            <Skeleton className="h-3 w-3/4" />
            <Skeleton className="h-3 w-2/3" />
          </div>
        ) : attachments.length === 0 ? (
          <p className="mt-2 text-ui text-ink-secondary">No attachments in this session</p>
        ) : (
          <ul className="mt-2 flex flex-col gap-1.5">
            {attachments.map((attachment) => {
              const ready = attachment.status === 'ready';

              return (
                <li
                  key={attachment.id}
                  data-drawer-attachment={attachment.id}
                  className="flex items-center gap-2 rounded-md border border-border bg-card px-2 py-1.5"
                >
                  {ready && attachment.kind === 'image' ? (
                    <img
                      src={attachmentPreviewUrl(attachment.id)}
                      alt=""
                      className="h-8 w-8 shrink-0 rounded border border-border bg-canvas object-contain"
                    />
                  ) : null}
                  <span className="min-w-0 flex-1 text-start">
                    <span className="block truncate text-ui text-ink">
                      {attachment.original_name}
                    </span>
                    <span className="block text-micro text-ink-secondary">
                      {ready
                        ? formatAttachmentSize(attachment.size_bytes)
                        : attachment.status === 'failed'
                          ? 'Unavailable'
                          : 'Processing…'}
                    </span>
                  </span>
                  {ready ? (
                    <a
                      href={attachmentPreviewUrl(attachment.id)}
                      download={attachment.original_name}
                      aria-label={`Download ${attachment.original_name}`}
                      className="shrink-0 rounded p-1 text-ink-secondary transition-colors duration-150 hover:bg-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                    >
                      <DownloadSimple aria-hidden="true" className="h-3.5 w-3.5" />
                    </a>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="mt-4 rounded-lg border border-royal-border bg-royal p-3">
        <p className="label-micro text-royal-text">PLAN.md Queue</p>

        {plan === null ? (
          <p className="mt-1.5 text-ui text-royal-text">Reading PLAN.md…</p>
        ) : !plan.has_plan_md ? (
          <p className="mt-1.5 text-ui text-royal-text">
            {hasPlanFile
              ? 'PLAN.md exists, but has no - [ ] **Task** slices for /next.'
              : 'No PLAN.md found in repo root.'}
          </p>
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
