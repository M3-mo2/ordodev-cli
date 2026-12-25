# OrdoDev UI Design (v0.18.0) — Cline-inspired TUI

OrdoDev's v0.18.0 UI is a Cline-CLI-inspired terminal interface on the existing
**Ink v1 renderer** (inline scrollback by default, optional full-screen alt
buffer behind `ORDODEV_FULLSCREEN=1`). It keeps the complete RTL/Arabic
pipeline, sticky footer (DECSTBM), bounded live tail, tool/approval/queue
flows, and all resize/Termux invariants.

## Design reference & attribution

- **Design reference:** Cline CLI (`cline/cline`, `apps/cli/src/tui`,
  built with OpenTUI + React), © Cline Bot Inc. and contributors,
  licensed under **Apache License 2.0** —
  <https://github.com/cline/cline/tree/main/apps/cli/src/tui>.
- **What was used:** palette direction, launch/home composition, input-bar
  anatomy, compact tool rows, and message rhythm. No Cline source code or
  OpenTUI components were copied or vendored; all components here are our own
  Ink/TypeScript implementation (`src/ui/*`, `src/ui/components/*`).
- **License:** OrdoDev itself remains MIT (`LICENSE`). If any small snippet is
  later adapted from Cline, it must carry an Apache-2.0 header, this NOTICE
  reference, and a copy of the Apache-2.0 license text.

## Palette tokens (`src/ui/palette.ts` + `src/ui/theme.ts`)

The palette auto-detects dark/light from `COLORFGBG` (default **dark**; override
with `ORDODEV_SCHEME=dark|light`, `ORDODEV_LIGHT=1`, or `ORDODEV_DARK=1`).
Colors are quantized to 24-bit/256/16-color fallbacks by `colorName()`; under
`NO_COLOR`, `ORDODEV_ASCII=1`/ASCII locales, named colors/ASCII glyphs are used.
Existing `ThemeRoles` names remain stable; new semantic roles are additive.

| Role | Dark (default) | Light | Use |
| --- | --- | --- | --- |
| `accent` | `#79b8ff` | `#0969da` | prompt marker, focus rule, headings, links |
| `accentAlt` | `#d7a0e3` | `#8250df` | secondary accent, list hints |
| `plan` | `#ffea7f` | `#9a6700` | plan/thinking accents |
| `success` | `#99e89b` | `#1a7f37` | done glyph, context bar ok |
| `error` | `#ee939b` | `#cf222e` | errors, error tool glyph, error card border |
| `warning` | `#ffea7f` | `#9a6700` | approvals, context bar high |
| `muted` | `#5c6370` | `#6e7781` | secondary meta, hints |
| `description` | `#abb2bf` | `#57606a` | arguments/descriptions |
| `border` | `#3e4451` | `#d0d7de` | idle rules, neutral cards |
| `tableBorder` | `#abb2bf` | `#57606a` | bright table / context grid borders |
| `composerBorder` | `#5c6370` | `#8c959f` | idle input-bar rules (focus uses `accent`) |
| `selectionBg` / `selectionFg` | `#2f5f98` / `#f8fafc` | `#0969da` / `#ffffff` | selected rows (contrast ≥ 4.5) |
| `user` / `userBg` / `userBlockBg` | `#79b8ff` / `#202a3a` | `#0969da` / `#eaeef2` | user block marker + subtle block tint |
| `assistant` | `#c8ccd4` | `#1f2328` | assistant text |
| `tool` | `#79b8ff` | `#0969da` | tool name accent |
| `codeKeyword` | `#d7a0e3` | `#8250df` | code keywords |
| `codeString` | `#99e89b` | `#1a7f37` | code strings |
| `codeNumber` | `#f0ad7f` | `#953800` | code numbers |
| `codeFunction` | `#79b8ff` | `#0969da` | code function calls |
| `codeComment` | `#5c6370` | `#6e7781` | code comments (dim) |
| `codeOperator` | `#9bbbdd` | `#57606a` | operators |
| `codeType` | `#dfca7d` | `#9a6700` | type-like identifiers |
| `codePunct` | `#9bbbdd` | `#57606a` | punctuation |
| `codeInline` | `#9bbbdd` | `#57606a` | inline code (dim) |
| `codeBorder` / `codeBg` | `#3e4451` / `#171c26` | `#d0d7de` / `#f6f8fa` | code fence frame/background tokens |
| `diffAdd` / `diffAddBg` | `#99e89b` / `#16301f` | `#1a7f37` / `#dafbe1` | added lines |
| `diffDel` / `diffDelBg` | `#ee939b` / `#3a1c22` | `#cf222e` / `#ffebe9` | removed lines |
| `gradientStart` / `gradientEnd` | `#79b8ff` / `#d7a0e3` | `#0969da` / `#8250df` | brand/logo reveal |

`ORDODEV_THEME=minimal` keeps the named 16-color fallback palette.
Inline mode does not paint a terminal background; only user message blocks carry
a subtle `userBlockBg` tint.

## Component anatomy

### Launch / home screen (`banner.ts`, `welcomeView.ts`, `app.tsx`)

- Compact one-line brand header (`▰  OrdoDev  ▰`, ASCII `+  OrdoDev  +`) with
  a calm left-to-right gradient reveal (`brandRevealFrames`, skipped with
  `ORDODEV_NO_ANIMATION=1`, non-TTY, `NO_COLOR`, ASCII).
- `OrdoDev <version> · Ordo` tagline (raw model ids never shown).
- Centered rounded welcome panel, column capped at **88 columns** and
  horizontally centered on wide terminals; full width on narrow terminals.
- Home footer: centered input bar (max 88 cols), status bar beneath, dim hints.
- First-run/refresh sign-in (`welcomeView.ts` / `welcomeScreen.ts`) keeps the
  device-login flow: Telegram link, device code, waiting spinner, retry notice,
  cancel on Esc/Ctrl+C, and the same palette/card language.

ASCII mock (80×24, no color, trimmed trailing spaces):

```text
      ▰  OrdoDev  ▰
      OrdoDev 0.18.0 · Ordo
      ╭─ Welcome to OrdoDev ─────────────────────────────────────────────╮
      │ Welcome to OrdoDev — your terminal agent for Ordo                │
      │ • › commands · ? shortcuts · Ctrl+Q quit                         │
      │ model Ordo · session sess-1a2b · balance 49.85 cr                │
      │ cwd /work/project                                                │
      ╰──────────────────────────────────────────────────────────────────╯
      ──────────────────────────────────────────────────────────────────
       ›  What can I do for you?
      ──────────────────────────────────────────────────────────────────
      Ordo · /work/project · 0 tok · 49.85 cr · sess sess-1a2b
      ? for shortcuts · / commands · Ctrl+T transcript · Ctrl+Q quit
```

### Input bar (`components/InputBox.tsx`, `fullscreen.ts` composerContent)

```text
────────────────────────────────────────────────────────────
 ›  What can I do for you?                                  │ caret at end
────────────────────────────────────────────────────────────
 Ordo · /work/project · 12k / 128k ctx · 9% used ▰▱▱▱ · 49.85 cr · sess sess-1a2b
 ? for shortcuts · / commands · Ctrl+T transcript · Ctrl+Q quit
```

- Top + bottom single rules only (`borderTop`/`borderBottom`; no side rules,
  no layout jump). Border: `composerBorder` when idle (dim), `accent` when
  focused/working; ASCII uses `-`.
- Accent `›` prompt + dim placeholder `What can I do for you?`; RTL rows keep
  the prompt in the structural gutter and right-align visual text.
- Grows up to `MAX_INPUT_ROWS` then shows `… +N lines`; bracketed paste chips
  `[Pasted text #1 +N lines]`; `@file` mentions; slash palette; Tab queue;
  Enter steer while running; approval/confirm states recolor the border
  warning/error/accent; sticky DECSTBM footer geometry unchanged.

Input states:

```text
idle        ────────────────────────────────
             ›  What can I do for you?
            ────────────────────────────────

typing RTL  ────────────────────────────────
             ›  hello.py فلم يف `print("hi")` هد
            ────────────────────────────────

running     ──────────────────────────────── (accent rules)
             ›  fix the tests
            ────────────────────────────────
            ⠋ Working (3s · ↑1.2k · esc to interrupt) · Ordo
```

### Message rendering (`entryLines.ts`, `markdown.ts`, `components/*`)

**User** — full-width tinted block (`userBlockBg`, paddingX 1 at the host) with
an accent `›` marker; multi-line and Arabic content keep per-paragraph bidi.

```text
 › refactor the greeting helper and run the tests
```

**Assistant** — clean markdown, no box. Headings bold `accent`; bullets `•`
(ordered `1.`); inline code dim `codeInline`; blockquotes with `│`; tables use
bright `tableBorder` rounded borders; blank line exactly between blocks.
Fenced code is a bordered block with a language label, left accent bar
(`│`), right border, and syntax coloring for js/ts/py/json/bash/sh/diff:

```text
  ╭─ ts ──────────────────────────────────────────╮
  │ const answer = 42;                             │
  │ function greet() { return "hi"; }              │
  ╰────────────────────────────────────────────────╯
```

**Reasoning** — streaming ticker (last N wrapped lines, fixed height, no
`+N lines`) with dim dots/spinner `Thinking…`; finalized as a collapsed dim
`Thought (12s · 1.2k tokens)` paragraph (short reasoning shows an inline
summary; `Ctrl+O/R` expands).

**Tool calls** — compact rows: status glyph (`✓` done, `✗` error, spinner
while running, `?` awaiting approval), `tool_name` + one-line argument summary,
dim result meta (`+2 -0 lines`, `42 lines`), collapsed output with
`▸ N lines hidden`, expandable via `Ctrl+O/R`. Diff lines show line numbers
and `+`/`-` colors/backgrounds; truncated output keeps the `full output: path`
hint.

```text
 ✓ read_file src/app.ts · 42 lines
   └ 1: export function main() {
     ▸ 39 lines hidden
 ✓ write_file src/greet.ts · +1 -0 lines
   │ 1 +export function greet(name: string) { ... }
 ✗ run_command "npm test" · 3 lines
   └ error: command failed
```

**Errors / system / usage / compaction** — errors are rounded **red** cards
(`╭─ Error ─╮`); `/usage` renders a rounded accent card; `/context` keeps the
10×10 grid in a rounded `tableBorder` card; compaction notices become dim
divider rules. Approval, session picker, slash palette and mention popups keep
rounded borders with accent focus + selection colors.

```text
 ╭─ Error ───────────────────────────────────────╮
 │ ✗ Connection lost — press Enter to retry.     │
 ╰───────────────────────────────────────────────╯
```

### Status bar (`components/StatusBar.tsx`, `fullscreen.ts`)

Single meta row of chips separated by `·` (ASCII ` | `):
`Ordo · cwd · <tokens> / <window> ctx · <percent>% used  ▰▱▱▱ · credits · background indicators · sess <id>`,
with the dim hints row below. Context bar tinted `success`/`warning`/`error` by
usage; below 46 columns it switches to a compact `Ordo · ▰▱▱▱ ctx 9% · credits`
form and still fits 40 columns. Background running/approval indicators keep
`● N running` / `● needs approval`.

### Streaming reply mock (120×40, trimmed)

```text
      ▰  OrdoDev  ▰
      OrdoDev 0.18.0 · Ordo
      ╭─ Welcome to OrdoDev ────────────────────────────────────────────╮
      │ Welcome to OrdoDev — your terminal agent for Ordo              │
      ╰────────────────────────────────────────────────────────────────╯

 › اعمل ملف hello.py وجربه
 ⠋ Thinking…
   I will create hello.py and verify its output.

 ✓ write_file hello.py · +1 -0 lines
   │ 1 +print("hi")

 ╭─ python ──────────────────────────────────────────╮
 │ print("hi")                                        │
 ╰────────────────────────────────────────────────────╯

 • Done — created hello.py.

 ────────────────────────────────────────────────────────────────────
  ›  What can I do for you?
 ────────────────────────────────────────────────────────────────────
 Ordo · /work/demo · 1.2k / 128k ctx · 1% used ▰▱▱▱ · 18.50 cr · sess cli-1234
 esc to interrupt
```

### Narrow mock (40×20, trimEnd)

```text
 › What can I do for you? (ellipsis on very narrow screens)
────────── 40 columns ──────────
 ›  What can I do for you?       (40 cols: border hidden below 40, rules only ≥40)
 Ordo · ▰▱▱▱ ctx 1% · 18.50 cr
 ? shortcuts · / cmds · ^C cancel
```

## RTL / Arabic notes

- Every entry keeps bidi **per paragraph** via `textLayout.ts`; no bidi control
  marks leak into output (`\u200E/\u200F/\u202A-\u202E` stripped).
- User markers sit on the visual right for RTL rows; list bullets mirror the
  same way; composer prompt stays in the left structural gutter while text
  right-aligns and the logical caret maps to the visual cell.
- Fenced code and markdown tables remain **LTR islands** inside RTL prose
  (`forceLtr`/`codeContext`); table numeric columns stay right-aligned and RTL
  text cells are shaped before structural padding.
- Centering on launch/sign-in screens is applied **structurally after** bidi
  shaping (`centerWelcomeLine` / centered column), so Arabic taglines stay
  visually centered with equal margins (±1 cell) at 40/60/80/120 columns.
- New tests in `tests/cline.ui.test.tsx` cover Arabic content for user,
  assistant markdown/code/table, reasoning, tool, error, system/usage,
  compaction, and RTL composer input.

## Before / after (v0.17.1 → v0.18.0)

Before: full rounded composer box, big figlet banner on every launch, tool rows
labelled prose (`Edited ...`, `Ran ...`), accent inline code, `+N lines`
output folds, cross-only errors, no session chip in the status row.

After: compact centered launch brand + panel (max 88), top/bottom-ruled input
bar with `What can I do for you?` placeholder, tinted user blocks, fenced code
cards with language labels, compact `tool_name arg` rows with status glyphs and
`▸ N lines hidden`, rounded red error cards, usage cards, compaction dividers,
chip-style status bar with context mini bar + session + credits.
