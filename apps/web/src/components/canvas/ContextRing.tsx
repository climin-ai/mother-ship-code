import { motion, useReducedMotion } from 'motion/react';
import { cn } from '@/lib/utils';

/**
 * Circular context usage ring (DESIGN.md §6.2, §6.3) upgraded with Motion
 * spring-drawn arc matching beUI's `ContextMeter` visual ring.
 *
 * Renders the latest completed run's `context_tokens / context_limit`. When the
 * model's capacity is unknown the ring stays empty and the label says so rather
 * than implying 0% usage.
 */
export function ContextRing({
  percent,
  onClick,
  expanded,
  labelClassName,
}: {
  percent: number | null;
  onClick: () => void;
  expanded: boolean;
  /** Optional responsive class for the percentage readout. */
  labelClassName?: string;
}) {
  const reduce = useReducedMotion() ?? false;
  const radius = 9;
  const clamped = percent === null ? 0 : Math.min(Math.max(percent, 0), 100);
  const progress = clamped / 100;

  const label =
    percent === null ? 'Context usage not available' : `Context usage ${percent.toFixed(1)}%`;

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-expanded={expanded}
      title={label}
      className={cn(
        'flex items-center gap-1.5 rounded-md border px-1.5 py-1 transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        expanded
          ? 'border-focusring bg-elevated'
          : 'border-line bg-surface hover:border-ink hover:bg-elevated',
      )}
    >
      <svg viewBox="0 0 24 24" className="h-5 w-5 -rotate-90" aria-hidden="true">
        <circle cx="12" cy="12" r={radius} className="fill-none stroke-line" strokeWidth="2.5" />
        <motion.circle
          cx="12"
          cy="12"
          r={radius}
          strokeWidth="2.5"
          strokeLinecap="round"
          initial={false}
          animate={{ pathLength: progress, opacity: progress > 0.001 ? 1 : 0 }}
          transition={reduce ? { duration: 0 } : { type: 'spring', duration: 0.55, bounce: 0.18 }}
          className={cn(
            'fill-none',
            clamped >= 90
              ? 'stroke-crimson-text'
              : clamped >= 70
                ? 'stroke-amber-text'
                : 'stroke-royal-text',
          )}
        />
      </svg>
      <span className={cn('font-mono text-micro tabular-nums text-ink-secondary', labelClassName)}>
        {percent === null ? '—' : `${percent.toFixed(1)}%`}
      </span>
    </button>
  );
}
