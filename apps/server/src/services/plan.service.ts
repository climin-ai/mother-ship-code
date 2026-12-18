import type { PlanSummary } from '@mothership/shared';
import { readPlanFileSync } from './read-containment.js';
import { parsePlan } from './plan-parser.js';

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
export function readPlan(workspaceRoot: string, workspaceSlug?: string): PlanSummary {
  const plan = readPlanFileSync(workspaceRoot, workspaceSlug);
  if (!plan.present) {
    return { has_plan_md: false, next_slice: null, completed_count: 0, total_count: 0 };
  }
  return parsePlan(plan.content);
}
