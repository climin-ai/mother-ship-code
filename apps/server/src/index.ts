import { serve } from '@hono/node-server';
import fs from 'node:fs';
import { createApp } from './app.js';
import { config } from './config.js';
import { initDatabase } from './db/client.js';
import { runMigrations, seedDatabase } from './db/migrations.js';

/**
 * Boot sequence: validate env (config.ts) → open SQLite with WAL → apply
 * idempotent migrations → seed first-boot providers → serve.
 */
function bootstrap(): void {
  // Both volumes must exist before anything stats or clones into them.
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.workspacesDir, { recursive: true });

  const db = initDatabase();
  runMigrations(db);
  seedDatabase(db);

  const app = createApp();

  serve({ fetch: app.fetch, port: config.port, hostname: '0.0.0.0' }, (info) => {
    console.log(`Mothership Code API listening on http://0.0.0.0:${info.port}`);
    console.log(`  database   ${config.databasePath}`);
    console.log(`  workspaces ${config.workspacesDir}`);
  });
}

bootstrap();
