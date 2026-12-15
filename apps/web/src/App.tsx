import { useCallback, useEffect, useState } from 'react';
import { CircleNotch } from '@phosphor-icons/react';
import { api } from '@/lib/api';
import { LoginPage } from '@/pages/LoginPage';
import { WorkspacePage } from '@/pages/WorkspacePage';

type AuthState =
  { status: 'checking' } | { status: 'anonymous' } | { status: 'authenticated'; domain: string };

/**
 * Auth gate (ARCHITECTURE.md §2, DESIGN.md §6).
 *
 * On boot the SPA asks `GET /api/v1/auth/me`. A valid HTTP-only cookie lands on
 * the workspace shell; anything else redirects to /login without leaking why.
 */
export function App() {
  const [auth, setAuth] = useState<AuthState>({ status: 'checking' });

  const checkSession = useCallback(async (): Promise<void> => {
    try {
      const me = await api.auth.me();
      setAuth({ status: 'authenticated', domain: me.domain });
    } catch {
      setAuth({ status: 'anonymous' });
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        const me = await api.auth.me();
        if (!cancelled) setAuth({ status: 'authenticated', domain: me.domain });
      } catch {
        if (!cancelled) setAuth({ status: 'anonymous' });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  if (auth.status === 'checking') {
    return (
      <main className="grid h-full place-items-center bg-canvas">
        <div className="flex items-center gap-2 text-ui text-ink-secondary">
          <CircleNotch aria-hidden="true" className="h-4 w-4 animate-spin" />
          <span role="status">Restoring session…</span>
        </div>
      </main>
    );
  }

  if (auth.status === 'anonymous') {
    return (
      <LoginPage
        onAuthenticated={() => {
          void checkSession();
        }}
      />
    );
  }

  return (
    <WorkspacePage domain={auth.domain} onSignedOut={() => setAuth({ status: 'anonymous' })} />
  );
}
