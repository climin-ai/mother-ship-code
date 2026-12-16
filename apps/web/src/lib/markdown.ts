/**
 * Zero-dependency Markdown parser for assistant messages.
 *
 * It produces a small typed AST and never interprets raw HTML; the renderer
 * emits React text nodes, so `<script>` and other markup stay escaped text.
 */

export type MarkdownAlign = 'start' | 'center' | 'end';

export type MarkdownInline =
  | { type: 'text'; text: string }
  | { type: 'bold'; children: MarkdownInline[] }
  | { type: 'italic'; children: MarkdownInline[] }
  | { type: 'code'; text: string };

export type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3; children: MarkdownInline[] }
  | { type: 'paragraph'; children: MarkdownInline[] }
  | { type: 'code'; language: string | null; code: string }
  | { type: 'list'; ordered: boolean; items: MarkdownInline[][] }
  | { type: 'hr' }
  | {
      type: 'table';
      align: MarkdownAlign[];
      headers: MarkdownInline[][];
      rows: MarkdownInline[][][];
    };

function flushText(nodes: MarkdownInline[], text: string): void {
  if (text.length > 0) nodes.push({ type: 'text', text });
}

/** Parse inline formatting: `code`, **bold**, *italic*. Raw HTML stays text. */
export function parseMarkdownInline(input: string): MarkdownInline[] {
  const nodes: MarkdownInline[] = [];
  let buffer = '';
  let index = 0;

  while (index < input.length) {
    const char = input[index];

    if (char === '`') {
      const end = input.indexOf('`', index + 1);
      if (end !== -1) {
        flushText(nodes, buffer);
        buffer = '';
        nodes.push({ type: 'code', text: input.slice(index + 1, end) });
        index = end + 1;
        continue;
      }
    }

    if (input.startsWith('**', index)) {
      const end = input.indexOf('**', index + 2);
      if (end > index + 2) {
        flushText(nodes, buffer);
        buffer = '';
        nodes.push({ type: 'bold', children: parseMarkdownInline(input.slice(index + 2, end)) });
        index = end + 2;
        continue;
      }
    }

    if (char === '*') {
      let end = input.indexOf('*', index + 1);
      while (end !== -1 && (input[end + 1] === '*' || input[end - 1] === '*')) {
        end = input.indexOf('*', end + 1);
      }
      if (end > index + 1) {
        flushText(nodes, buffer);
        buffer = '';
        nodes.push({ type: 'italic', children: parseMarkdownInline(input.slice(index + 1, end)) });
        index = end + 1;
        continue;
      }
    }

    buffer += char;
    index += 1;
  }

  flushText(nodes, buffer);
  return nodes;
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed.split('|').map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  if (!line.includes('-')) return false;
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function isTableStart(lines: string[], index: number): boolean {
  const header = lines[index] ?? '';
  const separator = lines[index + 1] ?? '';
  return header.includes('|') && isTableSeparator(separator);
}

function parseAlign(cell: string): MarkdownAlign {
  const trimmed = cell.trim();
  if (trimmed.startsWith(':') && trimmed.endsWith(':')) return 'center';
  if (trimmed.endsWith(':')) return 'end';
  return 'start';
}

function isFence(line: string): boolean {
  return /^\s*```/.test(line);
}

function isHeading(line: string): boolean {
  return /^#{1,3}\s+/.test(line);
}

function isHr(line: string): boolean {
  return /^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line);
}

function isBullet(line: string): boolean {
  return /^\s*[-*+]\s+/.test(line);
}

function isOrdered(line: string): boolean {
  return /^\s*\d+[.)]\s+/.test(line);
}

function startsBlock(lines: string[], index: number): boolean {
  const line = lines[index] ?? '';
  return (
    isFence(line) ||
    isHeading(line) ||
    isHr(line) ||
    isBullet(line) ||
    isOrdered(line) ||
    isTableStart(lines, index)
  );
}

export function parseMarkdown(markdown: string): MarkdownBlock[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? '';

    if (line.trim().length === 0) {
      index += 1;
      continue;
    }

    const fence = /^\s*```(.*)$/.exec(line);
    if (fence) {
      const language = fence[1]?.trim().split(/\s+/)[0] || null;
      index += 1;
      const codeLines: string[] = [];
      while (index < lines.length && !/^\s*```\s*$/.test(lines[index] ?? '')) {
        codeLines.push(lines[index] ?? '');
        index += 1;
      }
      if (index < lines.length) index += 1;
      blocks.push({ type: 'code', language, code: codeLines.join('\n') });
      continue;
    }

    const heading = /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading?.[1] && heading[2]) {
      const level = Math.min(heading[1].length, 3) as 1 | 2 | 3;
      blocks.push({
        type: 'heading',
        level,
        children: parseMarkdownInline(heading[2].trim()),
      });
      index += 1;
      continue;
    }

    if (isHr(line)) {
      blocks.push({ type: 'hr' });
      index += 1;
      continue;
    }

    if (isTableStart(lines, index)) {
      const headerCells = splitTableRow(line);
      const separatorCells = splitTableRow(lines[index + 1] ?? '');
      const align = headerCells.map((_, cellIndex) =>
        parseAlign(separatorCells[cellIndex] ?? '---'),
      );
      index += 2;

      const rows: MarkdownInline[][][] = [];
      while (index < lines.length) {
        const rowLine = lines[index] ?? '';
        if (rowLine.trim().length === 0 || !rowLine.includes('|')) break;
        const cells = splitTableRow(rowLine);
        const normalized = headerCells.map((_, cellIndex) => cells[cellIndex] ?? '');
        rows.push(normalized.map((cell) => parseMarkdownInline(cell)));
        index += 1;
      }

      blocks.push({
        type: 'table',
        align,
        headers: headerCells.map((cell) => parseMarkdownInline(cell)),
        rows,
      });
      continue;
    }

    const bullet = /^\s*[-*+]\s+(.+)$/.exec(line);
    const ordered = /^\s*\d+[.)]\s+(.+)$/.exec(line);
    if (bullet || ordered) {
      const isOrderedList = Boolean(ordered);
      const items: MarkdownInline[][] = [];
      const matcher = isOrderedList ? /^\s*\d+[.)]\s+(.+)$/ : /^\s*[-*+]\s+(.+)$/;

      while (index < lines.length) {
        const item = matcher.exec(lines[index] ?? '');
        if (!item?.[1]) break;
        items.push(parseMarkdownInline(item[1].trim()));
        index += 1;
      }

      blocks.push({ type: 'list', ordered: isOrderedList, items });
      continue;
    }

    const paragraphLines: string[] = [];
    while (index < lines.length) {
      const current = lines[index] ?? '';
      if (current.trim().length === 0) break;
      if (paragraphLines.length > 0 && startsBlock(lines, index)) break;
      paragraphLines.push(current.trim());
      index += 1;
    }
    blocks.push({
      type: 'paragraph',
      children: parseMarkdownInline(paragraphLines.join('\n')),
    });
  }

  return blocks;
}
