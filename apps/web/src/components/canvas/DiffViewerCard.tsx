import { useEffect, useMemo, useRef, useState } from 'react';
import { CaretRight, Check, CircleNotch, GitPullRequest } from '@phosphor-icons/react';
import { ApiClientError, api } from '@/lib/api';
import {
  isNetworkFailure,
  isPullRequestUrl,
  shouldClearShipped,
  loadShipRecovery,
  saveShipRecovery,
  shipFailureFrom,
  showShippedSummary,
  type ShipRecovery,
} from '@/lib/ship-recovery';
import { cn, diffCount } from '@/lib/utils';
import { usePreferences } from '@/lib/preferences';
import { useInspectorStore } from '@/store/inspector-store';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { useSessionStore } from '@/store/session-store';
import { useWorkspaceStore } from '@/store/workspace-store';

/**
 * Inline diff review and one-click PR shipping (DESIGN.md §5.3, §6.2;
 * docs/FEATURES.md Feature 5).
 *
 * The preview is bound to a `snapshot_id`; the server refuses to commit if the
 * working tree changed since the diff was fetched, so what the operator reviewed
 * is exactly what ships.
 */
type DiffLineKind = 'add' | 'del' | 'hunk' | 'meta';

/** The exact body `POST /workspaces/:id/pr` accepts. */
type ShipPayload = Parameters<typeof api.workspaces.createPr>[1];

function classify(line: string): DiffLineKind {
  if (line.startsWith('@@')) return 'hunk';
  if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git'))
    return 'meta';
  if (line.startsWith('+')) return 'add';
  if (line.startsWith('-')) return 'del';
  return 'meta';
}

const LINE_CLASS: Record<DiffLineKind, string> = {
  add: 'bg-emerald-bg text-emerald-text',
  del: 'bg-cherry-surface text-cherry-text',
  hunk: 'bg-royal text-royal-text',
  meta: 'text-ink-secondary',
};

export function DiffViewerCard() {
  const { activeWorkspace } = useWorkspaceStore();
  const { activeSession } = useSessionStore();
  const { diff, diffLoading, refreshDiff, refreshFiles, refreshPlan } = useInspectorStore();
  const preferences = usePreferences();

  const [expanded, setExpanded] = useState(() => preferences.expandDiffViewer);
  const [branch, setBranch] = useState('');
  const [commitMessage, setCommitMessage] = useState('');
  const [prTitle, setPrTitle] = useState('');
  const [shipping, setShipping] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [reverting, setReverting] = useState(false);
  const [discardError, setDiscardError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shipped, setShipped] = useState<{ number: number; url: string } | null>(null);
  /**
   * D5: a push that succeeded with a failed PR. The payload is kept so "Retry"
   * finishes the pull request without reviewing or committing again.
   */
  const [recovery, setRecovery] = useState<ShipRecovery | null>(null);
  const [lastPayload, setLastPayload] = useState<ShipPayload | null>(null);

  /**
   * D5-R5: recovery is scoped to the workspace that produced it and survives a
   * diff refresh or a reload. It is display state only — the server re-validates
   * the snapshot and the remote before doing anything.
   */
  const workspaceId = activeWorkspace?.id ?? null;
  /** Which workspace the in-memory recovery belongs to, so a switch cannot
   * write one workspace's recovery into another. */
  const recoveryWorkspaceRef = useRef<string | null>(null);
  /** D5-R26: persistence waits for hydration, so the initial empty state cannot
   * delete a stored recovery. */
  const [hydratedFor, setHydratedFor] = useState<string | null>(null);
  /** The snapshot that produced the visible success, to clear it on a new review. */
  const shippedSnapshotRef = useRef<string | null>(null);

  useEffect(() => {
    if (!workspaceId) return;

    const stored = loadShipRecovery(window.sessionStorage, workspaceId);
    recoveryWorkspaceRef.current = workspaceId;
    setRecovery(stored?.recovery ?? null);
    setLastPayload((stored?.payload as ShipPayload | undefined) ?? null);
    setHydratedFor(workspaceId);
  }, [workspaceId]);

  useEffect(() => {
    // Never save or clear before this workspace's recovery has been loaded.
    if (!workspaceId || hydratedFor !== workspaceId) return;

    saveShipRecovery(
      window.sessionStorage,
      workspaceId,
      recovery && lastPayload ? { recovery, payload: lastPayload } : null,
    );
  }, [recovery, lastPayload, workspaceId, hydratedFor]);

  // A new review replaces the previous success state, so a second PR can be
  // started from the same mounted card.
  useEffect(() => {
    if (!shouldClearShipped(shippedSnapshotRef.current, diff?.snapshot_id ?? null)) return;

    shippedSnapshotRef.current = null;
    setShipped(null);
  }, [diff?.snapshot_id]);

  useEffect(() => {
    setExpanded(preferences.expandDiffViewer);
  }, [preferences.expandDiffViewer]);

  useEffect(() => {
    setDiscardOpen(false);
    setReverting(false);
    setDiscardError(null);
  }, [workspaceId]);

  const lines = useMemo(() => (diff?.diff ?? '').split('\n'), [diff?.diff]);

  const filesChanged = diff?.files_changed ?? 0;
  const summaryCounts = diffCount(diff?.additions ?? 0, diff?.deletions ?? 0);
  const canShip = Boolean(diff?.snapshot_id) && !diff?.truncated && branch.trim().length > 0;

  if (!activeWorkspace) return null;

  if (showShippedSummary(shipped, filesChanged) && shipped) {
    return (
      <section
        aria-label="Pull request shipped"
        className="overflow-hidden rounded-lg border border-line bg-surface"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
          <p className="text-ui font-medium text-ink">Pull request opened</p>
          <a
            href={shipped.url}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1.5 rounded-md border border-emerald-border bg-emerald-bg px-3 py-1.5 text-ui font-semibold text-emerald-text hover:underline"
          >
            <Check aria-hidden="true" className="h-3.5 w-3.5" />
            PR #{shipped.number} Opened ✓
          </a>
        </div>
      </section>
    );
  }

  if (!diffLoading && filesChanged === 0 && !shipped && !recovery) {
    return (
      <p
        dir="auto"
        className="rounded-lg border border-line bg-surface px-3 py-2 text-start text-ui text-ink-secondary"
      >
        Working tree clean — no uncommitted changes.
      </p>
    );
  }

  async function ship(retryPayload?: ShipPayload): Promise<void> {
    if (!activeWorkspace || shipping) return;

    // D5-R21: a delayed response must never update another workspace's card.
    const startedFor = activeWorkspace.id;

    // A retry re-sends the reviewed snapshot; a first attempt builds it now.
    const payload: ShipPayload | null =
      retryPayload ??
      (diff?.snapshot_id
        ? {
            ...(activeSession ? { session_id: activeSession.id } : {}),
            snapshot_id: diff.snapshot_id,
            branch_name: branch.trim(),
            commit_message: commitMessage.trim() || prTitle.trim() || 'chore: apply agent changes',
            pr_title: prTitle.trim() || commitMessage.trim() || 'Mothership Code changes',
            pr_body: 'Automated PR shipped via Mothership Code.',
          }
        : null);

    if (!payload) return;

    setShipping(true);
    setError(null);

    try {
      const result = await api.workspaces.createPr(activeWorkspace.id, payload);

      if (recoveryWorkspaceRef.current !== startedFor) return;

      setShipped({ number: result.pr_number, url: result.pr_url });
      // Bind to the snapshot that was actually submitted: during a recovery the
      // tree is clean, so `diff.snapshot_id` is null and would block the next PR.
      shippedSnapshotRef.current = payload.snapshot_id;
      setRecovery(null);
      setLastPayload(null);
      await refreshDiff();
    } catch (caught) {
      if (recoveryWorkspaceRef.current !== startedFor) return;

      const failure = shipFailureFrom(caught);

      /**
       * D5-R12: a temporary network failure while retrying must not discard a
       * recovery the server has already confirmed. Only an API answer changes it.
       */
      if ((isNetworkFailure(caught) || !(caught instanceof ApiClientError)) && recovery) {
        setError('Could not reach the VPS. The pushed branch is unchanged — retry again.');
        toast.error('Could not reach the VPS. The pushed branch is unchanged — retry again.');
        return;
      }

      // Keep the payload only when the branch is already pushed.
      setLastPayload(failure.recovery?.retryable ? payload : null);
      setRecovery(failure.recovery);
      setError(failure.message);
      toast.error(failure.message);

      if (caught instanceof ApiClientError && caught.status === 409 && !failure.recovery) {
        await refreshDiff();
      }
    } finally {
      setShipping(false);
    }
  }

  async function discardChanges(): Promise<void> {
    if (!activeWorkspace || !diff?.snapshot_id || reverting) return;
    const startedFor = activeWorkspace.id;
    const snapshotId = diff.snapshot_id;

    setReverting(true);
    setDiscardError(null);

    try {
      await api.workspaces.revert(startedFor, { snapshot_id: snapshotId });

      if (recoveryWorkspaceRef.current !== startedFor) return;

      setDiscardOpen(false);
      setBranch('');
      setCommitMessage('');
      setPrTitle('');
      setError(null);
      await Promise.all([refreshDiff(), refreshFiles(), refreshPlan()]);
    } catch (caught) {
      if (recoveryWorkspaceRef.current !== startedFor) return;

      const message =
        caught instanceof ApiClientError
          ? caught.message
          : 'Could not discard changes. Refresh the diff and try again.';
      setDiscardError(message);
      toast.error(message);
    } finally {
      setReverting(false);
    }
  }

  return (
    <section
      aria-label="Changed files"
      className="overflow-hidden rounded-lg border border-line bg-surface"
    >
      <button
        type="button"
        onClick={() => setExpanded((current) => !current)}
        aria-expanded={expanded}
        className="flex w-full items-center gap-2 px-3 py-2 text-start transition-colors duration-150 hover:bg-elevated"
      >
        <CaretRight
          aria-hidden="true"
          className={cn(
            'h-3 w-3 shrink-0 text-ink-muted transition-transform duration-150',
            expanded && 'rotate-90',
          )}
        />
        <span className="text-ui font-medium text-ink">Changed files</span>
        <span className="font-mono text-code text-ink-secondary">{filesChanged}</span>
        {summaryCounts.added ? (
          <span className="font-mono text-code text-emerald-text">{summaryCounts.added}</span>
        ) : null}
        {summaryCounts.removed ? (
          <span className="font-mono text-code text-cherry-text">{summaryCounts.removed}</span>
        ) : null}
        <span className="flex-1" />
        {diffLoading ? (
          <CircleNotch aria-hidden="true" className="h-3.5 w-3.5 animate-spin text-ink-secondary" />
        ) : null}
      </button>

      {expanded ? (
        <div className="border-t border-line">
          <ul className="divide-y divide-line">
            {(diff?.files ?? []).map((file) => {
              const counts = diffCount(file.additions, file.deletions);

              return (
                <li key={file.path} className="flex items-center gap-2 px-3 py-1.5">
                  <span
                    className={cn(
                      'w-4 shrink-0 text-center font-mono text-micro',
                      file.status === 'A'
                        ? 'text-emerald-text'
                        : file.status === 'D'
                          ? 'text-cherry-text'
                          : 'text-amber-text',
                    )}
                  >
                    {file.status}
                  </span>
                  <span
                    className="min-w-0 flex-1 truncate font-mono text-code text-ink"
                    title={file.path}
                  >
                    {file.path}
                  </span>
                  {file.collapsed ? (
                    <span className="shrink-0 rounded border border-line bg-canvas px-1.5 py-0.5 font-mono text-micro text-ink-secondary">
                      lockfile collapsed
                    </span>
                  ) : null}
                  {counts.added ? (
                    <span className="shrink-0 font-mono text-code text-emerald-text">
                      {counts.added}
                    </span>
                  ) : null}
                  {counts.removed ? (
                    <span className="shrink-0 font-mono text-code text-cherry-text">
                      {counts.removed}
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>

          {diff?.truncated ? (
            <p className="border-t border-cherry-border bg-crimson-bg px-3 py-2 text-ui text-crimson-text">
              This review is too large to ship. Reduce the change set and refresh.
            </p>
          ) : null}

          {lines.length > 0 && diff?.diff ? (
            <pre
              className={cn(
                'max-h-72 overflow-auto border-t border-line bg-canvas py-1 font-mono text-code',
                preferences.wrapCodeBlocks && 'whitespace-pre-wrap break-all',
              )}
            >
              {lines.map((line, index) => (
                <div
                  key={index}
                  className={cn(
                    'px-3',
                    LINE_CLASS[classify(line)],
                    preferences.wrapCodeBlocks && 'whitespace-pre-wrap break-all',
                  )}
                >
                  {line.length > 0 ? line : '\u00A0'}
                </div>
              ))}
            </pre>
          ) : null}

          <div className="flex flex-col gap-2 border-t border-line bg-sidebar px-3 py-2.5">
            <div className="grid gap-2 sm:grid-cols-3">
              <input
                value={branch}
                onChange={(event) => setBranch(event.target.value)}
                placeholder="feat/branch-name"
                aria-label="Branch name"
                className="rounded-md border border-input-border bg-background px-2 py-1 font-mono text-code text-ink placeholder:text-ink-secondary hover:border-ink"
              />
              <input
                value={commitMessage}
                onChange={(event) => setCommitMessage(event.target.value)}
                placeholder="Commit message"
                aria-label="Commit message"
                className="rounded-md border border-input-border bg-background px-2 py-1 font-mono text-code text-ink placeholder:text-ink-secondary hover:border-ink"
              />
              <input
                value={prTitle}
                onChange={(event) => setPrTitle(event.target.value)}
                placeholder="Pull request title"
                aria-label="Pull request title"
                className="rounded-md border border-input-border bg-background px-2 py-1 font-mono text-code text-ink placeholder:text-ink-secondary hover:border-ink"
              />
            </div>

            {error ? <p className="text-[11px] leading-4 text-crimson-text">{error}</p> : null}

            {recovery ? (
              <div className="rounded-md border border-amber-border bg-amber-bg px-2.5 py-2 text-ui text-amber-text">
                <p>
                  {recovery.stage === 'push' && recovery.retryable
                    ? 'Push status unknown'
                    : recovery.stage === 'push'
                      ? 'Remote branch moved'
                      : 'Branch pushed'}{' '}
                  · <span className="font-mono">{recovery.branchName}</span> @{' '}
                  <span className="font-mono">{recovery.commitSha.slice(0, 7)}</span>
                </p>
                {recovery.prUrl && isPullRequestUrl(recovery.prUrl) ? (
                  <a
                    href={recovery.prUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-1 inline-block text-ui font-semibold underline"
                  >
                    Open pull request
                  </a>
                ) : null}
                {recovery.rollbackIncomplete ? (
                  <p className="mt-1 text-ui">
                    The workspace could not be fully restored — check the checkout.
                  </p>
                ) : null}
                {recovery.retryable ? (
                  <button
                    type="button"
                    onClick={() => void ship(lastPayload ?? undefined)}
                    disabled={shipping || !lastPayload}
                    className="mt-1.5 rounded-md border border-amber-border px-2.5 py-1 text-ui font-semibold text-amber-text transition-colors duration-150 hover:bg-surface disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {shipping
                      ? 'Retrying…'
                      : recovery.stage === 'push'
                        ? 'Retry verification'
                        : recovery.stage === 'record'
                          ? 'Save shipping record'
                          : 'Retry pull request'}
                  </button>
                ) : null}
              </div>
            ) : null}

            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-code text-ink-secondary">
                {diff?.branch ? `on ${diff.branch}` : ''}
              </span>

              <div className="flex flex-wrap items-center justify-end gap-2">
                {diff?.snapshot_id && !recovery ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={reverting || shipping}
                    onClick={() => {
                      setDiscardError(null);
                      setDiscardOpen(true);
                    }}
                  >
                    Discard changes
                  </Button>
                ) : null}

                {shipped ? (
                  <a
                    href={shipped.url}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-1.5 rounded-md border border-emerald-border bg-emerald-bg px-3 py-1.5 text-ui font-semibold text-emerald-text hover:underline"
                  >
                    <Check aria-hidden="true" className="h-3.5 w-3.5" />
                    PR #{shipped.number} Opened ✓
                  </a>
                ) : (
                  <button
                    type="button"
                    onClick={() => void ship()}
                    disabled={!canShip || shipping}
                    className="flex items-center gap-2 rounded-md border border-ink-secondary bg-cherry px-3.5 py-1.5 text-ui font-semibold text-primary-foreground transition-colors duration-150 hover:border-ink hover:bg-cherry-hover disabled:cursor-not-allowed disabled:border-line disabled:bg-line disabled:text-ink-secondary"
                  >
                    {shipping ? (
                      <CircleNotch aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <GitPullRequest aria-hidden="true" className="h-3.5 w-3.5" />
                    )}
                    <span>{shipping ? 'Shipping…' : 'Commit & Open PR'}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <Dialog
        open={discardOpen}
        onOpenChange={(next) => {
          if (!reverting) setDiscardOpen(next);
        }}
      >
        <DialogContent className="flex max-h-[90dvh] w-[calc(100%-2rem)] max-w-md flex-col gap-4 overflow-y-auto p-4 sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-section-title">Discard uncommitted changes?</DialogTitle>
          </DialogHeader>

          <p className="text-body text-ink-secondary">
            This reverts{' '}
            <span className="font-medium text-ink">
              {filesChanged} {filesChanged === 1 ? 'file' : 'files'}
            </span>{' '}
            back to HEAD and removes reviewed untracked files. This cannot be undone.
          </p>

          {discardError ? (
            <p role="alert" className="text-[11px] leading-4 text-crimson-text">
              {discardError}
            </p>
          ) : null}

          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={reverting}
              onClick={() => setDiscardOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={reverting}
              onClick={() => void discardChanges()}
              className="border-crimson-border bg-crimson-bg text-crimson-text hover:bg-crimson-border hover:text-crimson-text"
            >
              {reverting ? (
                <CircleNotch aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
              ) : null}
              <span>{reverting ? 'Discarding…' : 'Discard Changes'}</span>
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
