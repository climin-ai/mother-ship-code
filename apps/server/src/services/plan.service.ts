import fs from 'node:fs';
import path from 'node:path';
import { ApiError, type PlanSlice, type PlanSummary } from '@mothership/shared';
import { assertNotProtected } from '../agent/tools/sandbox.js';
import { assertInsideWorkspaces } from './git.service.js';

/**
 * `/next` PLAN.md parser (PLAN.md §3.2, docs/FEATURES.md Feature 6).
 *
 * A slice is one `- [ ] **Title**` task under a `## Phase` heading. Its
 * verification command is the first backticked command in the `**Verify:**`
 * line that follows it.
 */
interface ParsedTask {
  phase: string;
  title: string;
  verifyCommand?: string;
  done: boolean;
}

const TASK_PATTERN = /^-\s*\[( |x|X)\]\s*\*\*(.+?)\*\*\s*$/;
const PHASE_PATTERN = /^##\s+(.+?)\s*$/;
const VERIFY_PATTERN = /\*\*Verify:\*\*\s*(.+)$/;

/**
 * Extract the verification command from a `**Verify:**` line.
 *
 * Not every backticked token is a command — "click `Commit & Open PR`" would
 * otherwise be reported as one. Only a token that starts with a known runner is
 * accepted; when there is none, the slice simply has no declared command, and
 * the system prompt says so rather than inventing a step.
 */
const COMMAND_PREFIX =
  /^(pnpm|npm|yarn|bun|npx|node|cargo|go|python3?|pytest|make|docker|bash|sh|deno)\b/;

function extractVerifyCommand(line: string): string | undefined {
  const match = VERIFY_PATTERN.exec(line);
  if (!match?.[1]) return undefined;

  const body = match[1].trim();
  const backticked = [...body.matchAll(/`([^`]+)`/g)].map((entry) => entry[1]?.trim() ?? '');

  const command = backticked.find((candidate) => COMMAND_PREFIX.test(candidate));
  if (command) return command;

  // An unbackticked verify line may still be a bare command.
  if (backticked.length === 0 && COMMAND_PREFIX.test(body)) return body;

  return undefined;
}

export function parsePlan(content: string): PlanSummary {
  const lines = content.split('\n');
  const tasks: ParsedTask[] = [];

  let phase = 'Unphased';
  let current: ParsedTask | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();

    const phaseMatch = PHASE_PATTERN.exec(line);
    if (phaseMatch?.[1]) {
      phase = phaseMatch[1].trim();
      current = null;
      continue;
    }

    const taskMatch = TASK_PATTERN.exec(line);
    if (taskMatch?.[1] !== undefined && taskMatch[2]) {
      current = {
        phase,
        title: taskMatch[2].trim(),
        done: taskMatch[1].toLowerCase() === 'x',
      };
      tasks.push(current);
      continue;
    }

    // A Verify line belongs to the task immediately above it.
    if (current && !current.verifyCommand && VERIFY_PATTERN.test(line)) {
      const command = extractVerifyCommand(line);
      if (command) current.verifyCommand = command;
    }
  }

  const completed = tasks.filter((task) => task.done).length;
  const next = tasks.find((task) => !task.done) ?? null;

  const nextSlice: PlanSlice | null = next
    ? {
        phase: next.phase,
        title: next.title,
        ...(next.verifyCommand ? { verify_command: next.verifyCommand } : {}),
      }
    : null;

  return {
    has_plan_md: tasks.length > 0,
    next_slice: nextSlice,
    completed_count: completed,
    total_count: tasks.length,
  };
}

/**
 * D1: `/next` is a command only when the message is exactly that token.
 *
 * "please explain /next" and "I ran /next yesterday" are questions, not
 * instructions to execute a task, so the match is anchored and the message must
 * contain nothing else.
 */
export function isNextCommand(text: string): boolean {
  return /^\/next$/i.test(text.trim());
}

/** A plan larger than this is refused rather than read into memory. */
const PLAN_MAX_BYTES = 1024 * 1024;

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
