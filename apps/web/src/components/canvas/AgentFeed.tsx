import type { UIMessage } from 'ai';
import { ToolCallCard, type ToolState } from '@/components/canvas/ToolCallCard';

/**
 * Zone 3 — the agent execution canvas (DESIGN.md §6.2).
 *
 * Centred at `max-w-4xl`, chronological, `aria-live="polite"` so streamed text is
 * announced without stealing focus. Tool parts render as cards; text parts render
 * as the agent narrative.
 */
interface AgentFeedProps {
  messages: UIMessage[];
  /** Shown when the session has no turns yet. */
  onQuickStart?: (prompt: string) => void;
  disabled?: boolean;
}

const QUICK_STARTS = [
  {
    label: 'Explain this repo',
    prompt: 'Explain the structure of this repository and what it does.',
  },
  { label: 'Run the tests', prompt: 'Run the project test suite and report the result.' },
  {
    label: 'Review the diff',
    prompt: 'Review the current uncommitted changes and summarise the risk.',
  },
];

function isTextPart(part: { type: string }): part is { type: 'text'; text: string } {
  return part.type === 'text' && typeof (part as { text?: unknown }).text === 'string';
}

function isToolPart(part: { type: string }): boolean {
  return part.type.startsWith('tool-');
}

export function AgentFeed({ messages, onQuickStart, disabled = false }: AgentFeedProps) {
  if (messages.length === 0) {
    return (
      <div className="mx-auto w-full max-w-canvas px-4 py-10">
        <div className="rounded-xl border border-line bg-surface p-6">
          <h1 className="text-page-title text-ink">Ready when you are</h1>
          <p className="mt-2 max-w-md text-body text-ink-secondary">
            Prompt the agent below. It can read, search, edit and run commands inside this
            workspace, and every tool call is audited.
          </p>

          {onQuickStart ? (
            <div className="mt-4 flex flex-wrap gap-2">
              {QUICK_STARTS.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  disabled={disabled}
                  onClick={() => onQuickStart(item.prompt)}
                  className="rounded-md border border-ink-secondary bg-base px-2.5 py-1.5 text-ui text-ink transition-colors duration-150 hover:border-ink hover:bg-elevated disabled:cursor-not-allowed disabled:border-line disabled:text-ink-muted"
                >
                  {item.label}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div
      aria-live="polite"
      aria-label="Agent conversation"
      className="mx-auto flex w-full max-w-canvas flex-col gap-4 px-4 py-6"
    >
      {messages.map((message) => {
        const isUser = message.role === 'user';

        return (
          <article
            key={message.id}
            className={
              isUser
                ? 'self-end max-w-[85%] rounded-xl border border-line bg-elevated px-3.5 py-2.5'
                : 'w-full'
            }
          >
            {!isUser ? (
              <p className="label-micro mb-1.5">Mothership</p>
            ) : (
              <p className="label-micro mb-1 text-ink-secondary">You</p>
            )}

            <div className="flex flex-col gap-2">
              {message.parts.map((part, index) => {
                if (isTextPart(part)) {
                  return (
                    <p
                      key={`${message.id}-text-${index}`}
                      className="whitespace-pre-wrap text-body text-ink"
                    >
                      {part.text}
                    </p>
                  );
                }

                if (isToolPart(part)) {
                  const toolPart = part as unknown as {
                    type: string;
                    state: ToolState;
                    input?: unknown;
                    output?: unknown;
                  };

                  return (
                    <ToolCallCard
                      key={`${message.id}-tool-${index}`}
                      name={toolPart.type.replace(/^tool-/, '')}
                      state={toolPart.state}
                      input={toolPart.input}
                      output={toolPart.output}
                    />
                  );
                }

                if (part.type === 'data-approval-request') {
                  return (
                    <div
                      key={`${message.id}-approval-${index}`}
                      className="rounded-lg border border-amber-border bg-amber-bg px-3 py-2"
                    >
                      <p className="text-ui text-amber-text">
                        A tool call is waiting for your approval in the composer.
                      </p>
                    </div>
                  );
                }

                return null;
              })}
            </div>
          </article>
        );
      })}
    </div>
  );
}
