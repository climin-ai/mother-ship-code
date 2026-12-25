import { beforeEach, describe, expect, it } from 'vitest';
import {
  TOKEN_CACHE_MAX_CHARS,
  TOKEN_CACHE_MAX_ENTRY_CHARS,
  getTokenCacheStatsForTests,
  resetTokenCacheForTests,
  storeTokens,
} from '@/components/agents/agent-code';

describe('agent-code token cache bounds', () => {
  beforeEach(() => {
    resetTokenCacheForTests();
  });

  it('skips caching entries larger than TOKEN_CACHE_MAX_ENTRY_CHARS', () => {
    storeTokens('ts\u0000' + 'x'.repeat(TOKEN_CACHE_MAX_ENTRY_CHARS + 1), []);
    expect(getTokenCacheStatsForTests()).toEqual({ size: 0, chars: 0 });
  });

  it('evicts oldest entries once the total character budget is exceeded', () => {
    const chunkSize = 20_000;
    for (let i = 0; i < 8; i += 1) {
      storeTokens(`ts\u0000${i}${'a'.repeat(chunkSize - 4)}`, []);
    }

    const stats = getTokenCacheStatsForTests();
    expect(stats.chars).toBeLessThanOrEqual(TOKEN_CACHE_MAX_CHARS);
    expect(stats.size).toBe(5);
  });
});
