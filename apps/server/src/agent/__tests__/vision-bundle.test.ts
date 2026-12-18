import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import Database from 'better-sqlite3';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Production-bundle regression for inline vision attachments.
 *
 * Builds the real esbuild server bundle into a temp tree whose node_modules
 * contains only the two runtime externals (better-sqlite3 and sharp) and NO
 * resolvable undici. The old bundled failure (`Cannot find module 'undici'` in
 * `/app/dist/index.js`) is reproduced structurally here, so the fix must keep
 * image parts fully in-process.
 */
const SERVER_ROOT = path.resolve(import.meta.dirname, '../../..');
const ADMIN_PASSWORD = 'vision-bundle-admin-password';
const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

let tempRoot = '';
let bundleRoot = '';
let bundleEntry = '';
let server: ReturnType<typeof spawn> | undefined;
let serverPort = 0;
let serverBase = '';
let serverLogs = '';
let mockServer: http.Server | undefined;
let mockBaseUrl = '';
const providerRequests: Array<Record<string, unknown>> = [];

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = (probe.address() as AddressInfo).port;
      probe.close(() => resolve(port));
    });
  });
}

function sseChunk(delta: unknown, finishReason: string | null): string {
  return `data: ${JSON.stringify({
    id: 'chatcmpl-vision-bundle',
    object: 'chat.completion.chunk',
    created: 1_700_000_000,
    model: 'auto',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`;
}

function usageChunk(): string {
  return `data: ${JSON.stringify({
    id: 'chatcmpl-vision-bundle',
    object: 'chat.completion.chunk',
    created: 1_700_000_000,
    model: 'auto',
    choices: [],
    usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
  })}\n\n`;
}

async function startMockProvider(): Promise<void> {
  mockServer = http.createServer((request, response) => {
    if (!request.url?.endsWith('/chat/completions')) {
      request.resume();
      response.writeHead(404).end();
      return;
    }

    const chunks: Buffer[] = [];
    request.on('data', (piece: Buffer) => chunks.push(piece));
    request.on('end', () => {
      try {
        providerRequests.push(
          JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>,
        );
      } catch {
        providerRequests.push({});
      }

      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      response.write(sseChunk({ role: 'assistant', content: 'vision ok' }, null));
      response.write(sseChunk({}, 'stop'));
      response.write(usageChunk());
      response.end('data: [DONE]\n\n');
    });
  });

  await new Promise<void>((resolve, reject) => {
    mockServer?.once('error', reject);
    mockServer?.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (mockServer.address() as AddressInfo).port;
  mockBaseUrl = `http://127.0.0.1:${port}/v1`;
}

async function waitForHealth(): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (server && server.exitCode !== null) {
      throw new Error(`Bundled server exited early (${server.exitCode})\n${serverLogs}`);
    }
    try {
      const response = await fetch(`${serverBase}/healthz`);
      if (response.ok) return;
    } catch {
      // Server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Bundled server did not become healthy\n${serverLogs}`);
}

beforeAll(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mothership-vision-bundle-'));
  bundleRoot = path.join(tempRoot, 'server-bundle');
  const distDir = path.join(bundleRoot, 'dist');
  await fs.mkdir(distDir, { recursive: true });
  bundleEntry = path.join(distDir, 'index.js');

  await build({
    entryPoints: [path.join(SERVER_ROOT, 'src/index.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    sourcemap: false,
    outfile: bundleEntry,
    external: ['better-sqlite3', 'sharp'],
    banner: {
      js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
    },
    logLevel: 'silent',
  });

  // Match the production deploy layout: only runtime externals are resolvable
  // from the bundle; undici is intentionally absent.
  await fs.mkdir(path.join(bundleRoot, 'node_modules'), { recursive: true });
  const realBetterSqlite = await fs.realpath(
    path.join(SERVER_ROOT, 'node_modules', 'better-sqlite3'),
  );
  const realSharp = await fs.realpath(path.join(SERVER_ROOT, 'node_modules', 'sharp'));
  await fs.symlink(
    realBetterSqlite,
    path.join(bundleRoot, 'node_modules', 'better-sqlite3'),
    'dir',
  );
  await fs.symlink(realSharp, path.join(bundleRoot, 'node_modules', 'sharp'), 'dir');

  serverPort = await getFreePort();
  serverBase = `http://127.0.0.1:${serverPort}`;
  await startMockProvider();

  const childEnv = {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: bundleRoot,
    TMPDIR: tempRoot,
    NODE_ENV: 'production',
    MOTHERSHIP_DOMAIN: '127.0.0.1',
    MOTHERSHIP_ADMIN_PASSWORD: ADMIN_PASSWORD,
    MOTHERSHIP_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    MOTHERSHIP_JWT_SECRET: randomBytes(32).toString('hex'),
    PORT: String(serverPort),
    DATA_DIR: path.join(tempRoot, 'data'),
    WORKSPACES_DIR: path.join(tempRoot, 'workspaces'),
    WEB_DIST_DIR: path.join(tempRoot, 'web'),
    DEFAULT_PROVIDER_URL: mockBaseUrl,
    DEFAULT_MODEL: 'auto',
    RUN_COMMAND_ENABLED: 'false',
  };

  const probe = spawnSync(
    process.execPath,
    [
      '-e',
      `const { createRequire } = require('node:module'); const r = createRequire(${JSON.stringify(bundleEntry)}); try { r.resolve('undici'); process.exit(2); } catch { process.exit(0); }`,
    ],
    { cwd: bundleRoot, env: childEnv, encoding: 'utf8' },
  );
  expect(probe.status, probe.stderr).toBe(0);
  await expect(fs.access(path.join(bundleRoot, 'node_modules', 'undici'))).rejects.toThrow();

  const webDir = path.join(tempRoot, 'web');
  await fs.mkdir(webDir, { recursive: true });
  await fs.writeFile(path.join(webDir, 'index.html'), '<!doctype html><title>bundle</title>');

  server = spawn(process.execPath, [bundleEntry], {
    cwd: bundleRoot,
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout?.on('data', (chunk: Buffer) => {
    serverLogs += chunk.toString('utf8');
  });
  server.stderr?.on('data', (chunk: Buffer) => {
    serverLogs += chunk.toString('utf8');
  });

  await waitForHealth();
}, 60_000);

afterAll(async () => {
  if (server && server.exitCode === null) {
    server.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        server?.kill('SIGKILL');
        resolve();
      }, 3_000);
      server?.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  if (mockServer) {
    await new Promise<void>((resolve) => mockServer?.close(() => resolve()));
  }
  if (tempRoot) {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

describe('bundled server vision attachment regression', () => {
  it('completes a vision chat turn without undici and forwards the normalized PNG inline', async () => {
    const login = await fetch(`${serverBase}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: serverBase },
      body: JSON.stringify({ password: ADMIN_PASSWORD }),
    });
    expect(login.status).toBe(200);
    const setCookie = login.headers.get('set-cookie') ?? '';
    const cookie = setCookie.split(';')[0] ?? '';
    expect(cookie).toContain('mothership_session=');

    const workspaceId = randomUUID();
    const slug = 'vision-bundle-demo';
    const localPath = path.join(tempRoot, 'workspaces', slug);
    await fs.mkdir(localPath, { recursive: true });

    const db = new Database(path.join(tempRoot, 'data', 'mothership.db'));
    try {
      db.prepare(
        `INSERT INTO workspaces
             (id, name, slug, repo_url, default_branch, local_path,
              github_pat_encrypted, default_permission_mode, has_plan_md, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'main', ?, NULL, 'workspace_jail', 0,
                   strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
                   strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
      ).run(
        workspaceId,
        'vision-bundle-demo',
        slug,
        'https://github.com/climin-ai/vision-bundle-demo',
        localPath,
      );

      const sessionResponse = await fetch(`${serverBase}/api/v1/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: serverBase, cookie },
        body: JSON.stringify({
          workspace_id: workspaceId,
          kind: 'code',
          provider_id: 'prov_fireworks',
          model_id: 'auto',
          mode: 'build',
          reasoning_effort: 'max',
          permission_mode: 'workspace_jail',
        }),
      });
      expect(sessionResponse.status).toBe(201);
      const session = (await sessionResponse.json()) as { id: string };

      const form = new FormData();
      form.set('file', new File([new Uint8Array(PNG_1x1)], 'shot.png', { type: 'image/png' }));
      const uploadResponse = await fetch(
        `${serverBase}/api/v1/sessions/${session.id}/attachments`,
        {
          method: 'POST',
          headers: { origin: serverBase, cookie },
          body: form,
        },
      );
      expect(uploadResponse.status).toBe(201);
      const attachment = (await uploadResponse.json()) as { id: string };

      const rawResponse = await fetch(`${serverBase}/api/v1/attachments/${attachment.id}/raw`, {
        headers: { cookie },
      });
      expect(rawResponse.status).toBe(200);
      const normalizedBytes = Buffer.from(await rawResponse.arrayBuffer());
      expect(
        normalizedBytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
      ).toBe(true);

      providerRequests.length = 0;
      const chatResponse = await fetch(`${serverBase}/api/v1/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: serverBase, cookie },
        body: JSON.stringify({
          session_id: session.id,
          workspace_id: workspaceId,
          provider_id: 'prov_fireworks',
          model_id: 'auto',
          mode: 'build',
          permission_mode: 'workspace_jail',
          reasoning_effort: 'max',
          messages: [
            {
              id: randomUUID(),
              role: 'user',
              parts: [
                { type: 'text', text: 'what is in this screenshot?' },
                { type: 'data-attachment', data: { id: attachment.id } },
              ],
            },
          ],
        }),
      });

      expect(chatResponse.status).toBe(200);
      const streamText = await chatResponse.text();
      expect(streamText).not.toContain('AI_DownloadError');
      expect(streamText).not.toContain("Cannot find module 'undici'");
      expect(streamText).toContain('vision ok');

      expect(providerRequests.length).toBeGreaterThanOrEqual(1);
      const requestBody = providerRequests.at(-1)!;
      const messages = requestBody.messages as Array<{ role: string; content: unknown }>;
      const user = [...messages].reverse().find((message) => message.role === 'user');
      expect(Array.isArray(user?.content)).toBe(true);
      const imagePart = (
        user?.content as Array<{ type?: string; image_url?: { url?: string } }>
      ).find((part) => part.type === 'image_url');
      expect(imagePart).toBeTruthy();
      const imageUrl = imagePart?.image_url?.url ?? '';
      expect(imageUrl.startsWith('data:image/png;base64,')).toBe(true);
      expect(imageUrl.slice('data:image/png;base64,'.length)).toBe(
        normalizedBytes.toString('base64'),
      );
    } finally {
      db.close();
    }
  }, 60_000);
});
