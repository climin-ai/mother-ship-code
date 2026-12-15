import { useId, useState, type FormEvent } from 'react';
import { Loader2 } from 'lucide-react';
import { ApiClientError, api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { MothershipMark } from '@/components/brand/MothershipMark';

interface LoginPageProps {
  /** Called once the server has accepted the password and set the session cookie. */
  onAuthenticated: () => void;
  /** Domain shown in the subtitle; defaults to the host the SPA was served from. */
  domain?: string;
}

type Status = 'idle' | 'submitting' | 'error';

/**
 * Single-admin login screen (DESIGN.md §6.1).
 *
 * A 380px solid card centred on the base canvas: brand mark, admin password
 * field, full-width cherry Sign In button and the session footer note. All six
 * component states are implemented (default, hover, focus, disabled, loading,
 * error).
 */
export function LoginPage({ onAuthenticated, domain }: LoginPageProps) {
  const [password, setPassword] = useState('');
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState<string | null>(null);

  const passwordId = useId();
  const errorId = useId();

  const isSubmitting = status === 'submitting';
  const hasError = status === 'error';

  const displayDomain =
    domain ?? (typeof window === 'undefined' ? 'localhost' : window.location.hostname);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();

    if (isSubmitting) return;

    if (password.length === 0) {
      setStatus('error');
      setError('Enter the admin password to continue.');
      return;
    }

    setStatus('submitting');
    setError(null);

    try {
      await api.auth.login(password);
      setPassword('');
      setStatus('idle');
      onAuthenticated();
    } catch (caught) {
      setStatus('error');

      if (caught instanceof ApiClientError && caught.status === 401) {
        setError('Incorrect password. Try again.');
      } else if (caught instanceof ApiClientError && caught.status === 429) {
        setError('Too many attempts. Wait a few minutes and try again.');
      } else {
        setError('Could not reach the VPS. Check the server is running and retry.');
      }
    }
  }

  return (
    <main className="grid min-h-full h-full place-items-center bg-base px-4 py-10">
      <div className="w-full max-w-[380px]">
        <form
          noValidate
          onSubmit={handleSubmit}
          className="rounded-xl border border-line bg-surface p-6"
        >
          <div className="flex flex-col items-center text-center">
            <MothershipMark className="h-9 w-9" />
            <h1 className="mt-3 text-page-title text-ink">Mothership Code</h1>
            <p className="mt-1 font-mono text-code text-ink-secondary">{displayDomain}</p>
          </div>

          <div className="mt-6">
            <label htmlFor={passwordId} className="mb-1.5 block text-ui text-ink-secondary">
              Admin Password
            </label>

            <input
              id={passwordId}
              name="password"
              type="password"
              autoComplete="current-password"
              autoFocus
              required
              value={password}
              disabled={isSubmitting}
              aria-invalid={hasError}
              aria-describedby={hasError ? errorId : undefined}
              onChange={(event) => {
                setPassword(event.target.value);
                if (hasError) {
                  setStatus('idle');
                  setError(null);
                }
              }}
              placeholder="Enter your admin password"
              className={cn(
                'w-full rounded-md border bg-base px-3 py-2 text-ui text-ink',
                'placeholder:text-ink-secondary',
                'transition-colors duration-150',
                'disabled:cursor-not-allowed disabled:bg-sidebar disabled:text-ink-secondary',
                hasError ? 'border-crimson-border' : 'border-ink-secondary hover:border-ink',
              )}
            />

            {hasError && error ? (
              <p
                id={errorId}
                role="alert"
                className="mt-1.5 text-[11px] leading-4 text-crimson-text"
              >
                {error}
              </p>
            ) : null}
          </div>

          <button
            type="submit"
            disabled={isSubmitting}
            aria-busy={isSubmitting}
            className={cn(
              'mt-4 flex w-full items-center justify-center gap-2 rounded-md border px-3.5 py-2',
              'text-ui font-semibold text-white',
              'transition-colors duration-150',
              hasError
                ? 'border-crimson-border bg-crimson-bg text-crimson-text'
                : 'border-ink-secondary bg-cherry hover:border-ink hover:bg-cherry-hover',
              'disabled:cursor-not-allowed disabled:border-line disabled:bg-line disabled:text-ink-secondary',
            )}
          >
            {isSubmitting ? (
              <>
                <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
                <span>Signing in…</span>
              </>
            ) : (
              <span>Sign In</span>
            )}
          </button>

          <p className="mt-5 text-center text-micro font-medium uppercase tracking-[0.06em] text-ink-secondary">
            Self-hosted VPS · HTTP-only JWT session
          </p>
        </form>
      </div>
    </main>
  );
}
