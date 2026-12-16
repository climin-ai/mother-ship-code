import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyTextToClipboard } from '../clipboard';
import { formatShippedPrDate, safePullRequestUrl } from '../shipped-prs';

const srcRoot = path.resolve(import.meta.dirname, '../..');
const source = (relative: string) => fs.readFileSync(path.join(srcRoot, relative), 'utf8');

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('G1 shipped PR helpers', () => {
  it('only allows strict GitHub pull request URLs as links', () => {
    expect(safePullRequestUrl('https://github.com/zvirox/net-watch-pro/pull/3')).toBe(
      'https://github.com/zvirox/net-watch-pro/pull/3',
    );
    expect(safePullRequestUrl('javascript:alert(1)')).toBeNull();
    expect(safePullRequestUrl('https://evil.example/o/r/pull/3')).toBeNull();
    expect(safePullRequestUrl('https://github.com/zvirox/net-watch-pro')).toBeNull();
    expect(safePullRequestUrl(null)).toBeNull();
    expect(safePullRequestUrl(undefined)).toBeNull();
  });

  it('formats a created_at timestamp and preserves an invalid value', () => {
    const formatted = formatShippedPrDate('2026-12-16T12:00:00.000Z');
    expect(formatted).toContain('Dec 16, 2026');
    expect(formatShippedPrDate('not-a-date')).toBe('not-a-date');
  });
});

describe('G1 clipboard helper', () => {
  it('uses navigator.clipboard.writeText when available', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });

    await expect(copyTextToClipboard('hello')).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith('hello');
  });

  it('returns false safely when neither clipboard nor document exists', async () => {
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('document', undefined);

    await expect(copyTextToClipboard('hello')).resolves.toBe(false);
  });

  it('falls back to execCommand when the clipboard API rejects', async () => {
    const textarea = {
      value: '',
      style: {} as Record<string, string>,
      setAttribute: vi.fn(),
      select: vi.fn(),
    };
    const execCommand = vi.fn(() => true);
    const documentStub = {
      createElement: vi.fn(() => textarea),
      body: { appendChild: vi.fn(), removeChild: vi.fn() },
      execCommand,
    };
    vi.stubGlobal('navigator', {
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    });
    vi.stubGlobal('document', documentStub);

    await expect(copyTextToClipboard('fallback')).resolves.toBe(true);
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(textarea.value).toBe('fallback');
    expect(documentStub.body.removeChild).toHaveBeenCalledWith(textarea);
  });
});

describe('G1 WorkspaceDetails Shipped PRs contract', () => {
  it('uses the exact GET /workspaces/:id/prs list type and safe rendering', () => {
    const api = source('lib/api.ts');
    expect(api).toContain('export interface WorkspacePullRequest');
    expect(api).toContain('pr_number: number | null');
    expect(api).toContain('title: string');
    expect(api).toContain('pr_url: string | null');
    expect(api).toContain('get<Paginated<WorkspacePullRequest>>');
    // ShippedPullRequest remains the createPr response type.
    expect(api).toContain('export interface ShippedPullRequest');
    expect(api).toContain('branch_name: string');
    expect(api).toContain('commit_sha: string');

    const details = source('components/canvas/WorkspaceDetails.tsx');
    expect(details).toContain('api.workspaces.prs(activeWorkspaceId)');
    expect(details).toContain('let cancelled = false;');
    expect(details).toContain('if (!cancelled) setPrs(result.data)');
    expect(details).toContain('return () => {');
    expect(details).toContain('cancelled = true;');
    expect(details).toContain('safePullRequestUrl(pr.pr_url)');
    expect(details).toContain('formatShippedPrDate(pr.created_at)');
    expect(details).toContain('PR #${pr.pr_number}');
    expect(details).toContain('PR pending');
    expect(details).toContain('Loading shipped pull requests…');
    expect(details).toContain('No pull requests shipped from this workspace yet.');
    expect(details).toContain('role="alert"');
    expect(details).toContain('Shipped Pull Requests');
    expect(source('lib/shipped-prs.ts')).toContain('isPullRequestUrl');
  });
});

describe('G1 MarkdownText copy UI contract', () => {
  it('renders a Copy/Copied button with cleanup and solid tokens', () => {
    const markdown = source('components/canvas/MarkdownText.tsx');
    expect(markdown).toContain('aria-label="Copy code"');
    expect(markdown).toContain("copied ? 'Copied ✓' : 'Copy'");
    expect(markdown).toContain('copyTextToClipboard(code)');
    expect(markdown).toContain('clearTimeout(timerRef.current)');
    expect(markdown).toContain('timerRef.current = setTimeout');
    expect(markdown).toContain(
      'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
    );
    expect(markdown).toContain('bg-canvas');
    expect(markdown).toContain('border-line');
    expect(markdown).toContain('font-mono');
  });
});

describe('G1 sidebar navigation contract', () => {
  it('wires Home to overview mode and Automations to the VPS Files drawer', () => {
    const sidebar = source('components/layout/LeftSidebar.tsx');
    expect(sidebar).toContain('useInspectorStore');
    expect(sidebar).toContain('refreshPlan');
    expect(sidebar).toContain("aria-current={!activeSession ? 'page' : undefined}");
    expect(sidebar).toContain('selectSession(null)');
    expect(sidebar).toContain('closeMobileSidebar();');
    expect(sidebar).toContain('openCloneModal();');
    expect(sidebar).toContain("setDrawer('files')");

    const store = source('store/session-store.tsx');
    expect(store).toContain('selectSession: (sessionId: string | null) => void');
    expect(store).toContain('overviewModeRef');
    expect(store).toContain('if (overviewModeRef.current) return null;');
    expect(store).toContain('setActiveSessionId(null);');
    expect(store).toContain('lastWorkspaceIdRef.current = workspaceId');
  });
});

describe('G1 Welcome Tour wiring contract', () => {
  it('opens automatically once, persists dismissal and reopens from Settings/WorkspaceDetails', () => {
    const page = source('pages/WorkspacePage.tsx');
    expect(page).toContain('isWelcomeTourDismissed()');
    expect(page).toContain('WelcomeTourDialog');
    expect(page).toContain('open={tourOpen}');
    expect(page).toContain('<SettingsDialog');
    expect(page).toContain('onOpenTour={() => setTourOpen(true)}');
    expect(page).toContain('<WorkspaceDetails onOpenTour={() => setTourOpen(true)} />');

    const settings = source('components/settings/SettingsDialog.tsx');
    expect(settings).toContain('Product Tour');
    expect(settings).toContain('onOpenTour');
    expect(settings).toContain('closeSettings();');

    const details = source('components/canvas/WorkspaceDetails.tsx');
    expect(details).toContain('Product Tour');
    expect(details).toContain('onOpenTour');

    const tour = source('components/modals/WelcomeTourDialog.tsx');
    expect(tour).toContain('dismissWelcomeTour()');
    expect(tour).toContain('Previous');
    expect(tour).toContain('Next');
    expect(tour).toContain('Skip');
    expect(tour).toContain('Get Started');
    expect(tour).toContain('Clone Your First Repo');
    expect(tour).toContain('ArrowLeft');
    expect(tour).toContain('ArrowRight');
    expect(tour).toContain("event.key === 'Escape'");
    expect(tour).toContain('{step + 1} / {STEPS.length}');
    expect(tour.match(/title: '/g)?.length).toBe(5);
    expect(tour).toContain('Welcome to Mothership Code');
    expect(tour).toContain('BYO Providers & Nexus Auto');
    expect(tour).toContain('/next, @file & Sandboxed Tools');
    expect(tour).toContain('Snapshot Diffs & One-Click PRs');
    expect(tour).toContain('Attachments, Vision & Themes');
  });
});
