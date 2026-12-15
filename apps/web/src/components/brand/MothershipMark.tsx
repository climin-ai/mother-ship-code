import { cn } from '@/lib/utils';

/**
 * The Mothership brand mark — a solid hexagonal hull in cherry on the dark
 * cherry surface (DESIGN.md §6.1). Drawn as inline SVG so it inherits theme
 * tokens and never needs a network request.
 */
export function MothershipMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      role="img"
      aria-label="Mothership Code"
      className={cn('h-8 w-8', className)}
    >
      <polygon
        points="16,2 28.5,9 28.5,23 16,30 3.5,23 3.5,9"
        className="fill-cherry-surface stroke-cherry"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <polygon
        points="16,9.5 22.5,13.25 22.5,20.75 16,24.5 9.5,20.75 9.5,13.25"
        className="fill-cherry"
      />
    </svg>
  );
}
