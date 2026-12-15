import fs from 'node:fs';
import Database from 'better-sqlite3';
import { config } from '../config.js';

export type Db = Database.Database;

let connection: Db | null = null;

/**
 * Open (or create) the SQLite database and apply the pragmas required by
 * docs/DATABASE.md §1.
 *
 * WAL lets the streaming agent write while the sidebar and telemetry read, and
 * `busy_timeout` absorbs the brief lock contention that remains instead of
 * throwing SQLITE_BUSY mid-run.
 */
export function initDatabase(): Db {
  if (connection) return connection;

  fs.mkdirSync(config.dataDir, { recursive: true });

  const db = new Database(config.databasePath);

  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');
  db.pragma('synchronous = NORMAL');

  connection = db;
  return db;
}

/** The live connection. Throws if called before `initDatabase()`. */
export function getDb(): Db {
  if (!connection) {
    throw new Error('Database is not initialised — call initDatabase() during boot.');
  }
  return connection;
}

export function closeDatabase(): void {
  connection?.close();
  connection = null;
}
