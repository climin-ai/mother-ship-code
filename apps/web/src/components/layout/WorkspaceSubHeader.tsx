import { useEffect, useId, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Check, Cpu, FolderTree, Loader2, MoreHorizontal, Pencil, Trash2, X } from 'lucide-react';
import { REASONING_EFFORT_LABELS } from '@mothership/shared';
import { cn } from '@/lib/utils';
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
    setProviderModalOpen,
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

  return (
    <div className="flex h-subheader shrink-0 items-center justify-between gap-2 border-b border-line bg-base px-3">
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="truncate text-ui text-ink-secondary">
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
                  className="min-w-0 rounded border border-focusring bg-base px-1.5 py-0.5 text-ui text-ink"
                />
                <button
                  type="button"
                  aria-label="Save title"
                  onClick={() => void commitRename()}
                  className="rounded p-0.5 text-ink-secondary hover:bg-elevated hover:text-ink"
                >
                  <Check aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Cancel rename"
                  onClick={() => setRenaming(false)}
                  className="rounded p-0.5 text-ink-secondary hover:bg-elevated hover:text-ink"
                >
                  <X aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              </span>
            ) : (
              <span className="truncate text-ui font-medium text-ink">{activeSession.title}</span>
            )}

            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button
                  type="button"
                  aria-label="Session actions"
                  className="ml-0.5 rounded-md p-1 text-ink-secondary transition-colors duration-150 hover:bg-surface hover:text-ink data-[state=open]:bg-surface data-[state=open]:text-ink"
                >
                  <MoreHorizontal aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              </DropdownMenu.Trigger>

              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  align="start"
                  sideOffset={4}
                  className="z-50 min-w-[168px] rounded-lg border border-line bg-surface p-1.5 shadow-popover"
                >
                  <DropdownMenu.Item
                    onSelect={startRename}
                    className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-ui text-ink-secondary outline-none data-[highlighted]:bg-elevated data-[highlighted]:text-ink"
                  >
                    <Pencil aria-hidden="true" className="h-3.5 w-3.5" />
                    <span>Rename</span>
                  </DropdownMenu.Item>

                  <DropdownMenu.Item
                    onSelect={() => setConfirmOpen(true)}
                    className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-ui text-cherry-text outline-none data-[highlighted]:bg-cherry-surface"
                  >
                    <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                    <span>Delete</span>
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <ContextRing
          percent={contextPercent(telemetry)}
          onClick={() => setDrawer(drawer === 'context' ? null : 'context')}
          expanded={drawer === 'context'}
        />

        <button
          type="button"
          onClick={() => setDrawer(drawer === 'files' ? null : 'files')}
          aria-label="Toggle VPS files drawer"
          aria-expanded={drawer === 'files'}
          className={cn(
            'rounded-md border p-1 transition-colors duration-150',
            drawer === 'files'
              ? 'border-focusring bg-elevated text-ink'
              : 'border-line bg-surface text-ink-secondary hover:border-ink hover:bg-elevated hover:text-ink',
          )}
        >
          <FolderTree aria-hidden="true" className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={() => setProviderModalOpen(true)}
          className="flex items-center gap-1.5 rounded-md border border-line bg-surface px-2 py-1 text-ui text-ink-secondary transition-colors duration-150 hover:border-ink hover:bg-elevated hover:text-ink"
          title="Choose provider, model and reasoning effort"
        >
          <Cpu aria-hidden="true" className="h-3.5 w-3.5" />
          <span className="max-w-[140px] truncate">{selectedProvider?.name ?? 'No provider'}</span>
          <span className="max-w-[120px] truncate font-mono text-code text-ink">
            {selectedModelId?.split('/').pop() ?? '—'}
          </span>
          <span className="rounded border border-royal-border bg-royal px-1 py-0.5 font-mono text-micro text-royal-text">
            {REASONING_EFFORT_LABELS[reasoningEffort]}
          </span>
        </button>
      </div>

      <Dialog.Root open={confirmOpen} onOpenChange={setConfirmOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40 bg-backdrop" />
          <Dialog.Content
            aria-describedby={undefined}
            className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-xl border border-line bg-surface p-4 shadow-drawer"
          >
            <Dialog.Title className="text-section-title text-ink">Delete session?</Dialog.Title>
            <p className="mt-2 text-body text-ink-secondary">
              <span className="font-medium text-ink">{activeSession?.title}</span> will be
              soft-deleted. Its messages, runs and tool calls stay in the database.
            </p>

            <div className="mt-4 flex justify-end gap-2">
              <Dialog.Close asChild>
                <button
                  type="button"
                  disabled={deleting}
                  className="rounded-md border border-ink-secondary bg-elevated px-3 py-1.5 text-ui text-ink hover:border-ink disabled:cursor-not-allowed disabled:text-ink-muted"
                >
                  Cancel
                </button>
              </Dialog.Close>

              <button
                type="button"
                onClick={() => void confirmDelete()}
                disabled={deleting}
                className={cn(
                  'flex items-center gap-2 rounded-md border border-crimson-border bg-crimson-bg px-3 py-1.5 text-ui font-semibold text-crimson-text',
                  'hover:border-crimson-text disabled:cursor-not-allowed disabled:opacity-60',
                )}
              >
                {deleting ? (
                  <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                )}
                <span>Delete session</span>
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}

/**
 * Latest completed run's context usage, or null when the model capacity is not
 * published (docs/FEATURES.md Feature 7).
 */
function contextPercent(telemetry: { runs: Array<Record<string, unknown>> } | null): number | null {
  const latest = telemetry?.runs[0] as
    { context_tokens?: number | null; context_limit?: number | null } | undefined;

  if (!latest || latest.context_tokens == null || latest.context_limit == null) return null;
  if (latest.context_limit <= 0) return null;

  return (latest.context_tokens / latest.context_limit) * 100;
}
