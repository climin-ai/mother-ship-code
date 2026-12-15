import { randomUUID } from 'node:crypto';
import type { PermissionMode, ToolName } from '@mothership/shared';

/**
 * One-time approval decisions for elevated tool calls (docs/API.md §3.6).
 *
 * Pending decisions live only for the active run. A decision is bound to the run,
 * session, mode, tool and validated arguments, is consumed exactly once, and is
 * discarded when the run terminates — so a rejected, expired or replayed decision
 * can never execute a pending call.
 */
export interface PendingApproval {
  id: string;
  runId: string;
  sessionId: string;
  toolName: ToolName;
  permissionMode: PermissionMode;
  /** Canonical target the call would touch. */
  target: string;
  /** Human-readable description of the exact operation. */
  summary: string;
  createdAt: number;
}

export type ApprovalDecision = 'approve' | 'reject';

interface Entry extends PendingApproval {
  settle: (decision: ApprovalDecision) => void;
}

const DECISION_TIMEOUT_MS = 120_000;

const pending = new Map<string, Entry>();

export type CreateApprovalInput = Omit<PendingApproval, 'id' | 'createdAt'>;

export function createApproval(input: CreateApprovalInput): {
  approval: PendingApproval;
  decision: Promise<ApprovalDecision>;
} {
  const id = randomUUID();

  const decision = new Promise<ApprovalDecision>((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      // A timeout is a rejection: silence never authorises execution.
      resolve('reject');
    }, DECISION_TIMEOUT_MS);

    pending.set(id, {
      ...input,
      id,
      createdAt: Date.now(),
      settle: (value) => {
        clearTimeout(timer);
        pending.delete(id);
        resolve(value);
      },
    });
  });

  const approval: PendingApproval = { ...input, id, createdAt: Date.now() };

  return { approval, decision };
}

export type ResolveOutcome = 'accepted' | 'not_found';

/**
 * Consume a decision. The caller must have already verified that the requesting
 * admin owns the session and run.
 */
export function resolveApproval(
  approvalId: string,
  runId: string,
  decision: ApprovalDecision,
): ResolveOutcome {
  const entry = pending.get(approvalId);

  if (!entry || entry.runId !== runId) {
    return 'not_found';
  }

  entry.settle(decision);
  return 'accepted';
}

/** Called when a run ends so nothing outlives it. */
export function discardRunApprovals(runId: string): void {
  for (const [id, entry] of pending) {
    if (entry.runId === runId) {
      entry.settle('reject');
      pending.delete(id);
    }
  }
}

export function pendingApprovalCount(): number {
  return pending.size;
}
