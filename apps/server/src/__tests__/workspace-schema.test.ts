import { describe, expect, it } from 'vitest';
import { branchNameSchema, formatZodIssuePath, pullRequestCreateSchema } from '@mothership/shared';

describe('AUD-05 git branch option safety', () => {
  it.each(['-evil', '--orphan', '-b', '-'])(
    'rejects branch names beginning with a hyphen: %s',
    (name) => {
      expect(branchNameSchema.safeParse(name).success).toBe(false);
    },
  );

  it.each(['main', 'feat/feature-branch', 'fix-123', 'release/v1.2.3'])(
    'keeps normal branch names valid: %s',
    (name) => {
      expect(branchNameSchema.safeParse(name).success).toBe(true);
    },
  );

  it('rejects leading-hyphen branch names in the pull request payload', () => {
    expect(
      pullRequestCreateSchema.safeParse({
        snapshot_id: 'snap',
        branch_name: '--upload-pack=touch /tmp/x',
        commit_message: 'm',
        pr_title: 't',
      }).success,
    ).toBe(false);
  });
});

describe('Zod v4 issue path formatting compatibility', () => {
  it('formats string, number and symbol path segments identically', () => {
    expect(formatZodIssuePath(['base_url'])).toBe('base_url');
    expect(formatZodIssuePath(['parts', 0, 'type'])).toBe('parts.0.type');
    expect(formatZodIssuePath(['field', Symbol('detail')])).toBe('field.detail');
    expect(formatZodIssuePath([])).toBe('');
  });
});
