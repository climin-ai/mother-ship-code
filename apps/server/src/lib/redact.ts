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
    // Absolute server paths.
    .replaceAll(config.dataDir, '[data]')
    .replaceAll(config.workspacesDir, '[workspaces]');

  return text.length > 500 ? `${text.slice(0, 500)}…` : text;
}
