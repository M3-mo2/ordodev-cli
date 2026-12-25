# OrdoDev OpenTUI spike — Cline-stack TUI prototype + feasibility

Branch: `spike/opentui` (from `7536154`, v0.18.2) · Date: 2026-12-25
Status: **spike prototype** (superseded by Phase 1 real integration in v0.19.0 — see [`OPENTUI.md`](OPENTUI.md); the spike demo remains available via `npm run opentui:demo`). v1 Ink UI remains untouched and the automatic fallback.

## TL;DR

- **Worked:** a real OpenTUI + React full-screen TUI (`@opentui/core@0.9.19` + `@opentui/react@0.9.19`)
  running on **Node v26.15.1** (no Bun requirement), with launch/home, streaming chat, ported
  markdown/grid-table/code/reasoning/tool/diff/error rendering, overlays (palette, `@` mentions,
  approval, session picker), RTL/Arabic shaping/bidi, Cline palette + OKLAB surfaces, and a scripted
  offline demo that streams Arabic+English, tools, approval, table and code.
- **Blocked for shipping as-is:** Termux has no native OpenTUI binary (no android/bionic package);
  only a proot-distro Ubuntu glibc arm64 environment could load it (unverified here). Full feature
  parity still needs real input-editor/selection work, daemon/controller wiring, e2e tests, and
  cross-platform packaging.
- **Recommendation:** **hybrid** — optional OpenTUI desktop TUI for Node >= 26.4 (or Bun >= 1.3.14),
  keep the current Ink UI as the fallback for Termux / older Node until the follow-up work below is done.
- **Effort:** ~**12–18 agent-days** for a production-parity full migration (desktop + tests +
  packaging); a desktop-only beta cut is ~6–10 agent-days.

## Runtime, versions, and how to run

Tested host: Linux x86_64 (Ubuntu 24.04, glibc 2.39), tmux 3.4, **Node v26.15.1**, npm 11.21.3.
Node emits the expected `ExperimentalWarning: FFI is an experimental feature` — harmless.

OpenTUI requirements (verified from `node_modules/@opentui/core/package.json`):
- `engines`: `node >= 26.4.0` (ESM + Node FFI) **or** `bun >= 1.3.14`.
- Native packages in optionalDependencies: `@opentui/core-{darwin-x64,darwin-arm64,linux-x64,
  linux-arm64,linux-x64-musl,linux-arm64-musl,win32-x64,win32-arm64}` — **no android/bionic build**.
- Linux host resolved `@opentui/core-linux-x64@0.9.19`; `react-reconciler@0.33.0` is transitive from
  `@opentui/react`.

Isolated package (`opentui/`) exact versions (pinned in `opentui/package.json` + `package-lock.json`):

| Package | Version | Use |
| --- | --- | --- |
| `@opentui/core` | `0.9.19` | renderer, Yoga layout, native Linux x64 binary |
| `@opentui/react` | `0.9.19` | React 19 reconciler root/hooks/components |
| `react` | `19.2.0` | app components |
| `react-devtools-core` | `7.0.1` | `@opentui/react` peer |
| `ws` | `8.18.3` | `@opentui/react` peer |
| `@bidiscope/core` | `0.1.0` | our bidi/Arabic shaping library (reused via `src/ui/textLayout.ts`) |
| `slice-ansi` / `string-width` / `wrap-ansi` | `7.1.2` / `7.2.0` / `9.0.2` | reused pure width helpers |
| `esbuild` | `0.25.12` | bundle TSX → `opentui/dist-opentui/demo.mjs` |
| `typescript` | `5.9.3` | `tsc --noEmit` for the spike package |
| `@types/node` / `@types/react` | `22.20.8` / `19.3.4` | types |

Build/run path: esbuild bundles `opentui/src/demo.tsx` (JSX automatic, `jsxImportSource:
@opentui/react`, bare deps external) to `opentui/dist-opentui/demo.mjs`, then Node 26 executes it
directly. Root `package.json` only gained `"opentui:demo": "node opentui/scripts/run-demo.mjs"`; root
dependencies and `src/**` are untouched.

```bash
# one-time install of the isolated spike deps (does not touch root package.json/lock)
cd opentui && npm install && cd ..

# run the demo on Node 26 (works offline after the install)
npm run opentui:demo
```

`npm run opentui:demo` runs the build + demo in one process, so the TTY stays attached. `opentui/demo`
uses the same path; `opentui/build` only builds. The demo prints nothing after OpenTUI enters the
alternate screen.

Demo controls:
- type any text; **Enter** submits and appends a scripted fake streaming reply; **Ctrl+J / Shift+Enter**
  inserts a newline; bracketed paste is appended; input wraps/grows up to 5 rows then shows `… +N lines`.
- `/` opens the slash-command palette (filter as you type, Up/Down, Enter inserts, Enter submits);
  **Ctrl+P** toggles the palette too.
- `@` opens the file-mention popup (Up/Down, Enter/Tab completes); Esc dismisses.
- `/sessions` opens the session picker; `/approval` shows the approval panel stub; `/errors` appends a
  notice + red error card; `/clear`, `/help`, `/quit` work; Up/Down/PgUp/PgDn/Home/End scroll transcript.
- **Esc** (no overlay) or **Ctrl+C** quits; **Esc** closes/cancels the active overlay/approval.
- Env: `ORDODEV_OPENTUI_AUTOSTART=0` (stay on launch screen), `ORDODEV_OPENTUI_SPEED=0.5..3`
  (script speed), `ORDODEV_OPENTUI_PROBE=/tmp/probe.jsonl` (FPS/startup JSONL probe),
  `ORDODEV_THEME=minimal`, `ORDODEV_SCHEME=light|dark`, `ORDODEV_BG=#rrggbb`, `NO_COLOR`,
  `ORDODEV_ASCII=1`, `ORDODEV_SHAPING=on` (demo defaults this on), `ORDODEV_DEMO_CWD=...`.

## What was built (real OpenTUI React, not mockups)

Files:
- `opentui/src/App.tsx` — full-screen React app, reducer-driven state, scripted streaming, fake
  replies, keyboard/mouse/paste handling, scrollbox transcript, resize via `useTerminalDimensions`.
- `opentui/src/components/LaunchView.tsx` — centered maxWidth 68 column, compact gradient
  `▰ OrdoDev ▰` brand, tagline, rounded welcome panel (adaptive narrow 40-col form), tokens from
  `src/ui/palette.ts`/`theme.ts`.
- `opentui/src/components/InputBar.tsx` — full-width top/bottom rules (centered 68 on home), `›`
  prompt gutter, placeholder, `▌` caret, multi-line wrapping with per-paragraph bidi/shaping and
  overflow indicator; uses OKLAB `composerBorder`/`inputText`/`placeholder` tokens.
- `opentui/src/components/Footer.tsx` — status chips (model · cwd · ctx usage/bar · credits · session),
  activity row for streaming/approval, hints row from `formatFooterHint`.
- `opentui/src/components/EntryView.tsx` + `opentui/src/Segments.tsx` — bridge from our pure
  `src/ui/entryLines.ts` `StyledLine[]` output into OpenTUI `<text>/<span>` with true attributes/colors.
  This ports the real v0.18.2 renderer: user block with OKLAB-lifted background + `›`, assistant
  2-col `*` gutter, headings/lists/inline code, fenced code blocks with language label + accent bar +
  Cline syntax colors, grid tables (`┌─┬─┐`), reasoning live ticker + Thinking spinner, tool rows
  (`✓/✗/spinner/?` + args + collapsed output), diff coloring, errors cards and system notices.
- `opentui/src/components/CommandPalette.tsx` — rounded palette, filtered rows, selection background,
  command registry + demo `/approval` `/errors` entries.
- `opentui/src/components/MentionPopup.tsx` — path popup with `@` rows, selection, empty state.
- `opentui/src/components/ApprovalPanel.tsx` — rounded warning-bordered panel, three options
  (`once`/`always`/`deny`), selection background, keyboard shortcuts.
- `opentui/src/components/SessionPicker.tsx` — rounded picker with fake sessions (Arabic+English
  titles), live state labels, ages, credits, keyboard selection.
- `opentui/src/model.ts` + `opentui/src/script.ts` — reducer, modal key routing, scripted conversation,
  mentions/sessions/approval data, palette matching.
- `opentui/scripts/build.mjs`, `opentui/scripts/run-demo.mjs`, `opentui/scripts/capture-frames.sh`.

### RTL / Arabic

We did **not** reimplement shaping; the OpenTUI layer reuses `src/ui/textLayout.ts` (which wraps
`@bidiscope/core` `resolveBidi` + `shapeArabic`) through `layoutStyledRuns`/`renderEntryLines`.
Important finding: OpenTUI writes cells directly, so terminals do not get a second chance to shape
or reorder Arabic; the demo sets `ORDODEV_SHAPING=on` by default (bidi software mode is already on by
default on Linux). This means an OpenTUI port must explicitly enable software shaping on Linux (the
v1 policy currently leaves shaping off for most Linux terminals). Captured frames prove shaped
presentation forms (e.g. `ﻒﻠﻤﻟﺍ`, `ﺔﻟﺍﺤﻟﺍ`, `ﺕﺍﺟﺭﺨﻤﻟﺍ`, `ﺎًﺒﺣﺭﻣ`) and LTR-preserved code/numbers
inside Arabic paragraphs; table cells shape per cell and align borders; fenced code stays LTR.

### Theme

Exact Cline palette + OKLAB surfaces come from `src/ui/palette.ts` + `src/ui/theme.ts`:
- dark truecolor by default (verified tokens `#1e201e` user bg, `#636363` input rule, `#79b8ff`
  accent, exact syntax/diff colors);
- light via `ORDODEV_SCHEME=light` + `ORDODEV_BG=#ffffff` (roles resolve from `CLINE_LIGHT_PALETTE`);
- `ORDODEV_THEME=minimal` maps roles to the 16-color named fallback;
- `NO_COLOR` strips color in the span bridge while keeping glyphs; `ORDODEV_ASCII` switches glyphs.
- Dialog overlays use `dialogBg` (OKLAB lift 0.16) as their surface.

Cline CLI (`cline/cline/apps/cli/src/tui`, Apache-2.0) was used as design/API reference only; no
Cline files were copied or vendored. Our components are original and use our own pure renderer.

## Validation on a real terminal (tmux captures)

Captured frames are saved in `docs/opentui-frames/` (generated with
`opentui/scripts/capture-frames.sh`; text via `tmux capture-pane -p`, escapes via `-e -p`):
- `launch-80x24.txt`, `launch-40x20.txt`, `launch-80x24.ans`
- `palette-80x24.txt`, `mention-80x24.txt`, `approval-80x24.txt`, `approval-scripted-80x24.txt`,
  `sessions-80x24.txt`, `errors-80x24.txt`
- `chat-reasoning-80x24.txt`, `chat-tools-80x24.txt`, `chat-final-80x24.txt`, `chat-final-80x24.ans`,
  `chat-final-120x40.txt`, `chat-final-40x20.txt`
- `resize-80x24-after-120x40.txt`, `resize-40x20-after-120x40.txt`
- `fps-probe-80x24.jsonl` (the probe from the `npm run opentui:demo` run)

### 80×24 final frame (Arabic + grid table + code block + status chips)

```text

   ┌─────────────────┬────────┬───────────────┐
   │           ﻒﻠﻤﻟﺍ │ ﺔﻟﺍﺤﻟﺍ │      ﺕﺍﺟﺭﺨﻤﻟﺍ │
   ├─────────────────┼────────┼───────────────┤
   │ hello.py        │   ✓    │ OrdoDev ﺎًﺒﺣﺭﻣ │
   │ python hello.py │   ✓    │ 1 line        │
   └─────────────────┴────────┴───────────────┘

   ╭─ python ─────────────────────────────────────────────────────────────────╮
   │ def greeting(name: str) -> str:                                          │
   │     return f"مرحباً {name}!"                                              │
   │                                                                          │
   │ print(greeting("OrdoDev"))                                               │
   ╰──────────────────────────────────────────────────────────────────────────╯

                        .ﺰﻫﺍﺟ ﺀﻲﺷ ﻞﻛ — python hello.py ﺮﺒﻋ ﻯﺭﺧﺃ ﺓﺭﻣ ﻒﻠﻤﻟﺍ ﻞﻐّﺷ

 Demo complete · fake streaming · type a message, / for commands, @ for files

────────────────────────────────────────────────────────────────────────────────
 ›  What can I do for you?
────────────────────────────────────────────────────────────────────────────────
 Ordo · …/work/ordodev-opentui · 1.2k / 128k ctx · 1% used ▰▱▱▱ · 18.50 cr
 ? for shortcuts · / commands · Ctrl+T transcript
```

(Full 24-line capture is `docs/opentui-frames/chat-final-80x24.txt`; reasoning/tool phases are in
`chat-reasoning-80x24.txt` and `chat-tools-80x24.txt`.) The `.ans` capture contains 124 ANSI escape
sequences and shaped Arabic presentation forms (FE70–FEFF range). The 120×40 capture also shows the
user message, reasoning ticker, `write_file` diff, `run_command` row, assistant table/code and session
chip.

### Startup and frame timing

Measured with `ORDODEV_OPENTUI_PROBE` (`first-frame` + 1 Hz FPS lines; see
`docs/opentui-frames/fps-probe-80x24.jsonl`):

- **First frame**: direct `node opentui/dist-opentui/demo.mjs`, three runs on Node v26.15.1:
  **432.9 ms, 315.1 ms, 724.9 ms since process start** (in-app boot→first frame **84–96 ms**).
  Root `npm run opentui:demo` (includes esbuild bundle step in-process): **626.5 ms** since that
  process started (in-app boot→first frame 184 ms). Add ~0.4–0.7 s for the tmux/npm shell wrapper.
- **Streaming FPS** (80×24, `npm run opentui:demo`): reasoning/assistant streaming peaks at
  **52–59 fps** (49–55 frames/s, avg frame delta 18.7–20.3 ms, p95 34–42 ms, max 48–82 ms);
  spinner/approval wait is **11–22 fps** because the animation tick is 100 ms; after the script
  finishes the probe reports **0 frames/s** (no idle redraws). No flicker or clearing was observed in
  captured frames; OpenTUI's alternate screen/synchronized renderer keeps the frame stable.

### Resize + scroll + quit proof

- `tmux resize-window` from 120×40 → 80×24 → 40×20 reflows the transcript, tables, code block, input
  rules and status/hints; footer stays visible and no corruption/overlap occurs
  (`resize-80x24-after-120x40.txt`, `resize-40x20-after-120x40.txt`, `chat-final-40x20.txt`).
- PgUp/PgDn/Home/End scroll the OpenTUI `ScrollBoxRenderable` transcript; sticky bottom follows
  streaming; compact 40-col status/hints fit.
- Esc / Ctrl+C quits cleanly: `destroy` probe event fires and the tmux session/process exits.

## Feature porting assessment

| Area | Verdict | Notes |
| --- | --- | --- |
| Launch/home + chat shell | Ports cleanly | Flexbox/scrollbox/alternate screen match Cline; our sizes/px tokens carried over. |
| Markdown, code, grid tables, reasoning, tool rows, diffs, errors/notices | Ports cleanly | Our pure `src/ui/entryLines.ts` renders to `StyledLine[]`; a tiny `StyledLines` bridge paints `<text>/<span>`. Keeps exact v0.18.2 tables/code/diff behavior. |
| Overlays: palette, mentions, approval, session picker | Ports cleanly | Rebuilt with OpenTUI boxes/text, selection background, keyboard selection. |
| RTL / Arabic shaping / bidi | Ports, with a mandatory change | Reuse `textLayout.ts`; **must default shaping on** for OpenTUI on Linux (OpenTUI does not shape Arabic for you). Verified with shaped frames. |
| Themes / palette / OKLAB / minimal | Ports cleanly | Roles reused; dark truecolor verified; light/minimal need a visual pass only. |
| Input editing (cursor, selection, undo, paste chips) | Medium work | Spike uses a controlled multi-line composer with paste + bidi; full parity should use OpenTUI `<textarea>`/edit-buffer + custom keymap/extmarks for chips. |
| Session/daemon streaming, signing client, controller | Mostly reuse | Headless layers are independent of the view; wire `AgentController` subscription into the reducer. Streaming token updates already demonstrated. |
| Steering / queue, history, transcript view, compaction | Medium work | State exists; UI/scrollback semantics need porting to retained scrollbox (no terminal scrollback / DECSTBM inline model). |
| Tests | Reuse pure tests; new e2e needed | `entryLines`/bidi/markdown tests are view-agnostic; Ink render tests cannot directly test OpenTUI. `scripts/capture-frames.sh` + a programmatic OpenTUI testing/PTY harness are needed for CI. |
| Termux | **Blocked natively** | No android/bionic binary. Only inside `proot-distro` Ubuntu glibc arm64 (Node 26 or Bun arm64) — **unverified on this host** (`proot-distro` is not installed here). |

## Effort estimate (agent-days)

Full parity + tests + packaging: **~12–18 agent-days** (roughly 2.5–3.5 weeks for one agent):
- shell/transcript/scrollback/search + resize/perf: 2–3
- input editor/cursor/selection/paste chips/multiline + RTL caret mapping: 1.5–3
- markdown/table/code/reasoning/tool/overlay parity with real controller/daemon wiring: 2–3
- approvals/steering/queue/sessions/mentions/commands wiring: 2–3
- RTL/shaping/theme/light/minimal/no-color/ASCII parity: 1–2
- tests (OpenTUI/PTY e2e + snapshot/regression + CI matrix): 2–3
- packaging/cross-platform/Node-Bun/Termux fallback detection: 2–3
- polish/perf/i18n docs: 1–2

Spike itself (this branch) took roughly one working session. A **desktop-only beta** (drop Termux
fallback work, keep scrollbox semantics, limited editor) is ~**6–10 agent-days**.

## Packaging recommendation

- **Keep Bun optional.** The owner decision is latest Node; Node v26.15.1 already works. Pin
  `engines.node >= 26.4.0` for the OpenTUI package and make Bun >= 1.3.14 an alternative, never a
  requirement.
- **Do not put OpenTUI in the root required dependencies yet.** Ship it as an isolated optional
  package / opt-in entry (or optionalDependency guarded by runtime detection) so root `npm ci` on
  Node 20 / Termux never tries to load native FFI. Native platform binaries stay in
  `@opentui/core` optionalDependencies; detect load failure and fall back to v1 Ink.
- **`bun build --compile` single binaries** are viable later for desktop releases (bundles the native
  addon per OS/arch, no Node 26 requirement), but add a Bun toolchain, large per-platform artifacts,
  and still do **not** solve Termux/android. Prefer Node 26 ESM + esbuild for the npm CLI, with
  optional Bun-compiled desktop artifacts once stable.
- **Recommendation: hybrid.** Default/fallback stays v1 Ink (Termux, Node < 26.4, no-color/old
  terminals). Offer OpenTUI on desktop when Node >= 26.4 (or Bun) is detected, or behind
  `ORDODEV_TUI=opentui` for beta; keep the pure `src/ui/*` renderers as the shared source of truth so
  both renderers stay in sync. Revisit a full switch after editor/selection/scrollback wiring,
  OpenTUI/Node FFI maturity, and CI e2e coverage.

## Blockers / unverified

- Termux native execution is impossible (no bionic package); proot-distro Ubuntu arm64 + Bun/Node
  arm64 was not exercised on this x86_64 host — **unverified**, not claimed.
- Full input editing/selection/clipboard chips, real daemon/controller wiring, and CI e2e tests were
  intentionally left as follow-up for the spike.
- PR creation requires host GitHub credentials; see the final run report for the outcome.
