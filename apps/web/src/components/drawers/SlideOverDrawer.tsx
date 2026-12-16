import { useEffect, useRef, type ReactNode } from 'react';
import { X } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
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
        'absolute bottom-0 end-0 top-[44px] z-30 flex flex-col border-s border-line bg-sidebar shadow-drawer',
        'max-lg:pb-[env(safe-area-inset-bottom)] max-lg:ps-[env(safe-area-inset-left)]',
        // E3: below `lg` the drawer takes the viewport width instead of overflowing it.
        'max-lg:w-[calc(100vw-1rem)] max-lg:max-w-[420px]',
        width === 'files' ? 'lg:w-[340px]' : 'lg:w-[360px]',
      )}
    >
      <div className="flex shrink-0 items-center justify-between border-b border-line px-3 py-2">
        <h2 className="text-section-title text-ink">{title}</h2>
        <Button
          ref={closeRef}
          variant="ghost"
          size="icon-xs"
          onClick={onClose}
          aria-label={`Close ${title}`}
        >
          <X aria-hidden="true" />
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3">{children}</div>
    </aside>
  );
}
