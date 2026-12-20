import {
  FileText,
  GitDiff,
  Globe,
  MagnifyingGlass,
  NotePencil,
  TerminalWindow,
  TreeStructure,
} from '@phosphor-icons/react';
import {
  ToolResult,
  ToolResultOutput,
  type ToolResultStatus,
} from '@/components/agents/tool-result';
import type { AgentCodeLanguage } from '@/components/agents/agent-code';
import { cn } from '@/lib/utils';

/**
 * Tool execution card powered by beUI `ToolResult` + `ToolResultOutput`
 * (DESIGN.md §5.3, §6.2).
 *
 * Clean Read / Search / List / Web Fetch stay as quiet inline rows with a royal
 * icon; Shell, Edit File, Git Diff, and failed/blocked calls use beUI's
 * animated collapsible `ToolResult` card with copy support.
 */
export type ToolState = 'input-streaming' | 'input-available' | 'output-available' | 'output-error';

interface ToolResultShape {
  ok?: boolean;
  output?: string;
  truncated?: boolean;
  exitCode?: number;
  blocked?: string;
}

const TOOL_META: Record<string, { label: string; icon: typeof FileText; tone: 'royal' | 'amber' }> =
  {
    list_files: { label: 'List Files', icon: TreeStructure, tone: 'royal' },
    read_file: { label: 'Read File', icon: FileText, tone: 'royal' },
    search_code: { label: 'Search Code', icon: MagnifyingGlass, tone: 'royal' },
    git_diff: { label: 'Git Diff', icon: GitDiff, tone: 'royal' },
    write_file: { label: 'Edit File', icon: NotePencil, tone: 'amber' },
    run_command: { label: 'Command', icon: TerminalWindow, tone: 'royal' },
    web_fetch: { label: 'Web Fetch', icon: Globe, tone: 'royal' },
  };

function isToolResult(value: unknown): value is ToolResultShape {
  return typeof value === 'object' && value !== null;
}

/** Short, safe summary of what the call targeted. */
function describeTarget(name: string, input: unknown): string {
  if (typeof input !== 'object' || input === null) return '';
  const record = input as Record<string, unknown>;

  if (name === 'run_command' && typeof record.command === 'string') return record.command;
  if (name === 'web_fetch' && typeof record.url === 'string') return record.url;
  if (typeof record.path === 'string') return record.path;
  if (typeof record.query === 'string') return `"${record.query}"`;
  if (typeof record.staged === 'boolean') return record.staged ? 'staged' : 'unstaged';
  return '';
}

function outputLanguage(name: string): AgentCodeLanguage {
  if (name === 'git_diff') return 'diff';
  if (name === 'run_command') return 'bash';
  return 'text';
}

export function ToolCallCard({
  name,
  state,
  input,
  output,
}: {
  name: string;
  state: ToolState;
  input?: unknown;
  output?: unknown;
}) {
  const meta = TOOL_META[name] ?? { label: name, icon: TerminalWindow, tone: 'royal' as const };
  const Icon = meta.icon;

  const running = state === 'input-streaming' || state === 'input-available';
  const failed = state === 'output-error';
  const result = isToolResult(output) ? output : null;
  const blocked = Boolean(result?.blocked);
  const exitCode = typeof result?.exitCode === 'number' ? result.exitCode : null;
  const body = typeof result?.output === 'string' ? result.output : '';
  const fullOutput = `${body.length > 0 ? body : '(no output)'}${result?.truncated ? '\n[truncated]' : ''}`;

  const target = describeTarget(name, input);

  // G6: quiet flat inline row for read-only tools; the icon carries the royal
  // accent while the verb and target stay neutral and scannable.
  const isPill =
    name === 'read_file' || name === 'search_code' || name === 'list_files' || name === 'web_fetch';

  if (isPill && !failed && !blocked) {
    return (
      <div className="flex min-w-0 items-center gap-2 py-0.5">
        <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-code text-ink-secondary">
          <Icon aria-hidden="true" className="h-3 w-3 text-royal-text" />
          {meta.label}
        </span>
        {target ? (
          <span className="min-w-0 flex-1 truncate font-mono text-code text-ink" title={target}>
            {target}
          </span>
        ) : (
          <span className="flex-1" />
        )}
        {running ? (
          <span className="flex shrink-0 items-center gap-1 font-mono text-micro text-royal-text">
            <span className="h-1.5 w-1.5 animate-pulse-dot rounded-full bg-royal-text" />
            RUNNING
          </span>
        ) : null}
        {result?.truncated ? (
          <span className="shrink-0 font-mono text-micro text-amber-text">TRUNCATED</span>
        ) : null}
      </div>
    );
  }

  const toolStatus: ToolResultStatus = running
    ? 'running'
    : blocked
      ? 'cancelled'
      : failed || (exitCode !== null && exitCode !== 0)
        ? 'error'
        : 'success';

  const badge = running ? (
    <span className="flex shrink-0 items-center gap-1 rounded border border-royal-border bg-royal px-1.5 py-0.5 font-mono text-micro text-royal-text">
      <span className="h-1.5 w-1.5 animate-pulse-dot rounded-full bg-royal-text" />
      RUNNING
    </span>
  ) : blocked ? (
    <span className="shrink-0 rounded border border-crimson-border bg-crimson-bg px-1.5 py-0.5 font-mono text-micro text-crimson-text">
      BLOCKED
    </span>
  ) : failed || (exitCode !== null && exitCode !== 0) ? (
    <span className="shrink-0 rounded border border-crimson-border bg-crimson-bg px-1.5 py-0.5 font-mono text-micro text-crimson-text">
      {exitCode !== null ? `EXIT ${exitCode}` : 'ERROR'}
    </span>
  ) : (
    <span className="shrink-0 rounded border border-emerald-border bg-emerald-bg px-1.5 py-0.5 font-mono text-micro text-emerald-text">
      {exitCode === 0 ? 'EXIT 0' : 'DONE'}
    </span>
  );

  return (
    <div
      className={cn(
        'overflow-hidden rounded-lg border bg-surface px-1 py-0.5',
        failed || blocked ? 'border-crimson-border' : 'border-line',
      )}
    >
      <ToolResult
        tool={name}
        title={target || meta.label}
        meta={target ? meta.label : undefined}
        status={toolStatus}
        kind={name === 'run_command' ? 'terminal' : name === 'web_fetch' ? 'request' : 'custom'}
        icon={
          <Icon
            aria-hidden="true"
            className={cn(
              'h-3.5 w-3.5',
              meta.tone === 'amber' ? 'text-amber-text' : 'text-royal-text',
            )}
          />
        }
        statusBadge={badge}
        defaultOpen={false}
        collapseOnComplete
        maxHeight={320}
        copyText={body.length > 0 ? fullOutput : undefined}
        contentClassName="overflow-auto p-3"
      >
        <ToolResultOutput language={outputLanguage(name)} className="text-code text-ink">
          {fullOutput}
        </ToolResultOutput>
      </ToolResult>
    </div>
  );
}
