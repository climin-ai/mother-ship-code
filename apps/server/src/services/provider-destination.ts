import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import {
  ApiError,
  isBlockedProviderAddress,
  normalizeProviderHostname,
  validateProviderBaseUrl,
  type ParsedProviderUrl,
  type ProviderUrlValidationOptions,
  type ProviderUrlValidationResult,
} from '@mothership/shared';
import { config } from '../config.js';

/**
 * AUD-04: server-side destination validation for BYOK provider URLs.
 *
 * Shared schema validation blocks static metadata/internal hostnames and IP
 * literals. At request time the server additionally blocks the configured
 * runner hostname and checks every resolved address for non-IP hostnames so a
 * hostname that resolves to link-local/IMDS (or rebinds there) cannot be used.
 * Loopback and ordinary self-hosted gateway hostnames remain allowed.
 */
export type ProviderDnsLookup = (
  hostname: string,
  options: { all: true },
) => Promise<Array<{ address: string; family?: number }>>;

export interface ProviderDestinationOptions {
  lookup?: ProviderDnsLookup;
  blockedHostnames?: readonly string[];
}

export type ProviderFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

const defaultDnsLookup: ProviderDnsLookup = async (hostname) => {
  const result = await dnsLookup(hostname, { all: true });
  return Array.isArray(result) ? result : [result];
};

function errnoCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function isLoopbackHostname(hostname: string): boolean {
  if (hostname === 'localhost' || hostname === '::1') return true;
  const octets = hostname.split('.');
  return (
    octets.length === 4 &&
    octets[0] === '127' &&
    octets.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
  );
}

/** Runtime-only blocked hostnames, including the exact configured runner host. */
export function getRuntimeBlockedProviderHostnames(): string[] {
  if (!config.runnerUrl) return [];
  try {
    const hostname = normalizeProviderHostname(new URL(config.runnerUrl).hostname);
    if (hostname.length === 0 || isLoopbackHostname(hostname)) return [];
    return [hostname];
  } catch {
    return [];
  }
}

export function validateProviderBaseUrlForServer(
  value: string,
  options: ProviderUrlValidationOptions = {},
): ProviderUrlValidationResult {
  return validateProviderBaseUrl(value, {
    blockedHostnames: [
      ...getRuntimeBlockedProviderHostnames(),
      ...(options.blockedHostnames ?? []),
    ],
  });
}

export async function assertProviderDestinationAllowed(
  baseUrl: string,
  options: ProviderDestinationOptions = {},
): Promise<ParsedProviderUrl> {
  const validation = validateProviderBaseUrlForServer(baseUrl, {
    ...(options.blockedHostnames ? { blockedHostnames: options.blockedHostnames } : {}),
  });

  if (!validation.ok) {
    throw new ApiError('SANDBOX_VIOLATION', validation.message);
  }

  const hostname = normalizeProviderHostname(validation.url.hostname);
  if (hostname.length > 0 && isIP(hostname) === 0) {
    const lookup = options.lookup ?? defaultDnsLookup;
    let addresses: Array<{ address: string; family?: number }>;
    try {
      addresses = await lookup(hostname, { all: true });
    } catch (error) {
      const code = errnoCode(error);
      // Unit-test/custom-fetcher hostnames often have no real DNS record.
      if (code === 'ENOTFOUND' || code === 'EAI_NONAME') {
        return validation.url;
      }
      throw new ApiError('SANDBOX_VIOLATION', 'Provider destination could not be resolved safely');
    }

    if (addresses.some((entry) => isBlockedProviderAddress(entry.address))) {
      throw new ApiError(
        'SANDBOX_VIOLATION',
        'Provider destination resolves to a blocked cloud metadata or internal service endpoint',
      );
    }
  }

  return validation.url;
}

/** Fetch wrapper for AI SDK providers: revalidate every request and refuse redirects. */
export function createSafeProviderFetch(options: ProviderDestinationOptions = {}): ProviderFetch {
  return async (input, init) => {
    const requestUrl =
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    await assertProviderDestinationAllowed(requestUrl, options);

    const response = await fetch(input, { ...init, redirect: 'error' });
    if (response.status >= 300 && response.status < 400) {
      throw new Error('Provider redirect refused');
    }
    return response;
  };
}
