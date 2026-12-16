import { Fragment, useMemo, type ReactNode } from 'react';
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
export function MarkdownText({ text, className }: { text: string; className?: string }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);

  return (
    <div className={cn('flex min-w-0 max-w-full flex-col gap-2 text-start', className)}>
      {blocks.map((block, index) => (
        <MarkdownBlockView key={`block-${index}`} block={block} index={index} />
      ))}
    </div>
  );
}

function MarkdownBlockView({ block, index }: { block: MarkdownBlock; index: number }) {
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
        <pre className="max-w-full overflow-x-auto rounded-md border border-line bg-canvas p-3 font-mono text-code text-ink">
          <code className="whitespace-pre">{block.code}</code>
        </pre>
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
