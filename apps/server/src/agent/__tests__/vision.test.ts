import { describe, expect, it } from 'vitest';
import {
  isVisionSupported,
  MODEL_CATALOGS,
  uiMessageSchema,
  chatRequestSchema,
} from '@mothership/shared';

/**
 * F4 — the vision default and the chat attachment contract.
 *
 * Vision is opt-in per catalog entry: absent, unknown or custom means disabled.
 * The chat schema is the other half of the boundary — a client may reference an
 * attachment by id only, never by URL, path or an inline binary part.
 */
describe('F4 isVisionSupported', () => {
  it('enables vision only for Fireworks Nexus Auto', () => {
    expect(isVisionSupported('fireworks', 'auto')).toBe(true);

    for (const [slug, entries] of Object.entries(MODEL_CATALOGS)) {
      for (const entry of entries) {
        const expected = slug === 'fireworks' && entry.id === 'auto';
        expect(isVisionSupported(slug, entry.id), `${slug}/${entry.id}`).toBe(expected);
      }
    }
  });

  it('returns false for every other catalog model, unknown model/slug and custom endpoint', () => {
    expect(isVisionSupported('fireworks', 'accounts/fireworks/models/deepseek-v3p1')).toBe(false);
    expect(isVisionSupported('fireworks', 'accounts/fireworks/models/kimi-k2-instruct')).toBe(
      false,
    );
    expect(isVisionSupported('fireworks', 'does-not-exist')).toBe(false);
    expect(isVisionSupported('climin', 'climin/auto-fast')).toBe(false);
    expect(isVisionSupported('custom', 'any-model')).toBe(false);
    expect(isVisionSupported('mock', 'mock-model')).toBe(false);
    expect(isVisionSupported('', '')).toBe(false);
  });

  it('returns true only for an entry that explicitly opts in', () => {
    MODEL_CATALOGS.fireworks.push({
      id: 'vision-unit-test-model',
      label: 'Vision Test',
      supportsVision: true,
    });

    try {
      expect(isVisionSupported('fireworks', 'vision-unit-test-model')).toBe(true);
      // The same model id under another provider stays disabled.
      expect(isVisionSupported('climin', 'vision-unit-test-model')).toBe(false);
    } finally {
      const index = MODEL_CATALOGS.fireworks.findIndex(
        (entry) => entry.id === 'vision-unit-test-model',
      );
      if (index >= 0) MODEL_CATALOGS.fireworks.splice(index, 1);
    }
  });
});

describe('F4 chat attachment contract', () => {
  const message = (parts: unknown[]) => ({
    id: 'turn-1',
    role: 'user',
    parts,
  });

  it('accepts a data-attachment reference with display metadata', () => {
    const parsed = uiMessageSchema.safeParse(
      message([
        { type: 'text', text: 'look' },
        {
          type: 'data-attachment',
          data: {
            id: 'att-123',
            kind: 'text',
            media_type: 'text/markdown',
            original_name: 'PLAN.md',
          },
        },
      ]),
    );
    expect(parsed.success).toBe(true);
  });

  it('rejects client-supplied file and image parts', () => {
    for (const part of [
      { type: 'file', mediaType: 'image/png', url: 'data:image/png;base64,AAAA' },
      { type: 'image', image: 'https://example.test/x.png' },
    ]) {
      const parsed = uiMessageSchema.safeParse(message([part]));
      expect(parsed.success).toBe(false);
    }
  });

  it('rejects URLs and paths in an attachment reference', () => {
    for (const id of [
      'http://evil.example/x',
      'https://evil.example/x',
      'file:///etc/passwd',
      'data:text/plain;base64,AAAA',
      '../other-session/att',
      '/etc/passwd',
    ]) {
      const parsed = uiMessageSchema.safeParse(
        message([{ type: 'data-attachment', data: { id } }]),
      );
      expect(parsed.success, id).toBe(false);
    }
  });

  it('rejects a storage_key or url smuggled into the reference', () => {
    for (const data of [
      { id: 'att-1', storage_key: 'sess/att' },
      { id: 'att-1', url: 'https://example.test/x' },
    ]) {
      const parsed = uiMessageSchema.safeParse(message([{ type: 'data-attachment', data }]));
      expect(parsed.success).toBe(false);
    }
  });

  it('rejects a reference with an unknown field', () => {
    const parsed = uiMessageSchema.safeParse(
      message([{ type: 'data-attachment', data: { id: 'att-1', extra: 'nope' } }]),
    );
    expect(parsed.success).toBe(false);
  });

  it('still validates the whole chat request envelope', () => {
    const parsed = chatRequestSchema.safeParse({
      session_id: 'sess-1',
      workspace_id: 'ws-1',
      messages: [
        message([
          { type: 'text', text: 'hi' },
          { type: 'data-attachment', data: { id: 'att-1' } },
        ]),
      ],
    });
    expect(parsed.success).toBe(true);
  });
});
