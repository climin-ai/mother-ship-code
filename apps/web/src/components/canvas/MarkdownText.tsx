import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CodeBlock as BeuiCodeBlock } from '@/components/agents/code-block';
import type { AgentCodeLanguage } from '@/components/agents/agent-code';
import { copyTextToClipboard } from '@/lib/clipboard';
import { usePreferences } from '@/lib/preferences';
import { cn } from '@/lib/utils';
import {
  parseMarkdown,
  type MarkdownAlign,
  type MarkdownBlock,
  type MarkdownInline,
} from '@/lib/markdown';

/**
 * R2: safe, zero-dependency Markdown for assistant narrative.
 *
 * Raw HTML is never interpreted — every text node is rendered by React, so a
 * `<script>` in model output stays escaped text. Wide tables and code blocks
 * scroll inside their own containers so the page never overflows on mobile.
 */
export function MarkdownText({
  text,
  className,
  onSendToDocument,
}: {
  text: string;
  className?: string;
  onSendToDocument?: (markdown: string) => void;
}) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);

  return (
    <div className={cn('flex min-w-0 max-w-full flex-col gap-2 text-start', className)}>
      {blocks.map((block, index) => (
        <MarkdownBlockView
          key={`block-${index}`}
          block={block}
          index={index}
          onSendToDocument={onSendToDocument}
        />
      ))}
    </div>
  );
}

function MarkdownBlockView({
  block,
  index,
  onSendToDocument,
}: {
  block: MarkdownBlock;
  index: number;
  onSendToDocument?: (markdown: string) => void;
}) {
  const prefix = `b${index}`;

  switch (block.type) {
    case 'heading': {
      const className =
        block.level === 1
          ? 'text-section-title font-semibold text-ink'
          : block.level === 2
            ? 'text-ui font-semibold text-ink'
            : 'text-body font-semibold text-ink';
      if (block.level === 1) {
        return <h1 className={className}>{renderInline(block.children, `${prefix}-h`)}</h1>;
      }
      if (block.level === 2) {
        return <h2 className={className}>{renderInline(block.children, `${prefix}-h`)}</h2>;
      }
      return <h3 className={className}>{renderInline(block.children, `${prefix}-h`)}</h3>;
    }

    case 'paragraph':
      return (
        <p className="whitespace-pre-wrap break-words text-body text-ink">
          {renderInline(block.children, `${prefix}-p`)}
        </p>
      );

    case 'code':
      return (
        <CodeBlock
          language={block.language}
          code={block.code}
          onSendToDocument={onSendToDocument}
        />
      );

    case 'list': {
      const className = cn(
        'flex list-inside flex-col gap-1 ps-5 text-body text-ink',
        block.ordered ? 'list-decimal' : 'list-disc',
      );
      const items = block.items.map((item, itemIndex) => (
        <li key={`${prefix}-li-${itemIndex}`} className="break-words">
          {renderInline(item, `${prefix}-li-${itemIndex}`)}
        </li>
      ));
      return block.ordered ? (
        <ol className={className}>{items}</ol>
      ) : (
        <ul className={className}>{items}</ul>
      );
    }

    case 'hr':
      return <hr className="border-line" />;

    case 'table':
      return (
        <div className="max-w-full overflow-x-auto">
          <table className="min-w-full border-collapse text-start text-code">
            <thead>
              <tr>
                {block.headers.map((cell, cellIndex) => (
                  <th
                    key={`${prefix}-th-${cellIndex}`}
                    className={cn(
                      'whitespace-nowrap border border-line bg-elevated px-2 py-1 text-start font-medium text-ink',
                      alignClass(block.align[cellIndex]),
                    )}
                  >
                    {renderInline(cell, `${prefix}-th-${cellIndex}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={`${prefix}-tr-${rowIndex}`}>
                  {row.map((cell, cellIndex) => (
                    <td
                      key={`${prefix}-td-${rowIndex}-${cellIndex}`}
                      className={cn(
                        'whitespace-nowrap border border-line px-2 py-1 align-top text-ink',
                        alignClass(block.align[cellIndex]),
                      )}
                    >
                      {renderInline(cell, `${prefix}-td-${rowIndex}-${cellIndex}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

function alignClass(align: MarkdownAlign | undefined): string {
  if (align === 'center') return 'text-center';
  if (align === 'end') return 'text-end';
  return 'text-start';
}

function renderInline(nodes: MarkdownInline[], keyPrefix: string): ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`;

    if (node.type === 'text') {
      return <Fragment key={key}>{node.text}</Fragment>;
    }
    if (node.type === 'bold') {
      return (
        <strong key={key} className="font-semibold text-ink">
          {renderInline(node.children, key)}
        </strong>
      );
    }
    if (node.type === 'italic') {
      return (
        <em key={key} className="italic">
          {renderInline(node.children, key)}
        </em>
      );
    }
    return (
      <code
        key={key}
        className="break-all rounded-sm border border-line bg-elevated px-1 py-0.5 font-mono text-code text-ink"
      >
        {node.text}
      </code>
    );
  });
}

function resolveCodeLanguage(language: string | null): AgentCodeLanguage {
  const normalized = language?.trim().toLowerCase() ?? '';
  switch (normalized) {
    case 'sh':
    case 'shell':
    case 'bash':
    case 'zsh':
      return 'bash';
    case 'css':
    case 'scss':
      return 'css';
    case 'diff':
    case 'patch':
      return 'diff';
    case 'html':
    case 'xml':
    case 'svg':
      return 'html';
    case 'js':
    case 'javascript':
    case 'mjs':
    case 'cjs':
    case 'jsx':
      return 'javascript';
    case 'json':
    case 'jsonc':
      return 'json';
    case 'md':
    case 'markdown':
      return 'markdown';
    case 'py':
    case 'python':
      return 'python';
    case 'sql':
      return 'sql';
    case 'tsx':
      return 'tsx';
    case 'ts':
    case 'typescript':
    case 'mts':
    case 'cts':
      return 'typescript';
    case 'yaml':
    case 'yml':
      return 'yaml';
    default:
      return 'text';
  }
}

function CodeBlock({
  language,
  code,
  onSendToDocument,
}: {
  language: string | null;
  code: string;
  onSendToDocument?: (markdown: string) => void;
}) {
  const preferences = usePreferences();
  const resolvedLanguage = resolveCodeLanguage(language);
  const [copyFailed, setCopyFailed] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  async function handleCopy(): Promise<void> {
    const ok = await copyTextToClipboard(code);
    setCopyFailed(!ok);
    if (timerRef.current) clearTimeout(timerRef.current);
    if (!ok) {
      timerRef.current = setTimeout(() => {
        setCopyFailed(false);
        timerRef.current = null;
      }, 1500);
      throw new Error('Copy failed');
    }
  }

  return (
    <BeuiCodeBlock
      code={code}
      language={resolvedLanguage}
      wrap={preferences.wrapCodeBlocks}
      showLineNumbers
      maxHeight={420}
      onCopy={handleCopy}
      labels={{
        copy: copyFailed ? 'Copy failed' : 'Copy code',
        copied: 'Copied ✓',
      }}
      headerActions={
        onSendToDocument ? (
          <button
            type="button"
            onClick={() => onSendToDocument(code)}
            className="shrink-0 rounded-md border border-line bg-elevated px-2 py-1 text-micro text-ink-secondary transition-colors duration-150 hover:bg-surface hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            Send to Document
          </button>
        ) : undefined
      }
    />
  );
}
