import { describe, expect, it } from 'vitest';
import { runThroughput, toProviderReasoningEffort } from '../orchestrator.js';

/**
 * A3: tok/s is the headline metric, so tool time must not dilute it. A run that
 * spends 2s inside a shell command and 3s generating 150 tokens is a 50 tok/s
 * run, not a 30 tok/s one.
 */
describe('runThroughput', () => {
  it('is output tokens over the generation window', () => {
    expect(runThroughput(150, 3000, 0)).toBeCloseTo(50);
  });

  it('excludes time spent inside tools', () => {
    expect(runThroughput(150, 5000, 2000)).toBeCloseTo(50);
  });

  it('reports 0 when no tokens were produced', () => {
    expect(runThroughput(0, 1000, 0)).toBe(0);
  });

  it('never divides by zero when the turn was all tool time', () => {
    expect(runThroughput(10, 1000, 1000)).toBeGreaterThan(0);
    expect(Number.isFinite(runThroughput(10, 1000, 5000))).toBe(true);
  });
});

/**
 * A4: the composer's Reasoning Effort must reach the provider, and only in the
 * vocabulary the OpenAI-compatible API understands.
 */
describe('toProviderReasoningEffort', () => {
  it('omits the option for default, so the provider applies its own policy', () => {
    expect(toProviderReasoningEffort('default')).toBeUndefined();
    expect(toProviderReasoningEffort(undefined)).toBeUndefined();
  });

  it('passes supported levels through unchanged', () => {
    expect(toProviderReasoningEffort('minimal')).toBe('minimal');
    expect(toProviderReasoningEffort('low')).toBe('low');
    expect(toProviderReasoningEffort('medium')).toBe('medium');
    expect(toProviderReasoningEffort('high')).toBe('high');
  });

  it('clamps max, which is not part of the compatible vocabulary', () => {
    expect(toProviderReasoningEffort('max')).toBe('high');
  });
});
