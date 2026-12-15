import { cn } from '@/lib/utils';

/**
 * The Mothership Code brand mark: the supplied rocket logo, served from the
 * application origin so the production CSP stays `default-src 'self'`.
 *
 * The source asset is resized into `apps/web/public`; use this component rather
 * than re-rendering the SVG shape so the same logo appears everywhere.
 */
export function MothershipMark({ className }: { className?: string }) {
  return (
    <img
      src="/mothership-logo.png"
      alt="Mothership Code"
      className={cn('h-8 w-8 shrink-0 object-contain', className)}
    />
  );
}
