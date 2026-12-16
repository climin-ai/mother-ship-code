import { serve } from '@hono/node-server';
import fs from 'node:fs';
import { createApp } from './app.js';
import { config } from './config.js';
import { initDatabase } from './db/client.js';
import { runMigrations, seedDatabase } from './db/migrations.js';
import { failInterruptedRuns } from './db/queries.js';
import {
  recoverInterruptedAttachments,
  runAttachmentLifecycleSweep,
} from './services/attachments.service.js';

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

  // Any run still marked `running` here died with the previous process.
  const interrupted = failInterruptedRuns();
  if (interrupted > 0) {
    console.warn(`  closed ${interrupted} interrupted run(s)`);
  }

  /**
   * F7: attachment lifecycle. On boot, anything still `processing` died with the
   * previous process — mark it failed and drop its partial files. Then sweep
   * hourly: timed-out processing rows, unreferenced uploads older than 24 hours,
   * and orphaned directories. `.unref()` keeps the timer off the shutdown path.
   */
  void recoverInterruptedAttachments()
    .then((recovered) => {
      if (recovered > 0) console.warn(`  closed ${recovered} interrupted attachment(s)`);
    })
    .catch(() => undefined);

  const sweepTimer = setInterval(
    () => {
      void runAttachmentLifecycleSweep().catch(() => undefined);
    },
    60 * 60 * 1000,
  );
  sweepTimer.unref();

  const app = createApp();

  serve({ fetch: app.fetch, port: config.port, hostname: '0.0.0.0' }, (info) => {
    console.log(`Mothership Code API listening on http://0.0.0.0:${info.port}`);
    console.log(`  database   ${config.databasePath}`);
    console.log(`  workspaces ${config.workspacesDir}`);
  });
}

bootstrap();
