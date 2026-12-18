import { config } from '../config.js';

/**
 * F7 — log hygiene.
 *
 * An error object can carry the request that caused it: an attachment's text, a
 * base64 image payload, or an absolute `${DATA_DIR}` path. None of that may
 * reach `console.*`. This redacts the three classes that matter and caps the
 * length, so a log line stays useful without leaking content.
 */
export function redactForLog(value: unknown): string {
  let text: string;

  if (value instanceof Error) {
    text = `${value.name}: ${value.message}`;
  } else if (typeof value === 'string') {
    text = value;
  } else {
    try {
      text = JSON.stringify(value) ?? String(value);
    } catch {
      text = String(value);
    }
  }

  text = text
    // Any inline image payload.
    .replace(/data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi, 'data:image/…[redacted]')
    // Long base64-ish runs (a raw image or file body that slipped into a message).
    .replace(/[A-Za-z0-9+/]{200,}={0,2}/g, '[redacted]')
    // Credentials/tokens that an upstream error might echo.
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\b(?:fw_|sk-|ghp_|github_pat_)[A-Za-z0-9_-]+/gi, '[redacted]')
    // Internal or provider URLs (including runner URLs) can expose topology.
    .replace(/\bhttps?:\/\/[^\s"'<>]+/gi, '[url]')
    // Key-value style secrets (password=..., token=..., secret: ...).
    .replace(
      /\b(password|passwd|secret|token|api[_-]?key|authorization)\s*[:=]\s*["']?[^\s"',;]+/gi,
      (_match, key: string) => `${key}=[redacted]`,
    )
    // Absolute server paths.
    .replaceAll(config.dataDir, '[data]')
    .replaceAll(config.workspacesDir, '[workspaces]');

  // Configured secrets must never appear in diagnostics, even verbatim.
  const configuredSecrets = [
    config.adminPassword,
    config.jwtSecretHex,
    config.encryptionKeyHex,
    config.runnerSharedSecret,
  ]
    .filter((secret): secret is string => typeof secret === 'string' && secret.length > 0)
    .sort((a, b) => b.length - a.length);
  for (const secret of configuredSecrets) {
    text = text.replaceAll(secret, '[redacted]');
  }

  return text.length > 500 ? `${text.slice(0, 500)}…` : text;
}
