import { describe, expect, it } from 'vitest';
import { costReport, MODEL_PRICING_DEFERRED } from '@mothership/shared';
import { toRunDto, type RunRow } from '../queries.js';

/**
 * D6: an unknown price and a genuine zero are different facts.
 *
 * `runs.cost_usd` and `sessions.total_cost_usd` are `NOT NULL DEFAULT 0.0`, so a
 * deferred calculation leaves a stored `0` that means "not calculated". Reporting
 * that as `$0.00` would assert a cost the server cannot support.
 */
describe('costReport', () => {
  it('reports unavailable — not zero — while pricing is deferred', () => {
    expect(costReport({ storedCostUsd: 0, pricingAvailable: false })).toEqual({
      cost_usd: null,
      cost_status: 'unavailable',
    });

    // A stored non-zero value is equally untrustworthy without a price table.
    expect(costReport({ storedCostUsd: 0.42, pricingAvailable: false }).cost_usd).toBeNull();
  });

  it('reports a genuine zero once pricing is available', () => {
    expect(costReport({ storedCostUsd: 0, pricingAvailable: true })).toEqual({
      cost_usd: 0,
      cost_status: 'known',
    });
  });

  it('reports a real cost once pricing is available', () => {
    expect(costReport({ storedCostUsd: 0.014, pricingAvailable: true })).toEqual({
      cost_usd: 0.014,
      cost_status: 'known',
    });
  });

  it('treats a missing or corrupt cost as unavailable, not as zero', () => {
    for (const stored of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY, -1]) {
      expect(costReport({ storedCostUsd: stored, pricingAvailable: true })).toEqual({
        cost_usd: null,
        cost_status: 'unavailable',
      });
    }
  });

  it('normalises a signed zero so it cannot surface as -0', () => {
    const report = costReport({ storedCostUsd: -0, pricingAvailable: true });

    expect(report.cost_status).toBe('known');
    expect(Object.is(report.cost_usd, 0)).toBe(true);
  });

  it('is wired to the deferral switch, which is still on', () => {
    expect(MODEL_PRICING_DEFERRED).toBe(true);
  });
});

describe('toRunDto', () => {
  const row: RunRow = {
    id: 'run-1',
    session_id: 'sess-1',
    provider_id: null,
    model_id: 'accounts/fireworks/models/deepseek-v3p1',
    status: 'completed',
    input_tokens: 120,
    output_tokens: 12,
    cache_read_tokens: 0,
    context_tokens: 132,
    context_limit: 163_840,
    tokens_per_sec: 10,
    cost_usd: 0,
    duration_ms: 1200,
    error_code: null,
    created_at: '2026-12-15T00:00:00.000Z',
    updated_at: '2026-12-15T00:00:01.000Z',
  };

  it('keeps the token telemetry and replaces the placeholder cost', () => {
    const dto = toRunDto(row);

    expect(dto.input_tokens).toBe(120);
    expect(dto.output_tokens).toBe(12);
    expect(dto.context_tokens).toBe(132);
    expect(dto.cost_usd).toBeNull();
    expect(dto.cost_status).toBe('unavailable');
  });
});
