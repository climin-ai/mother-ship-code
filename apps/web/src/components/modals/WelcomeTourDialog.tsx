import { useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, X } from '@phosphor-icons/react';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { dismissWelcomeTour } from '@/lib/welcome-tour';
import { setPreferences } from '@/lib/preferences';
import { useEscapeKey } from '@/hooks/use-escape-key';

/**
 * G1 — first-login Welcome & Feature Tour.
 *
 * Five short cards explain the deployed product honestly: self-hosted storage
 * and provider data flow, BYO providers + Nexus Auto, `/next` and file tools
 * with capability-aware shell execution, snapshot diffs + PR shipping, and
 * attachments/vision/themes.
 */
const STEPS: Array<{ title: string; body: string }> = [
  {
    title: 'Welcome to Mothership Code',
    body: 'Mothership Code is a self-hosted AI coding workspace. Your repositories and encrypted provider keys and GitHub PATs are stored on your VPS. Relevant code and supported attachments are sent to your configured AI provider.',
  },
  {
    title: 'BYO Providers & Nexus Auto',
    body: 'Connect Fireworks Nexus (auto), Climin AI Gateway, or a custom OpenAI-compatible endpoint. Watch the live tok/s meter and tune Reasoning Effort per session.',
  },
  {
    title: '/next, @file & Sandboxed Tools',
    body: 'Run the next PLAN.md task with /next and reference files with @file. When enabled, shell commands run in an isolated runner under deployment policy and session permissions.',
  },
  {
    title: 'Snapshot Diffs & One-Click PRs',
    body: 'Review a snapshot-bound live diff, then ship exactly what you reviewed with Commit & Open PR. Every shipped pull request is tracked in Shipped Pull Requests history.',
  },
  {
    title: 'Attachments, Vision & Themes',
    body: 'Attach normalized text and image files with honest vision-disabled fallbacks, copy fenced Markdown code blocks, and switch between WCAG-verified Dark and Light themes.',
  },
];

export interface WelcomeTourDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Whether a workspace already exists, so the final action can say Get Started. */
  hasWorkspace?: boolean;
  /** Resolve a surviving focus target after dismissal; body is never accepted. */
  resolveFocusTarget?: () => HTMLElement | null;
  /** Called after the final action dismisses the dialog (for example to open Clone Repo). */
  onFinish?: () => boolean | void;
}

export function WelcomeTourDialog({
  open,
  onOpenChange,
  hasWorkspace = false,
  resolveFocusTarget,
  onFinish,
}: WelcomeTourDialogProps) {
  const [step, setStep] = useState(0);
  const descriptionId = useId();
  const current = STEPS[step] ?? STEPS[0]!;
  const isLast = step === STEPS.length - 1;
  const suppressRestoreRef = useRef(false);

  useEffect(() => {
    if (open) {
      setStep(0);
      suppressRestoreRef.current = false;
    }
  }, [open]);

  function closeAndDismiss(): void {
    dismissWelcomeTour();
    setPreferences({ showWelcomeTour: false });
    suppressRestoreRef.current = false;
    onOpenChange(false);
  }

  function handleFinish(): void {
    dismissWelcomeTour();
    setPreferences({ showWelcomeTour: false });
    suppressRestoreRef.current = onFinish?.() === true;
    onOpenChange(false);
  }

  function resolveFinalFocus(): HTMLElement | null {
    if (suppressRestoreRef.current) return null;
    return resolveFocusTarget?.() ?? null;
  }

  useEscapeKey(open, () => {
    closeAndDismiss();
    return true;
  });

  useEffect(() => {
    if (!open) return;

    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        setStep((currentStep) => Math.min(currentStep + 1, STEPS.length - 1));
        return;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setStep((currentStep) => Math.max(currentStep - 1, 0));
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  function handleOpenChange(next: boolean): void {
    if (!next) {
      dismissWelcomeTour();
      setPreferences({ showWelcomeTour: false });
      suppressRestoreRef.current = false;
    }
    onOpenChange(next);
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="flex max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg flex-col gap-0 overflow-y-auto p-0 sm:max-w-lg"
        aria-describedby={descriptionId}
        finalFocus={suppressRestoreRef.current ? 'none' : resolveFinalFocus}
        showCloseButton={false}
      >
        <DialogHeader className="flex flex-row items-center justify-between gap-2 border-b border-border px-4 py-3 shrink-0">
          <DialogTitle className="text-section-title">Welcome &amp; Feature Tour</DialogTitle>
          <DialogClose render={<Button variant="ghost" size="icon-sm" aria-label="Close" />}>
            <X aria-hidden="true" />
          </DialogClose>
        </DialogHeader>

        <div className="flex flex-col gap-2 px-4 py-4" aria-live="polite">
          <p
            className="label-micro text-ink-secondary"
            aria-label={`Step ${step + 1} of ${STEPS.length}`}
          >
            {step + 1} / {STEPS.length}
          </p>
          <h3 className="text-section-title text-ink">{current.title}</h3>
          <p id={descriptionId} className="text-start text-body text-ink-secondary">
            {current.body}
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-sidebar px-4 py-3">
          <button
            type="button"
            onClick={closeAndDismiss}
            className="rounded-md px-2.5 py-1.5 text-ui text-ink-secondary transition-colors duration-150 hover:bg-elevated hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            Skip
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setStep((currentStep) => Math.max(currentStep - 1, 0))}
              disabled={step === 0}
              className="flex items-center gap-1.5 rounded-md border border-line bg-card px-3 py-1.5 text-ui text-ink-secondary transition-colors duration-150 hover:bg-elevated hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:text-ink-secondary"
            >
              <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Previous</span>
            </button>

            {isLast ? (
              <button
                type="button"
                onClick={handleFinish}
                className="flex items-center gap-1.5 rounded-md border border-ink-secondary bg-cherry px-3 py-1.5 text-ui font-semibold text-primary-foreground transition-colors duration-150 hover:bg-cherry-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                <span>{hasWorkspace ? 'Get Started' : 'Clone Your First Repo'}</span>
                <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() =>
                  setStep((currentStep) => Math.min(currentStep + 1, STEPS.length - 1))
                }
                className="flex items-center gap-1.5 rounded-md border border-ink-secondary bg-cherry px-3 py-1.5 text-ui font-semibold text-primary-foreground transition-colors duration-150 hover:bg-cherry-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                <span>Next</span>
                <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
