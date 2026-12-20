import { AgentProgress } from '@/components/agents/loading-states/agent-progress';
import { ThinkingShimmer } from '@/components/agents/loading-states/thinking-shimmer';
import type { AgentActivity } from '@/lib/agent-activity';
import { cn } from '@/lib/utils';

/**
 * Live animated model activity indicator powered by beUI `AgentProgress` +
 * `ThinkingShimmer`, styled on Mothership's solid theme tokens.
 *
 * Thinking/working use the royal accent; writing uses the cherry accent.
 * Motion automatically honours `prefers-reduced-motion: reduce`.
 */
export function AgentActivityIndicator({ activity }: { activity: AgentActivity }) {
  const writing = activity.phase === 'writing';
  const accentText = writing ? 'text-cherry-text' : 'text-royal-text';
  const accentBar = writing ? 'bg-cherry' : 'bg-royal-text';

  return (
    <div
      role="status"
      aria-live="polite"
      data-agent-activity={activity.phase}
      className="flex w-full min-w-0 items-center gap-3 rounded-lg border border-line bg-surface px-3.5 py-2.5"
    >
      <AgentProgress
        label={activity.label}
        className={cn('shrink-0 text-micro tabular-nums', accentText)}
      />

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <ThinkingShimmer className={cn('text-ui font-medium', accentText)}>
            {activity.label}
          </ThinkingShimmer>
          <span className="min-w-0 truncate font-mono text-micro text-ink-secondary">
            {activity.detail}
          </span>
        </div>
        <div aria-hidden="true" className="mt-1.5 flex h-1.5 items-end gap-1">
          {[0, 1, 2].map((bar) => (
            <span
              key={bar}
              className={cn('agent-activity-bar w-1 rounded-full', accentBar)}
              style={{ animationDelay: `${bar * 140}ms` }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
