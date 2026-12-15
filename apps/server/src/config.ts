import path from 'node:path';
import { z } from 'zod';

/**
 * Fail-fast environment validation (docs/AUTH_SECURITY.md §6).
 *
 * The server must never boot with a missing or weak secret: every credential it
 * stores (provider API keys, GitHub PATs) is encrypted with
 * MOTHERSHIP_ENCRYPTION_KEY, and every session cookie is signed with
 * MOTHERSHIP_JWT_SECRET.
 */
const HEX_32_BYTES = /^[0-9a-f]{64}$/i;

const hexKey = (label: string) =>
  z
    .string()
    .trim()
    .regex(HEX_32_BYTES, `${label} must be 32 random bytes encoded as 64 hex characters`);

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  MOTHERSHIP_DOMAIN: z.string().trim().min(1).default('localhost'),
  MOTHERSHIP_ADMIN_PASSWORD: z
    .string()
    .min(8, 'MOTHERSHIP_ADMIN_PASSWORD must be at least 8 characters'),
  MOTHERSHIP_ENCRYPTION_KEY: hexKey('MOTHERSHIP_ENCRYPTION_KEY'),
  MOTHERSHIP_JWT_SECRET: hexKey('MOTHERSHIP_JWT_SECRET'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATA_DIR: z.string().trim().min(1).default('/app/data'),
  WORKSPACES_DIR: z.string().trim().min(1).default('/workspaces'),
  /**
   * Built SPA directory. Set in production (the container points at /app/web);
   * left unset in development, where Vite serves the app instead.
   */
  WEB_DIST_DIR: z.string().trim().optional(),
  DEFAULT_PROVIDER_URL: z.string().trim().url().default('https://api.fireworks.ai/inference/v1'),
  DEFAULT_MODEL: z.string().trim().min(1).default('accounts/fireworks/models/deepseek-v3p1'),
});

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  isProduction: boolean;
  domain: string;
  adminPassword: string;
  encryptionKeyHex: string;
  jwtSecretHex: string;
  port: number;
  /** Absolute path of the SQLite directory. */
  dataDir: string;
  /** Absolute path of the cloned-repository root. */
  workspacesDir: string;
  /** Absolute path of the built SPA, or null when Vite is serving the app. */
  webDistDir: string | null;
  /** Absolute path of the SQLite database file. */
  databasePath: string;
  defaultProviderUrl: string;
  defaultModel: string;
}

export const SESSION_COOKIE_NAME = 'mothership_session';

function loadConfig(): AppConfig {
  const parsed = schema.safeParse(process.env);

  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    console.error(
      `\nMothership Code cannot start — invalid environment.\n${issues}\n\n` +
        'Copy .env.example to .env and fill in the required values.\n',
    );
    process.exit(1);
  }

  const env = parsed.data;
  const dataDir = path.resolve(env.DATA_DIR);
  const workspacesDir = path.resolve(env.WORKSPACES_DIR);
  const webDistDir = env.WEB_DIST_DIR ? path.resolve(env.WEB_DIST_DIR) : null;

  return {
    nodeEnv: env.NODE_ENV,
    isProduction: env.NODE_ENV === 'production',
    domain: env.MOTHERSHIP_DOMAIN,
    adminPassword: env.MOTHERSHIP_ADMIN_PASSWORD,
    encryptionKeyHex: env.MOTHERSHIP_ENCRYPTION_KEY.toLowerCase(),
    jwtSecretHex: env.MOTHERSHIP_JWT_SECRET.toLowerCase(),
    port: env.PORT,
    dataDir,
    workspacesDir,
    webDistDir,
    databasePath: path.join(dataDir, 'mothership.db'),
    defaultProviderUrl: env.DEFAULT_PROVIDER_URL,
    defaultModel: env.DEFAULT_MODEL,
  };
}

export const config: AppConfig = loadConfig();

/**
 * A1: `config` now holds these values, so remove them from the process
 * environment. The agent's shell inherits `process.env`, runs as the server user
 * and can read `mothership.db`; an exposed encryption key or JWT secret would let
 * it decrypt every stored API key and forge an admin cookie (PRD.md §4).
 */
delete process.env.MOTHERSHIP_ADMIN_PASSWORD;
delete process.env.MOTHERSHIP_ENCRYPTION_KEY;
delete process.env.MOTHERSHIP_JWT_SECRET;
