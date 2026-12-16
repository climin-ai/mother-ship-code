import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PREFERENCES,
  parsePreferences,
  PREFERENCES_STORAGE_KEY,
  readPreferences,
  writePreferences,
  type PreferencesStorage,
} from '../preferences';

function memoryStorage(
  initial: string | null = null,
): PreferencesStorage & { value: string | null } {
  return {
    value: initial,
    getItem(key) {
      return key === PREFERENCES_STORAGE_KEY ? this.value : null;
    },
    setItem(key, value) {
      if (key === PREFERENCES_STORAGE_KEY) this.value = value;
    },
  };
}

describe('G5 preferences', () => {
  it('returns defaults for missing, corrupt or unavailable storage', () => {
    expect(readPreferences(null)).toEqual(DEFAULT_PREFERENCES);
    expect(readPreferences(memoryStorage())).toEqual(DEFAULT_PREFERENCES);
    expect(readPreferences(memoryStorage('{not json'))).toEqual(DEFAULT_PREFERENCES);
    expect(parsePreferences({ timelineWidth: 'giant', defaultComposerMode: 'next' })).toEqual(
      DEFAULT_PREFERENCES,
    );
  });

  it('round-trips valid preferences and persists under the dedicated key', () => {
    const storage = memoryStorage();
    const next = {
      ...DEFAULT_PREFERENCES,
      timelineWidth: 'wide' as const,
      wrapCodeBlocks: true,
      collapseLongMessages: false,
      expandDiffViewer: false,
      showStatusBar: false,
      showWelcomeTour: false,
      defaultComposerMode: 'plan' as const,
      defaultReasoningEffort: 'low' as const,
    };

    expect(writePreferences(next, storage)).toBe(true);
    expect(storage.value).toContain('"timelineWidth":"wide"');
    expect(readPreferences(storage)).toEqual(next);
  });

  it('fails safe when storage throws', () => {
    const hostile: PreferencesStorage = {
      getItem() {
        throw new Error('denied');
      },
      setItem() {
        throw new Error('denied');
      },
    };
    expect(readPreferences(hostile)).toEqual(DEFAULT_PREFERENCES);
    expect(writePreferences(DEFAULT_PREFERENCES, hostile)).toBe(false);
  });
});
