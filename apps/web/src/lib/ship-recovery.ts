import { ApiClientError } from '@/lib/api';

/**
 * D5: a failed ship is not always a failed ship.
 *
 * When the push succeeded and only the pull request failed, the server returns
 * the branch and commit so the operator can finish the job without reviewing or
 * committing again. This turns that response into something the UI can render.
 */
export interface ShipRecovery {
  branchName: string;
  commitSha: string;
  /** False when the remote branch moved and a fresh review is required. */
  retryable: boolean;
  /** The shipping stage the server reported. */
  stage: string;
  /** Present when the pull request exists but the record could not be updated. */
  prUrl?: string;
  /** True when the server could not fully restore the checkout. */
  rollbackIncomplete?: boolean;
}

export interface ShipFailure {
  message: string;
  recovery: ShipRecovery | null;
}

function stringDetail(details: Record<string, unknown> | undefined, key: string): string | null {
  const value = details?.[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * D5-R18: `api.ts` reports a transport failure as `ApiClientError(0)`, not as a
 * raw exception. A retry that cannot reach the server must keep the recovery the
 * server already confirmed.
 */
export function isNetworkFailure(caught: unknown): boolean {
  return caught instanceof ApiClientError && caught.status === 0;
}

export function shipFailureFrom(caught: unknown): ShipFailure {
  if (!(caught instanceof ApiClientError)) {
    return { message: 'Could not reach the VPS. Check the server and retry.', recovery: null };
  }

  const details = caught.details;
  const branchName = stringDetail(details, 'branch_name');
  const commitSha = stringDetail(details, 'commit_sha');
  const stage = stringDetail(details, 'stage') ?? 'unknown';
  const retryable = details?.retryable === true;
  const prUrl = stringDetail(details, 'pr_url') ?? undefined;
  const rollbackIncomplete = details?.rollback === 'incomplete';

  const recoveryFor = (): ShipRecovery | null =>
    branchName && commitSha
      ? {
          branchName,
          commitSha,
          retryable,
          stage,
          ...(prUrl ? { prUrl } : {}),
          ...(rollbackIncomplete ? { rollbackIncomplete: true } : {}),
        }
      : null;

  if (stage === 'pull_request' && branchName && commitSha) {
    return {
      message: retryable
        ? 'The branch was pushed, but the pull request could not be created. Retry to finish it — nothing is committed again.'
        : 'The branch was pushed, but a pull request for a different commit already exists. Review again before shipping.',
      recovery: recoveryFor(),
    };
  }

  if (stage === 'record' && branchName && commitSha) {
    return {
      message: prUrl
        ? 'The pull request exists, but the shipping record could not be updated. Retry to finish it.'
        : 'The branch was pushed, but the shipping record could not be saved. Retry to finish it.',
      recovery: recoveryFor(),
    };
  }

  if (stage === 'push') {
    // No commit in the payload means the push was rolled back: nothing is on the
    // remote and there is no recovery to offer.
    if (!commitSha) {
      return {
        message: rollbackIncomplete
          ? 'The push failed and the workspace could not be fully restored. Check the checkout before retrying.'
          : 'The branch could not be pushed. Your changes are still in the workspace.',
        recovery: null,
      };
    }

    return {
      message: rollbackIncomplete
        ? 'The push failed and the workspace could not be fully restored. Check the checkout before retrying.'
        : retryable
          ? 'The push outcome could not be confirmed. The branch and commit are preserved — retry when the remote is reachable.'
          : 'The remote branch points at a different commit. Review again before shipping.',
      recovery: recoveryFor(),
    };
  }

  if (rollbackIncomplete) {
    return {
      message:
        'Shipping failed and the workspace could not be fully restored. Check the checkout before retrying.',
      recovery: recoveryFor(),
    };
  }

  if (caught.status === 409) {
    return {
      message: 'The working tree changed since this review. Refreshing the diff — review again.',
      recovery: null,
    };
  }

  if (caught.status === 403) {
    return {
      message: 'This workspace has no GitHub PAT. Add one before shipping.',
      recovery: null,
    };
  }

  return { message: caught.message, recovery: null };
}

/** The reviewed request that produced a pushed branch, kept for a retry. */
export interface StoredShipPayload {
  snapshot_id: string;
  branch_name: string;
  commit_message: string;
  pr_title: string;
  pr_body?: string;
  session_id?: string;
}

export interface StoredShip {
  recovery: ShipRecovery;
  payload: StoredShipPayload;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function storageKey(workspaceId: string): string {
  return `mothership:ship-recovery:${workspaceId}`;
}

const KNOWN_STAGES = new Set(['validate', 'commit', 'push', 'pull_request', 'record']);

function isRecovery(value: unknown): value is ShipRecovery {
  const candidate = value as Partial<ShipRecovery> | null;
  return (
    !!candidate &&
    typeof candidate.branchName === 'string' &&
    candidate.branchName.length > 0 &&
    typeof candidate.commitSha === 'string' &&
    candidate.commitSha.length > 0 &&
    typeof candidate.retryable === 'boolean' &&
    typeof candidate.stage === 'string' &&
    KNOWN_STAGES.has(candidate.stage) &&
    (candidate.prUrl === undefined ||
      (typeof candidate.prUrl === 'string' && isPullRequestUrl(candidate.prUrl)))
  );
}

/** Only a GitHub pull request URL is rendered as a link. */
export function isPullRequestUrl(value: string): boolean {
  return /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+$/.test(value);
}

function isPayload(value: unknown): value is StoredShipPayload {
  const candidate = value as Partial<StoredShipPayload> | null;
  return (
    !!candidate &&
    typeof candidate.snapshot_id === 'string' &&
    candidate.snapshot_id.length > 0 &&
    typeof candidate.branch_name === 'string' &&
    candidate.branch_name.length > 0
  );
}

/**
 * D5-R5: recovery survives a diff refresh and a reload, scoped to the workspace
 * that produced it. Storage is untrusted input: anything malformed is ignored,
 * and the server still validates the snapshot before doing anything.
 */
export function loadShipRecovery(storage: StorageLike, workspaceId: string): StoredShip | null {
  try {
    const raw = storage.getItem(storageKey(workspaceId));
    if (!raw) return null;

    const parsed = JSON.parse(raw) as Partial<StoredShip>;

    if (!isRecovery(parsed.recovery) || !isPayload(parsed.payload)) return null;

    // The recovery must describe the same branch as the payload it retries.
    if (parsed.recovery.branchName !== parsed.payload.branch_name) return null;

    return { recovery: parsed.recovery, payload: parsed.payload };
  } catch {
    return null;
  }
}

export function saveShipRecovery(
  storage: StorageLike,
  workspaceId: string,
  value: StoredShip | null,
): void {
  try {
    if (value) storage.setItem(storageKey(workspaceId), JSON.stringify(value));
    else storage.removeItem(storageKey(workspaceId));
  } catch {
    // Storage can be unavailable (private mode, quota); recovery is best effort.
  }
}

/**
 * D5-R28: a successful shipment is bound to the snapshot that was submitted.
 *
 * During recovery the working tree is clean, so `diff.snapshot_id` is null — using
 * it would leave the success link in place and block the next PR. A new review
 * (a different snapshot) clears the stale success.
 */
export function shouldClearShipped(
  shippedSnapshot: string | null,
  nextSnapshot: string | null,
): boolean {
  return Boolean(shippedSnapshot && nextSnapshot && shippedSnapshot !== nextSnapshot);
}

/**
 * R2: once a successful ship has left the tree clean, the card collapses to a
 * compact shipped summary instead of showing stale editable branch/PR inputs
 * above the success badge. A new review still clears `shipped` via
 * `shouldClearShipped` and restores the full diff card.
 */
export function showShippedSummary(
  shipped: { number: number; url: string } | null,
  filesChanged: number,
): boolean {
  return Boolean(shipped && filesChanged === 0);
}
