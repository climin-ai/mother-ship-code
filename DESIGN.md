# DESIGN.md — Mothership Code UI Design System

* **Product:** Mothership Code (`https://github.com/climin-ai/mother-ship-code`)
* **UI Stack:** React + Vite + Tailwind CSS + shadcn/ui + `@ai-sdk/react`
* **Default Theme:** Dark Mode (Light Mode supported via CSS variables)
* **Strict Rule:** Every UI screen, component, and state built for Mothership Code **MUST** follow this file strictly. Do **not** invent new colors, fonts, shadows, or radii outside this specification. **No neon glows, no neon colors, and no glassmorphism (`backdrop-blur` or translucent overlays) are permitted anywhere.** Only solid colors are allowed.

---

## 1. Brand Feel & Design Principles

### Brand Feel
**Mothership Code** feels like a precision-engineered mission-control terminal for senior developers: **matte, quiet, solid, and authoritative**. It draws from the utilitarian clarity of Linear and OpenCode—high-contrast matte surfaces, crisp `1px` borders, restrained royal accents, and monospace telemetry that puts the agent's live work front and center.

### 3 Core Design Principles
1. **Solid & Matte, Never Flashy:** Every surface is an opaque, solid color separated by `1px` structural borders. Zero neon glows, zero gradients, zero frosted glass. Visual hierarchy comes from surface elevation, typography, and restrained cherry-red / royal-blue accents.
2. **Execution First, Chrome Second:** The full-width Agent Execution Canvas is the hero. Navigation, telemetry, and file trees stay compact or live in on-demand slide-over drawers so the developer can read diffs, shell logs, and tool calls without clutter.
3. **Explicit State & Safety:** Because the agent runs real commands on a Linux VPS, every destructive action, permission level, and tool state (running, passed, failed, aborted) must be unmistakable through solid color-coded badges and clear keyboard-accessible controls.

---

## 2. Color Palette (Solid HEX Only)

All colors are strictly opaque HEX values. Map these to CSS custom properties in `apps/web/src/index.css` for shadcn/ui and Tailwind CSS.

**Icons take a text role** (`--text-secondary` or `--text-muted`), never the accent, unless the colour carries meaning: a diff line, a passing check, a failed command. An amber pencil next to every file edit is decoration; an amber `M` in a changed-file list is information.

### Dark Mode (Default)

| Role | Token | HEX | Usage |
| :--- | :--- | :--- | :--- |
| **Background (Base)** | `--bg-base` | `#0A0B0D` | Main app canvas, code/terminal output blocks, diff base |
| **Surface (Sidebar)** | `--bg-sidebar` | `#111215` | Top workspace bar, left sidebar, slide-over drawers, modal footers |
| **Surface (Card)** | `--bg-surface` | `#16181D` | Composer card, tool cards, modals, popovers, inputs |
| **Surface (Elevated)** | `--bg-elevated` | `#1C1F26` | Hover states on cards/rows, secondary buttons, active tabs |
| **Border (Default)** | `--border-default` | `#23262E` | Structural dividers and decorative card borders |
| **Border (Strong)** | `--border-strong` | `#343844` | Decorative hover borders |
| **Primary (Cherry Red)** | `--primary` | `#8E132D` | Primary CTAs, Send/Stop button, active tab underline |
| **Primary Hover** | `--primary-hover` | `#A81837` | Hover state for primary buttons |
| **Primary Surface** | `--primary-surface` | `#260E14` | Solid dark cherry background for active chips, Full-SSD warning, diff deletions |
| **Primary Text** | `--primary-text` | `#E85A76` | Cherry text on dark surfaces, active session label, destructive links |
| **Secondary (Royal Blue)** | `--secondary-bg` | `#15233D` | Solid royal dark blue background for tool badges, `/next` tags, Workspace Jail pill |
| **Secondary Border** | `--secondary-border` | `#254173` | `1px` border for royal blue badges and active plan cards |
| **Secondary Text** | `--secondary-text` | `#7BA7F0` | Royal blue text/icons on dark surfaces |
| **Text Primary** | `--text-primary` | `#E4E4E7` | Headings, active labels, primary body copy |
| **Text Secondary** | `--text-secondary` | `#A1A1AA` | Descriptions, metadata, placeholders, interactive borders |
| **Text Muted** | `--text-muted` | `#71717A` | Decorative details only |
| **Success (Emerald)** | `--success-bg` / `--success-border` / `--success-text` | `#0F2920` / `#1D5441` / `#34D399` | Passing tests, `exit 0`, live `tok/s` pill, diff additions, Read-Only SSD mode |
| **Warning (Amber)** | `--warning-bg` / `--warning-border` / `--warning-text` | `#2B1E0A` / `#664615` / `#F59E0B` | `Edit File` badges, modified files (`M`), Extended VPS Path mode |
| **Error (Crimson)** | `--error-bg` / `--error-border` / `--error-text` | `#2D0E14` / `#7F1D1D` / `#F87171` | Failed shell commands, validation errors, path-jail violations |

### Light Mode

| Role | Token | HEX | Usage |
| :--- | :--- | :--- | :--- |
| **Background (Base)** | `--bg-base` | `#F8F9FA` | Main app canvas, terminal/diff base |
| **Surface (Sidebar)** | `--bg-sidebar` | `#F1F3F5` | Top workspace bar, left sidebar, drawers, modal footers |
| **Surface (Card)** | `--bg-surface` | `#FFFFFF` | Composer card, tool cards, modals, popovers, inputs |
| **Surface (Elevated)** | `--bg-elevated` | `#E9ECEF` | Hover states on rows/cards, secondary buttons |
| **Border (Default)** | `--border-default` | `#DEE2E6` | Decorative structural dividers and borders |
| **Border (Strong)** | `--border-strong` | `#ADB5BD` | Decorative hover borders |
| **Primary (Cherry Red)** | `--primary` | `#8E132D` | Primary CTAs, active tab underline |
| **Primary Hover** | `--primary-hover` | `#750F25` | Hover state for primary buttons |
| **Primary Surface** | `--primary-surface` | `#F9E6EA` | Solid light cherry background for active chips and diff deletions |
| **Primary Text** | `--primary-text` | `#8E132D` | Cherry text on light surfaces |
| **Secondary (Royal Blue)** | `--secondary-bg` | `#E8EFFB` | Solid light royal blue background for tool badges and `/next` tags |
| **Secondary Border** | `--secondary-border` | `#B6CCF2` | `1px` border for royal blue badges |
| **Secondary Text** | `--secondary-text` | `#1D407A` | Royal blue text/icons on light surfaces and focus rings against `#F8F9FA` (§7) |
| **Text Primary** | `--text-primary` | `#111318` | Headings, primary body copy |
| **Text Secondary** | `--text-secondary` | `#495057` | Descriptions, metadata, placeholders, interactive borders |
| **Text Muted** | `--text-muted` | `#6C757D` | Decorative details only |
| **Success (Emerald)** | `--success-bg` / `--success-border` / `--success-text` | `#E6F6F0` / `#A7E3CE` / `#0F6E4E` | Passing tests, live `tok/s`, diff additions |
| **Warning (Amber)** | `--warning-bg` / `--warning-border` / `--warning-text` | `#FEF4E5` / `#F7D49C` / `#9A5B06` | `Edit File` badges, Extended VPS Path mode |
| **Error (Crimson)** | `--error-bg` / `--error-border` / `--error-text` | `#FDECEC` / `#F5B7B7` / `#B42318` | Failed commands, validation errors |

---

## 3. Typography

**Labels are sentence case.** `Section label`, not `SECTION LABEL`. Uppercase with wide tracking reads as a template and costs legibility at `10.5px`; hierarchy comes from size and colour instead. Letter spacing stays at `0` for anything below `18px`.

Only **two** font families are permitted:
* **UI / Sans:** `'Inter', system-ui, -apple-system, sans-serif`
* **Code / Telemetry / Mono:** `'JetBrains Mono', ui-monospace, SFMono-Regular, monospace`

Bundle `@fontsource/inter` and `@fontsource/jetbrains-mono` in `apps/web`. Import the weights used below in `apps/web/src/main.tsx` so Vite serves the font assets from the same origin. Do not load external stylesheets or Google Fonts.

### Type Scale

| Token | Size | Line Height | Weight | Font | Usage |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `text-page-title` | `20px` (`1.25rem`) | `28px` (`1.4`) | `600` (SemiBold) | Inter | Login screen heading, empty-state titles |
| `text-section-title` | `15px` (`0.9375rem`) | `22px` (`1.45`) | `600` (SemiBold) | Inter | Modal headers, drawer titles, agent summary headers |
| `text-body` | `13.5px` (`0.84375rem`) | `22px` (`1.6`) | `400` (Regular) | Inter | Agent narrative output, composer input, paragraphs |
| `text-ui` | `12.5px` (`0.78125rem`) | `18px` (`1.44`) | `500` (Medium) | Inter | Sidebar items, workspace tabs, buttons, dropdown options |
| `text-code` | `11.5px` (`0.71875rem`) | `18px` (`1.56`) | `400` (Regular) | JetBrains Mono | Shell stdout/stderr, unified `git diff`, file paths |
| `text-micro` | `10.5px` (`0.65625rem`) | `14px` (`1.33`) | `500` (Medium) | Inter / Mono | Section labels, quiet status text, telemetry readouts |

---

## 4. Spacing, Radius, Shadows & Breakpoints

### Spacing Scale (`4px` Base Grid)
Use Tailwind's standard `4px` scale strictly:
* `4px` (`1`), `6px` (`1.5`), `8px` (`2`), `10px` (`2.5`), `12px` (`3`), `16px` (`4`), `20px` (`5`), `24px` (`6`), `32px` (`8`).
* **Fixed Structural Heights & Widths:**
  * Top Workspace Tab Bar: `44px`
  * Workspace Sub-Header: `44px`
  * Left Collapsible Sidebar: `240px`
  * Right Slide-Over Drawers: `340px` (VPS Files) / `360px` (Context & Telemetry)
  * Agent Execution Canvas max-width: `896px` (`max-w-4xl`, centered)

### Border Radius
* **Badges / Inline Code / Chips:** `4px` (`rounded`)
* **Buttons / Inputs / Dropdown Items:** `6px` (`rounded-md`)
* **Tool Cards / Diff Cards / Alerts:** `8px` (`rounded-lg`)
* **Composer Card / Modals:** `12px` (`rounded-xl`)
* **Status Dots / Context Ring:** `9999px` (`rounded-full`)

### Shadows (No Glows)
Use flat `1px` borders (`--border-default`) for all resting cards. Shadows are reserved **only** for floating layers (popovers, drawers, modals, toasts) using pure dark drop shadows without color glow:
* **Popover / Toast:** `0 8px 24px #000000` (Dark) / `0 8px 24px #CED4DA` (Light)
* **Modal / Slide-Over Drawer:** `0 16px 40px #000000` (Dark) / `0 16px 40px #ADB5BD` (Light)

### Breakpoints (Tailwind Default)
* `sm`: `640px` (Mobile/tablet transition; drawers become full-width below `640px`)
* `md`: `768px` (Top speed pill visible; sidebar collapsible)
* `lg`: `1024px` (Standard laptop workspace)
* `xl`: `1280px` (VPS SSD status pill visible in top bar)

---

## 5. Component Specifications (Tailwind + shadcn/ui)

Every component must implement all 6 states: **Default, Hover, Focus, Disabled, Loading, Error**.

Where a component omits a state, inherit the following treatment. Default uses the component surface. Hover uses the elevated surface on interactive children. Focus uses §7. Disabled controls keep readable secondary text and suppress interaction. Loading uses an inline spinner or solid skeleton with a busy indication. Error uses the error surface, readable error text and an explicit message. Static containers inherit hover and focus through their interactive children.

Examples below use dark tokens. For both themes, use `--text-secondary` for readable muted labels, placeholders and interactive boundaries. Use `--text-primary` for hover boundaries. Decorative dividers may use `--border-default`. Keep cherry fills and active accents. A required control outline must remain visible independently of the fill. Use white on cherry buttons. Focus styles from §7 take precedence in every state.

### 5.1 Buttons
* **Primary Button** (e.g., *Commit & Open PR*, *Clone to /workspaces*, *Send Prompt*):
  * `default`: `bg-[#8E132D] text-[#FFFFFF] border border-[#A1A1AA] rounded-md px-3.5 py-1.5 text-[12.5px] font-semibold`
  * `hover`: `bg-[#A81837] border-[#E4E4E7]`
  * `focus`: `ring-2 ring-[#7BA7F0] ring-offset-2 ring-offset-[#0A0B0D]`
  * `disabled`: `bg-[#23262E] text-[#A1A1AA] border-[#23262E] cursor-not-allowed`
  * `loading`: Shows inline `14px` monochrome spinner (`animate-spin`), label dims to `#E4E4E7`, pointer events disabled.
  * `error`: Switches to `#2D0E14` fill with `#F87171` border and `#F87171` text.
* **Secondary Button** (e.g., *Cancel*, *Export JSON*):
  * `default`: `bg-[#1C1F26] text-[#E4E4E7] border border-[#A1A1AA] rounded-md px-3 py-1.5 text-[12.5px] font-medium`
  * `hover`: `bg-[#23262E] border-[#E4E4E7]`
  * `focus`: `ring-2 ring-[#7BA7F0] ring-offset-2 ring-offset-[#0A0B0D]`
  * `disabled`: `bg-[#16181D] text-[#A1A1AA] border-[#23262E] cursor-not-allowed`
* **Ghost / Icon Button** (e.g., *Sidebar toggle*, *Extensions*, *Session menu*):
  * `default`: `bg-[#111215] text-[#A1A1AA] rounded-md p-1.5`
  * `hover`: `bg-[#16181D] text-[#E4E4E7]`
  * `focus`: `ring-2 ring-[#7BA7F0] ring-offset-2 ring-offset-[#0A0B0D]`
  * `disabled`: `text-[#A1A1AA] cursor-not-allowed`

### 5.2 Inputs & Textareas
* **Text / Password Input** (Login, Clone Repo URL, GitHub PAT, Search):
  * `default`: `bg-[#0A0B0D] text-[#E4E4E7] placeholder-[#A1A1AA] border border-[#A1A1AA] rounded-md px-3 py-2 text-[12.5px]`
  * `hover`: `border-[#E4E4E7]`
  * `focus`: `border-[#7BA7F0] ring-2 ring-[#7BA7F0] ring-offset-2 ring-offset-[#0A0B0D]`
  * `disabled`: `bg-[#111215] text-[#A1A1AA] cursor-not-allowed`
  * `loading`: Right-aligned `14px` spinner inside input; `readonly` attribute applied.
  * `error`: `border-[#F87171]` + solid `#F87171` helper text (`11px`) below.
* **Floating Composer Container:**
  * `default`: `bg-[#16181D] border border-[#A1A1AA] rounded-xl`
  * `focus-within`: `border-[#7BA7F0] ring-2 ring-[#7BA7F0] ring-offset-2 ring-offset-[#0A0B0D]`
  * `disabled` / `loading` (Streaming): Submit button turns into a solid square **Stop** icon (`#8E132D`); textarea remains editable for queueing.

### 5.3 Cards (Tool Execution, Diff, Telemetry)
* **Default:** `bg-[#16181D] border border-[#23262E] rounded-lg overflow-hidden`
* **Hover (Interactive/Collapsible Summary):** `bg-[#1C1F26]`
* **Focus:** `ring-2 ring-[#7BA7F0] ring-offset-2 ring-offset-[#0A0B0D]` on `<summary>` or card trigger.
* **Loading (Running Tool):** Status badge switches to `#15233D` / `#7BA7F0` with static `RUNNING` label + solid pulse dot.
* **Error (Failed Command):** Header border highlights `#7F1D1D`; badge switches to `#2D0E14` / `#F87171` (`EXIT 1`).
* **Diff Line Colors (Solid Only):**
  * Addition: `bg-[#0F2920] text-[#34D399]`
  * Deletion: `bg-[#260E14] text-[#E85A76]`
  * Hunk Header: `bg-[#15233D] text-[#7BA7F0]`

### 5.4 Modals & Popovers
* **Backdrop:** Opaque `#000000` in dark mode and `#F8F9FA` in light mode. No blur or transparency.
* **Modal Container:** `bg-[#16181D] border border-[#23262E] rounded-xl` with `px-4 py-3` header (`border-b border-[#23262E]`), scrollable body, and `bg-[#111215]` footer (`border-t border-[#23262E]`).
* **Popover (Permissions, Extensions, `+` Menu, Mode):** `bg-[#16181D] border border-[#23262E] rounded-lg p-1.5`.
* **States:** Supports keyboard `Escape` to close, focus trap inside modal, and disabled confirm button while `loading`.

### 5.5 Top Workspace Navbar
* **Container:** `h-[44px] bg-[#111215] border-b border-[#23262E] px-2.5 flex items-center justify-between`
* **Workspace Tab States:**
  * `default`: `text-[#A1A1AA] bg-[#111215]`
  * `hover`: `text-[#E4E4E7] bg-[#16181D]`
  * `active`: `text-[#E4E4E7] bg-[#0A0B0D] font-medium` with a `2px` solid `#8E132D` bottom bar.
  * `focus`: `ring-2 ring-[#7BA7F0] ring-offset-2 ring-offset-[#0A0B0D]`

### 5.6 Tables (Telemetry & Raw Message Logs)
* **Container:** `w-full border border-[#23262E] rounded-lg overflow-hidden bg-[#16181D]`
* **Header:** `bg-[#111215] text-[10.5px] uppercase tracking-wider text-[#A1A1AA] border-b border-[#23262E]`
* **Row States:**
  * `default`: `border-b border-[#23262E] text-[11.5px] font-mono text-[#E4E4E7]`
  * `hover`: `bg-[#1C1F26]`
  * `selected`: `bg-[#260E14] text-[#E85A76]`
  * `loading`: Solid `#1C1F26` skeleton bars (`animate-pulse`, no shimmer gradient).
  * `error`: Full-width solid `#2D0E14` banner row with `#F87171` message.

### 5.7 Toasts (Notifications)
* **Position:** Bottom-right (`bottom-5 right-5`), `z-50`, solid `rounded-lg px-3.5 py-2 text-[12px]`.
* **Variants:**
  * `default / info`: `bg-[#16181D] border border-[#8E132D] text-[#E4E4E7]`
  * `success`: `bg-[#0F2920] border border-[#1D5441] text-[#34D399]`
  * `warning`: `bg-[#2B1E0A] border border-[#664615] text-[#F59E0B]`
  * `error`: `bg-[#2D0E14] border border-[#7F1D1D] text-[#F87171]`

---

## 6. Page Layouts (Every Screen in `PRD.md`)

### 6.1 Single-Admin Login Screen (`/login`)
* **Layout:** Full-viewport `#0A0B0D` canvas, centered `380px` solid card (`#16181D`, `1px` `#23262E` border, `rounded-xl`, `p-6`).
* **Elements:**
  1. Mothership Code hexagonal icon (`#260E14` fill, `#8E132D` border) + `Mothership Code` title + VPS domain subtitle (`mothership.zvirox.in`).
  2. Single `Admin Password` input (`type="password"`) with error state for invalid credentials.
  3. Full-width Cherry Red `Sign In` button (with loading spinner state).
  4. Footer note: `Self-hosted VPS · HTTP-only JWT session`.

### 6.2 Main Agent Workspace (`/`)
Strict 5-zone full-viewport (`h-screen w-screen overflow-hidden`) shell:
1. **Top Horizontal Workspace Tab Bar (`44px`):** Sidebar toggle, brand mark, VPS SSD indicator (`vps-eu-1 · 12.4 GB / 40 GB` from authenticated `GET /api/v1/system`), horizontally scrollable cloned-repo tabs with close (`×`), `+ Clone Repo` trigger, and a live `tok/s` readout shown only while a run is streaming — an idle placeholder reads as a broken instrument.
2. **Left Collapsible Sidebar (`240px`):**
   * Top quick actions: `Home`, live `Search sessions...` input, `Automations` with a quiet mono `/next` label, and `New session` button. A command is shown as mono text, not a filled chip.
   * Scrollable `VPS Projects` accordion showing all cloned repos with expandable nested chat sessions.
   * Footer: `/workspaces` mount path + a `Docker OK` status line when public `GET /api/v1/health` returns `200` with `{"status":"ok"}`. The colour lives in a `6px` status dot; the label stays neutral text.
3. **Full-Width Agent Execution Canvas (`flex-1`):**
   * **Sub-Header (`44px`):** Project/session breadcrumb + `...` session actions menu (Rename, Export, Delete) on the left; Circular Context Usage Ring (e.g., `9.8%`), Extensions popover (`MCP` and `Plugins` informational only in v1, `Skills`), and VPS Files drawer toggle on the right.
     * Rename uses `PATCH /api/v1/sessions/:id`, Export uses `GET /api/v1/sessions/:id/export` and Delete uses `DELETE /api/v1/sessions/:id`.
   * **Scrollable Feed (`max-w-4xl mx-auto`):** Chronological stream of inline `Read File` / `Search Code` trace pills, collapsible `Shell` stdout/stderr cards, `Edit File` badges, structured markdown summaries, and collapsible `Changed files` unified `git diff` cards with a **Commit & Open PR** button. Show collapsed lockfiles in the review list with their change counts. A collapsed entry is part of the reviewed snapshot.
4. **Floating Bottom Composer (`max-w-4xl mx-auto`):**
   * Top row: removable solid context chips (`@file`, `#skill`, `/command`).
   * Middle: auto-growing prompt textarea (`/` commands, `@` files, `#` skills, `!` shell).
   * Bottom toolbar: `+` quick-action menu, Mode selector (`Build`, `Plan`, `Run /next`, `Ask`) and Provider/Model + Effort trigger as quiet text buttons, **VPS SSD Permission** as the single bordered pill (`Workspace Jail`, `Read-Only SSD`, `Extended VPS Path`, `Full VPS SSD`), and Cherry Red Send/Stop button. Only the permission control is bordered: it is a guard state, the others are preferences.
   * Disable unprovisioned modes. For an elevated request show the operation, canonical target, scope and separate Approve and Reject controls as defined in `docs/API.md` §3.6.

### 6.3 Slide-Over Right Drawers (Overlay on Workspace)
* **Context & Telemetry Inspector (`360px`):** Anchored right below the sub-header. 2-column solid metric grid (Session, Messages, Provider, Model, Context Limit, Total Tokens, Usage %, Cache Tokens, Total Cost + `Export JSON`), followed by the scrollable `Raw Message Log` table. Use the latest context size and capacity for the ring, distinct from cumulative session totals. Display unavailable capacity explicitly.
* **VPS Files & `PLAN.md` Drawer (`340px`):** Anchored right below the sub-header. Lists `Changed on VPS` files with `+N / -N` counts, followed by the `PLAN.md Queue` card showing the next unchecked task slice and a full-width Cherry Red `Execute /next Slice` button.

### 6.4 Modals
* **Provider & Model Selector Modal (`max-w-2xl`):** Top search bar filtering grouped providers (`Fireworks Nexus`, `Climin AI Gateway`, `Custom OpenAI API`) on the left, paired with a `208px` right column for **Reasoning Effort** (`Default`, `Minimal`, `Low`, `Medium`, `High`, `Max`) and model capabilities.
* **Clone GitHub Repo Modal (`max-w-md`):** `GitHub Repository URL` input, optional `GitHub PAT` password input (noted as AES-256-GCM encrypted on VPS), `Cancel` and `Clone to /workspaces` buttons.
* **Workspace credential management:** Reuse the PAT input for adding, rotating or removing a token from an existing workspace. Display only whether a token is configured.

---

## 7. Accessibility Rules

* **Contrast (WCAG AA Minimum):**
  * All body and UI text must maintain at least **4.5:1** contrast against its solid background (`#E4E4E7` on `#0A0B0D` = `15.5:1`, `#A1A1AA` on `#16181D` = `6.9:1`).
  * Large text, icons, and `1px` interactive borders must maintain at least **3:1** contrast.
* **Focus Rings:**
  * Always provide a visible `:focus-visible` indicator. Use a solid `2px` ring with a `2px` offset. Dark mode uses `#7BA7F0` against `#0A0B0D`. Light mode uses `#1D407A` against `#F8F9FA`.
* **Keyboard Navigation:**
  * `Tab` / `Shift+Tab` moves logically: Top Bar → Sidebar → Sub-Header → Feed → Composer.
  * `Enter` submits prompt in Composer; `Shift+Enter` inserts a newline.
  * `Escape` closes any open popover, slide-over drawer, or modal and restores focus to its trigger button.
  * `Ctrl+K` / `Cmd+K` focuses session search; `Ctrl+U` triggers file/context attachment.
* **Screen Readers & Semantics:**
  * Use native `<button>`, `<details>/<summary>`, `<aside>`, and `<main>` landmarks.
  * Streaming agent output container uses `aria-live="polite"`; error toasts use `role="alert"`.
