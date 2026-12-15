/**
 * The environment handed to every child process the agent spawns — shell
 * commands and git alike.
 *
 * Only these reach a child. Everything else stays in the server process:
 * MOTHERSHIP_* secrets (the shell can read mothership.db and would decrypt every
 * stored key), NODE_ENV (a cloned repo's install would skip devDependencies),
 * PORT (collides with a dev server the agent starts), DATA_DIR, WORKSPACES_DIR
 * and WEB_DIST_DIR.
 *
 * Git runs repository hooks as the server user, so the git helpers use this too.
 */
const SHELL_ENV_ALLOWLIST = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TERM', 'TZ', 'CI'] as const;

/**
 * Package-manager caches live on a volume (`/cache`), and the agent's installs
 * are the only thing that uses them. They are not secrets, and without them the
 * work lands in `HOME=/tmp` — a tmpfs that is wiped on restart, so every run
 * re-downloads pnpm and every dependency.
 */
const CACHE_ENV_ALLOWLIST = [
  'COREPACK_HOME',
  'npm_config_cache',
  'PIP_CACHE_DIR',
  'XDG_CACHE_HOME',
] as const;

export function shellEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { GIT_TERMINAL_PROMPT: '0' };

  for (const key of [...SHELL_ENV_ALLOWLIST, ...CACHE_ENV_ALLOWLIST]) {
    const value = process.env[key];
    if (value) env[key] = value;
  }

  return env;
}
