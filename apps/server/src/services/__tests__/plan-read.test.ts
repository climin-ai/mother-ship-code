import { execFileSync } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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

describe('B2 PLAN.md read containment', () => {
  const O = fsSync.constants;

  it('refuses FIFO PLAN.md without blocking in readPlan and detectPlanMd', async () => {
    const planPath = path.join(workspace, 'PLAN.md');
    await fs.rm(planPath, { force: true });
    execFileSync('mkfifo', [planPath]);
    try {
      const started = Date.now();
      expect(() => readPlan(workspace)).toThrow(/not a regular file/);
      expect(Date.now() - started).toBeLessThan(2_000);
      expect(detectPlanMd(workspace)).toBe(false);
    } finally {
      await fs.unlink(planPath).catch(() => undefined);
    }
  });

  it('applies the same protected and workspace-root boundaries in detectPlanMd', async () => {
    const planPath = path.join(workspace, 'PLAN.md');
    const realPlan = path.join(workspace, 'plan-real.md');
    const sibling = path.join(config.workspacesDir, 'b2-r3-sibling');
    const symlinkRoot = path.join(config.workspacesDir, 'b2-r3-symlink-root');

    await fs.rm(planPath, { force: true });
    await fs.writeFile(realPlan, PLAN);
    await fs.symlink(realPlan, planPath);
    expect(readPlan(workspace).next_slice?.title).toBe('T-ONE Do the thing');
    expect(detectPlanMd(workspace)).toBe(true);
    await fs.unlink(planPath);

    await fs.symlink(path.join(outside, 'secret.md'), planPath);
    expect(() => readPlan(workspace)).toThrow(ApiError);
    expect(detectPlanMd(workspace)).toBe(false);
    await fs.unlink(planPath);

    await fs.mkdir(sibling, { recursive: true });
    await fs.writeFile(path.join(sibling, 'PLAN.md'), PLAN);
    await fs.symlink(path.join(sibling, 'PLAN.md'), planPath);
    expect(() => readPlan(workspace)).toThrow(/outside the repository root/);
    expect(detectPlanMd(workspace)).toBe(false);
    await fs.unlink(planPath);

    await fs.writeFile(path.join(workspace, '.env'), 'SECRET=1\n');
    await fs.symlink(path.join(workspace, '.env'), planPath);
    expect(() => readPlan(workspace)).toThrow(ApiError);
    expect(detectPlanMd(workspace)).toBe(false);
    await fs.unlink(planPath);
    await fs.rm(path.join(workspace, '.env'), { force: true });

    await fs.symlink(sibling, symlinkRoot);
    try {
      expect(() => readPlan(symlinkRoot)).toThrow(ApiError);
      expect(detectPlanMd(symlinkRoot)).toBe(false);
    } finally {
      await fs.unlink(symlinkRoot).catch(() => undefined);
    }

    await fs.rm(realPlan, { force: true });
    await fs.rm(sibling, { recursive: true, force: true });
  });

  it('refuses a symlink swapped into readPlan between lstat and openSync', async () => {
    const planPath = path.join(workspace, 'PLAN.md');
    const backup = path.join(workspace, 'PLAN-original.md');
    await fs.rm(planPath, { force: true });
    await fs.writeFile(planPath, PLAN);

    const originalOpenSync = fsSync.openSync.bind(fsSync);
    let triggered = false;
    const spy = vi.spyOn(fsSync, 'openSync').mockImplementation(((...args: unknown[]) => {
      const file = args[0];
      const flags = args[1];
      if (
        !triggered &&
        String(file) === planPath &&
        typeof flags === 'number' &&
        (flags & (O.O_NOFOLLOW ?? 0)) !== 0
      ) {
        triggered = true;
        fsSync.renameSync(planPath, backup);
        fsSync.symlinkSync(path.join(outside, 'secret.md'), planPath);
      }
      return (originalOpenSync as (...input: unknown[]) => number)(...args);
    }) as unknown as typeof fsSync.openSync);

    try {
      const error = (() => {
        try {
          readPlan(workspace);
          return null;
        } catch (caught) {
          return caught;
        }
      })();
      expect(triggered).toBe(true);
      expect(error).toMatchObject({ code: 'SANDBOX_VIOLATION' });
      const value = error as { message?: string; details?: unknown };
      const serialized = JSON.stringify({ message: value.message, details: value.details });
      expect(serialized).not.toContain(workspace);
      expect(serialized).not.toContain(outside);
      expect(serialized).not.toContain(config.workspacesDir);
      expect(await fs.readFile(backup, 'utf8')).toBe(PLAN);
      expect(await fs.readFile(path.join(outside, 'secret.md'), 'utf8')).toBe(PLAN);
    } finally {
      spy.mockRestore();
      await fs.unlink(planPath).catch(() => undefined);
      await fs.unlink(backup).catch(() => undefined);
    }
  });

  it('refuses a FIFO swapped into readPlan between lstat and openSync without blocking', async () => {
    const planPath = path.join(workspace, 'PLAN.md');
    const backup = path.join(workspace, 'PLAN-fifo-original.md');
    await fs.rm(planPath, { force: true });
    await fs.writeFile(planPath, PLAN);

    const originalOpenSync = fsSync.openSync.bind(fsSync);
    let triggered = false;
    const spy = vi.spyOn(fsSync, 'openSync').mockImplementation(((...args: unknown[]) => {
      const file = args[0];
      const flags = args[1];
      if (
        !triggered &&
        String(file) === planPath &&
        typeof flags === 'number' &&
        (flags & (O.O_NOFOLLOW ?? 0)) !== 0
      ) {
        triggered = true;
        fsSync.renameSync(planPath, backup);
        execFileSync('mkfifo', [planPath]);
      }
      return (originalOpenSync as (...input: unknown[]) => number)(...args);
    }) as unknown as typeof fsSync.openSync);

    try {
      const started = Date.now();
      expect(() => readPlan(workspace)).toThrow(/not a regular file/);
      expect(Date.now() - started).toBeLessThan(2_000);
      expect(triggered).toBe(true);
      expect(await fs.readFile(backup, 'utf8')).toBe(PLAN);
    } finally {
      spy.mockRestore();
      await fs.unlink(planPath).catch(() => undefined);
      await fs.unlink(backup).catch(() => undefined);
    }
  });
});
