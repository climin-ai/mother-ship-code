import { afterEach, describe, expect, it, vi } from 'vitest';
import { TOOL_LIMITS } from '@mothership/shared';
import type { SandboxContext } from '../sandbox.js';
import {
  executeWebFetch,
  isBlockedIp,
  setWebFetchTransportForTests,
  stripHtmlToText,
  type WebFetchTransportRequest,
  type WebFetchTransportResponse,
} from '../web-fetch.js';

const ctx: SandboxContext = { workspaceRoot: '', mode: 'read_only' };

function response(
  body: string | Buffer,
  options: { statusCode?: number; contentType?: string; headers?: Record<string, string> } = {},
): WebFetchTransportResponse {
  return {
    statusCode: options.statusCode ?? 200,
    headers: {
      ...(options.contentType ? { 'content-type': options.contentType } : {}),
      ...(options.headers ?? {}),
    },
    body: Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8'),
  };
}

afterEach(() => {
  setWebFetchTransportForTests(null);
});

describe('isBlockedIp', () => {
  it.each([
    '0.0.0.0',
    '10.0.0.1',
    '100.64.0.1',
    '100.127.255.254',
    '127.0.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.254',
    '192.0.0.1',
    '192.0.2.1',
    '192.168.1.1',
    '198.18.0.1',
    '198.19.255.254',
    '224.0.0.1',
    '240.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '2002:7f00:0001::',
    '2001:0000:4136:e378:8000:63bf:3fff:fdd2',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
    '::ffff:7f00:1',
    '::ffff:a9fe:a9fe',
    '[::ffff:7f00:1]',
  ])('blocks %s', (ip) => {
    expect(isBlockedIp(ip)).toBe(true);
  });

  it.each(['8.8.8.8', '1.1.1.1', '93.184.216.34', '2001:4860:4860::8888', '2606:4700:4700::1111'])(
    'allows public address %s',
    (ip) => {
      expect(isBlockedIp(ip)).toBe(false);
    },
  );

  it.each(['', '   ', 'not-an-ip', '999.999.999.999', '::gggg', '[]'])(
    'fails closed on empty or malformed input %j',
    (ip) => {
      expect(isBlockedIp(ip)).toBe(true);
    },
  );
});

describe('executeWebFetch URL and SSRF validation', () => {
  it.each([
    'file:///etc/passwd',
    'ftp://example.com/file',
    'data:text/plain,hello',
    'https://user:pass@example.com/',
    'https://user@example.com/',
    'http://localhost/',
    'http://api.localhost/',
    'http://printer.local/',
    'http://metadata.google.internal/',
    'http://service.internal/',
  ])('blocks %s', async (url) => {
    const transport = vi.fn();
    setWebFetchTransportForTests({ transport });
    const result = await executeWebFetch(ctx, { url });
    expect(result).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
    expect(transport).not.toHaveBeenCalled();
  });

  it.each([
    'http://127.0.0.1/',
    'http://10.0.0.1/',
    'http://100.64.0.1/',
    'http://169.254.169.254/latest/meta-data',
    'http://172.16.0.1/',
    'http://192.168.1.1/',
    'http://[::1]/',
    'http://[2002:7f00:0001::]/',
    'http://[2001:0000::1]/',
    'http://[fc00::1]/',
    'http://[fe80::1]/',
    'http://[::ffff:169.254.169.254]/',
    'http://[::ffff:7f00:1]/',
  ])('blocks direct IP literal %s before transport', async (url) => {
    const transport = vi.fn();
    setWebFetchTransportForTests({ transport });
    const result = await executeWebFetch(ctx, { url });
    expect(result).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
    expect(transport).not.toHaveBeenCalled();
  });

  it.each([
    'https://example.com:22/',
    'http://example.com:6379/',
    'https://example.com:80/',
    'http://example.com:443/',
  ])('blocks non-standard or mismatched port %s', async (url) => {
    const transport = vi.fn();
    setWebFetchTransportForTests({
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      transport,
    });
    const result = await executeWebFetch(ctx, { url });
    expect(result).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
    expect(result.output).toBe('Only standard HTTP (80) and HTTPS (443) ports are allowed');
    expect(transport).not.toHaveBeenCalled();
  });

  it.each(['https://example.com:443/', 'http://example.com:80/'])(
    'allows standard port %s',
    async (url) => {
      const calls: WebFetchTransportRequest[] = [];
      setWebFetchTransportForTests({
        lookup: async () => [{ address: '93.184.216.34', family: 4 }],
        transport: async (request) => {
          calls.push(request);
          return response('standard port ok', { contentType: 'text/plain' });
        },
      });
      const result = await executeWebFetch(ctx, { url });
      expect(result.ok).toBe(true);
      expect(result.output).toContain('standard port ok');
      expect(calls).toHaveLength(1);
    },
  );

  it('fails closed when DNS resolves to a private address', async () => {
    const transport = vi.fn();
    setWebFetchTransportForTests({
      lookup: async () => [{ address: '10.0.0.5', family: 4 }],
      transport,
    });
    const result = await executeWebFetch(ctx, { url: 'https://public.example/' });
    expect(result).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
    expect(transport).not.toHaveBeenCalled();
  });

  it('rejects a DNS answer set if any address is blocked', async () => {
    const transport = vi.fn();
    setWebFetchTransportForTests({
      lookup: async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ],
      transport,
    });
    const result = await executeWebFetch(ctx, { url: 'https://mixed.example/' });
    expect(result).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
    expect(transport).not.toHaveBeenCalled();
  });

  it('revalidates redirect hops and blocks a hop into loopback/metadata', async () => {
    const calls: WebFetchTransportRequest[] = [];
    setWebFetchTransportForTests({
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      transport: async (request) => {
        calls.push(request);
        return response('', {
          statusCode: 302,
          headers: { location: 'http://127.0.0.1/secret' },
        });
      },
    });
    const result = await executeWebFetch(ctx, { url: 'https://public.example/start' });
    expect(result).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.address).toBe('93.184.216.34');
  });

  it('pins the verified address/family to the transport', async () => {
    const calls: WebFetchTransportRequest[] = [];
    setWebFetchTransportForTests({
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      transport: async (request) => {
        calls.push(request);
        return response('hello', { contentType: 'text/plain; charset=utf-8' });
      },
    });
    const result = await executeWebFetch(ctx, { url: 'https://public.example/page' });
    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.address).toBe('93.184.216.34');
    expect(calls[0]?.family).toBe(4);
    expect(result.output).toContain('[Fetched URL: https://public.example/page (text/plain)');
    expect(result.output).toContain('Untrusted external web content');
    expect(result.output).toContain('hello');
  });
});

describe('executeWebFetch content handling', () => {
  it('rejects binary content types', async () => {
    setWebFetchTransportForTests({
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      transport: async () => response('%PDF-1.7', { contentType: 'application/pdf' }),
    });
    const result = await executeWebFetch(ctx, { url: 'https://public.example/file.pdf' });
    expect(result.ok).toBe(false);
    expect(result.output).toMatch(/unsupported content type/i);
  });

  it('strips script/style/noscript/svg/template blocks and HTML tags', async () => {
    const html = [
      '<html><head><style>body{color:red}</style><script>alert(1)</script></head>',
      '<body><noscript>enable js</noscript><svg><text>svg-secret</text></svg>',
      '<template><p>template-secret</p></template>',
      '<h1>Hello &amp; welcome</h1><p>Readable <strong>text</strong>.</p></body></html>',
    ].join('');
    expect(stripHtmlToText(html)).toContain('Hello & welcome');
    expect(stripHtmlToText(html)).toContain('Readable text .');
    for (const hidden of ['alert(1)', 'color:red', 'enable js', 'svg-secret', 'template-secret']) {
      expect(stripHtmlToText(html)).not.toContain(hidden);
    }

    setWebFetchTransportForTests({
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      transport: async () => response(html, { contentType: 'text/html; charset=utf-8' }),
    });
    const result = await executeWebFetch(ctx, { url: 'https://public.example/doc' });
    expect(result.ok).toBe(true);
    expect(result.output).toContain('[Fetched URL: https://public.example/doc (text/html)');
    expect(result.output).toContain('Hello & welcome');
    expect(result.output).not.toContain('alert(1)');
    expect(stripHtmlToText('<p>One<br/>Two</p><ul><li>Item</li></ul><!-- secret -->')).toBe(
      'One\nTwo\n- Item',
    );
    expect(stripHtmlToText('<SCRIPT type="text/javascript">bad()</SCRIPT>ok')).toBe('ok');
    expect(stripHtmlToText('<svg><g>hidden</g></svg>after')).toBe('after');
    expect(result.output).not.toContain('svg-secret');
  });

  it('strips large HTML with many unclosed tags or blocks in linear time', () => {
    const cases = [
      { name: 'unclosed scripts', html: '<script>'.repeat(10_000) + 'tail' },
      { name: 'unclosed anchors', html: '<a '.repeat(10_000) },
      { name: 'unclosed comments', html: '<!--'.repeat(10_000) + 'tail' },
      { name: 'unclosed style', html: '<style>'.repeat(10_000) + 'tail' },
    ];

    for (const testCase of cases) {
      const startedAt = performance.now();
      const output = stripHtmlToText(testCase.html);
      const elapsedMs = performance.now() - startedAt;
      expect(elapsedMs, `${testCase.name} took ${Math.round(elapsedMs)}ms`).toBeLessThan(50);
      expect(typeof output).toBe('string');
    }
  });

  it('truncates extracted output to 50 KB and marks truncated', async () => {
    setWebFetchTransportForTests({
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      transport: async () => response('a'.repeat(80 * 1024), { contentType: 'text/plain' }),
    });
    const result = await executeWebFetch(ctx, { url: 'https://public.example/large' });
    expect(result.ok).toBe(true);
    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.output, 'utf8')).toBeLessThanOrEqual(
      TOOL_LIMITS.WEB_FETCH_MAX_BYTES,
    );
    expect(result.output).toContain('[content truncated at 50 KB]');
  });

  it('rejects a raw body above the 2 MB limit', async () => {
    setWebFetchTransportForTests({
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      transport: async () =>
        response(Buffer.alloc(TOOL_LIMITS.WEB_FETCH_MAX_RAW_BYTES + 1, 0x61), {
          contentType: 'text/plain',
        }),
    });
    const result = await executeWebFetch(ctx, { url: 'https://public.example/huge' });
    expect(result.ok).toBe(false);
    expect(result.output).toMatch(/2 MB raw download limit/i);
  });

  it('times out a stalled fetch', async () => {
    setWebFetchTransportForTests({
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      transport: () => new Promise<WebFetchTransportResponse>(() => undefined),
    });
    const result = await executeWebFetch(
      ctx,
      { url: 'https://public.example/slow' },
      { timeoutMs: 30 },
    );
    expect(result.ok).toBe(false);
    expect(result.output).toMatch(/timed out/i);
  });

  it('times out even when DNS resolution stalls', async () => {
    const transport = vi.fn();
    setWebFetchTransportForTests({
      lookup: () => new Promise(() => undefined),
      transport,
    });
    const result = await Promise.race([
      executeWebFetch(ctx, { url: 'https://slow-dns.example/' }, { timeoutMs: 25 }),
      new Promise<{ hung: true }>((resolve) => setTimeout(() => resolve({ hung: true }), 300)),
    ]);
    expect(result).toEqual({ ok: false, output: 'Request timed out after 25ms' });
    expect(transport).not.toHaveBeenCalled();
  });

  it('propagates operator abort while DNS resolution is pending', async () => {
    const controller = new AbortController();
    setWebFetchTransportForTests({
      lookup: () => new Promise(() => undefined),
      transport: vi.fn(),
    });
    const pending = executeWebFetch(
      { ...ctx, abortSignal: controller.signal },
      { url: 'https://slow-dns-abort.example/' },
      { timeoutMs: 5000 },
    );
    controller.abort();
    const result = await Promise.race([
      pending,
      new Promise<{ hung: true }>((resolve) => setTimeout(() => resolve({ hung: true }), 300)),
    ]);
    expect(result).toEqual({ ok: false, output: 'Aborted by operator' });
  });

  it('propagates operator abort before and during fetch', async () => {
    const alreadyAborted = new AbortController();
    alreadyAborted.abort();
    const before = await executeWebFetch(
      { ...ctx, abortSignal: alreadyAborted.signal },
      { url: 'https://public.example/never' },
    );
    expect(before).toEqual({ ok: false, output: 'Aborted by operator' });

    const controller = new AbortController();
    setWebFetchTransportForTests({
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      transport: (request) =>
        new Promise<WebFetchTransportResponse>((_resolve, reject) => {
          request.signal.addEventListener('abort', () => reject(new Error('aborted')), {
            once: true,
          });
        }),
    });
    const pending = executeWebFetch(
      { ...ctx, abortSignal: controller.signal },
      { url: 'https://public.example/abort' },
    );
    controller.abort();
    await expect(pending).resolves.toEqual({ ok: false, output: 'Aborted by operator' });
  });
});
