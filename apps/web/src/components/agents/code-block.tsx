'use client';
// beui.dev/components/agents/chat-app

import { Check, CircleNotch, Copy, FileCode } from '@phosphor-icons/react';
import { motion, useReducedMotion } from 'motion/react';
import { type ReactNode, useLayoutEffect, useMemo, useRef } from 'react';
import {
  type AgentCodeLanguage,
  AgentCodeLine,
  useAgentCodeTokens,
} from '@/components/agents/agent-code';
import { IconSwap } from '@/components/agents/icon-swap';
import { ActionSwapRollText } from '@/components/motion/action-swap-roll';
import { Tooltip } from '@/components/motion/tooltip';
import { SPRING_PRESS } from '@/lib/ease';
import { useCopy } from '@/lib/hooks/use-copy';
import { useMessages } from '@/lib/i18n';
import { cn } from '@/lib/utils';

export const codeBlockMessages = {
  writing: 'Writing',
  ready: 'Ready',
  copy: 'Copy code',
  copied: 'Copied',
};

export type CodeBlockMessages = typeof codeBlockMessages;

export type CodeBlockStatus = 'streaming' | 'complete';

/** One identity for the default, so the highlighted-line Set stays memoized. */
const NO_LINES: number[] = [];

export interface CodeBlockProps {
  /** The source code to show. May grow while `status` is "streaming". */
  code: string;
  /** Language for syntax highlighting, also shown in the header. Default: "typescript" */
  language?: AgentCodeLanguage;
  /** File name shown in the header. */
  filename?: ReactNode;
  /** "streaming" shows Writing and follows new lines, "complete" shows Ready. Default: "complete" */
  status?: CodeBlockStatus;
  /** Shows a line number gutter. Default: true */
  showLineNumbers?: boolean;
  /** 1-based line numbers to tint. */
  highlightLines?: number[];
  /** Height in px before the code scrolls. Default: 280 */
  maxHeight?: number;
  /** Wraps long lines instead of scrolling sideways. Default: false */
  wrap?: boolean;
  /** Shows the copy button. Default: true */
  copyable?: boolean;
  /** Runs in place of the clipboard write when copy is pressed. Shows the copy button. */
  onCopy?: () => void | Promise<void>;
  /** Optional extra controls rendered in the header before the copy button. */
  headerActions?: ReactNode;
  /** Classes merged onto the root element. */
  className?: string;
  /** Override any built-in string. */
  labels?: Partial<CodeBlockMessages>;
}

export function CodeBlock({
  code,
  language = 'typescript',
  filename,
  status = 'complete',
  showLineNumbers = true,
  highlightLines = NO_LINES,
  maxHeight = 280,
  wrap = false,
  copyable = true,
  onCopy,
  headerActions,
  className,
  labels,
}: CodeBlockProps) {
  const t = useMessages('codeBlock', codeBlockMessages, labels);
  const reduce = useReducedMotion() ?? false;
  const viewportRef = useRef<HTMLDivElement>(null);
  const { copied, copy: handleCopy } = useCopy({ text: code, onCopy });
  const streaming = status === 'streaming';
  const tokens = useAgentCodeTokens(code, language);
  const highlighted = useMemo(() => new Set(highlightLines), [highlightLines]);
  let offset = 0;
  const lines = code.split('\n').map((content) => {
    const line = { content, offset };
    offset += content.length + 1;
    return line;
  });

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || !streaming) return;

    const frame = requestAnimationFrame(() => {
      if (viewport.scrollHeight <= viewport.clientHeight) return;
      if (typeof viewport.scrollTo === 'function') {
        viewport.scrollTo({
          top: viewport.scrollHeight,
          behavior: reduce ? 'auto' : 'smooth',
        });
      } else {
        viewport.scrollTop = viewport.scrollHeight;
      }
    });
    return () => cancelAnimationFrame(frame);
  });

  return (
    <div
      data-state={status}
      aria-busy={streaming}
      className={cn(
        'w-full max-w-full overflow-hidden rounded-lg border border-line bg-surface text-sm',
        className,
      )}
    >
      <div className="flex h-10 items-center gap-2 border-b border-line px-3">
        <FileCode aria-hidden="true" className="size-3.5 shrink-0 text-ink-secondary" />
        {filename ? (
          <span className="min-w-0 truncate font-mono text-code text-ink">{filename}</span>
        ) : null}
        <span className="rounded border border-line bg-elevated px-1.5 py-0.5 font-mono text-micro uppercase tracking-wide text-ink-secondary">
          {language}
        </span>
        <span
          className={cn(
            'ms-auto inline-flex shrink-0 items-center gap-1 text-micro font-medium',
            streaming ? 'text-royal-text' : 'text-emerald-text',
          )}
        >
          <IconSwap id={streaming ? 'writing' : 'ready'}>
            {streaming ? (
              <CircleNotch className={cn('size-3', !reduce && 'animate-spin')} />
            ) : (
              <Check className="size-3" />
            )}
          </IconSwap>
          <ActionSwapRollText value={status}>
            {streaming ? t('writing') : t('ready')}
          </ActionSwapRollText>
        </span>
        {headerActions}
        {copyable || onCopy ? (
          <Tooltip content={copied ? t('copied') : t('copy')} side="top">
            <motion.button
              type="button"
              aria-label={copied ? t('copied') : t('copy')}
              onClick={handleCopy}
              whileTap={reduce ? undefined : { scale: 0.95 }}
              transition={SPRING_PRESS}
              className="grid size-7 shrink-0 place-items-center rounded-md border border-line bg-elevated text-ink-secondary transition-colors hover:bg-surface hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              <IconSwap id={copied ? 'copied' : 'copy'}>
                {copied ? (
                  <Check className="size-3.5 text-emerald-text" />
                ) : (
                  <Copy className="size-3.5" />
                )}
              </IconSwap>
            </motion.button>
          </Tooltip>
        ) : null}
      </div>

      <div
        ref={viewportRef}
        role={streaming ? 'log' : undefined}
        aria-live={streaming ? 'polite' : undefined}
        className="overflow-x-auto bg-canvas py-2"
        style={{ maxHeight }}
      >
        <pre
          className={cn(
            'm-0 font-mono text-code leading-5 text-ink',
            wrap ? 'whitespace-pre-wrap break-words' : 'min-w-max',
          )}
        >
          <code>
            {lines.map((line, index) => {
              const lineNumber = index + 1;
              return (
                <span
                  key={line.offset}
                  className={cn(
                    'grid min-h-5',
                    showLineNumbers ? 'grid-cols-[2.75rem_minmax(0,1fr)]' : 'grid-cols-1',
                    // Tint plus a 2px edge, like changed lines in File Diff:
                    // a tint alone melts into the panel.
                    highlighted.has(lineNumber) &&
                      'bg-blue-500/10 shadow-[inset_2px_0_0_var(--color-blue-500)]',
                  )}
                >
                  {showLineNumbers ? (
                    <span className="select-none pe-3 text-end tabular-nums text-ink-secondary">
                      {lineNumber}
                    </span>
                  ) : null}
                  <AgentCodeLine
                    code={line.content}
                    tokens={tokens?.[index]}
                    className={cn(
                      'pe-4',
                      showLineNumbers ? 'ps-1' : 'ps-4',
                      wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre',
                    )}
                  />
                </span>
              );
            })}
          </code>
        </pre>
      </div>
    </div>
  );
}
