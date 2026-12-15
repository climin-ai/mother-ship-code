import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

/**
 * Toast notifications (DESIGN.md §5.7).
 *
 * Errors and warnings carry `role="alert"` so a screen reader announces a failed
 * run or a rate limit without stealing focus. Toasts are dismissible and never
 * block the composer, so the user's prompt survives a failure.
 */
export type ToastVariant = 'info' | 'success' | 'warning' | 'error';

export interface Toast {
  id: string;
  variant: ToastVariant;
  message: string;
}

interface ToastStoreValue {
  toasts: Toast[];
  push: (variant: ToastVariant, message: string) => void;
  dismiss: (id: string) => void;
}

const ToastContext = createContext<ToastStoreValue | null>(null);

const AUTO_DISMISS_MS = 6_000;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);

  const dismiss = useCallback((id: string) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const push = useCallback((variant: ToastVariant, message: string) => {
    const id =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `toast-${Date.now()}-${Math.random().toString(16).slice(2)}`;

    setToasts((current) => [...current.slice(-3), { id, variant, message }]);

    window.setTimeout(() => {
      setToasts((current) => current.filter((toast) => toast.id !== id));
    }, AUTO_DISMISS_MS);
  }, []);

  const value = useMemo<ToastStoreValue>(
    () => ({ toasts, push, dismiss }),
    [toasts, push, dismiss],
  );

  return <ToastContext.Provider value={value}>{children}</ToastContext.Provider>;
}

export function useToast(): ToastStoreValue {
  const value = useContext(ToastContext);

  if (!value) {
    throw new Error('useToast must be used inside <ToastProvider>');
  }

  return value;
}
