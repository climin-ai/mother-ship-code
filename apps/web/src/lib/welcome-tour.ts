/**
 * G1 — first-login Welcome & Feature Tour dismissal.
 *
 * Storage holds only a boolean-style marker, never anything sensitive. Like
 * `theme.ts`, every access is guarded so disabled/unavailable storage cannot
 * break the workspace; an unavailable store simply means "not dismissed yet"
 * and dismissal falls back to the in-memory dialog state for this session.
 */
export const WELCOME_TOUR_STORAGE_KEY = 'mothership.tour.dismissed';

export interface WelcomeTourStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function browserStorage(): WelcomeTourStorage | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function isWelcomeTourDismissed(
  storage: WelcomeTourStorage | null = browserStorage(),
): boolean {
  if (!storage) return false;

  try {
    return storage.getItem(WELCOME_TOUR_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function dismissWelcomeTour(storage: WelcomeTourStorage | null = browserStorage()): boolean {
  if (!storage) return false;

  try {
    storage.setItem(WELCOME_TOUR_STORAGE_KEY, 'true');
    return true;
  } catch {
    return false;
  }
}
