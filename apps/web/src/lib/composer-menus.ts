import type { SessionMode } from '@mothership/shared';

/**
 * G2 — pure helpers for the composer `@file` mention and `/` command menus.
 *
 * Keeping the token detection, filtering and insertion here makes the keyboard
 * behavior deterministic and testable without a DOM.
 */
export interface MentionToken {
  start: number;
  end: number;
  query: string;
}

export function findFileMention(value: string, caret: number): MentionToken | null {
  const end = Math.min(Math.max(caret, 0), value.length);
  const before = value.slice(0, end);
  const match = /(?:^|\s)@([A-Za-z0-9_./-]*)$/.exec(before);
  if (!match) return null;

  const query = match[1] ?? '';
  return { start: end - query.length - 1, end, query };
}

export function filterFileMentions(files: string[], query: string, limit = 12): string[] {
  const needle = query.trim().toLowerCase();
  const matching = files.filter((file) => file.toLowerCase().includes(needle));
  const ranked =
    needle.length === 0
      ? matching
      : [...matching].sort((a, b) => {
          const aPrefix = a.toLowerCase().startsWith(needle) ? 0 : 1;
          const bPrefix = b.toLowerCase().startsWith(needle) ? 0 : 1;
          return aPrefix - bPrefix;
        });

  return ranked.slice(0, limit);
}

export function insertFileMention(
  value: string,
  token: MentionToken,
  path: string,
): { value: string; caret: number } {
  const insertion = `@${path} `;
  const next = value.slice(0, token.start) + insertion + value.slice(token.end);
  return { value: next, caret: token.start + insertion.length };
}

export type SlashAction = 'next' | 'compact' | 'diff' | 'clear' | 'mode';

export interface SlashCommand {
  command: string;
  description: string;
  action: SlashAction;
  mode?: SessionMode;
}

export const SLASH_COMMANDS: SlashCommand[] = [
  {
    command: '/next',
    description: 'Execute next unchecked PLAN.md slice',
    action: 'next',
  },
  {
    command: '/compact',
    description: 'Summarize session into a fresh continuation thread',
    action: 'compact',
  },
  {
    command: '/diff',
    description: 'Open VPS Files & PLAN.md drawer',
    action: 'diff',
  },
  {
    command: '/clear',
    description: 'Start a new session in this workspace',
    action: 'clear',
  },
  {
    command: '/build',
    description: 'Switch composer mode to Build',
    action: 'mode',
    mode: 'build',
  },
  {
    command: '/plan',
    description: 'Switch composer mode to Plan',
    action: 'mode',
    mode: 'plan',
  },
  {
    command: '/ask',
    description: 'Switch composer mode to Ask',
    action: 'mode',
    mode: 'ask',
  },
];

export function findSlashQuery(value: string, caret: number): MentionToken | null {
  const end = Math.min(Math.max(caret, 0), value.length);
  const before = value.slice(0, end);
  if (!before.startsWith('/') || /\s/.test(before)) return null;
  return { start: 0, end, query: before.slice(1) };
}

export function filterSlashCommands(query: string): SlashCommand[] {
  const needle = query.trim().toLowerCase();
  return SLASH_COMMANDS.filter((entry) => entry.command.slice(1).startsWith(needle));
}

export const SHELL_DISABLED_MESSAGE =
  'Shell execution is disabled on this deployment (D2.1). Remove the ! command and use workspace file tools instead.';

export function shellDisabledSubmissionError(
  value: string,
  runCommandEnabled: boolean,
): string | null {
  if (runCommandEnabled) return null;
  return value.trimStart().startsWith('!') ? SHELL_DISABLED_MESSAGE : null;
}
