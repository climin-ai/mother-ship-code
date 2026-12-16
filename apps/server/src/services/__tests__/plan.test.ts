import { describe, expect, it } from 'vitest';
import { parsePlan } from '../plan.service.js';

/**
 * Regression tests for the `/next` parser. A verification line can mention a UI
 * button in backticks, and that must never become a shell command.
 */
describe('parsePlan verification commands', () => {
  it('returns the command from a backticked runner token', () => {
    const summary = parsePlan(`# Plan

## Phase 1: Foundation

- [ ] **1.1 Bootstrap**
  * **Verify:** \`pnpm -r typecheck\` succeeds.
`);

    expect(summary.next_slice?.verify_command).toBe('pnpm -r typecheck');
  });

  it('does not report a UI button label as a command', () => {
    const summary = parsePlan(`# Plan

## Phase 3: Integrations

- [ ] **3.1 PR Shipper**
  * **Verify:** click \`Commit & Open PR\` and confirm a PR opens on GitHub.
`);

    expect(summary.next_slice?.title).toBe('3.1 PR Shipper');
    expect(summary.next_slice?.verify_command).toBeUndefined();
  });

  it('accepts an unbackticked bare runner command', () => {
    const summary = parsePlan(`# Plan

- [ ] **1.1 Tests**
  * **Verify:** pnpm --filter server test
`);

    expect(summary.next_slice?.verify_command).toBe('pnpm --filter server test');
  });

  it('skips non-command backticks when a runner token exists', () => {
    const summary = parsePlan(`# Plan

- [ ] **1.1 Tests**
  * **Verify:** click \`Commit & Open PR\` after \`pnpm test\` succeeds.
`);

    expect(summary.next_slice?.verify_command).toBe('pnpm test');
  });

  it('tracks completion and returns the first unchecked slice', () => {
    const summary = parsePlan(`# Plan

## Phase 1: Foundation

- [x] **1.1 Done**
- [ ] **1.2 Next**

## Phase 2: Agent

- [ ] **2.1 Later**
`);

    expect(summary.has_plan_md).toBe(true);
    expect(summary.total_count).toBe(3);
    expect(summary.completed_count).toBe(1);
    expect(summary.next_slice).toEqual({
      phase: 'Phase 1: Foundation',
      title: '1.2 Next',
    });
  });

  it('treats a PLAN.md with no - [ ] **Title** slices as not runnable', () => {
    const summary = parsePlan(`# Plan

| Task | Owner |
| :--- | :--- |
| Read docs | Team |
| Write code | Team |
`);

    expect(summary.has_plan_md).toBe(false);
    expect(summary.total_count).toBe(0);
    expect(summary.completed_count).toBe(0);
    expect(summary.next_slice).toBeNull();
  });

  it('reports all slices complete', () => {
    const summary = parsePlan(`# Plan

- [x] **1.1 Done**
`);

    expect(summary.next_slice).toBeNull();
    expect(summary.completed_count).toBe(summary.total_count);
  });
});
