import { X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useToast, type ToastVariant } from '@/store/toast-store';

/**
 * Bottom-right toast viewport (DESIGN.md §5.7): solid fills only, no blur, no
 * translucency. Errors and warnings are `role="alert"`; success and info are
 * `role="status"` so they do not interrupt a screen reader mid-sentence.
 */
const VARIANT_CLASS: Record<ToastVariant, string> = {
  info: 'border-cherry bg-surface text-ink',
  success: 'border-emerald-border bg-emerald-bg text-emerald-text',
  warning: 'border-amber-border bg-amber-bg text-amber-text',
  error: 'border-crimson-border bg-crimson-bg text-crimson-text',
};

export function ToastViewport() {
  const { toasts, dismiss } = useToast();

  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed bottom-5 right-5 z-50 flex w-[min(360px,calc(100vw-2.5rem))] flex-col gap-2"
    >
      {toasts.map((toast) => {
        const isAlert = toast.variant === 'error' || toast.variant === 'warning';

        return (
          <div
            key={toast.id}
            role={isAlert ? 'alert' : 'status'}
            className={cn(
              'pointer-events-auto flex items-start gap-2 rounded-lg border px-3.5 py-2 text-[12px] shadow-popover',
              VARIANT_CLASS[toast.variant],
            )}
          >
            <span className="min-w-0 flex-1 break-words">{toast.message}</span>
            <button
              type="button"
              onClick={() => dismiss(toast.id)}
              aria-label="Dismiss notification"
              className="-mr-1 shrink-0 rounded p-0.5 opacity-70 transition-opacity duration-150 hover:opacity-100 focus-visible:opacity-100"
            >
              <X aria-hidden="true" className="h-3 w-3" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
