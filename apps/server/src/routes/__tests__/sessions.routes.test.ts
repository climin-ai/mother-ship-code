import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiError } from '@mothership/shared';
import { issueSessionToken } from '../../auth/middleware.js';
import { config, SESSION_COOKIE_NAME } from '../../config.js';
import { getDb, initDatabase } from '../../db/client.js';
import { runMigrations, seedDatabase } from '../../db/migrations.js';
import { insertMessage, insertSession, insertWorkspace } from '../../db/queries.js';
import { createSessionRoutes, sanitizeExportSessionId } from '../sessions.routes.js';

let app: Hono;
let cookie = '';
let workspaceId = '';
let normalSessionId = '';
let hostileSessionId = '';
let tempRoot = '';

async function api(pathname: string): Promise<Response> {
  return await app.request(`http://mothership.test${pathname}`, {
    headers: { cookie, host: 'mothership.test' },
  });
}

beforeAll(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mothership-sessions-routes-'));
  config.dataDir = path.join(tempRoot, 'data');
  config.workspacesDir = path.join(tempRoot, 'workspaces');
  await fs.mkdir(config.dataDir, { recursive: true });
  await fs.mkdir(config.workspacesDir, { recursive: true });
  config.databasePath = path.join(config.dataDir, 'mothership.db');

  const db = initDatabase();
  runMigrations(db);
  seedDatabase(db);
  getDb();

  workspaceId = randomUUID();
  insertWorkspace({
    id: workspaceId,
    name: 'sessions-routes',
    slug: 'sessions-routes',
    repo_url: 'https://github.com/fixture/sessions-routes',
    default_branch: 'main',
    local_path: path.join(config.workspacesDir, 'sessions-routes'),
    github_pat_encrypted: null,
    default_permission_mode: 'workspace_jail',
    has_plan_md: false,
  });

  normalSessionId = randomUUID();
  hostileSessionId = 'bad"id;evil=1\r\nX-Injected: yes\\../x';
  for (const id of [normalSessionId, hostileSessionId]) {
    insertSession({
      id,
      workspace_id: workspaceId,
      kind: 'code',
      provider_id: 'prov_fireworks',
      title: 'export test',
      model_id: 'accounts/fireworks/models/deepseek-v3p1',
      mode: 'build',
      reasoning_effort: 'max',
      permission_mode: 'workspace_jail',
    });
  }

  cookie = `${SESSION_COOKIE_NAME}=${await issueSessionToken()}`;

  app = new Hono();
  app.onError((error, c) => {
    if (error instanceof ApiError) return c.json(error.toBody(), error.status as 400);
    return c.json({ error: { code: 'INTERNAL_ERROR', message: 'Unexpected' } }, 500);
  });
  app.route('/api/v1/sessions', createSessionRoutes());
});

afterAll(async () => {
  await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
});

describe('Security B3 session export header sanitization', () => {
  it('preserves the documented Content-Disposition for normal session ids', async () => {
    const response = await api(`/api/v1/sessions/${normalSessionId}/export`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toBe(
      `attachment; filename="session-${normalSessionId}.json"`,
    );
    await expect(response.json()).resolves.toMatchObject({
      session: { id: normalSessionId },
    });
  });

  it('sanitizes hostile session ids so no quote/CRLF/separator/semicolon enters the header', async () => {
    const response = await api(`/api/v1/sessions/${encodeURIComponent(hostileSessionId)}/export`);
    expect(response.status).toBe(200);
    const disposition = response.headers.get('content-disposition') ?? '';
    expect(disposition).toMatch(/^attachment; filename="session-[A-Za-z0-9_-]+\.json"$/);
    expect(disposition).not.toContain('\r');
    expect(disposition).not.toContain('\n');
    expect(disposition).not.toContain(';evil');
    expect(disposition).not.toContain('\r\nX-Injected');
    expect(disposition).not.toContain('\nX-Injected');
    expect(disposition).not.toContain('"bad');
    expect(disposition).not.toContain('..');
    expect(disposition).not.toContain('/');
    expect(disposition).not.toContain('\\');
  });

  it('sanitizes the helper allowlist directly', () => {
    expect(sanitizeExportSessionId('abc"DEF;../\\\r\n')).toBe('abc_DEF_______');
    expect(sanitizeExportSessionId('')).toBe('session');
    expect(sanitizeExportSessionId('x'.repeat(300)).length).toBe(128);
  });
});

describe('GET /api/v1/sessions/:id optional message pagination', () => {
  it('pages backward with limit/before while keeping chronological order and full default', async () => {
    const pagedSessionId = randomUUID();
    insertSession({
      id: pagedSessionId,
      workspace_id: workspaceId,
      kind: 'code',
      provider_id: 'prov_fireworks',
      title: 'pagination test',
      model_id: 'accounts/fireworks/models/deepseek-v3p1',
      mode: 'build',
      reasoning_effort: 'max',
      permission_mode: 'workspace_jail',
    });

    const ids: string[] = [];
    for (let i = 1; i <= 5; i += 1) {
      const id = `msg-${i}-${randomUUID()}`;
      ids.push(id);
      insertMessage({
        id,
        session_id: pagedSessionId,
        role: i % 2 === 1 ? 'user' : 'assistant',
        content: `message ${i}`,
        parts_json: null,
      });
    }

    // Default (no params) keeps all 5 messages in chronological order.
    const fullRes = await api(`/api/v1/sessions/${pagedSessionId}`);
    expect(fullRes.status).toBe(200);
    const full = (await fullRes.json()) as {
      messages: Array<{ id: string }>;
      messages_has_more?: boolean;
    };
    expect(full.messages.map((m) => m.id)).toEqual(ids);
    expect(full.messages_has_more).toBeUndefined();

    // Latest 2 messages.
    const page1Res = await api(`/api/v1/sessions/${pagedSessionId}?limit=2`);
    expect(page1Res.status).toBe(200);
    const page1 = (await page1Res.json()) as {
      messages: Array<{ id: string }>;
      messages_has_more: boolean;
      messages_next_before: string | null;
    };
    expect(page1.messages.map((m) => m.id)).toEqual(ids.slice(3, 5));
    expect(page1.messages_has_more).toBe(true);
    expect(page1.messages_next_before).toBe(ids[3]);

    // Previous 2 messages using cursor.
    const page2Res = await api(
      `/api/v1/sessions/${pagedSessionId}?limit=2&before=${encodeURIComponent(page1.messages_next_before!)}`,
    );
    expect(page2Res.status).toBe(200);
    const page2 = (await page2Res.json()) as {
      messages: Array<{ id: string }>;
      messages_has_more: boolean;
      messages_next_before: string | null;
    };
    expect(page2.messages.map((m) => m.id)).toEqual(ids.slice(1, 3));
    expect(page2.messages_has_more).toBe(true);
    expect(page2.messages_next_before).toBe(ids[1]);

    // Final page.
    const page3Res = await api(
      `/api/v1/sessions/${pagedSessionId}?limit=2&before=${encodeURIComponent(page2.messages_next_before!)}`,
    );
    expect(page3Res.status).toBe(200);
    const page3 = (await page3Res.json()) as {
      messages: Array<{ id: string }>;
      messages_has_more: boolean;
      messages_next_before: string | null;
    };
    expect(page3.messages.map((m) => m.id)).toEqual(ids.slice(0, 1));
    expect(page3.messages_has_more).toBe(false);
    expect(page3.messages_next_before).toBeNull();

    // Validation errors on bad limit / unknown cursor.
    expect((await api(`/api/v1/sessions/${pagedSessionId}?limit=0`)).status).toBe(400);
    expect((await api(`/api/v1/sessions/${pagedSessionId}?limit=501`)).status).toBe(400);
    expect((await api(`/api/v1/sessions/${pagedSessionId}?before=missing-id`)).status).toBe(400);
  });
});
