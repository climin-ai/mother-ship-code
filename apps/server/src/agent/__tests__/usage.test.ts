import { describe, expect, it } from 'vitest';
import { createUsageMeter } from '../usage.js';

/**
 * D6: the meter is the single source of truth for run and session totals, so
 * these tests pin the three facts it must keep apart — reported input/output,
 * consumption, and context occupancy — plus the two properties the requirement
 * depends on: completed steps are kept, and nothing is counted twice.
 */
describe('createUsageMeter — consumption', () => {
  it('counts a single step with a complete breakdown', () => {
    const meter = createUsageMeter();
    meter.record({ inputTokens: 100, outputTokens: 10, cachedInputTokens: 40 });

    expect(meter.steps).toBe(1);
    expect(meter.totals()).toEqual({
      inputTokens: 100,
      outputTokens: 10,
      cacheReadTokens: 40,
      totalTokens: 110,
      contextTokens: 110,
    });
  });

  it('sums every step and keeps the last step as the context window', () => {
    const meter = createUsageMeter();
    meter.record({ inputTokens: 100, outputTokens: 10, cachedInputTokens: 5 });
    meter.record({ inputTokens: 150, outputTokens: 20, cachedInputTokens: 7 });
    meter.record({ inputTokens: 200, outputTokens: 30, cachedInputTokens: 9 });

    const totals = meter.totals();

    expect(totals.inputTokens).toBe(450);
    expect(totals.outputTokens).toBe(60);
    expect(totals.cacheReadTokens).toBe(21);
    expect(totals.totalTokens).toBe(510);
    // The ring describes the window now: the last step only, never the sum.
    expect(totals.contextTokens).toBe(230);
  });

  it('never adds the aggregate on top of the steps that produced it', () => {
    const meter = createUsageMeter();
    meter.record({ inputTokens: 100, outputTokens: 10 });
    meter.record({ inputTokens: 150, outputTokens: 20 });

    const totals = meter.totals({ inputTokens: 250, outputTokens: 30 });

    // 100 + 150, not 250 + 250.
    expect(totals.inputTokens).toBe(250);
    expect(totals.outputTokens).toBe(30);
    expect(totals.totalTokens).toBe(280);
  });

  it('preserves a total-only report without inventing a split', () => {
    const meter = createUsageMeter();
    meter.record({ totalTokens: 93 });

    expect(meter.steps).toBe(1);
    expect(meter.totals()).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      // The consumption is preserved for the session totals…
      totalTokens: 93,
      // …but the window cannot be derived from a bare total.
      contextTokens: null,
    });
  });

  it('prefers the reported total when the breakdown is incomplete', () => {
    const meter = createUsageMeter();
    // Input alone understates the turn; the provider's total is authoritative.
    meter.record({ inputTokens: 100, totalTokens: 140 });

    const totals = meter.totals();
    expect(totals.inputTokens).toBe(100);
    expect(totals.outputTokens).toBe(0);
    expect(totals.totalTokens).toBe(140);
    expect(totals.contextTokens).toBeNull();
  });

  it('uses the partial breakdown when there is no total either', () => {
    const meter = createUsageMeter();
    meter.record({ outputTokens: 7 });

    expect(meter.totals()).toMatchObject({
      inputTokens: 0,
      outputTokens: 7,
      totalTokens: 7,
      contextTokens: null,
    });
  });

  it('counts an explicitly reported zero as a real zero', () => {
    const meter = createUsageMeter();
    meter.record({ inputTokens: 0, outputTokens: 0 });

    expect(meter.steps).toBe(1);
    expect(meter.totals()).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      totalTokens: 0,
      // Reported, so the window is a known zero — not unavailable.
      contextTokens: 0,
    });
  });

  it('sums multiple completed steps that carry partial metadata', () => {
    const meter = createUsageMeter();
    meter.record({ inputTokens: 100, outputTokens: 10 });
    meter.record({ totalTokens: 93 });
    meter.record({ outputTokens: 7 });

    expect(meter.totals()).toMatchObject({
      inputTokens: 100,
      outputTokens: 17,
      // 110 + 93 + 7 — each step counted once, in whatever shape it arrived.
      totalTokens: 210,
      // The last step had no breakdown, so the window is unknown.
      contextTokens: null,
    });
  });
});

describe('createUsageMeter — empty callbacks and aggregate fallback', () => {
  it('does not treat an empty callback as reported usage', () => {
    const meter = createUsageMeter();
    meter.record({});
    meter.record(undefined);
    meter.record(null);

    expect(meter.steps).toBe(0);
    expect(meter.totals()).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      totalTokens: 0,
      contextTokens: null,
    });
  });

  it('still applies the aggregate after an empty step callback', () => {
    const meter = createUsageMeter();

    // The step callback fired but carried nothing; the aggregate must still land.
    meter.record({});

    const totals = meter.totals({ inputTokens: 80, outputTokens: 12, cachedInputTokens: 3 });

    expect(totals).toEqual({
      inputTokens: 80,
      outputTokens: 12,
      cacheReadTokens: 3,
      totalTokens: 92,
      // An aggregate is cumulative, so it cannot describe one step's window.
      contextTokens: null,
    });
  });

  it('applies an aggregate that reports only a total', () => {
    const meter = createUsageMeter();
    const totals = meter.totals({ totalTokens: 93 });

    expect(totals).toMatchObject({ inputTokens: 0, outputTokens: 0, totalTokens: 93 });
    expect(totals.contextTokens).toBeNull();
  });

  it('reports nothing when the aggregate is missing too', () => {
    const meter = createUsageMeter();

    expect(meter.totals(undefined)).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      totalTokens: 0,
      contextTokens: null,
    });
  });

  it('tolerates absent, negative and fractional counts', () => {
    const meter = createUsageMeter();
    meter.record({ inputTokens: Number.NaN, outputTokens: -5, totalTokens: 10.4 });

    const totals = meter.totals();

    expect(totals.inputTokens).toBe(0);
    expect(totals.outputTokens).toBe(0);
    expect(totals.totalTokens).toBe(10);
    expect(Number.isFinite(totals.totalTokens)).toBe(true);
  });
});

/**
 * D6-R2a: a finished step with no usable metadata ends the previous window. The
 * occupancy is then unknown, so an earlier step's value must not survive it —
 * while the consumption those steps already spent is preserved.
 */
describe('createUsageMeter — an empty final step clears the window', () => {
  it('clears the window when the last step reports an empty object', () => {
    const meter = createUsageMeter();
    meter.record({ inputTokens: 100, outputTokens: 10 });
    meter.record({});

    const totals = meter.totals();

    expect(totals.contextTokens).toBeNull();
    expect(totals.totalTokens).toBe(110);
    expect(totals.inputTokens).toBe(100);
    expect(totals.outputTokens).toBe(10);
    // The empty callback is not a reported step.
    expect(meter.steps).toBe(1);
  });

  it('clears the window when the last step reports no usage at all', () => {
    const meter = createUsageMeter();
    meter.record({ inputTokens: 100, outputTokens: 10, cachedInputTokens: 4 });
    meter.record(undefined);

    const totals = meter.totals();

    expect(totals.contextTokens).toBeNull();
    expect(totals.totalTokens).toBe(110);
    expect(totals.cacheReadTokens).toBe(4);
    expect(meter.steps).toBe(1);
  });

  it('clears the window when the last step reports only undefined fields', () => {
    const meter = createUsageMeter();
    meter.record({ inputTokens: 100, outputTokens: 10 });
    meter.record({ inputTokens: undefined, outputTokens: undefined, totalTokens: undefined });

    expect(meter.totals().contextTokens).toBeNull();
    expect(meter.totals().totalTokens).toBe(110);
  });

  it('keeps a later real step authoritative over the cleared window', () => {
    const meter = createUsageMeter();
    meter.record({ inputTokens: 100, outputTokens: 10 });
    meter.record({});
    meter.record({ inputTokens: 30, outputTokens: 3 });

    const totals = meter.totals();

    expect(totals.contextTokens).toBe(33);
    expect(totals.totalTokens).toBe(143);
    expect(meter.steps).toBe(2);
  });
});
