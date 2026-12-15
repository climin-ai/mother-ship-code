import { describe, expect, it } from 'vitest';
import { runSubmission, submitBlockReason } from '../submission';

/**
 * D1: every submission path shares one guard, so a pending permission change
 * blocks the composer, the drawer's Execute /next, queued prompts and
 * quick-start alike.
 */
const READY = { hasSession: true, hasProvider: true, permissionPending: false };

describe('submitBlockReason', () => {
  it('allows a submission when nothing is pending', () => {
    expect(submitBlockReason(READY)).toBeNull();
  });

  it('blocks while a Workspace Jail to Read-Only change is saving', () => {
    expect(submitBlockReason({ ...READY, permissionPending: true })).toMatch(
      /permission change is still saving/i,
    );
  });

  it('blocks while a Read-Only to Workspace Jail change is saving', () => {
    // The guard is direction-agnostic: any unconfirmed selection stops the send.
    expect(submitBlockReason({ ...READY, permissionPending: true })).not.toBeNull();
  });

  it('still reports a missing session or provider', () => {
    expect(submitBlockReason({ ...READY, hasSession: false })).toMatch(/pick a provider/i);
    expect(submitBlockReason({ ...READY, hasProvider: false })).toMatch(/pick a provider/i);
  });

  it('prefers the pending message when both conditions apply', () => {
    expect(
      submitBlockReason({ hasSession: false, hasProvider: false, permissionPending: true }),
    ).toMatch(/permission change is still saving/i);
  });
});

describe('runSubmission', () => {
  it('never sends while a permission change is pending', () => {
    const sent: string[] = [];

    const result = runSubmission(
      '/next',
      { hasSession: true, hasProvider: true, permissionPending: true },
      (text) => sent.push(text),
    );

    // Requirement: a blocked submission is dropped, not replayed after the save.
    expect(result.sent).toBe(false);
    expect(result.reason).toMatch(/permission change is still saving/i);
    expect(sent).toEqual([]);
  });

  it('sends exactly once when nothing is pending', () => {
    const sent: string[] = [];

    const result = runSubmission(
      '/next',
      { hasSession: true, hasProvider: true, permissionPending: false },
      (text) => sent.push(text),
    );

    expect(result.sent).toBe(true);
    expect(sent).toEqual(['/next']);
  });
});
