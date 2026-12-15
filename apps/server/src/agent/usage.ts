/**
 * D6: completed-step token accounting.
 *
 * `streamText` reports `totalUsage` only when a turn finishes, so an aborted or
 * failed turn used to record zeros and lose every token its finished steps had
 * already spent. Each finished step reports its own usage, so this meter keeps a
 * running total that survives cancellation and upstream failure.
 *
 * The meter is the **single** source of truth for the run totals. The final
 * aggregate is used only when no step reported anything, never added on top of
 * the accumulated steps — that is what prevents double counting.
 *
 * Three facts are kept apart because they are not interchangeable:
 *
 * * **input / output** — only what the provider actually reported. A provider
 *   that reports `total_tokens` alone gets no invented split.
 * * **consumption** — what the session totals must reflect: the breakdown when
 *   it is complete, otherwise the reported total.
 * * **context occupancy** — the window after the last step, which needs a
 *   complete breakdown and is `null` when the metadata cannot support it.
 */
export interface StepUsageLike {
  inputTokens?: number | null;
  outputTokens?: number | null;
  /** SDK aggregate. Present even when the input/output split is missing. */
  totalTokens?: number | null;
  cachedInputTokens?: number | null;
}

export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  /**
   * Consumption for the session totals. Equals `inputTokens + outputTokens` when
   * the provider reported a complete breakdown, and the reported total when it
   * did not, so the same tokens are never counted twice.
   */
  totalTokens: number;
  /**
   * Tokens occupying the window after the last finished step, or `null` when no
   * complete input/output breakdown is available. Never the cumulative sum.
   */
  contextTokens: number | null;
}

export interface UsageMeter {
  /** Count one finished step. An empty callback is not a report. */
  record(step: StepUsageLike | null | undefined): void;
  /** How many steps actually reported usage so far. */
  readonly steps: number;
  /**
   * The run totals. `fallback` is consulted only when no step reported usage,
   * so a provider that omits per-step usage still contributes its aggregate.
   */
  totals(fallback?: StepUsageLike | null): UsageTotals;
}

/** A token count, clamped to a non-negative integer. */
function count(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

/** Whether a field carries a real number, including an explicit `0`. */
function reported(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** A complete breakdown needs both sides; one side alone cannot split a total. */
function hasBreakdown(usage: StepUsageLike | null | undefined): boolean {
  return reported(usage?.inputTokens) && reported(usage?.outputTokens);
}

/**
 * The tokens this usage represents.
 *
 * A complete breakdown is authoritative. Otherwise the reported total is used,
 * because a partial breakdown would understate the turn. With neither, the
 * partial figures are all that exist.
 */
function consumptionOf(usage: StepUsageLike | null | undefined): number {
  const input = count(usage?.inputTokens);
  const output = count(usage?.outputTokens);

  if (hasBreakdown(usage)) return input + output;

  const total = count(usage?.totalTokens);
  return total > 0 ? total : input + output;
}

/**
 * The window after this usage, or `null` when it cannot be derived.
 *
 * An explicitly reported `0` is a real zero and stays `0`; only a missing side
 * makes the occupancy unknown.
 */
function contextOf(usage: StepUsageLike | null | undefined): number | null {
  if (!hasBreakdown(usage)) return null;
  return count(usage?.inputTokens) + count(usage?.outputTokens);
}

export function createUsageMeter(): UsageMeter {
  let steps = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let totalTokens = 0;
  let contextTokens: number | null = null;

  return {
    record(step) {
      /**
       * D6-R1: an empty callback is not a report. Counting it would both invent
       * a zero and suppress the aggregate fallback, so it is ignored entirely.
       *
       * D6-R2a: it still ends the previous step's window. A finished step with
       * no usable metadata means the current occupancy is unknown, so the stale
       * value from an earlier step must not survive it. The accumulated
       * consumption is untouched.
       */
      const isReport =
        reported(step?.inputTokens) ||
        reported(step?.outputTokens) ||
        reported(step?.totalTokens) ||
        reported(step?.cachedInputTokens);

      if (!isReport) {
        contextTokens = null;
        return;
      }

      steps += 1;

      inputTokens += count(step?.inputTokens);
      outputTokens += count(step?.outputTokens);
      cacheReadTokens += count(step?.cachedInputTokens);
      totalTokens += consumptionOf(step);

      // The latest step defines the window, even when it cannot be derived.
      contextTokens = contextOf(step);
    },

    get steps() {
      return steps;
    },

    totals(fallback) {
      if (steps > 0) {
        return { inputTokens, outputTokens, cacheReadTokens, totalTokens, contextTokens };
      }

      return {
        inputTokens: count(fallback?.inputTokens),
        outputTokens: count(fallback?.outputTokens),
        cacheReadTokens: count(fallback?.cachedInputTokens),
        totalTokens: consumptionOf(fallback),
        /**
         * D6-R2: an aggregate is cumulative by definition, so it can never stand
         * in for one step's occupancy. Without per-step usage the window is
         * unknown, not the run total.
         */
        contextTokens: null,
      };
    },
  };
}
