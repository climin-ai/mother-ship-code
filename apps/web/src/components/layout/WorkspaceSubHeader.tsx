import { useEffect, useId, useRef, useState } from 'react';
import {
  Check,
  CircleNotch,
  Cpu,
  DotsThree,
  PencilSimple,
  Trash,
  TreeStructure,
  X,
} from '@phosphor-icons/react';
import { REASONING_EFFORT_LABELS } from '@mothership/shared';
import { cn, latestCompletedRun } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useInspectorStore } from '@/store/inspector-store';
import { useSessionStore } from '@/store/session-store';
import { useWorkspaceStore } from '@/store/workspace-store';
import { ContextRing } from '@/components/canvas/ContextRing';

/**
 * Zone 3 sub-header (DESIGN.md §6.2): breadcrumb plus the `...` session actions
 * menu. Rename edits in place; Delete asks for confirmation because it is
 * destructive. The Context Ring and drawer toggles land with their drawers.
 */
export function WorkspaceSubHeader() {
  const { activeWorkspace, drawer, setDrawer } = useWorkspaceStore();
  const { telemetry } = useInspectorStore();
  const {
    activeSession,
    renameSession,
    deleteSession,
    selectedProvider,
    selectedModelId,
    reasoningEffort,
    openProviderModal,
  } = useSessionStore();

  const [renaming, setRenaming] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const titleId = useId();

  useEffect(() => {
    if (!renaming) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [renaming]);

  function startRename(): void {
    if (!activeSession) return;
    setDraftTitle(activeSession.title);
    setRenaming(true);
  }

  async function commitRename(): Promise<void> {
    if (!activeSession) return;
    const trimmed = draftTitle.trim();

    if (trimmed.length === 0) {
      setRenaming(false);
      return;
    }

    await renameSession(activeSession.id, trimmed);
    setRenaming(false);
  }

  async function confirmDelete(): Promise<void> {
    if (!activeSession) return;
    setDeleting(true);
    await deleteSession(activeSession.id);
    setDeleting(false);
    setConfirmOpen(false);
  }

  function handleDialogChange(open: boolean): void {
    if (!open && deleting) return;
    setConfirmOpen(open);
  }

  return (
    <div className="flex h-subheader shrink-0 items-center justify-between gap-2 overflow-hidden border-b border-line bg-canvas px-3">
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <span className="min-w-0 truncate text-ui text-ink-secondary">
          {activeWorkspace ? activeWorkspace.name : 'No workspace'}
        </span>

        {activeSession ? (
          <>
            <span aria-hidden="true" className="text-ink-muted">
              /
            </span>

            {renaming ? (
              <span className="flex min-w-0 items-center gap-1">
                <label htmlFor={titleId} className="sr-only">
                  Session title
                </label>
                <input
                  id={titleId}
                  ref={inputRef}
                  value={draftTitle}
                  onChange={(event) => setDraftTitle(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      void commitRename();
                    }
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      setRenaming(false);
                    }
                  }}
                  onBlur={() => void commitRename()}
                  maxLength={120}
                  className="min-w-0 rounded-md border border-focusring bg-canvas px-1.5 py-0.5 text-ui text-ink"
                />
                <button
                  type="button"
                  aria-label="Save title"
                  onClick={() => void commitRename()}
                  className="rounded-md p-0.5 text-ink-secondary hover:bg-elevated hover:text-ink"
                >
                  <Check aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Cancel rename"
                  onClick={() => setRenaming(false)}
                  className="rounded-md p-0.5 text-ink-secondary hover:bg-elevated hover:text-ink"
                >
                  <X aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              </span>
            ) : (
              <span className="truncate text-ui font-medium text-ink">{activeSession.title}</span>
            )}

            <DropdownMenu>
              <DropdownMenuTrigger
                aria-label="Session actions"
                className="rounded-md p-1 text-ink-secondary transition-colors duration-150 hover:bg-elevated hover:text-ink"
              >
                <DotsThree aria-hidden="true" className="h-3.5 w-3.5" />
              </DropdownMenuTrigger>

              <DropdownMenuContent align="start" className="min-w-[168px]">
                <DropdownMenuItem onClick={startRename}>
                  <PencilSimple aria-hidden="true" />
                  <span>Rename</span>
                </DropdownMenuItem>

                <DropdownMenuItem
                  onClick={() => setConfirmOpen(true)}
                  className="text-crimson-text data-[highlighted]:bg-crimson-bg data-[highlighted]:text-crimson-text"
                >
                  <Trash aria-hidden="true" />
                  <span>Delete</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        ) : null}
      </div>

      <div className="flex min-w-0 shrink items-center gap-1.5">
        <ContextRing
          percent={contextPercent(telemetry)}
          onClick={() => setDrawer(drawer === 'context' ? null : 'context')}
          expanded={drawer === 'context'}
        />

        <Button
          variant="ghost"
          onClick={() => setDrawer(drawer === 'files' ? null : 'files')}
          aria-label="Toggle VPS files drawer"
          aria-expanded={drawer === 'files'}
          className={cn(
            'h-8 w-8 p-0',
            drawer === 'files' ? 'border-focusring bg-elevated text-ink' : 'text-ink-secondary',
          )}
        >
          <TreeStructure aria-hidden="true" />
        </Button>

        {/* E3: on a phone the model control keeps the model name and drops the
            provider and effort labels, so it never pushes past the viewport. */}
        <Button
          variant="ghost"
          onClick={(event) => openProviderModal(event.currentTarget)}
          title="Choose provider, model and reasoning effort"
          aria-label="Choose provider, model and reasoning effort"
          className="shrink-0"
        >
          <Cpu aria-hidden="true" className="shrink-0" />
          <span className="hidden max-w-[140px] truncate sm:inline">
            {selectedProvider?.name ?? 'No provider'}
          </span>
          <span className="hidden max-w-[120px] truncate font-mono text-code text-ink sm:inline">
            {selectedModelId?.split('/').pop() ?? '—'}
          </span>
          <span className="hidden font-mono text-code text-ink-secondary sm:inline">
            {REASONING_EFFORT_LABELS[reasoningEffort]}
          </span>
        </Button>
      </div>

      <Dialog open={confirmOpen} onOpenChange={handleDialogChange}>
        <DialogContent className="flex max-w-sm flex-col gap-4 p-4 sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="text-section-title">Delete session?</DialogTitle>
          </DialogHeader>

          <p className="text-body text-ink-secondary">
            <span className="font-medium text-ink">{activeSession?.title}</span> will be
            soft-deleted. Its messages, runs and tool calls stay in the database.
          </p>

          <div className="flex justify-end gap-2">
            <Button variant="outline" disabled={deleting} onClick={() => handleDialogChange(false)}>
              Cancel
            </Button>

            <Button
              variant="outline"
              disabled={deleting}
              onClick={() => void confirmDelete()}
              className="border-crimson-border bg-crimson-bg text-crimson-text hover:bg-crimson-border hover:text-crimson-text"
            >
              {deleting ? (
                <CircleNotch aria-hidden="true" className="animate-spin" />
              ) : (
                <Trash aria-hidden="true" />
              )}
              <span>Delete session</span>
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Latest completed run's context usage, or null when capacity is unpublished. */
function contextPercent(telemetry: { runs: Array<Record<string, unknown>> } | null): number | null {
  const latest = latestCompletedRun(telemetry?.runs);

  if (!latest || latest.context_tokens == null || latest.context_limit == null) return null;
  if (latest.context_limit <= 0) return null;

  return (latest.context_tokens / latest.context_limit) * 100;
}
