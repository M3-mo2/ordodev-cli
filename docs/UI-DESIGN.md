# OrdoDev UI Design (v0.18.2) — Cline parity pass + audit P0/P1 fixes

OrdoDev's UI is a Cline-CLI-inspired terminal interface on the existing
**Ink renderer** (inline scrollback by default, optional full-screen alt
buffer behind `ORDODEV_FULLSCREEN=1`). v0.18.1 brings full Cline parity for
the input bar width, grid markdown tables, and exact Cline palette/OKLAB
surface tokens while keeping the complete RTL/Arabic pipeline, sticky footer
(DECSTBM), bounded live tail, tool/approval/queue flows, and all
resize/Termux invariants.

v0.18.2 keeps the same Cline-style design while changing the streaming/layout model: completed markdown blocks and lines freeze and commit to scrollback incrementally; the live block is fixed-origin (top/high-water anchored, never bottom-aligned with blank padding); the sticky footer uses a stable base band (activity replaces the meta row while running, overlays paint relative inside a stable scroll region with no geometry changes); compact (<8 rows/<24 cols) paints a transcript tail above the footer; approval has a height-aware compact form; colour depth honours truecolor/256/16/no-colour; non-sticky fallback uses a bounded live viewport so Ink never clears the screen.

## Design reference & attribution

- **Design reference:** Cline CLI (`cline/cline`, `apps/cli/src/tui`,
  built with OpenTUI + React), © Cline Bot Inc. and contributors,
  licensed under **Apache License 2.0** —
  <https://github.com/cline/cline/tree/main/apps/cli/src/tui>.
- **What was used:** palette tokens, OKLAB adaptive surface algorithm,
  launch/home composition, full-width input-bar anatomy, assistant gutter /
  user block, compact tool rows, markdown grid table styling, and message
  rhythm. No Cline source code or OpenTUI components were copied or vendored;
  all components here are our own Ink/TypeScript implementation (`src/ui/*`,
  `src/ui/components/*`).
- **License:** OrdoDev itself remains MIT (`LICENSE`). If any small snippet is
  later adapted from Cline, it must carry an Apache-2.0 header, this NOTICE
  reference, and a copy of the Apache-2.0 license text.

## Palette tokens (`src/ui/palette.ts` + `src/ui/theme.ts`)

The palette auto-detects dark/light from the terminal background:
`ORDODEV_BG=#rrggbb` override, else `COLORFGBG`'s last field mapped through
the ANSI 16-color table, else `#000000`. Explicit overrides:
`ORDODEV_SCHEME=dark|light`, `ORDODEV_LIGHT=1`, `ORDODEV_DARK=1`.
Colors are quantized to 24-bit/256/16-color fallbacks by `colorName()`; under
`NO_COLOR`, colors are stripped while glyphs remain; `ORDODEV_ASCII=1`/ASCII
locales switch to ASCII glyphs. `ORDODEV_THEME=minimal` keeps the named
16-color fallback palette.

**Default text** uses the terminal's own foreground (`palette.foreground` is
`undefined` on dark terminals, `#1a1a1a` on light terminals).

### Accents, surfaces, selection

| Token / role | Dark (default) | Light | Use |
| --- | --- | --- | --- |
| `accent` / act | `#79b8ff` | `#0f72cb` | prompt `›`, assistant `*`, focus accent |
| `heading` / `link` | `#79b8ff` | `#0f72cb` | markdown headings/strong/list markers and links/URLs (accent alias) |
| `plan` / `warning` | `#ffea7f` | `#867100` | plan accents, approvals, context bar warning |
| `success` | `#99e89b` | `#116329` | done glyph, context bar ok |
| `error` | `red` (ANSI named) | `#b42318` | errors, error tool glyph/card (Cline uses named `red` dark) |
| `muted` / `description` | `gray` (ANSI named) | `gray` | secondary meta, hints |
| `markdownMuted` | `#808080` | `#6e7781` | blockquotes, horizontal rules, dimmed markdown punctuation |
| `markdownItalic` | `#dfca7d` | `#8250df` | italic markdown tokens |
| `accentAlt` | `#d7a0e3` | `#8250df` | secondary accent, paste chips |
| `selectionBg` / `selectionFg` | `#79b8ff` / `black` | `#79b8ff` / `black` | selected rows (inverse-ish highlight) |
| `tableBorder` | `#abb2bf` | `#57606a` | neutral grid table borders |
| `border` | `#5c6370` | `#d0d7de` | cards, welcome panel |
| `composerBorder` (input rule) | OKLAB rule lift (e.g. `#636363` on black) | OKLAB rule lift | input top/bottom rules |
| `userBlockBg` | OKLAB neutral lift (e.g. `#1e201e` on black) | OKLAB lift (e.g. `#b0b2af` on white) | user message block |
| `dialogBg` | lift 0.16 (e.g. `#0d0d0d` on black) | lift 0.16 (e.g. `#cacaca` on white) | dialog surface |
| `inputText` / `placeholder` | `#f0f0f0` / `#888888` | `#1a1a1a` / `#777777` | composer text and placeholder |
| `gradientStart` / `gradientEnd` | `#79b8ff` / `#d7a0e3` | `#0f72cb` / `#8250df` | brand/logo reveal |

### OKLAB adaptive surfaces

Implemented exactly in `src/ui/palette.ts` with Cline's constants:
`BASE_LIFT = 0.24`, `LIFT_DAMPING = 3`, `CHROMA_NUDGE = 0.003`,
`LIGHT_THEME_THRESHOLD = 0.5`, `RULE_BASE_LIFT = 0.5`,
`DIALOG_SURFACE_LIFT = 0.16`.

```text
lift = baseLift / (1 + dist_from_extreme * LIFT_DAMPING)
dist_from_extreme = L (dark) or 1-L (light)
dark:  L' = L + lift        light: L' = L - lift
convert OKLAB -> sRGB hex
```

Cline sample outputs verified in tests:

| Terminal bg | `getModeInputBackground('act')` / `getUserMessageBackground` |
| --- | --- |
| `#000000` | `#1e201e` |
| `#282828` | `#494a48` |
| `#002b36` | `#254f58` |
| `#ffffff` | `#b0b2af` |
| `#fdf6e3` | `#b4af9a` |

On default black: input rules `getInputRuleColor('#000000') = #636363`,
dialog surface `getDialogSurfaceBackground('#000000') = #0d0d0d`, and the user
block background emits truecolor `\x1b[48;2;30;32;30m`.

### Syntax colors (exact Cline `baseSyntaxColors`)

| Token | Dark | Light |
| --- | --- | --- |
| keyword | `#d7a0e3` | `#cf222e` |
| operator | `#9bbbdd` | `#0550ae` |
| type | `#dfca7d` | `#953800` |
| functionName | `#79b8ff` | `#8250df` |
| variable | `#ee939b` | `#953800` |
| string | `#99e89b` | `#0a3069` |
| markdownCode / inline code | `#99e89b` | `#116329` |
| markdownMuted | `#808080` | `#6e7781` |
| markdownItalic | `#dfca7d` | `#8250df` |
| number | `#f0ad7f` | `#0550ae` |
| comment | `#5c6370` | `#6e7781` |
| punctuation | `#abb2bf` | `#57606a` |
| property | `#ee939b` | `#0550ae` |
| constant | `#f0ad7f` | `#0550ae` |
| tag | `#ee939b` | `#116329` |
| attribute | `#f0ad7f` | `#0550ae` |

### Assistant markdown token styling

Token-level inline runs replace per-block coloring (see [`TEXT-COLORS.md`](TEXT-COLORS.md)
for Cline source paths/commit, full token→color table and before/after frame):

| Markdown token | Role / color (dark → light) | Attributes |
| --- | --- | --- |
| heading H1–H6 | `heading` `#79b8ff` → `#0f72cb` | bold, `#` concealed |
| bold (`**`) | `heading` `#79b8ff` → `#0f72cb` | bold |
| italic (`*`) | `markdownItalic` `#dfca7d` → `#8250df` | italic |
| strikethrough (`~~`) | `foreground` (terminal default → `#1a1a1a`) | strikethrough |
| inline code (`` ` ``) | `codeInline` `#99e89b` → `#116329` | normal (no dim) |
| link `[label](url)` / bare URL | `link` `#79b8ff` → `#0f72cb` | underline, clickable href |
| list marker | `accent` `#79b8ff` → `#0f72cb` | normal |
| blockquote marker / content | `codePunct` `#abb2bf` → `#57606a` / `markdownMuted` `#808080` → `#6e7781` | content italic |
| horizontal rule | `markdownMuted` `#808080` → `#6e7781` | normal |
| code keyword / comment | `codeKeyword` `#d7a0e3` → `#cf222e` / `codeComment` `#5c6370` → `#6e7781` | keyword bold, comment italic |

Diff tokens: dark addedBg `#1a4d1a`, removedBg `#4d1a1a`, addedSign
`#99e89b`, removedSign `#ef4444`, lineNumberFg `#888888`; light addedBg
`#e6ffed`, removedBg `#ffebe9`, addedSign `#116329`, removedSign `#b42318`,
lineNumberFg `#57606a`.

## Input bar widths (Cline parity)

- **Chat view** (after the first submit / when a transcript exists): the
  input bar spans the **full terminal width** — top and bottom `─` rules are
  exactly `columns` wide, with no `88`-column cap. It grows/shrinks live on
  `SIGWINCH` in one coalesced frame without clearing scrollback; the draft is
  preserved. Status bar and hints beneath are also full width, content padded
  by 1 column on each side.
- **Launch/home view**: input bar is centered with
  `HOME_VIEW_MAX_WIDTH = 68` (`width = min(cols, 68)`), re-centered on every
  resize; on `cols < 68` it takes full width. Switching home → chat simply
  makes the same rules full width (no row-count or layout jump).
- On 40-column terminals rules are still full width (`40` cells). Composer
  multi-line growth is unchanged (up to ~6 visible rows, then scroll with
  `… +N lines`).
- Rules use `getInputRuleColor(terminalBg)`; focal prompt `›` is `accent`
  (`#79b8ff` dark); placeholder and typed text use `placeholder`/`inputText`.

```text
120 cols, chat (full width):
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 ›  What can I do for you?
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 Ordo · /work/project · 1.2k / 128k ctx · 1% used ▰▱▱▱ · 18.50 cr · sess cli-1234
? for shortcuts · / commands · Ctrl+T transcript · Ctrl+Q quit

120 cols, home (68 cols centered, 26 spaces each side):
                          ────────────────────────────────────────────────────────────────────
                           ›  What can I do for you?
                          ────────────────────────────────────────────────────────────────────
```

## Grid markdown tables (Cline `tableOptions={{ style: "grid" }}`)

`src/ui/entryLines.ts` renders GFM tables as box-drawing grids using
`┌ ┬ ┐ ├ ┼ ┤ └ ┴ ┘ ─ │` (ASCII fallback `+ - |`) with 1-space padding on each
side of every cell, borders in `tableBorder`, header text **bold** in the
default foreground, and body text normal. Alignment comes from markdown
(`:---`, `:---:`, `---:`); default is left, numeric and pure-Arabic columns
right-align automatically, RTL content is shaped per cell with LTR
numbers/code preserved, and wide CJK/emoji cells use display-cell widths.

Column widths auto-fit content and shrink proportionally to fit
`contentWidth`; columns never shrink below ~3 content cells, and unbreakable
tokens that are still too wide are ellipsized (`…`). Tables are clipped or
wrapped sanely at 40 columns and never exceed `contentWidth`.

```text
┌────────────────────┬───────────┬───────────────┐
│ Column             │ Alignment │ Width         │
├────────────────────┼───────────┼───────────────┤
│ value              │ center    │ right         │
│ long cell that     │ a         │ 12.50         │
│ wraps inside       │           │               │
└────────────────────┴───────────┴───────────────┘
```

Inline code inside cells keeps `codeInline` styling, empty cells keep their
column width, escaped raw pipes (`\|`) and pipes inside inline code parse
correctly, and tables nested in lists render as indented grids.

## Component anatomy

### Launch / home screen (`banner.ts`, `welcomeView.ts`, `app.tsx`)

- Compact one-line brand header (`▰  OrdoDev  ▰`, ASCII `+  OrdoDev  +`) with
  a calm left-to-right gradient reveal (`brandRevealFrames`, skipped with
  `ORDODEV_NO_ANIMATION=1`, non-TTY, `NO_COLOR`, ASCII).
- `OrdoDev <version> · Ordo` tagline (raw model ids never shown).
- Centered rounded welcome panel capped at `HOME_VIEW_MAX_WIDTH = 68` columns
  (the same 68-column home column as the input bar).
- Home footer: centered 68-column input bar with full-width rules inside that
  column, full-width status bar and dim hints beneath.
- First-run/refresh sign-in (`welcomeView.ts` / `welcomeScreen.ts`) keeps the
  device-login flow: Telegram link, device code, waiting spinner, retry notice,
  cancel on Esc/Ctrl+C, and the same palette/card language.

### Input bar (`components/InputBox.tsx`, `fullscreen.ts` composerContent)

```text
────────────────────────────────────────────────────────────  (full width in chat)
 ›  What can I do for you?
────────────────────────────────────────────────────────────
 Ordo · /work/project · 12k / 128k ctx · 9% used ▰▱▱▱ · 49.85 cr · sess sess-1a2b
 ? for shortcuts · / commands · Ctrl+T transcript · Ctrl+Q quit
```

- Top + bottom single rules only (`borderTop`/`borderBottom`; no side rules).
  Border uses the OKLAB rule color; focus/accent `›` prompt is `#79b8ff`.
- Placeholder `#888888` dark / `#777777` light; input text `#f0f0f0` dark /
  `#1a1a1a` light. ASCII uses `-` and `>`.
- RTL rows keep the prompt in the structural gutter and right-align visual
  text; prompt accent stays in the gutter.
- Grows up to `MAX_INPUT_ROWS` then shows `… +N lines`; bracketed paste chips
  `[Pasted text #1 +N lines]`; `@file` mentions; slash palette; Tab queue;
  Enter steer while running; approval/confirm states keep the same geometry.

### Message rendering (`entryLines.ts`, `markdown.ts`, `components/*`)

**User** — full-width block tinted with `getUserMessageBackground()` (OKLAB
neutral lift), 1-column padding, accent `›` marker, then text in the default
foreground. Multi-line and Arabic content keep per-paragraph bidi.

```text
 › refactor the greeting helper and run the tests
```

**Assistant** — 2-column left gutter with `*` in accent (`#79b8ff`), replaced
by a spinner in that gutter while streaming; markdown text starts at column 3.
Headings bold `accent`; bullets `•` (ordered `1.`); inline code dim
`codeInline`; blockquotes with `│`; tables use the grid style above; blank
line exactly between blocks. Fenced code is a bordered block with a language
label, left accent bar (`│`), right border, and syntax coloring:

```text
 * Done — created hello.py.

   ┌───────────────────────────────────────────────┐
   │ const answer = 42;                            │
   └───────────────────────────────────────────────┘
```

**Reasoning** — streaming ticker (last N wrapped lines, fixed height, no
`+N lines`) with dim dots/spinner `Thinking…`; finalized as a collapsed dim
`Thought (12s · 1.2k tokens)` paragraph (`Ctrl+O/R` expands).

**Tool calls** — compact rows: status glyph (`✓` done, `✗` error, spinner
while running, `?` awaiting approval), `tool_name` + one-line argument summary,
dim result meta (`+2 -0 lines`, `42 lines`), collapsed output with
`▸ N lines hidden`, expandable via `Ctrl+O/R`. Diff lines show line numbers
and the exact Cline diff colors above.

**Errors / system / usage / compaction** — errors are rounded **red** cards
(`╭─ Error ─╮`); `/usage` renders a rounded accent card; `/context` keeps the
10×10 grid in a rounded `tableBorder` card; compaction notices become dim
divider rules. Approval, session picker, slash palette and mention popups keep
rounded borders with accent focus + selection colors and use the `dialogBg`
perceptual lift for dialog surfaces.

### Streaming / sticky geometry (v0.18.2)

- Assistant markdown streams block/line aware: completed blocks are frozen and appended to scrollback as they finish, tables wait for the block to complete before grid alignment, and incomplete inline markers keep monotonic widths. The live block is painted at a fixed-origin high-water anchor and only changed rows are diffed.
- The sticky scroll region is established once from a stable base footer height. Footer extras (palette, mentions, queue, steering, approval, multi-line composer) paint as relative overlays above the base band and restore the transcript tail when closed; submit and overlay toggles never emit newline scrolls or leave a permanent blank band.
- Compact terminals keep a transcript tail visible above the footer, and narrow composers show the `… +N lines` overflow indicator even with one visible row.

### Status bar (`components/StatusBar.tsx`, `fullscreen.ts`)

Single meta row of chips separated by `·` (ASCII ` | `):
`Ordo · cwd · <tokens> / <window> ctx · <percent>% used  ▰▱▱▱ · credits · background indicators · sess <id>`,
with the dim hints row below. Text is muted ANSI `gray`; accent is used only
for active state. Context bar uses `success`/`warning` (`#99e89b`/`#ffea7f`)
for ok/warning, and the compact layout still fits 40 columns.

### Streaming reply mock (120 cols, full-width rules)

```text
      ▰  OrdoDev  ▰
      OrdoDev 0.18.1 · Ordo
      ╭─ Welcome to OrdoDev ────────────────────────────────────────────╮
      │ Welcome to OrdoDev — your terminal agent for Ordo              │
      ╰────────────────────────────────────────────────────────────────╯

 › اعمل ملف hello.py وجربه
 ⠋ Thinking…

 * I will create hello.py and verify its output.

 ✓ write_file hello.py · +1 -0 lines
   │ 1 +print("hi")

 * Done — created hello.py.

──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 ›  What can I do for you?
──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 Ordo · /work/demo · 1.2k / 128k ctx · 1% used ▰▱▱▱ · 18.50 cr · sess cli-1234
 esc to interrupt
```

## RTL / Arabic notes

- Every entry keeps bidi **per paragraph** via `textLayout.ts`; no bidi control
  marks leak into output (`\u200E/\u200F/\u202A-\u202E` stripped).
- User markers sit on the visual right for RTL rows; list bullets mirror the
  same way; composer prompt stays in the left structural gutter while text
  right-aligns and the logical caret maps to the visual cell.
- Fenced code and markdown tables remain **LTR islands** inside RTL prose
  (`forceLtr`/`codeContext`); grid cells shape Arabic per cell, keep numbers
  and inline code LTR-correct, right-align pure-Arabic/numeric columns, and
  align borders using display-cell widths for CJK/emoji.
- Centering on launch/sign-in screens is applied **structurally after** bidi
  shaping (`centerWelcomeLine` / centered column), so Arabic taglines stay
  visually centered with equal margins (±1 cell) at 40/60/80/120 columns.
- `tests/cline.ui.test.tsx`, `tests/cline.parity.test.tsx`,
  `tests/tables.test.ts`, and `tests/rtl.pipeline.test.ts` cover Arabic
  user/assistant frames, grid tables, wrapping and RTL composer input.

## Before / after (v0.18.0 → v0.18.1)

- Input bar: capped/centered 88 columns → **full terminal width in chat** with
  live resize; home stays a centered 68-column column like Cline.
- Tables: rounded box tables with 2-space padding → **Cline grid** box-drawing
  tables with 1-space padding, bold default-fg headers, proportional shrink,
  ellipsis for unbreakable tokens, and RTL/wide-cell-aware cells.
- Theme: v0.18.0 approximations → **exact Cline tokens** (named `red`/`gray`,
  `#79b8ff` selection with black text, exact syntax/diff tables), OKLAB
  adaptive user-block/rule/dialog surfaces, terminal foreground default, and
  the `*` assistant gutter + padded user block.


---

## OpenTUI renderer (v0.19.0)

Phase 1 adds the real OpenTUI desktop UI (`opentui/src/**`, bundled to `dist/opentui/app.mjs`)
using the same Cline palette / OKLAB surfaces (`src/ui/palette.ts`, `src/ui/theme.ts`), shared
transcript renderer (`src/ui/entryLines.ts`), bidi/Arabic text layout (`src/ui/textLayout.ts`),
composer layout (`src/ui/composer.ts`) and input/queue/transcript models. The Ink UI in
`src/ui/**` remains the automatic fallback (Termux, older Node, non-TTY/CI, missing native
binary) and is not redesigned here. See [`OPENTUI.md`](OPENTUI.md) for the fallback matrix,
keyboard map, RTL notes, frames and Phase 2 gaps.
