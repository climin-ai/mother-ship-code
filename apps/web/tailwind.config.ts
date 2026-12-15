import type { Config } from 'tailwindcss';

/**
 * Every value here is lifted verbatim from DESIGN.md. Do not add colors, radii,
 * fonts or shadows that are not in the design system.
 *
 * Colors resolve to CSS custom properties defined in `src/index.css`, so the
 * same utility class serves both the dark (default) and light themes.
 */
export default {
  darkMode: ['class'],
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        base: 'var(--bg-base)',
        sidebar: 'var(--bg-sidebar)',
        surface: 'var(--bg-surface)',
        elevated: 'var(--bg-elevated)',
        line: {
          DEFAULT: 'var(--border-default)',
          strong: 'var(--border-strong)',
        },
        cherry: {
          DEFAULT: 'var(--primary)',
          hover: 'var(--primary-hover)',
          surface: 'var(--primary-surface)',
          text: 'var(--primary-text)',
        },
        royal: {
          DEFAULT: 'var(--secondary-bg)',
          border: 'var(--secondary-border)',
          text: 'var(--secondary-text)',
        },
        ink: {
          DEFAULT: 'var(--text-primary)',
          secondary: 'var(--text-secondary)',
          muted: 'var(--text-muted)',
        },
        emerald: {
          bg: 'var(--success-bg)',
          border: 'var(--success-border)',
          text: 'var(--success-text)',
        },
        amber: {
          bg: 'var(--warning-bg)',
          border: 'var(--warning-border)',
          text: 'var(--warning-text)',
        },
        crimson: {
          bg: 'var(--error-bg)',
          border: 'var(--error-border)',
          text: 'var(--error-text)',
        },
        focusring: 'var(--focus-ring)',
        backdrop: 'var(--backdrop)',
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      fontSize: {
        'page-title': ['1.25rem', { lineHeight: '1.75rem', fontWeight: '600' }],
        'section-title': ['0.9375rem', { lineHeight: '1.375rem', fontWeight: '600' }],
        body: ['0.84375rem', { lineHeight: '1.375rem', fontWeight: '400' }],
        ui: ['0.78125rem', { lineHeight: '1.125rem', fontWeight: '500' }],
        code: ['0.71875rem', { lineHeight: '1.125rem', fontWeight: '400' }],
        // Section labels are sentence case: uppercase + wide tracking reads as
        // a template, and it hurts legibility at 10.5px.
        micro: ['0.65625rem', { lineHeight: '0.875rem', fontWeight: '500', letterSpacing: '0' }],
      },
      height: {
        topbar: '44px',
        subheader: '44px',
      },
      minHeight: {
        topbar: '44px',
        subheader: '44px',
      },
      width: {
        sidebar: '240px',
        'drawer-files': '340px',
        'drawer-context': '360px',
      },
      maxWidth: {
        canvas: '896px',
      },
      boxShadow: {
        // Floating layers only — never used on resting cards (DESIGN.md §4).
        popover: 'var(--shadow-popover)',
        drawer: 'var(--shadow-drawer)',
      },
      borderRadius: {
        DEFAULT: '4px',
        md: '6px',
        lg: '8px',
        xl: '12px',
      },
      transitionDuration: {
        DEFAULT: '150ms',
      },
      keyframes: {
        'pulse-dot': {
          '0%, 100%': { opacity: '1' },
          '50%': { opacity: '0.35' },
        },
        'fade-in': {
          from: { opacity: '0' },
          to: { opacity: '1' },
        },
      },
      animation: {
        'pulse-dot': 'pulse-dot 1.4s ease-in-out infinite',
        'fade-in': 'fade-in 150ms ease-out',
      },
    },
  },
  plugins: [],
} satisfies Config;
