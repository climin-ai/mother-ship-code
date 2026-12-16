import { useId, useState, type CSSProperties, type FormEvent } from 'react';
import { CircleNotch, Code } from '@phosphor-icons/react';
import { ApiClientError, api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { MothershipMark } from '@/components/brand/MothershipMark';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

interface LoginPageProps {
  /** Called once the server has accepted the password and set the session cookie. */
  onAuthenticated: () => void;
  /** Domain shown in the subtitle; defaults to the host the SPA was served from. */
  domain?: string;
}

type Status = 'idle' | 'submitting' | 'error';

const SHOWCASE_FEATURES = [
  'Workspace Jail',
  'Nexus Auto Vision',
  'Git Diff & PRs',
  'Isolated Shell',
  '@file & /compact',
];

/**
 * Single-admin login screen (DESIGN.md §6.1, G8 Option A).
 *
 * A responsive two-column split: the left showcase card is the documented
 * login-only animated obsidian-to-cherry mesh exception; the right column keeps
 * the real single-admin password form only. All six component states are
 * implemented (default, hover, focus, disabled, loading, error).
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
    <main className="grid min-h-dvh bg-canvas p-4 sm:p-6 lg:grid-cols-2 lg:p-8">
      <section
        aria-label="Mothership Code showcase"
        className="login-showcase-mesh relative flex min-h-[240px] flex-col overflow-hidden rounded-2xl border border-cherry-border p-5 sm:p-8 lg:min-h-0 lg:p-10"
      >
        {/* Decorative horizontal ruler ticks along both edges. */}
        <div
          aria-hidden="true"
          className="login-ruler-ticks pointer-events-none absolute inset-y-8 start-0 hidden w-3 sm:block"
        />
        <div
          aria-hidden="true"
          className="login-ruler-ticks pointer-events-none absolute inset-y-8 end-0 hidden w-3 sm:block"
        />

        <div className="relative z-10 flex items-center gap-2.5">
          <MothershipMark className="h-8 w-8" />
          <span className="text-ui font-semibold text-primary-foreground">Mothership Code</span>
        </div>

        <div
          aria-hidden="true"
          className="relative z-10 mx-auto mt-8 hidden h-44 w-44 items-center justify-center sm:flex"
        >
          <div className="absolute inset-0 rounded-full border border-[#23262E]" />
          <div className="login-orbit absolute inset-4 rounded-full border border-t-transparent border-[#8E132D]" />
          <div className="login-orbit-reverse absolute inset-9 rounded-full border border-b-transparent border-[#A81837]" />
          <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-[#23262E] bg-[#16181D]">
            <Code aria-hidden="true" className="h-7 w-7 text-primary-foreground" />
          </div>
        </div>

        <div className="relative z-10 mt-5 max-w-xl lg:mt-auto">
          <h1 className="text-[26px] font-semibold leading-tight text-primary-foreground sm:text-4xl lg:text-[44px]">
            Ship code from any browser
          </h1>
          <p className="mt-3 max-w-lg text-body text-[#F2F4F7]">
            Self-hosted AI coding workspace on your VPS with path-jailed tools, Nexus Auto vision,
            and one-click GitHub PRs.
          </p>

          <ul className="mt-6 hidden flex-wrap gap-2 sm:flex">
            {SHOWCASE_FEATURES.map((feature, index) => (
              <li
                key={feature}
                className="login-float rounded-lg border border-[#23262E] bg-[#16181D] px-3 py-2 text-ui text-[#F2F4F7]"
                style={{ animationDelay: `${index * 280}ms` } as CSSProperties}
              >
                {feature}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="flex items-center justify-center px-0 py-8 lg:px-8 lg:py-0">
        <div className="w-full max-w-[380px]">
          <div className="flex flex-col items-center text-center">
            <MothershipMark className="h-10 w-10" />
            <h2 className="mt-3 text-page-title text-ink">Welcome to Mothership Code</h2>
            <p className="mt-1 font-mono text-code text-ink-secondary">{displayDomain}</p>
          </div>

          <form
            noValidate
            onSubmit={handleSubmit}
            className="mt-6 rounded-xl border border-line bg-surface p-6"
          >
            <div>
              <label htmlFor={passwordId} className="mb-1.5 block text-ui text-ink-secondary">
                Admin Password
              </label>

              <Input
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
                className={cn('text-ui', hasError && 'border-crimson-border')}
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

            <Button
              type="submit"
              disabled={isSubmitting}
              aria-busy={isSubmitting}
              className={cn(
                'mt-4 w-full',
                hasError && 'border-crimson-border bg-crimson-bg text-crimson-text',
              )}
            >
              {isSubmitting ? (
                <>
                  <CircleNotch
                    aria-hidden="true"
                    className="animate-spin"
                    data-icon="inline-start"
                  />
                  <span>Signing in…</span>
                </>
              ) : (
                <span>Sign In</span>
              )}
            </Button>

            <p className="mt-5 text-center text-micro text-ink-secondary">
              Self-hosted VPS · HTTP-only JWT session
            </p>
          </form>
        </div>
      </section>
    </main>
  );
}
