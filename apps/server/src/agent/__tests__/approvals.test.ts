import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createApproval,
  discardRunApprovals,
  pendingApprovalCount,
  resolveApproval,
  type CreateApprovalInput,
} from '../approvals.js';

/**
 * One-time approval decisions (docs/API.md §3.6, docs/FEATURES.md Feature 4).
 *
 * F4 requires approve, reject, timeout-is-reject, wrong run and replay. None of
 * these had a test, and the session id was being filled with a filesystem path.
 */
const INPUT: CreateApprovalInput = {
  runId: 'run-1',
  sessionId: 'session-1',
  toolName: 'run_command',
  permissionMode: 'extended_path',
  target: '/workspaces/alpha',
  summary: 'run_command in extended_path mode',
};

afterEach(() => {
  vi.useRealTimers();
  discardRunApprovals('run-1');
  discardRunApprovals('run-2');
});

describe('approvals', () => {
  it('accepts an approve decision', async () => {
    const { approval, decision } = createApproval(INPUT);

    expect(pendingApprovalCount()).toBe(1);
    expect(resolveApproval(approval.id, INPUT.runId, 'approve')).toBe('accepted');
    await expect(decision).resolves.toBe('approve');
    expect(pendingApprovalCount()).toBe(0);
  });

  it('accepts a reject decision', async () => {
    const { approval, decision } = createApproval(INPUT);

    expect(resolveApproval(approval.id, INPUT.runId, 'reject')).toBe('accepted');
    await expect(decision).resolves.toBe('reject');
  });

  it('treats silence as a rejection, never as authorisation', async () => {
    vi.useFakeTimers();

    const { decision } = createApproval(INPUT);
    await vi.advanceTimersByTimeAsync(120_000);

    await expect(decision).resolves.toBe('reject');
    expect(pendingApprovalCount()).toBe(0);
  });

  it('ignores a decision that names the wrong run', async () => {
    const { approval, decision } = createApproval(INPUT);

    expect(resolveApproval(approval.id, 'run-2', 'approve')).toBe('not_found');

    // Still pending, and it still ends as a rejection when the run closes.
    expect(pendingApprovalCount()).toBe(1);
    discardRunApprovals(INPUT.runId);
    await expect(decision).resolves.toBe('reject');
  });

  it('refuses a replayed approval id', async () => {
    const { approval, decision } = createApproval(INPUT);

    expect(resolveApproval(approval.id, INPUT.runId, 'approve')).toBe('accepted');
    await expect(decision).resolves.toBe('approve');

    // The route turns `not_found` into CONFLICT, so a double click cannot re-run.
    expect(resolveApproval(approval.id, INPUT.runId, 'approve')).toBe('not_found');
  });

  it('rejects everything still pending when the run ends', async () => {
    const first = createApproval(INPUT);
    const second = createApproval(INPUT);

    discardRunApprovals(INPUT.runId);

    await expect(first.decision).resolves.toBe('reject');
    await expect(second.decision).resolves.toBe('reject');
    expect(pendingApprovalCount()).toBe(0);
  });

  it('leaves another run untouched when one run ends', async () => {
    const mine = createApproval(INPUT);
    const theirs = createApproval({ ...INPUT, runId: 'run-2' });

    discardRunApprovals(INPUT.runId);

    await expect(mine.decision).resolves.toBe('reject');
    expect(pendingApprovalCount()).toBe(1);

    expect(resolveApproval(theirs.approval.id, 'run-2', 'approve')).toBe('accepted');
    await expect(theirs.decision).resolves.toBe('approve');
  });
});
