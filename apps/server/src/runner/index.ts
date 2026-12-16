import http from 'node:http';
import { createRunnerHandler, parseRunnerConfig } from './server.js';

/**
 * Phase C2 — isolated runner entrypoint.
 *
 * Reads only RUNNER_PORT, RUNNER_SHARED_SECRET, WORKSPACES_DIR and
 * RUNNER_SANDBOX, wipes the shared secret from process.env immediately, then
 * serves /health and authenticated /exec on the internal Compose network.
 */
const config = parseRunnerConfig(process.env);
delete process.env.RUNNER_SHARED_SECRET;

const server = http.createServer(
  createRunnerHandler({
    sharedSecret: config.sharedSecret,
    workspacesDir: config.workspacesDir,
    sandbox: config.sandbox,
  }),
);

server.listen(config.port, '0.0.0.0', () => {
  console.log(`Mothership runner listening on http://0.0.0.0:${config.port}`);
  console.log(`  workspaces ${config.workspacesDir}`);
  console.log(`  sandbox    ${config.sandbox}`);
  console.log(`  auth       ${config.sharedSecret ? 'configured' : 'not configured'}`);
});

const shutdown = (): void => {
  server.close(() => process.exit(0));
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
