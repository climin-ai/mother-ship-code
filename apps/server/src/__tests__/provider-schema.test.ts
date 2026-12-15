import { describe, expect, it } from 'vitest';
import { providerCreateSchema, providerUpdateSchema } from '@mothership/shared';

/**
 * F2: the server makes an HTTP request to whatever `base_url` holds and attaches
 * the stored API key. A non-HTTP scheme turns that request into something else —
 * `file:` reads a local path, `gopher:`/`data:` speak a different protocol — so
 * only http(s) may be accepted.
 *
 * Loopback stays allowed on purpose: a self-hosted gateway or a local model
 * server is a normal deployment.
 */
const BASE = {
  name: 'Local',
  slug: 'local',
  default_model: 'some-model',
};

describe('provider base_url schemes', () => {
  it.each(['file:///etc/passwd', 'gopher://127.0.0.1:6379/_x', 'data:text/plain,hello'])(
    'rejects %s',
    (base_url) => {
      expect(providerCreateSchema.safeParse({ ...BASE, base_url }).success).toBe(false);
    },
  );

  it.each([
    'https://api.fireworks.ai/inference/v1',
    'http://127.0.0.1:11434/v1',
    'http://gateway.internal:8080/v1',
  ])('accepts %s', (base_url) => {
    expect(providerCreateSchema.safeParse({ ...BASE, base_url }).success).toBe(true);
  });

  it('applies the same rule to updates', () => {
    expect(providerUpdateSchema.safeParse({ base_url: 'file:///etc/shadow' }).success).toBe(false);
    expect(providerUpdateSchema.safeParse({ base_url: 'https://api.example.com/v1' }).success).toBe(
      true,
    );
  });
});
