import { useId, useRef, useState, type FormEvent } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Loader2, X } from 'lucide-react';
import { ApiClientError, api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useWorkspaceStore } from '@/store/workspace-store';

/**
 * Clone GitHub repo modal (DESIGN.md §6.4).
 *
 * Radix Dialog supplies the focus trap, Escape handling and ARIA wiring; the
 * visual shell follows the modal spec exactly (header border, sidebar footer,
 * 12px radius, drawer shadow).
 */
export function CloneRepoModal() {
  const { cloneModalOpen, setCloneModalOpen, cloneModalTrigger, addWorkspace } =
    useWorkspaceStore();

  const [repoUrl, setRepoUrl] = useState('');
  const [githubPat, setGithubPat] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /**
   * The modal is opened from the store rather than a Radix `Dialog.Trigger`, so
   * Radix has no trigger element to return focus to. Remember what was focused
   * before opening and restore it on close (DESIGN.md §7).
   */
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  const urlId = useId();
  const patId = useId();
  const patHelpId = useId();
  const errorId = useId();

  function reset(): void {
    setRepoUrl('');
    setGithubPat('');
    setError(null);
    setSubmitting(false);
  }

  function handleOpenChange(open: boolean): void {
    if (submitting) return;
    if (open) {
      restoreFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    } else {
      reset();
    }
    setCloneModalOpen(open);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (submitting) return;

    const trimmedUrl = repoUrl.trim();

    if (trimmedUrl.length === 0) {
      setError('Enter a GitHub repository URL.');
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const workspace = await api.workspaces.create({
        repo_url: trimmedUrl,
        ...(githubPat.trim() ? { github_pat: githubPat.trim() } : {}),
      });

      addWorkspace(workspace);
      reset();
      setCloneModalOpen(false);
    } catch (caught) {
      setSubmitting(false);

      if (caught instanceof ApiClientError) {
        if (caught.status === 409) {
          setError('That repository is already cloned on this VPS.');
        } else if (caught.status === 502) {
          setError('git clone failed. Check the URL, and add a PAT for private repositories.');
        } else if (caught.status === 400) {
          setError('That does not look like a GitHub HTTPS repository URL.');
        } else {
          setError(caught.message);
        }
        return;
      }

      setError('Could not reach the VPS. Check the server and retry.');
    }
  }

  return (
    <Dialog.Root open={cloneModalOpen} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-backdrop" />
        <Dialog.Content
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            // Return focus to the button that opened the modal (DESIGN.md §7).
            if (cloneModalTrigger) {
              event.preventDefault();
              cloneModalTrigger.focus();
            }
          }}
          className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-xl border border-line bg-surface shadow-drawer"
        >
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <Dialog.Title className="text-section-title text-ink">Clone GitHub Repo</Dialog.Title>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="Close dialog"
                disabled={submitting}
                className="rounded-md p-1 text-ink-secondary transition-colors duration-150 hover:bg-elevated hover:text-ink disabled:cursor-not-allowed disabled:text-ink-muted"
              >
                <X aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            </Dialog.Close>
          </div>

          <form noValidate onSubmit={handleSubmit}>
            <div className="flex flex-col gap-4 px-4 py-4">
              <div>
                <label htmlFor={urlId} className="mb-1.5 block text-ui text-ink-secondary">
                  GitHub Repository URL
                </label>
                <input
                  id={urlId}
                  type="url"
                  inputMode="url"
                  autoFocus
                  required
                  disabled={submitting}
                  value={repoUrl}
                  onChange={(event) => setRepoUrl(event.target.value)}
                  placeholder="https://github.com/owner/repository"
                  aria-invalid={Boolean(error)}
                  aria-describedby={error ? errorId : undefined}
                  className={cn(
                    'w-full rounded-md border bg-base px-3 py-2 font-mono text-code text-ink placeholder:text-ink-secondary',
                    'transition-colors duration-150 disabled:cursor-not-allowed disabled:bg-sidebar disabled:text-ink-secondary',
                    error ? 'border-crimson-border' : 'border-ink-secondary hover:border-ink',
                  )}
                />
              </div>

              <div>
                <label htmlFor={patId} className="mb-1.5 block text-ui text-ink-secondary">
                  GitHub PAT <span className="text-ink-secondary">(optional)</span>
                </label>
                <input
                  id={patId}
                  type="password"
                  autoComplete="off"
                  disabled={submitting}
                  value={githubPat}
                  onChange={(event) => setGithubPat(event.target.value)}
                  placeholder="ghp_…"
                  aria-describedby={patHelpId}
                  className="w-full rounded-md border border-ink-secondary bg-base px-3 py-2 font-mono text-code text-ink placeholder:text-ink-secondary transition-colors duration-150 hover:border-ink disabled:cursor-not-allowed disabled:bg-sidebar disabled:text-ink-secondary"
                />
                <p id={patHelpId} className="mt-1.5 text-[11px] leading-4 text-ink-secondary">
                  Stored AES-256-GCM encrypted on the VPS. Required only for private repositories.
                </p>
              </div>

              {error ? (
                <p id={errorId} role="alert" className="text-[11px] leading-4 text-crimson-text">
                  {error}
                </p>
              ) : null}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-line bg-sidebar px-4 py-3">
              <Dialog.Close asChild>
                <button
                  type="button"
                  disabled={submitting}
                  className="rounded-md border border-ink-secondary bg-elevated px-3 py-1.5 text-ui text-ink transition-colors duration-150 hover:border-ink hover:bg-line disabled:cursor-not-allowed disabled:border-line disabled:bg-surface disabled:text-ink-secondary"
                >
                  Cancel
                </button>
              </Dialog.Close>

              <button
                type="submit"
                disabled={submitting}
                aria-busy={submitting}
                className={cn(
                  'flex items-center gap-2 rounded-md border px-3.5 py-1.5 text-ui font-semibold text-white',
                  'border-ink-secondary bg-cherry transition-colors duration-150 hover:border-ink hover:bg-cherry-hover',
                  'disabled:cursor-not-allowed disabled:border-line disabled:bg-line disabled:text-ink-secondary',
                )}
              >
                {submitting ? (
                  <>
                    <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
                    <span>Cloning…</span>
                  </>
                ) : (
                  <span>Clone to /workspaces</span>
                )}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
