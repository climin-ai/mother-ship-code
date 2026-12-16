import fs from 'node:fs';
import path from 'node:path';
import { ApiError, type PlanSummary } from '@mothership/shared';
import { assertNotProtected } from '../agent/tools/sandbox.js';
import { assertInsideWorkspaces } from './git.service.js';
import { parsePlan, PLAN_MAX_BYTES } from './plan-parser.js';

export { parsePlan } from './plan-parser.js';

/**
 * D1: `/next` is a command only when the message is exactly that token.
 *
 * "please explain /next" or "I ran /next yesterday" are questions, not
 * instructions to execute a task, so the match is anchored and the message must
 * contain nothing else.
 */
export function isNextCommand(text: string): boolean {
  return /^\/next$/i.test(text.trim());
}

/**
 * Read and parse PLAN.md from the workspace root.
 *
 * D1-R3: the *file* is validated against the workspace boundary, not just its
 * name. A symlink called `PLAN.md` would otherwise read anything on the box, and
 * a FIFO would block the request forever. Only a regular file inside the jail is
 * read, and the failure is a structured API error rather than a 500.
 */
export function readPlan(workspaceRoot: string): PlanSummary {
  const root = assertInsideWorkspaces(workspaceRoot);
  const planPath = path.join(root, 'PLAN.md');

  if (!fs.existsSync(planPath)) {
    return { has_plan_md: false, next_slice: null, completed_count: 0, total_count: 0 };
  }

  /**
   * D1-R3: the plan must stay inside *this repository*, not merely inside the
   * shared workspaces root. A link from one checkout to a sibling checkout would
   * otherwise let `/next` run another repository's task, and a link to `.env`
   * would read a protected file through the plan.
   */
  const realRoot = fs.realpathSync(root);
  const realPlan = fs.realpathSync(planPath);
  const relative = path.relative(realRoot, realPlan);

  if (relative.length === 0 || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new ApiError('SANDBOX_VIOLATION', 'PLAN.md resolves outside the repository root', {
      path: realPlan,
    });
  }

  // Reuses the tool jail's rule: `.git` and `.env` are never readable this way.
  assertNotProtected(realRoot, realPlan);

  let stats: fs.Stats;
  try {
    stats = fs.statSync(realPlan);
  } catch (error) {
    throw new ApiError('CONFLICT', 'PLAN.md could not be inspected', {
      cause: error instanceof Error ? error.message : 'unknown error',
    });
  }

  if (!stats.isFile()) {
    throw new ApiError('CONFLICT', 'PLAN.md at the workspace root is not a regular file');
  }

  if (stats.size > PLAN_MAX_BYTES) {
    throw new ApiError(
      'CONFLICT',
      `PLAN.md is larger than ${PLAN_MAX_BYTES / 1024} KB and was not read`,
      { size_bytes: stats.size },
    );
  }

  try {
    return parsePlan(fs.readFileSync(realPlan, 'utf8'));
  } catch (error) {
    throw new ApiError('CONFLICT', 'PLAN.md could not be read', {
      cause: error instanceof Error ? error.message : 'unknown error',
    });
  }
}
