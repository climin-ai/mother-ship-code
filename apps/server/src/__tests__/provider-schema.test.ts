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

describe('AUD-04 provider base_url SSRF targets', () => {
  it.each([
    'http://169.254.169.254/latest/meta-data/',
    'http://2852039166/latest/meta-data/',
    'http://0xa9fea9fe/latest/meta-data/',
    'http://0251.0376.0251.0376/latest/meta-data/',
    'http://169.254.43518/latest/meta-data/',
    'http://[::ffff:169.254.169.254]/',
    'http://[::ffff:a9fe:a9fe]/',
    'http://[fe80::1]/',
    'http://[febf::1]/',
    'http://[fd00:ec2::254]/',
    'http://metadata.google.internal/computeMetadata/v1/',
    'http://METADATA.GOOGLE.INTERNAL./computeMetadata/v1/',
    'http://metadata.goog/',
    'http://metadata.azure.com/',
    'http://runner:3001/exec',
    'http://caddy:2019/',
    'http://app:3000/',
  ])('rejects metadata/internal target %s', (base_url) => {
    expect(providerCreateSchema.safeParse({ ...BASE, base_url }).success).toBe(false);
  });

  it.each([
    'http://localhost:11434/v1',
    'http://127.0.0.1:11434/v1',
    'http://[::1]:11434/v1',
    'http://gateway.internal:8080/v1',
    'http://10.20.30.40:8000/v1',
    'https://api.fireworks.ai/inference/v1',
  ])('keeps self-hosted and public target %s allowed', (base_url) => {
    expect(providerCreateSchema.safeParse({ ...BASE, base_url }).success).toBe(true);
  });

  it('canonicalizes an allowed URL', () => {
    const parsed = providerCreateSchema.safeParse({
      ...BASE,
      base_url: '  HTTP://127.0.0.1:11434/v1  ',
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.base_url).toBe('http://127.0.0.1:11434/v1');
  });

  it('rejects userinfo credentials in a provider URL', () => {
    expect(
      providerCreateSchema.safeParse({
        ...BASE,
        base_url: 'http://user:secret@127.0.0.1:11434/v1',
      }).success,
    ).toBe(false);
  });
});
