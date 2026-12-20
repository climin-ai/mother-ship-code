/** CSP-safe favicon resolver: returns a URL only for the current origin. */
export function getFaviconUrl(value: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const parsed = new URL(value, window.location.origin);
    if (parsed.origin !== window.location.origin) return null;
    return new URL('/favicon.ico', parsed.origin).toString();
  } catch {
    return null;
  }
}
