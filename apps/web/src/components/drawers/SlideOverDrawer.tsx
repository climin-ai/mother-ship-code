import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Slide-over right drawer shell (DESIGN.md §6.3).
 *
 * Anchored below the sub-header, 340px or 360px wide, solid `#111215` with a
 * drawer shadow. Escape closes it and focus returns to whatever opened it
 * (DESIGN.md §7). It is not modal: the canvas stays readable behind it.
 */
export function SlideOverDrawer({
  open,
  onClose,
  title,
  width,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  width: 'files' | 'context';
  children: ReactNode;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);

  useEffect(() => {
    if (open && !wasOpen.current) {
      restoreRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      closeRef.current?.focus();
    }

    if (!open && wasOpen.current) {
      restoreRef.current?.focus();
    }

    wasOpen.current = open;
  }, [open]);

  useEffect(() => {
    if (!open) return;

    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <aside
      aria-label={title}
      className={cn(
        'absolute bottom-0 right-0 top-[44px] z-30 flex flex-col border-l border-line bg-sidebar shadow-drawer',
        width === 'files' ? 'w-drawer-files' : 'w-drawer-context',
      )}
    >
      <div className="flex shrink-0 items-center justify-between border-b border-line px-3 py-2">
        <h2 className="text-section-title text-ink">{title}</h2>
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          aria-label={`Close ${title}`}
          className="rounded-md p-1 text-ink-secondary transition-colors duration-150 hover:bg-elevated hover:text-ink"
        >
          <X aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3">{children}</div>
    </aside>
  );
}
