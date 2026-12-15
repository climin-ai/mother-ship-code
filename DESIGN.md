# DESIGN.md — Mothership Code UI Design System

* **Product:** Mothership Code (`https://github.com/climin-ai/mother-ship-code`)
* **UI Stack:** React + Vite + Tailwind CSS 4 + shadcn (`ui-sdk-luma` preset, Base UI SDK) + `@ai-sdk/react`
* **Default Theme:** Dark Mode (Light Mode supported via CSS variables)
* **Strict Rule:** Every UI screen, component, and state built for Mothership Code **MUST** follow this file strictly. Do **not** invent new colors, fonts, shadows, or radii outside this specification. **No neon glows, no neon colors, and no glassmorphism (`backdrop-blur` or frosted overlays) are permitted anywhere.** Surface colors stay solid and opaque.

---

## 1. Brand Feel & Design Principles

### Brand Feel
**Mothership Code** feels like a precision-engineered mission-control terminal for senior developers: **matte, quiet, solid, and authoritative**. It draws from the utilitarian clarity of Linear and OpenCode—near-black surfaces, crisp hairlines, one restrained red accent, and monospace telemetry that puts the agent's live work front and center.

### 3 Core Design Principles
1. **Solid & Matte, Never Flashy:** Surfaces are opaque near-blacks separated by `1px` hairlines. Zero neon, zero gradient washes, zero frosted glass. Hierarchy comes from surface elevation, typography, and a single red accent.
2. **Execution First, Chrome Second:** The full-width Agent Execution Canvas is the hero. Navigation, telemetry, and file trees stay compact or live in on-demand slide-over drawers.
3. **Explicit State & Safety:** Because the agent runs real commands on a Linux VPS, every destructive action, permission level, and tool state (running, passed, failed, aborted) must be unmistakable through color-coded badges and clear keyboard-accessible controls.

---

## 2. Color Palette (OKLCH)

Tokens are CSS custom properties defined in `apps/web/src/index.css`, sourced from the shadcn preset `ui-sdk-luma` (preset id `b51GFh7y6`). The neutral ramp and the single red accent are the preset's values verbatim.

### 2.1 Rule: one accent, semantic colour only where it means something

* **Chrome stays neutral.** Backgrounds, surfaces, borders and text are the grey ramp. A screen whose surfaces read red, blue or green has gone too far.
* **One accent.** The cherry red marks the primary action and the one number that matters. It appears once or twice per screen.
* **Semantic colour carries meaning only:** green for a passing check, amber for a file edit, red for a failure. Never decoration.
* **Icons take a text role** (`--muted-foreground` or `--text-muted`), never the accent, unless the colour carries meaning: a diff line, a passing check, a failed command. An amber pencil next to every file edit is decoration; an amber `M` in a changed-file list is information.

### 2.2 Dark Mode (default)

| Role | Token | OKLCH | Usage |
| :--- | :--- | :--- | :--- |
| Background (Base) | `--background` | `0.148 0.004 228.8` | Canvas, terminal output, diff base |
| Surface (Card) | `--card` | `0.218 0.008 223.9` | Composer, tool cards, modals, inputs |
| Surface (Elevated) | `--muted` | `0.275 0.011 216.9` | Hover states, secondary buttons, active tabs |
| Sidebar | `--sidebar` | `0.21 0.006 285.885` | Top bar, left sidebar, drawers |
| Border (Default) | `--border` | `1 0 0 / 10%` | Hairline dividers and resting card borders |
| Border (Strong) | `--input` | `1 0 0 / 15%` | Hover borders, interactive input borders |
| Primary | `--primary` | `0.455 0.188 13.697` | Primary CTAs, Send/Stop, active tab underline |
| Primary Hover | `--sidebar-primary` | `0.645 0.246 16.439` | Primary button hover |
| Primary Surface | `--primary-surface` | `0.235 0.045 14` | Active chips, diff deletions |
| Primary Text | `--primary-text` | `0.645 0.246 16.439` | Cherry text on dark surfaces |
| Text Primary | `--foreground` | `0.987 0.002 197.1` | Headings, active labels, body copy |
| Text Secondary | `--muted-foreground` | `0.723 0.014 214.4` | Labels, metadata, descriptions |
| Text Muted | `--text-muted` | `0.56 0.021 213.5` | **Decorative only** — never meaningful text |
| Ring (Focus) | `--ring` | `0.56 0.021 213.5` | Focus rings and the context ring |
| Destructive | `--destructive` | `0.704 0.191 22.216` | Failures, validation errors |

### 2.3 Light Mode

| Role | Token | OKLCH |
| :--- | :--- | :--- |
| Background | `--background` | `1 0 0` |
| Foreground | `--foreground` | `0.148 0.004 228.8` |
| Card | `--card` | `1 0 0` |
| Muted | `--muted` | `0.963 0.002 197.1` |
| Muted Foreground | `--muted-foreground` | `0.56 0.021 213.5` |
| Primary | `--primary` | `0.514 0.222 16.935` |
| Primary Foreground | `--primary-foreground` | `0.969 0.015 12.422` |
| Border | `--border` | `0.925 0.005 214.3` |
| Ring | `--ring` | `0.723 0.014 214.4` |

### 2.4 Semantic extensions (defined by this project, not the preset)

The preset ships `--destructive` only. Three semantic families are added so status is never conveyed by the accent alone:

| Family | Dark `bg` / `border` / `text` | Light `bg` / `border` / `text` |
| :--- | :--- | :--- |
| Success | `#0F2920` / `#1D5441` / `#34D399` | `#E6F6F0` / `#A7E3CE` / `#0F6E4E` |
| Warning | `#2B1E0A` / `#664615` / `#F59E0B` | `#FEF4E5` / `#F7D49C` / `#9A5B06` |
| Error | `#2D0E14` / `#7F1D1D` / `#F87171` | `#FDECEC` / `#F5B7B7` / `#B42318` |

Diff line colours: addition `#0F2920` / `#34D399`; deletion `--primary-surface` / `--primary-text`; hunk header `--secondary` / `--muted-foreground`.

### 2.5 Vocabulary alias

Components from the original build use project names. They resolve to the same variables, so both vocabularies work during the component migration:

| Project alias | Resolves to |
| :--- | :--- |
| `base`, `surface`, `elevated` | `background`, `card`, `muted` |
| `sidebar` | `sidebar` |
| `line`, `line-strong` | `border`, `input` |
| `ink`, `ink-secondary`, `ink-muted` | `foreground`, `muted-foreground`, `text-muted` |
| `cherry`, `cherry-hover`, `cherry-surface`, `cherry-text` | `primary`, `sidebar-primary`, `primary-surface`, `primary-text` |
| `royal`, `royal-border`, `royal-text` | `secondary`, `border`, `muted-foreground` |
| `emerald-*`, `amber-*`, `crimson-*` | success, warning, error families |

---

## 3. Typography

Only **two** font families are permitted:
* **UI / Sans:** `'Public Sans Variable', ui-sans-serif, system-ui, sans-serif`
* **Code / Telemetry / Mono:** `'JetBrains Mono', ui-monospace, SFMono-Regular, monospace`

Both are bundled locally via `@fontsource` and imported in `apps/web/src/main.tsx`, so Vite serves the assets from the same origin and the CSP can stay `default-src 'self'`.

### Label case rule
**Labels are sentence case.** `Section label`, not `SECTION LABEL`. Uppercase with wide tracking reads as a template and costs legibility at `10.5px`; hierarchy comes from size and colour instead. Letter spacing stays `0` for anything below `18px`.

### Type Scale

| Token | Size | Line Height | Weight | Usage |
| :--- | :--- | :--- | :--- | :--- |
| `text-page-title` | `20px` | `28px` | `600` | Login heading, empty-state titles |
| `text-section-title` | `15px` | `22px` | `600` | Modal headers, drawer titles |
| `text-body` | `13.5px` | `22px` | `400` | Agent narrative, composer, paragraphs |
| `text-ui` | `12.5px` | `18px` | `500` | Sidebar items, tabs, buttons |
| `text-code` | `11.5px` | `18px` | `400` | Shell output, diff, file paths |
| `text-micro` | `10.5px` | `14px` | `500` | Section labels, status text, readouts |

Numbers use `tabular-nums` and one format across a screen.

---

## 4. Spacing, Radius, Shadows & Breakpoints

### Spacing (`4px` grid)
Tailwind's standard scale, strictly: `1, 1.5, 2, 2.5, 3, 4, 5, 6, 8`. Fixed structural sizes are written as explicit values because Tailwind 4 has no named `width`/`height` theme keys:

| Element | Size |
| :--- | :--- |
| Top Workspace Tab Bar | `h-[44px]` |
| Workspace Sub-Header | `h-[44px]` |
| Left Collapsible Sidebar | `w-[240px]` |
| Right Drawers | `w-[340px]` (VPS Files) / `w-[360px]` (Context) |
| Agent Execution Canvas | `max-w-[896px]`, centered |

### Border Radius
Derived from `--radius: 0.625rem` (`10px`):

| Token | Size | Usage |
| :--- | :--- | :--- |
| `rounded-sm` | `6px` | Badges, inline code, chips |
| `rounded-md` | `8px` | Buttons, inputs, dropdown items |
| `rounded-lg` | `10px` | Tool cards, diff cards, alerts |
| `rounded-xl` | `14px` | Composer, modals |
| `rounded-full` | — | Status dots, context ring |

Nested radius: an inner radius equals the outer radius minus the padding between them, never less than `4px`.

### Shadows (no glows)
Resting cards use a `1px` hairline, never a shadow. Shadows are reserved for floating layers, pure neutral drops without colour:

* **Popover / Toast:** `0 8px 24px` neutral
* **Modal / Slide-Over Drawer:** `0 16px 40px` neutral

### Breakpoints (Tailwind default)
`sm 640px` · `md 768px` · `lg 1024px` · `xl 1280px`

---

## 5. Component Specifications

Every component implements all 6 states: **Default, Hover, Focus, Disabled, Loading, Error**. Where a component omits a state, it inherits the treatment in §5.0.

### 5.0 State inheritance
Default uses the component surface. Hover uses `--muted` on interactive children. Focus uses §7. Disabled keeps readable secondary text and suppresses interaction. Loading uses an inline spinner or a solid skeleton. Error uses the error surface with an explicit message. Static containers inherit hover and focus through their interactive children.

### 5.1 Buttons
* **Primary** (`Commit & Open PR`, `Clone to /workspaces`, `Send`): `bg-primary text-primary-foreground` with a hairline `--border` border and `text-ui font-semibold`. Hover `bg-sidebar-primary`. Focus `ring-2 ring-ring` with a `2px` offset. Disabled `bg-border text-muted-foreground`. Loading shows a `14px` monochrome spinner and disables pointer events. Error switches to the error surface.
* **Secondary:** `bg-muted text-foreground`, hover `bg-accent`.
* **Ghost / Icon:** `bg-transparent text-muted-foreground`, hover `bg-muted text-foreground`.
* **Quiet text button:** no border, no fill — `text-muted-foreground`, hover `bg-muted`. Used for preferences that are not guard states (mode, provider).

### 5.2 Inputs
* **Text / Password:** `bg-background text-foreground placeholder:text-muted-foreground` with a `1px --input` border, `rounded-md`. Hover `border-foreground`. Focus `border-ring ring-2 ring-ring`. Disabled `bg-sidebar text-muted-foreground`. Error: `border-destructive` + `11px` helper text below.
* **Floating Composer Container:** `bg-card border --input rounded-xl`. `focus-within` switches the border to the ring colour. While streaming, the submit button becomes a solid square Stop icon.

### 5.3 Cards (Tool Execution, Diff, Telemetry)
* Default: `bg-card border --border rounded-lg overflow-hidden`
* Hover: `bg-muted`
* Focus: `ring-2 ring-ring` on the trigger
* Loading: a `--secondary` badge with a static `RUNNING` label and a pulsing dot
* Error: header border `--destructive`; badge switches to the error surface

### 5.4 Modals & Popovers
* Backdrop: opaque `--backdrop`. No blur.
* Modal: `bg-card border --border rounded-xl` with a bordered header, scrollable body and a `--sidebar` footer.
* Popover: `bg-card border --border rounded-lg`.
* Escape closes, focus is trapped inside, and focus returns to the control that opened it. Confirm buttons are disabled while loading.

### 5.5 Top Workspace Bar
* Container: `h-[44px] bg-sidebar border-b border-border px-2.5`
* Tab states: default `text-muted-foreground`; hover `bg-card text-foreground`; active `bg-background font-medium` with a `2px --primary` bottom bar; focus ring per §7.
* The `tok/s` readout is plain mono text in the success colour, shown only while a run streams.

### 5.6 Status indicators
* A status is a `6px` dot plus neutral text — never a filled chip. The dot carries the semantic colour.
* A command (like `/next`) is plain mono text.
* Telemetry readouts are plain mono text, not bordered pills.

### 5.7 Toasts
* Position bottom-right (`bottom-5 right-5`), `z-50`, `rounded-lg px-3.5 py-2 text-[12px]`.
* `error` / `warning` use `role="alert"`; `success` / `info` use `role="status"`.
* Error: `--error-bg` fill with `--error-border` border and `--error-text` text. Success uses the success family.

---

## 6. Page Layouts

### 6.1 Single-Admin Login Screen (`/login`)
Full-viewport base canvas, centered `380px` card (`--card`, hairline border, `rounded-xl`, `p-6`):
1. Mothership logo mark + `Mothership Code` title + host subtitle
2. Single `Admin Password` input with an error state
3. Full-width cherry `Sign In` button with a loading spinner
4. Footer note: `Self-hosted VPS · HTTP-only JWT session`

### 6.2 Main Agent Workspace (`/`)
Strict 5-zone full-viewport (`h-screen w-screen overflow-hidden`) shell:
1. **Top Horizontal Workspace Tab Bar (`44px`):** Sidebar toggle, brand mark, VPS SSD indicator from `GET /api/v1/system`, horizontally scrollable repo tabs with close (`×`), `+ Clone Repo` trigger, and a `tok/s` readout shown only while streaming.
2. **Left Collapsible Sidebar (`240px`):** `Home`, live `Search sessions...`, `Automations` with a quiet `/next` label, `New session` button, a `VPS Projects` accordion with nested chat sessions, and a footer with the `/workspaces` mount path plus a `Docker OK` status dot.
3. **Full-Width Agent Execution Canvas (`flex-1`):** Sub-header (`44px`) with the project/session breadcrumb, `...` session actions menu, the circular Context Usage Ring, and the VPS Files drawer toggle. Below it a scrollable feed at `max-w-[896px] mx-auto` streaming trace pills, collapsible Shell cards, `Edit File` badges, summaries, and collapsible `Changed files` diff cards with a **Commit & Open PR** button.
4. **On-Demand Slide-Over Right Drawers:**
   * **Context & Telemetry Inspector (`360px`):** metric grid, raw message log, `Export JSON`.
   * **VPS Files & `PLAN.md` Drawer (`340px`):** changed-files list and the `/next` slice queue trigger.
5. **Floating Bottom Composer (`max-w-[896px] mx-auto`):** removable context chips, an auto-growing textarea supporting `/` commands, `@` files, `#` skills and `!` shell, and a bottom toolbar where only the **VPS SSD Permission** pill is bordered.

### 6.3 Modals
* **Provider & Model Selector (`max-w-2xl`):** search bar filtering grouped providers, with a `208px` right column for Reasoning Effort and model capabilities.
* **Clone GitHub Repo Modal (`max-w-md`):** repository URL, optional encrypted PAT, `Cancel` and `Clone to /workspaces`.

---

## 7. Accessibility

* **Contrast (WCAG AA minimum):** `4.5:1` for body and UI text, `3:1` for large text, icons, interactive borders and focus rings. Verified numerically, not by eye. `--text-muted` is decorative only and is never used for text that carries information.
* **Focus Rings:** always visible, `2px` with a `2px` offset, `--ring` colour. Never `outline: none` without a replacement.
* **Keyboard Navigation:** `Tab` moves Top Bar → Sidebar → Sub-Header → Feed → Composer. `Enter` submits the composer; `Shift+Enter` inserts a newline. `Escape` closes any modal or drawer and restores focus to its trigger. `Ctrl+K` focuses session search.
* **Screen Readers & Semantics:** native `<button>`, `<details>/<summary>`, `<aside>` and `<main>`. Streaming output uses `aria-live="polite"`; error toasts use `role="alert"`. Only **one** element announces a given failure.

---

## 8. Right-to-Left

`components.json` declares `"rtl": true`, so components generated by the shadcn CLI emit logical properties and mirror correctly.

Hand-written components follow the same rule:
* Use logical properties: `ps-*`/`pe-*`, `ms-*`/`me-*`, `start-*`/`end-*`, `text-start`, `border-s`/`border-e`.
* Never use `ml-*`, `mr-*`, `pl-*`, `pr-*`, `left-*`, `right-*`, `text-left` or `text-right`, except for a centring pair like `left-1/2 -translate-x-1/2`, which is direction-neutral.
* Mirror directional icons only; keep media controls and objects as they are.

---

Part of the design system follows [unslop by @heydamir](https://x.com/heydamir) (CC BY 4.0) for its label-case, icon and badge rules.
