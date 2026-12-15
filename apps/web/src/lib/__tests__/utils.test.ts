import { describe, expect, it } from 'vitest';
import { diffCount } from '../utils';

/**
 * Regression for the stray "-0" in diff counts.
 *
 * The rule was duplicated in the summary bar and in every per-file row, so a fix
 * applied to one and missed the other. Both now call this function, and the
 * zero side is hidden in either direction, not just for deletions.
 */
describe('diffCount', () => {
  it('shows additions only when there are no deletions', () => {
    expect(diffCount(3, 0)).toEqual({ added: '+3', removed: null });
  });

  it('shows deletions only when there are no additions', () => {
    expect(diffCount(0, 2)).toEqual({ added: null, removed: '−2' });
  });

  it('shows both sides when both changed', () => {
    expect(diffCount(4, 1)).toEqual({ added: '+4', removed: '−1' });
  });

  it('never renders a zero count as a signed number', () => {
    const { added, removed } = diffCount(0, 0);

    expect(added).toBe('+0');
    expect(removed).toBeNull();
  });

  it('uses a true minus sign, not a hyphen', () => {
    const { removed } = diffCount(1, 7);

    expect(removed).toBe('−7');
    expect(removed).not.toContain('-');
  });
});
