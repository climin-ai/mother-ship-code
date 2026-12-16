import { useEffect, useId, useRef, useState } from 'react';
import { Check } from '@phosphor-icons/react';
import { cn } from '@/lib/utils';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  getThemePreference,
  setThemePreference,
  THEME_PREFERENCES,
  type ThemePreference,
} from '@/lib/theme';
import { useWorkspaceStore } from '@/store/workspace-store';

/**
 * E4 — Settings → Appearance (DESIGN.md §2.6).
 *
 * Three appearances, one radio group. The selection is the source of truth in
 * `theme.ts`: choosing an option calls `setThemePreference`, which persists the
 * preference, applies the theme immediately and moves the OS listener. The
 * component mirrors that state rather than owning it, so a preference changed
 * anywhere else is reflected here the next time the dialog opens.
 *
 * Keyboard: a roving tab stop with Arrow keys / Home / End, per the ARIA radio
 * group pattern. Focus stays visible through the global 2px `--ring` outline.
 */
const OPTIONS: Array<{ value: ThemePreference; label: string; description: string }> = [
  { value: 'dark', label: 'Dark', description: 'Default dark workspace' },
  { value: 'light', label: 'Light', description: 'Light workspace' },
  { value: 'system', label: 'System', description: 'Follow operating system' },
];

export function SettingsDialog({ onOpenTour }: { onOpenTour?: () => void }) {
  const { settingsOpen, setSettingsOpen, settingsTrigger } = useWorkspaceStore();
  const [preference, setPreference] = useState<ThemePreference>(() => getThemePreference());

  const labelId = useId();
  const descriptionId = useId();
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // Opening the dialog re-reads the preference so it can never show stale state.
  useEffect(() => {
    if (settingsOpen) setPreference(getThemePreference());
  }, [settingsOpen]);

  function handleOpenChange(open: boolean): void {
    if (!open) settingsTrigger?.focus();
    setSettingsOpen(open);
  }

  function choose(next: ThemePreference, focus = false): void {
    setThemePreference(next);
    setPreference(getThemePreference());

    if (focus) {
      const index = THEME_PREFERENCES.indexOf(next);
      optionRefs.current[index]?.focus();
    }
  }

  const onOptionKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number): void => {
    const count = OPTIONS.length;
    let next: number | null = null;

    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = (index + 1) % count;
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft')
      next = (index - 1 + count) % count;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = count - 1;

    if (next === null) return;

    event.preventDefault();
    const option = OPTIONS[next];
    if (!option) return;

    choose(option.value, true);
  };

  return (
    <Dialog open={settingsOpen} onOpenChange={handleOpenChange}>
      <DialogContent
        className="flex max-h-[90dvh] w-[calc(100%-2rem)] max-w-md flex-col gap-0 overflow-y-auto p-0 sm:max-w-md"
        aria-describedby={descriptionId}
      >
        <DialogHeader className="border-b border-border px-4 py-3">
          <DialogTitle className="text-section-title">Settings</DialogTitle>
        </DialogHeader>

        <div className="flex flex-col gap-3 px-4 py-4">
          <div className="flex flex-col gap-1">
            <h3 id={labelId} className="text-ui font-semibold text-ink">
              Appearance
            </h3>
            <p id={descriptionId} className="text-ui text-ink-secondary">
              Dark is the default. System follows your operating system.
            </p>
          </div>

          <div role="radiogroup" aria-labelledby={labelId} className="flex flex-col gap-1.5">
            {OPTIONS.map((option, index) => {
              const selected = preference === option.value;

              return (
                <button
                  key={option.value}
                  ref={(element) => {
                    optionRefs.current[index] = element;
                  }}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  // Roving tab stop: one stop for the group, arrows move within it.
                  tabIndex={selected ? 0 : -1}
                  onClick={() => choose(option.value)}
                  onKeyDown={(event) => onOptionKeyDown(event, index)}
                  className={cn(
                    'flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-start transition-colors duration-150',
                    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                    selected
                      ? 'border-border bg-elevated text-ink'
                      : 'border-line bg-card text-ink-secondary hover:bg-elevated hover:text-ink',
                  )}
                >
                  <span className="flex min-w-0 flex-col">
                    <span className="text-ui font-medium">{option.label}</span>
                    <span className="truncate text-micro text-ink-secondary">
                      {option.description}
                    </span>
                  </span>
                  {selected ? (
                    <Check aria-hidden="true" className="h-4 w-4 shrink-0 text-ink" />
                  ) : null}
                </button>
              );
            })}
          </div>

          {onOpenTour ? (
            <div className="flex flex-col gap-2 border-t border-line pt-3">
              <div className="flex flex-col gap-1">
                <h3 className="text-ui font-semibold text-ink">Product Tour</h3>
                <p className="text-ui text-ink-secondary">Replay the five-card welcome tour.</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  handleOpenChange(false);
                  onOpenTour();
                }}
                className="w-fit rounded-md border border-line bg-card px-3 py-2 text-start text-ui text-ink transition-colors duration-150 hover:bg-elevated focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                Product Tour
              </button>
            </div>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
