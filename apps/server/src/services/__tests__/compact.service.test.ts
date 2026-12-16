import { describe, expect, it } from 'vitest';
import { config } from '../../config.js';
import {
  buildCompactTranscript,
  COMPACT_MAX_TRANSCRIPT_CHARS,
  sanitizeCompactText,
} from '../compact.service.js';
import type { MessageRow } from '../../db/queries.js';

function message(
  role: MessageRow['role'],
  content: string,
  partsJson: string | null = null,
): MessageRow {
  return {
    id: `${role}-${content.length}`,
    session_id: 'sess-1',
    role,
    content,
    parts_json: partsJson,
    created_at: '2026-12-16T00:00:00.000Z',
    updated_at: '2026-12-16T00:00:00.000Z',
  };
}

describe('G3 compact transcript safety', () => {
  it('removes server paths, inline images and obvious token patterns', () => {
    const raw = [
      `data at ${config.dataDir}/attachments/abc and ${config.workspacesDir}/repo`,
      'token fw_secret_123 and ghp_secret_456 and sk-secret789',
      'data:image/png;base64,AAAA////====',
    ].join('\n');

    const clean = sanitizeCompactText(raw);

    expect(clean).not.toContain(config.dataDir);
    expect(clean).not.toContain(config.workspacesDir);
    expect(clean).not.toContain('fw_secret_123');
    expect(clean).not.toContain('ghp_secret_456');
    expect(clean).not.toContain('sk-secret789');
    expect(clean).not.toContain('data:image/png;base64');
    expect(clean).toContain('[data]');
    expect(clean).toContain('[redacted]');
  });

  it('formats role transcript lines and reads text parts when content is empty', () => {
    const transcript = buildCompactTranscript([
      message('user', 'Please fix the bug'),
      message('assistant', '', JSON.stringify([{ type: 'text', text: 'Fixed the bug' }])),
    ]);

    expect(transcript).toBe('USER: Please fix the bug\n\nASSISTANT: Fixed the bug');
  });

  it('bounds oversized transcripts to the configured character cap', () => {
    const huge = message('user', 'x'.repeat(COMPACT_MAX_TRANSCRIPT_CHARS + 500));
    const transcript = buildCompactTranscript([huge]);

    expect(transcript.length).toBeLessThanOrEqual(COMPACT_MAX_TRANSCRIPT_CHARS + 25);
    expect(transcript).toContain('[transcript truncated]');
  });
});
