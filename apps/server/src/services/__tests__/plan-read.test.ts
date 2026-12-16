import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiError } from '@mothership/shared';
import { config } from '../../config.js';
import { readPlan } from '../plan.service.js';
import { detectPlanMd } from '../git.service.js';

/**
 * D1-R3: `PLAN.md` is read from a repository the model may have written to, so
 * the *file* must be validated against the workspace boundary — a symlink named
 * PLAN.md or a directory would otherwise escape the jail or hang the request.
 */
const PLAN = ['# PLAN', '', '## Phase 1: Demo', '', '- [ ] **T-ONE Do the thing**', ''].join('\n');

let workspace: string;
let outside: string;

beforeAll(async () => {
  workspace = path.join(config.workspacesDir, 'r3-workspace');
  outside = await fs.mkdtemp(path.join(os.tmpdir(), 'r3-outside-'));

  await fs.mkdir(workspace, { recursive: true });
  await fs.writeFile(path.join(outside, 'secret.md'), PLAN);
});

afterAll(async () => {
  await fs.rm(workspace, { recursive: true, force: true });
  await fs.rm(outside, { recursive: true, force: true });
});

describe('readPlan — boundary enforcement', () => {
  it('reads a valid plan inside the workspace', async () => {
    await fs.writeFile(path.join(workspace, 'PLAN.md'), PLAN);

    const summary = readPlan(workspace);

    expect(summary.has_plan_md).toBe(true);
    expect(summary.next_slice?.title).toBe('T-ONE Do the thing');
  });

  it('reports a missing plan without throwing', async () => {
    await fs.rm(path.join(workspace, 'PLAN.md'), { force: true });

    const summary = readPlan(workspace);

    expect(summary).toEqual({
      has_plan_md: false,
      next_slice: null,
      completed_count: 0,
      total_count: 0,
    });
  });

  it('reports a PLAN.md with no runnable tasks as not a plan', async () => {
    await fs.writeFile(
      path.join(workspace, 'PLAN.md'),
      ['# PLAN', '', '| Task | Owner |', '| --- | --- |', '| Docs | Team |', ''].join('\n'),
    );

    const summary = readPlan(workspace);

    expect(summary.has_plan_md).toBe(false);
    expect(summary.total_count).toBe(0);
    expect(summary.next_slice).toBeNull();
  });

  it('detectPlanMd only accepts runnable - [ ] / - [x] slices', async () => {
    await fs.writeFile(
      path.join(workspace, 'PLAN.md'),
      ['# PLAN', '', '| Task | Owner |', '| --- | --- |', '| Docs | Team |', ''].join('\n'),
    );
    expect(detectPlanMd(workspace)).toBe(false);

    await fs.writeFile(path.join(workspace, 'PLAN.md'), PLAN);
    expect(detectPlanMd(workspace)).toBe(true);

    await fs.rm(path.join(workspace, 'PLAN.md'), { force: true });
    expect(detectPlanMd(workspace)).toBe(false);
  });

  it('refuses a PLAN.md symlink that points outside the workspace', async () => {
    await fs.rm(path.join(workspace, 'PLAN.md'), { force: true });
    await fs.symlink(path.join(outside, 'secret.md'), path.join(workspace, 'PLAN.md'));

    expect(() => readPlan(workspace)).toThrow(ApiError);
    await fs.rm(path.join(workspace, 'PLAN.md'), { force: true });
  });

  it('allows a PLAN.md symlink that stays inside the workspace', async () => {
    await fs.writeFile(path.join(workspace, 'plan-real.md'), PLAN);
    await fs.rm(path.join(workspace, 'PLAN.md'), { force: true });
    await fs.symlink(path.join(workspace, 'plan-real.md'), path.join(workspace, 'PLAN.md'));

    expect(readPlan(workspace).next_slice?.title).toBe('T-ONE Do the thing');
    await fs.rm(path.join(workspace, 'PLAN.md'), { force: true });
    await fs.rm(path.join(workspace, 'plan-real.md'), { force: true });
  });

  it('refuses a PLAN.md symlink into a sibling repository', async () => {
    // Both roots sit under WORKSPACES_DIR, so the shared-root check passes; only
    // the per-repository boundary stops another checkout's plan from running.
    const sibling = path.join(config.workspacesDir, 'r3-sibling');
    await fs.mkdir(sibling, { recursive: true });
    await fs.writeFile(path.join(sibling, 'PLAN.md'), PLAN);

    await fs.rm(path.join(workspace, 'PLAN.md'), { force: true });
    await fs.symlink(path.join(sibling, 'PLAN.md'), path.join(workspace, 'PLAN.md'));

    expect(() => readPlan(workspace)).toThrow(/outside the repository root/);

    await fs.rm(path.join(workspace, 'PLAN.md'), { force: true });
    await fs.rm(sibling, { recursive: true, force: true });
  });

  it('refuses a PLAN.md symlink to a protected file in the same repository', async () => {
    await fs.writeFile(path.join(workspace, '.env'), 'SECRET=1\n');
    await fs.rm(path.join(workspace, 'PLAN.md'), { force: true });
    await fs.symlink(path.join(workspace, '.env'), path.join(workspace, 'PLAN.md'));

    expect(() => readPlan(workspace)).toThrow(ApiError);

    await fs.rm(path.join(workspace, 'PLAN.md'), { force: true });
    await fs.rm(path.join(workspace, '.env'), { force: true });
  });

  it('refuses a PLAN.md that is a directory', async () => {
    await fs.rm(path.join(workspace, 'PLAN.md'), { force: true });
    await fs.mkdir(path.join(workspace, 'PLAN.md'));

    expect(() => readPlan(workspace)).toThrow(/not a regular file/);
    await fs.rm(path.join(workspace, 'PLAN.md'), { recursive: true, force: true });
  });

  it('refuses an oversized PLAN.md instead of reading it', async () => {
    await fs.writeFile(path.join(workspace, 'PLAN.md'), 'x'.repeat(1024 * 1024 + 1));

    expect(() => readPlan(workspace)).toThrow(/larger than/);
    await fs.rm(path.join(workspace, 'PLAN.md'), { force: true });
  });
});
