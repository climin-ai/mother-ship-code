import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Check, ChevronDown, ShieldCheck } from 'lucide-react';
import {
  DEFAULT_AVAILABLE_PERMISSION_MODES,
  PERMISSION_MODE_LABELS,
  PERMISSION_MODES,
  type PermissionMode,
} from '@mothership/shared';
import { cn } from '@/lib/utils';

/**
 * VPS SSD permission selector (DESIGN.md §6.2).
 *
 * Only the two workspace-scoped modes are provisioned, so `extended_path` and
 * `full_ssd` are rendered disabled with the reason stated. The server refuses
 * them independently — this is a UI affordance, never the control.
 */
export function PermissionSelector({
  value,
  onChange,
  disabled = false,
}: {
  value: PermissionMode;
  onChange: (mode: PermissionMode) => void;
  disabled?: boolean;
}) {
  const isAvailable = DEFAULT_AVAILABLE_PERMISSION_MODES.includes(value);
  const isReadOnly = value === 'read_only';

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={`VPS permission mode: ${PERMISSION_MODE_LABELS[value]}`}
          className={cn(
            'flex items-center gap-1.5 rounded-md border px-2 py-1 text-ui transition-colors duration-150',
            'disabled:cursor-not-allowed disabled:opacity-60',
            isReadOnly
              ? 'border-emerald-border bg-emerald-bg text-emerald-text'
              : isAvailable
                ? 'border-royal-border bg-royal text-royal-text'
                : 'border-amber-border bg-amber-bg text-amber-text',
            'data-[state=open]:border-ink',
          )}
        >
          <ShieldCheck aria-hidden="true" className="h-3.5 w-3.5" />
          <span>{PERMISSION_MODE_LABELS[value]}</span>
          <ChevronDown aria-hidden="true" className="h-3 w-3 opacity-70" />
        </button>
      </DropdownMenu.Trigger>

      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          side="top"
          sideOffset={6}
          className="z-50 min-w-[248px] rounded-lg border border-line bg-surface p-1.5 shadow-popover"
        >
          <DropdownMenu.Label className="px-2 py-1 font-sans text-micro uppercase tracking-[0.06em] text-ink-secondary">
            VPS SSD Permission
          </DropdownMenu.Label>

          <DropdownMenu.RadioGroup
            value={value}
            onValueChange={(next) => onChange(next as PermissionMode)}
          >
            {PERMISSION_MODES.map((mode) => {
              const available = DEFAULT_AVAILABLE_PERMISSION_MODES.includes(mode);

              return (
                <DropdownMenu.RadioItem
                  key={mode}
                  value={mode}
                  disabled={!available}
                  className={cn(
                    'flex cursor-pointer items-start gap-2 rounded px-2 py-1.5 text-ui outline-none',
                    available
                      ? 'text-ink-secondary data-[highlighted]:bg-elevated data-[highlighted]:text-ink'
                      : 'cursor-not-allowed text-ink-muted',
                  )}
                >
                  <span className="mt-0.5 w-3.5 shrink-0">
                    {value === mode ? <Check aria-hidden="true" className="h-3.5 w-3.5" /> : null}
                  </span>
                  <span className="min-w-0">
                    <span className="block">{PERMISSION_MODE_LABELS[mode]}</span>
                    {!available ? (
                      <span className="block text-[11px] leading-4 text-ink-secondary">
                        Not provisioned on this deployment
                      </span>
                    ) : null}
                  </span>
                </DropdownMenu.RadioItem>
              );
            })}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
