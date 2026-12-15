import { useEffect, useRef, type FormEvent, type KeyboardEvent } from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ArrowUp, CaretDown, Cpu, Square } from '@phosphor-icons/react';
import {
  REASONING_EFFORT_LABELS,
  SESSION_MODES,
  SESSION_MODE_LABELS,
  type PermissionMode,
  type ReasoningEffort,
  type SessionMode,
} from '@mothership/shared';
import { cn } from '@/lib/utils';
import { PermissionSelector } from '@/components/composer/PermissionSelector';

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
  reasoningEffort: ReasoningEffort;
  providerLabel: string;
  modelLabel: string;
  onOpenProviderModal: (trigger: HTMLElement) => void;
  /** Validation message, announced inline (no toast accompanies it). */
  error: string | null;
  /** A run failed: border turns crimson, the toast carries the message. */
  failed: boolean;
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
  reasoningEffort,
  providerLabel,
  modelLabel,
  onOpenProviderModal,
  error,
  failed,
}: FloatingComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Auto-grow up to a cap so the canvas keeps most of the viewport.
  useEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, 180)}px`;
  }, [value]);

  const canSubmit = value.trim().length > 0 && !disabled && !streaming;

  function handleSubmit(event?: FormEvent): void {
    event?.preventDefault();
    if (!canSubmit) return;
    onSubmit(value.trim());
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      handleSubmit();
    }
  }

  return (
    <div className="mx-auto w-full max-w-[896px] px-4 pb-4">
      <form
        onSubmit={handleSubmit}
        className={cn(
          'rounded-xl border bg-surface transition-colors duration-150',
          error || failed
            ? 'border-crimson-border'
            : 'border-ink-secondary focus-within:border-focusring',
        )}
      >
        <label htmlFor="composer-input" className="sr-only">
          Prompt the agent
        </label>

        <textarea
          id="composer-input"
          ref={textareaRef}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={handleKeyDown}
          rows={1}
          placeholder="Prompt the agent"
          className="max-h-[180px] w-full resize-none bg-transparent px-3.5 pt-3 text-body text-ink placeholder:text-ink-secondary focus:outline-none"
        />

        {value.length === 0 ? (
          <p className="px-3.5 pb-1 text-micro text-ink-secondary">
            <span className="font-mono">/</span> commands · <span className="font-mono">@</span>{' '}
            files · <span className="font-mono">#</span> skills ·{' '}
            <span className="font-mono">!</span> shell
          </p>
        ) : null}

        {error ? (
          <p role="alert" className="px-3.5 pb-1 pt-0.5 text-[11px] leading-4 text-crimson-text">
            {error}
          </p>
        ) : null}

        <div className="flex items-center gap-1.5 px-2.5 pb-2.5 pt-1">
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={`Mode: ${SESSION_MODE_LABELS[mode]}`}
              className="flex items-center gap-1 rounded-md px-1.5 py-1 text-ui text-ink-secondary transition-colors duration-150 hover:bg-elevated hover:text-ink data-open:bg-elevated data-open:text-ink"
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
            disabled={streaming}
          />

          <button
            type="button"
            onClick={(event) => onOpenProviderModal(event.currentTarget)}
            className="flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-ui text-ink-secondary transition-colors duration-150 hover:bg-elevated hover:text-ink"
            title="Choose provider, model and reasoning effort"
          >
            <Cpu aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
            <span className="max-w-[120px] truncate">{providerLabel}</span>
            <span className="max-w-[110px] truncate font-mono text-code text-ink">
              {modelLabel}
            </span>
            <span className="font-mono text-code text-ink-secondary">
              {REASONING_EFFORT_LABELS[reasoningEffort]}
            </span>
          </button>

          <span className="flex-1" />

          {streaming ? (
            <button
              type="button"
              onClick={onStop}
              aria-label="Stop the run"
              className="flex h-7 w-7 items-center justify-center rounded-md border border-ink-secondary bg-cherry text-white transition-colors duration-150 hover:border-ink hover:bg-cherry-hover"
            >
              <Square aria-hidden="true" className="h-3 w-3 fill-current" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!canSubmit}
              aria-label="Send prompt"
              className="flex h-7 w-7 items-center justify-center rounded-md border border-ink-secondary bg-cherry text-white transition-colors duration-150 hover:border-ink hover:bg-cherry-hover disabled:cursor-not-allowed disabled:border-line disabled:bg-line disabled:text-ink-secondary"
            >
              <ArrowUp aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
