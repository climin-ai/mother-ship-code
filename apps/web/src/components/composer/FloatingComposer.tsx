import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ArrowUp, CaretDown, Cpu, Paperclip, Square } from '@phosphor-icons/react';
import {
  REASONING_EFFORT_LABELS,
  SESSION_MODES,
  SESSION_MODE_LABELS,
  type PermissionMode,
  type ReasoningEffort,
  type SessionMode,
} from '@mothership/shared';
import { cn } from '@/lib/utils';
import { usePreferences } from '@/lib/preferences';
import { api } from '@/lib/api';
import {
  filterFileMentions,
  filterSlashCommands,
  findFileMention,
  findSlashQuery,
  insertFileMention,
  shellDisabledSubmissionError,
  type SlashCommand,
} from '@/lib/composer-menus';
import { PermissionSelector } from '@/components/composer/PermissionSelector';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { AttachmentBar } from '@/components/composer/AttachmentBar';
import { ATTACHMENT_ACCEPT, pastedImageName, renamedFile } from '@/lib/attachments';
import {
  attachmentsBlockReason,
  hasReadyAttachments,
  type DraftAttachment,
} from '@/lib/attachment-drafts';

/**
 * Zone 5 — floating bottom composer (DESIGN.md §6.2, §5.2).
 *
 * Auto-growing textarea, Enter to submit, Shift+Enter for a newline. While a run
 * streams the Send button becomes the solid Stop square and the textarea stays
 * editable so the next prompt can be queued.
 */
interface FloatingComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (text: string) => void;
  onStop: () => void;
  streaming: boolean;
  disabled: boolean;
  mode: SessionMode;
  onModeChange: (mode: SessionMode) => void;
  permissionMode: PermissionMode;
  onPermissionChange: (mode: PermissionMode) => void;
  /** A permission save is in flight; overlapping changes are refused. */
  permissionDisabled?: boolean;
  reasoningEffort: ReasoningEffort;
  providerLabel: string;
  /** R2: the active provider has no stored API key; offer a shortcut to add one. */
  providerNeedsKey?: boolean;
  modelLabel: string;
  onOpenProviderModal: (trigger: HTMLElement) => void;
  /** G2: workspace id for @file mentions; changing it clears/caches the file list. */
  workspaceId?: string | null;
  /** G2: honest D2.1 hint and ! submission guard. */
  runCommandEnabled?: boolean;
  /** G2/G3 slash-command actions. */
  onOpenFilesDrawer?: () => void;
  onNewSession?: () => void;
  onCompact?: () => void;
  compacting?: boolean;
  /** Validation message, announced inline (no toast accompanies it). */
  error: string | null;
  /** A run failed: border turns crimson, the toast carries the message. */
  failed: boolean;
  /** F5: the draft attachments for the active session. */
  drafts?: DraftAttachment[];
  /** F5: picked, dropped or pasted files to upload. */
  onAddFiles?: (files: File[]) => void;
  onRemoveAttachment?: (localId: string) => void;
  onRetryAttachment?: (localId: string) => void;
}

export function FloatingComposer({
  value,
  onChange,
  onSubmit,
  onStop,
  streaming,
  disabled,
  mode,
  onModeChange,
  permissionMode,
  onPermissionChange,
  permissionDisabled = false,
  reasoningEffort,
  providerLabel,
  providerNeedsKey = false,
  modelLabel,
  onOpenProviderModal,
  workspaceId = null,
  runCommandEnabled = false,
  onOpenFilesDrawer,
  onNewSession,
  onCompact,
  compacting = false,
  error,
  failed,
  drafts = [],
  onAddFiles,
  onRemoveAttachment,
  onRetryAttachment,
}: FloatingComposerProps) {
  const preferences = usePreferences();
  const timelineMaxWidth =
    preferences.timelineWidth === 'wide' ? 'max-w-[1120px]' : 'max-w-[896px]';
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  /** Enter/leave depth so moving over a child element does not flicker the hint. */
  const dragDepth = useRef(0);
  const fileCacheRef = useRef<Map<string, string[]>>(new Map());
  const pendingCaretRef = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [workspaceFiles, setWorkspaceFiles] = useState<string[]>([]);
  const [caret, setCaret] = useState(0);
  const [menuIndex, setMenuIndex] = useState(0);
  const [menuDismissed, setMenuDismissed] = useState(false);
  const [shellError, setShellError] = useState<string | null>(null);

  // Auto-grow up to a cap so the canvas keeps most of the viewport.
  useEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, 180)}px`;
  }, [value]);

  // G2: fetch workspace files once per workspace; a switch clears stale files
  // immediately and ignores late responses from the previous workspace.
  useEffect(() => {
    if (!workspaceId) {
      setWorkspaceFiles([]);
      return;
    }

    const cached = fileCacheRef.current.get(workspaceId);
    if (cached) {
      setWorkspaceFiles(cached);
      return;
    }

    setWorkspaceFiles([]);
    let cancelled = false;

    void api.workspaces
      .files(workspaceId, { max_depth: 4 })
      .then((result) => {
        const paths = result.files.filter((file) => file.type === 'file').map((file) => file.path);
        fileCacheRef.current.set(workspaceId, paths);
        if (!cancelled) setWorkspaceFiles(paths);
      })
      .catch(() => {
        if (!cancelled) setWorkspaceFiles([]);
      });

    return () => {
      cancelled = true;
    };
  }, [workspaceId]);

  useEffect(() => {
    const pending = pendingCaretRef.current;
    if (pending === null || !textareaRef.current) return;
    pendingCaretRef.current = null;
    textareaRef.current.focus();
    textareaRef.current.setSelectionRange(pending, pending);
  }, [value]);

  useEffect(() => {
    setMenuIndex(0);
    setMenuDismissed(false);
  }, [value]);

  const mention = useMemo(() => findFileMention(value, caret), [value, caret]);
  const slash = useMemo(() => findSlashQuery(value, caret), [value, caret]);
  const fileMatches = useMemo(
    () => (mention ? filterFileMentions(workspaceFiles, mention.query) : []),
    [mention, workspaceFiles],
  );
  const slashMatches = useMemo(() => (slash ? filterSlashCommands(slash.query) : []), [slash]);
  const menuKind: 'file' | 'slash' | null = menuDismissed
    ? null
    : slash && slashMatches.length > 0
      ? 'slash'
      : mention && fileMatches.length > 0
        ? 'file'
        : null;
  const menuCount =
    menuKind === 'slash' ? slashMatches.length : menuKind === 'file' ? fileMatches.length : 0;
  const safeMenuIndex = menuCount > 0 ? Math.min(menuIndex, menuCount - 1) : 0;

  const attachmentBlock = attachmentsBlockReason(drafts);
  const canSendAttachments =
    hasReadyAttachments(drafts) && !attachmentBlock && !disabled && !streaming;
  const canSubmit =
    (value.trim().length > 0 || canSendAttachments) && !disabled && !streaming && !attachmentBlock;

  const attachmentsDisabled = disabled || streaming;

  function handleSubmit(event?: FormEvent): void {
    event?.preventDefault();
    if (!canSubmit) return;
    const trimmed = value.trim();
    const disabledMessage = shellDisabledSubmissionError(trimmed, runCommandEnabled);
    if (disabledMessage) {
      setShellError(disabledMessage);
      return;
    }
    setShellError(null);
    onSubmit(trimmed);
  }

  function selectFile(path: string): void {
    if (!mention) return;
    const inserted = insertFileMention(value, mention, path);
    pendingCaretRef.current = inserted.caret;
    setCaret(inserted.caret);
    setMenuDismissed(false);
    onChange(inserted.value);
    textareaRef.current?.focus();
  }

  function executeSlash(command: SlashCommand): void {
    onChange('');
    setCaret(0);
    setMenuDismissed(false);
    setShellError(null);

    if (command.action === 'next') {
      pendingCaretRef.current = 6;
      setCaret(6);
      onChange('/next');
    } else if (command.action === 'compact') {
      onCompact?.();
    } else if (command.action === 'diff') {
      onOpenFilesDrawer?.();
    } else if (command.action === 'clear') {
      onNewSession?.();
    } else if (command.action === 'mode' && command.mode) {
      onModeChange(command.mode);
    }
    textareaRef.current?.focus();
  }

  function selectMenuItem(index: number): void {
    if (menuKind === 'slash') {
      const command = slashMatches[index];
      if (command) executeSlash(command);
      return;
    }
    if (menuKind === 'file') {
      const path = fileMatches[index];
      if (path) selectFile(path);
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (menuKind && menuCount > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setMenuIndex((current) => (current + 1) % menuCount);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setMenuIndex((current) => (current - 1 + menuCount) % menuCount);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        selectMenuItem(safeMenuIndex);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setMenuDismissed(true);
        return;
      }
    }

    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      handleSubmit();
    }
  }

  function pickFiles(files: FileList | null): void {
    if (!files || files.length === 0 || !onAddFiles) return;
    onAddFiles(Array.from(files));
  }

  /** F5: drop is scoped to the composer; anything dropped outside is ignored. */
  function handleDragEnter(event: DragEvent<HTMLFormElement>): void {
    if (attachmentsDisabled || !onAddFiles) return;
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    dragDepth.current += 1;
    setDragging(true);
  }

  function handleDragOver(event: DragEvent<HTMLFormElement>): void {
    if (attachmentsDisabled || !onAddFiles) return;
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }

  function handleDragLeave(event: DragEvent<HTMLFormElement>): void {
    if (!onAddFiles) return;
    event.preventDefault();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragging(false);
  }

  function handleDrop(event: DragEvent<HTMLFormElement>): void {
    if (attachmentsDisabled || !onAddFiles) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    pickFiles(event.dataTransfer.files);
  }

  /** F5: an image pasted into the textarea uploads like a picked screenshot. */
  function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>): void {
    if (attachmentsDisabled || !onAddFiles) return;

    const items = Array.from(event.clipboardData?.items ?? []);
    const images = items
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);

    if (images.length === 0) return;

    event.preventDefault();
    onAddFiles(images.map((file, index) => renamedFile(file, pastedImageName(file, index))));
  }

  return (
    <div
      className={cn(
        'mx-auto flex w-full min-w-0 flex-col gap-2 px-4 pb-[max(1rem,env(safe-area-inset-bottom))]',
        timelineMaxWidth,
      )}
    >
      {providerNeedsKey ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-border bg-amber-bg px-3 py-2 text-ui text-amber-text"
        >
          <span>No API key configured for {providerLabel}. Add one in Provider &amp; Model.</span>
          <button
            type="button"
            onClick={(event) => onOpenProviderModal(event.currentTarget)}
            className="rounded-md border border-amber-border px-2.5 py-1 text-ui font-semibold text-amber-text transition-colors duration-150 hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            Add API key
          </button>
        </div>
      ) : null}
      {menuKind && menuCount > 0 ? (
        <div
          role="listbox"
          aria-label={menuKind === 'file' ? 'File mentions' : 'Slash commands'}
          className="max-h-64 overflow-y-auto rounded-lg border border-border bg-popover p-1"
        >
          {menuKind === 'file'
            ? fileMatches.map((path, index) => (
                <button
                  key={path}
                  type="button"
                  role="option"
                  aria-selected={index === safeMenuIndex}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => selectFile(path)}
                  className={cn(
                    'flex w-full items-center rounded-md px-2 py-1.5 text-start font-mono text-code transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                    index === safeMenuIndex
                      ? 'bg-elevated text-ink'
                      : 'text-ink-secondary hover:bg-elevated hover:text-ink',
                  )}
                >
                  <span className="truncate">@{path}</span>
                </button>
              ))
            : slashMatches.map((command, index) => (
                <button
                  key={command.command}
                  type="button"
                  role="option"
                  aria-selected={index === safeMenuIndex}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => executeSlash(command)}
                  className={cn(
                    'flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-start transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                    index === safeMenuIndex
                      ? 'bg-elevated text-ink'
                      : 'text-ink-secondary hover:bg-elevated hover:text-ink',
                  )}
                >
                  <span className="shrink-0 font-mono text-code text-ink">{command.command}</span>
                  <span className="min-w-0 truncate text-micro text-ink-secondary">
                    {command.action === 'compact' && compacting
                      ? 'Compacting…'
                      : command.description}
                  </span>
                </button>
              ))}
        </div>
      ) : null}
      <form
        onSubmit={handleSubmit}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={cn(
          'relative rounded-xl border bg-surface transition-colors duration-150',
          error || failed
            ? 'border-crimson-border'
            : 'border-ink-secondary focus-within:border-focusring',
          dragging && 'border-focusring',
        )}
      >
        {dragging ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-xl bg-elevated"
          >
            <span className="text-ui text-ink-secondary">Drop to attach</span>
          </div>
        ) : null}

        <AttachmentBar
          drafts={drafts}
          onRemove={(localId) => onRemoveAttachment?.(localId)}
          onRetry={(localId) => onRetryAttachment?.(localId)}
          disabled={attachmentsDisabled}
        />
        <label htmlFor="composer-input" className="sr-only">
          Prompt the agent
        </label>

        <Textarea
          id="composer-input"
          ref={textareaRef}
          value={value}
          onChange={(event) => {
            const next = event.target.value;
            setCaret(event.target.selectionStart ?? next.length);
            setShellError(null);
            onChange(next);
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          rows={1}
          placeholder="Prompt the agent"
          className="max-h-[180px] min-h-0 resize-none border-0 bg-transparent px-3.5 pt-3 text-body shadow-none focus-visible:ring-0"
        />

        {value.length === 0 ? (
          <p dir="ltr" className="px-3.5 pb-1 text-start text-micro text-ink-secondary">
            <span className="font-mono">/</span> commands · <span className="font-mono">@</span>{' '}
            files · <span className="font-mono">#</span> skills ·{' '}
            <span className="font-mono">!</span> {runCommandEnabled ? 'shell' : 'shell (disabled)'}
          </p>
        ) : null}

        {shellError ? (
          <p role="alert" className="px-3.5 pb-1 pt-0.5 text-[11px] leading-4 text-crimson-text">
            {shellError}
          </p>
        ) : null}

        {error ? (
          <p role="alert" className="px-3.5 pb-1 pt-0.5 text-[11px] leading-4 text-crimson-text">
            {error}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 px-2.5 pb-2.5 pt-1">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={ATTACHMENT_ACCEPT}
            className="sr-only"
            aria-label="Attach files"
            tabIndex={-1}
            disabled={attachmentsDisabled}
            onChange={(event) => {
              pickFiles(event.target.files);
              // Reset so picking the same file again still fires `change`.
              event.target.value = '';
            }}
          />
          <button
            type="button"
            aria-label="Attach files"
            disabled={attachmentsDisabled}
            onClick={() => fileInputRef.current?.click()}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-ink-secondary transition-colors duration-150 hover:bg-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Paperclip aria-hidden="true" className="h-4 w-4" />
          </button>

          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={`Mode: ${SESSION_MODE_LABELS[mode]}`}
              className="flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-ui text-ink-secondary transition-colors duration-150 hover:bg-elevated hover:text-ink data-open:bg-elevated data-open:text-ink"
            >
              <span>{SESSION_MODE_LABELS[mode]}</span>
              <CaretDown aria-hidden="true" className="h-3 w-3 opacity-70" />
            </DropdownMenuTrigger>

            <DropdownMenuContent side="top" align="start" className="min-w-[160px]">
              <DropdownMenuRadioGroup
                value={mode}
                onValueChange={(next) => onModeChange(next as SessionMode)}
              >
                {SESSION_MODES.map((option) => (
                  <DropdownMenuRadioItem key={option} value={option} className="text-ink-secondary">
                    {SESSION_MODE_LABELS[option]}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>

          <PermissionSelector
            value={permissionMode}
            onChange={onPermissionChange}
            disabled={streaming || permissionDisabled}
          />

          <button
            type="button"
            onClick={(event) => onOpenProviderModal(event.currentTarget)}
            className="flex min-w-0 max-w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-ui text-ink-secondary transition-colors duration-150 hover:bg-elevated hover:text-ink"
            title="Choose provider, model and reasoning effort"
          >
            <Cpu aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
            {/* E3: the labels truncate instead of pushing the control past the
                viewport edge on a phone. */}
            <span className="min-w-0 max-w-[120px] truncate max-sm:max-w-[72px]">
              {providerLabel}
            </span>
            <span className="min-w-0 max-w-[110px] truncate font-mono text-code text-ink max-sm:max-w-[72px]">
              {modelLabel}
            </span>
            <span className="hidden shrink-0 font-mono text-code text-ink-secondary sm:inline">
              {REASONING_EFFORT_LABELS[reasoningEffort]}
            </span>
          </button>

          <span className="min-w-2 flex-1" />

          {streaming ? (
            <Button
              type="button"
              onClick={onStop}
              aria-label="Stop the run"
              size="icon-sm"
              className="bg-cherry text-primary-foreground hover:bg-cherry-hover"
            >
              <Square aria-hidden="true" className="fill-current" />
            </Button>
          ) : (
            <Button
              type="submit"
              disabled={!canSubmit}
              aria-label="Send prompt"
              size="icon-sm"
              className="bg-cherry text-primary-foreground hover:bg-cherry-hover"
            >
              <ArrowUp aria-hidden="true" />
            </Button>
          )}
        </div>
      </form>
    </div>
  );
}
