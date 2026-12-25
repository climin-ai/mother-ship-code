'use client';

import { type CSSProperties, Fragment, useEffect, useState } from 'react';
import { createHighlighterCore, type HighlighterCore } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import { cn } from '@/lib/utils';

export type AgentCodeLanguage =
  | 'bash'
  | 'css'
  | 'diff'
  | 'html'
  | 'javascript'
  | 'json'
  | 'markdown'
  | 'python'
  | 'sql'
  | 'text'
  | 'tsx'
  | 'typescript'
  | 'yaml';

export interface AgentCodeToken {
  content: string;
  offset: number;
  light?: string;
  dark?: string;
}

export type AgentCodeTokenLines = AgentCodeToken[][];

export interface AgentCodeProps {
  code: string;
  language?: AgentCodeLanguage;
  className?: string;
}

export interface AgentCodeLineProps {
  code: string;
  tokens?: AgentCodeToken[];
  className?: string;
}

const LIGHT_THEME = 'github-light-high-contrast';
const DARK_THEME = 'github-dark-high-contrast';
let agentCodeHighlighter: Promise<HighlighterCore> | null = null;

// Streamed code changes on every chunk, and each version is a new key, so the
// cache is bounded by both entry count and total cached characters.
export const TOKEN_CACHE_LIMIT = 50;
export const TOKEN_CACHE_MAX_CHARS = 100_000;
export const TOKEN_CACHE_MAX_ENTRY_CHARS = 25_000;

interface TokenCacheEntry {
  lines: AgentCodeTokenLines;
  chars: number;
}

const tokenCache = new Map<string, TokenCacheEntry>();
let tokenCacheChars = 0;

function readTokens(key: string) {
  const entry = tokenCache.get(key);
  if (!entry) return undefined;
  tokenCache.delete(key);
  tokenCache.set(key, entry);
  return entry.lines;
}

export function storeTokens(key: string, lines: AgentCodeTokenLines) {
  const chars = key.length;
  const previous = tokenCache.get(key);
  if (previous) {
    tokenCache.delete(key);
    tokenCacheChars -= previous.chars;
  }
  if (chars > TOKEN_CACHE_MAX_ENTRY_CHARS) return;

  tokenCache.set(key, { lines, chars });
  tokenCacheChars += chars;
  while (tokenCache.size > TOKEN_CACHE_LIMIT || tokenCacheChars > TOKEN_CACHE_MAX_CHARS) {
    const oldest = tokenCache.entries().next().value;
    if (!oldest) break;
    tokenCache.delete(oldest[0]);
    tokenCacheChars -= oldest[1].chars;
  }
}

export function getTokenCacheStatsForTests() {
  return { size: tokenCache.size, chars: tokenCacheChars };
}

export function resetTokenCacheForTests() {
  tokenCache.clear();
  tokenCacheChars = 0;
}

function getAgentCodeHighlighter() {
  if (!agentCodeHighlighter) {
    // Pure JS regex engine: zero WASM, so strict CSP (`default-src 'self'`) passes
    // without `'wasm-unsafe-eval'`, and Vite bundles only the listed grammars/themes.
    agentCodeHighlighter = createHighlighterCore({
      themes: [
        import('shiki/dist/themes/github-light-high-contrast.mjs'),
        import('shiki/dist/themes/github-dark-high-contrast.mjs'),
      ],
      langs: [
        import('shiki/dist/langs/bash.mjs'),
        import('shiki/dist/langs/css.mjs'),
        import('shiki/dist/langs/diff.mjs'),
        import('shiki/dist/langs/html.mjs'),
        import('shiki/dist/langs/javascript.mjs'),
        import('shiki/dist/langs/json.mjs'),
        import('shiki/dist/langs/markdown.mjs'),
        import('shiki/dist/langs/python.mjs'),
        import('shiki/dist/langs/sql.mjs'),
        import('shiki/dist/langs/tsx.mjs'),
        import('shiki/dist/langs/typescript.mjs'),
        import('shiki/dist/langs/yaml.mjs'),
      ],
      engine: createJavaScriptRegexEngine({ forgiving: true }),
    });
    // A failed load is not kept, so the next block tries again.
    agentCodeHighlighter.catch(() => {
      agentCodeHighlighter = null;
    });
  }
  return agentCodeHighlighter;
}

function tokenCacheKey(code: string, language: AgentCodeLanguage) {
  return `${language}\u0000${code}`;
}

export function useAgentCodeTokens(code: string, language: AgentCodeLanguage) {
  const key = tokenCacheKey(code, language);
  const cached = tokenCache.get(key)?.lines;
  const [result, setResult] = useState<{
    key: string;
    code: string;
    language: AgentCodeLanguage;
    lines: AgentCodeTokenLines;
  } | null>(cached ? { key, code, language, lines: cached } : null);

  useEffect(() => {
    if (language === 'text') {
      setResult(null);
      return;
    }

    const current = readTokens(key);
    if (current) {
      setResult({ key, code, language, lines: current });
      return;
    }

    let cancelled = false;
    getAgentCodeHighlighter().then(
      (highlighter) => {
        if (cancelled) return;
        const lines = highlighter
          .codeToTokensWithThemes(code, {
            lang: language,
            themes: {
              light: LIGHT_THEME,
              dark: DARK_THEME,
            },
          })
          .map((line) =>
            line.map((token) => ({
              content: token.content,
              offset: token.offset,
              light: token.variants.light?.color,
              dark: token.variants.dark?.color,
            })),
          );
        storeTokens(key, lines);
        setResult({ key, code, language, lines });
      },
      () => {
        // Highlighting is decoration: the code still renders as plain text.
      },
    );
    return () => {
      cancelled = true;
    };
  }, [code, key, language]);

  if (result?.key === key) return result.lines;
  if (result?.language === language && code.startsWith(result.code)) {
    return result.lines;
  }
  return null;
}

export function AgentCodeLine({ code, tokens, className }: AgentCodeLineProps) {
  // While code streams, the tokens can lag a few characters behind the line.
  // Keep the coloured part and show the new characters plain after it: the
  // text is always current, and nothing already coloured flashes back to plain.
  const tokenText = tokens?.map((token) => token.content).join('') ?? '';
  const usable = tokens && code.startsWith(tokenText) ? tokens : undefined;
  const rest = usable ? code.slice(tokenText.length) : '';
  return (
    <span className={className}>
      {usable
        ? usable.map((token) => (
            <span
              key={`${token.offset}-${token.content}`}
              style={
                {
                  '--agent-code-light': token.light ?? 'currentColor',
                  '--agent-code-dark': token.dark ?? token.light ?? 'currentColor',
                } as CSSProperties
              }
              className="text-[var(--agent-code-light)] dark:text-[var(--agent-code-dark)]"
            >
              {token.content}
            </span>
          ))
        : code}
      {rest}
    </span>
  );
}

export function AgentCode({ code, language = 'bash', className }: AgentCodeProps) {
  const tokens = useAgentCodeTokens(code, language);
  let offset = 0;
  const lines = code.split('\n').map((content) => {
    const line = { content, offset };
    offset += content.length + 1;
    return line;
  });

  return (
    <pre
      className={cn(
        'm-0 overflow-x-auto whitespace-pre font-mono text-xs leading-5 text-foreground/85',
        className,
      )}
    >
      <code>
        {lines.map((line, index) => (
          <Fragment key={line.offset}>
            <AgentCodeLine code={line.content} tokens={tokens?.[index]} />
            {index < lines.length - 1 ? '\n' : null}
          </Fragment>
        ))}
      </code>
    </pre>
  );
}
