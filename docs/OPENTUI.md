# OrdoDev OpenTUI UI (v0.20.3, desktop beta)

`ordo` ships two interactive UIs sharing the same headless controller, daemon client,
command dispatcher, history store, session store, transcript renderer and theme tokens:

- **OpenTUI (default on capable desktops)** — full-screen React 19 app rendered by
  `@opentui/core` + `@opentui/react` (Cline-inspired launch with a 3D mascot, chat,
  palette, mentions, approval, session picker, input editor, RTL Arabic shaping).
- **Ink v1 (automatic fallback)** — the existing inline/sticky scrollback UI in `src/ui/**`,
  unchanged for Termux, Node < 26.4, non-TTY/CI, or if the native OpenTUI binary cannot load.

The spike prototype and feasibility notes remain in [`OPENTUI-SPIKE.md`](OPENTUI-SPIKE.md).

## Runtime requirements

| Component | Requirement |
| --- | --- |
| Node.js | OpenTUI needs **Node >= 26.4.0** (verified on v26.15.1). Ink fallback keeps install compatibility with Node >= 20. |
| Native module | `@opentui/core@0.9.19` + its platform package (`@opentui/core-linux-x64`, `darwin-arm64`, `win32-x64`, musl variants, …). There is **no Android/bionic build**, so Termux always uses Ink. |
| Bundled UI deps | `@opentui/react@0.9.19` and `react@19.2.0` are pinned in `opentui/package.json` and bundled into `dist/opentui/app.mjs`. `dist/` is self-contained except for `@opentui/core` (native binary must resolve at runtime). |

`@opentui/core@0.9.19` is an **optionalDependency** of the root package, so npm skips it on
unsupported platforms and never fails install. `@opentui/react@0.9.19` + `react@19.2.0`
(+ `react-devtools-core@7.0.1`, `ws@8.18.3`) are kept in `opentui/package.json` instead of root
`optionalDependencies` because npm can only install one React major at the root and the Ink v1
fallback required by the existing 567 tests uses React 18. The OpenTUI bundle bundles React 19
and `@opentui/react` itself, so published installs only need `@opentui/core` at runtime.
(TODO Phase 2: either move Ink to React 19/Ink 6+ or publish a dedicated runtime package so the
nested build deps can be retired.)

Development setup (the build script also auto-runs this if `opentui/node_modules` is missing):

```bash
npm ci
npm ci --prefix opentui --ignore-scripts
npm run build            # tsup + scripts/build-opentui.mjs -> dist/opentui/app.mjs
```

`dist/opentui/app.mjs` is excluded from the obfuscation step and checked by
`scripts/check-dist.mjs` (no sourcemaps/tool schemas/source paths).

## Selection and fallback matrix

Selection is implemented in `src/ui/tuiSelect.ts` (pure) and wired through
`src/ui/tuiRuntime.ts` (`maybeRunOpenTuiWelcome` / `maybeRunOpenTuiApp`). The CLI requires a real
process TTY (`process.stdin.isTTY && process.stdout.isTTY`) for the default OpenTUI path; fake
streams in tests stay on Ink.

| Condition | Selected UI | Reason reported by `ordo doctor` |
| --- | --- | --- |
| `ORDODEV_TUI=ink` | Ink | `ORDODEV_TUI=ink` |
| `ORDODEV_TUI=opentui` + capable runtime | OpenTUI | `ORDODEV_TUI=opentui` |
| `ORDODEV_TUI=opentui` + unsupported runtime | Ink (safe fallback) | fallback reason (node/native/non-TTY/CI) |
| Interactive TTY, Node >= 26.4, `@opentui/core` loads | **OpenTUI** | `default (Node … >= 26.4.0, native binary loaded)` |
| Non-TTY / pipe / `-p` print / `--help` / CI | Ink (untouched output) | `non-tty` / `fallback: CI environment` |
| Termux / Android (`TERMUX_VERSION`, `PREFIX=…com.termux…`, `platform=android`) | Ink | `fallback: Termux/Android (no native OpenTUI binary)` |
| Node < 26.4.0 | Ink | `fallback: Node … < 26.4.0 required by @opentui/core` |
| Native binary/import missing or broken | Ink | `fallback: @opentui/core native binary unavailable (…)` |

Run `ordo doctor` to see the active UI, reason, Node version and native binary status:

```text
[OK]   tui: opentui (active) · reason: default (Node 26.15.1 >= 26.4.0, native binary loaded) · node 26.15.1 · native binary loaded
```

Fallback errors are caught and logged only when `ORDODEV_DEBUG=1` (never crash the CLI).
`ORDODEV_TUI=ink` still runs the full Ink suite; `ordo --help`, `--version`, `-p`, pipes and CI
output are untouched.

## What is wired to the real app

Entry point: `opentui/src/entry.tsx` (`runOpenTuiApp`, `runOpenTuiWelcome`) ->
`opentui/src/RealApp.tsx` / `opentui/src/WelcomeApp.tsx`.

- **Startup:** `runner.ts` resolves auth; signed out runs the real Telegram device-login flow
  (`src/cli/deviceLogin.ts`) in the OpenTUI welcome screen (link, device code, spinner/elapsed,
  refresh/retry, Esc/Ctrl+C cancel, auto-continue when approved). Signed in starts the normal
  daemon/controller path; OpenTUI subscribes to the same `AgentController` API as Ink.
- **Launch screen (v0.20.2):** full-height home layout capped at 68 columns of content (full
  width when narrower). The hero block — pixel robot mascot, gradient `OrdoDev` wordmark, `v0.20.3`
  tagline, welcome line, status chips (`model`, `balance`, `ctx`) and the Cline-style input bar —
  is vertically and horizontally centered in the terminal. In the **idle (no conversation) state**
  the footer is compact and **attached directly under the input box** (same width/alignment as the
  input, centered with it, no blank gap): a single essential status line
  (`Ordo · ctx 1% · 18.50 cr`, plus `auto-approve` when enabled — CWD/session/usage omitted) followed
  by the hints row. The compact status drops the `ctx` chip if a narrow width needs the room and
  never overlaps the input/hints. Once a conversation exists the footer returns to the full
  status bar + hints row **pinned to the bottom edge** as before. Layout is live-resized at
  120×40, 80×24, 40×20 and smaller terminals, and submitting the first message keeps the 80×24
  input/footer rows stable (no flicker or duplicate footer during the optimistic→streaming handoff).
  The **pixel/block-art robot mascot** (`src/ui/mascot.ts`) is our own design in the OrdoDev
  palette (26×11 full: antennas, rounded shell with accent/rim/shade, 4-row visor and 2×2 glowing
  eyes; 18×6 compact; hidden below 32×16/30×12). It follows the mouse cursor when the terminal
  reports mouse moves (`onMouseMove` on the home/welcome surface + `enableMouseMovement: true`
  already set on the OpenTUI renderer): cursor offsets map to a 3×3 gaze direction
  (`up-left`…`down-right`, dead zone in the middle) and the eyes shift inside the visor. When no
  mouse events arrive (keyboard-only / tmux default) a gentle ~3 Hz idle cycle scans
  center/left/right/up/down and blinks every ~6 s. The cursor-tracking concept is inspired by
  Cline's `tracked-robot` (Apache-2.0); the frames, palette mapping and animation cycle are
  original to OrdoDev. `ORDODEV_NO_ANIMATION=1` renders the static resting pose (no timers);
  `NO_COLOR` / `ORDODEV_ASCII=1` use the ASCII-safe robot variant and stay static; light/dark and
  vivid/minimal themes use the shared role colors. Mouse tracking is enabled by OpenTUI's terminal
  mouse mode; app-level mouse text selection is handled by OpenTUI on transcript content (Shift+drag
  can still defer to the terminal's own selection in terminals that support it); keyboard, paste
  and bracketed paste are unaffected and the same path works in tmux and Windows Terminal. The sign-in welcome screen (`WelcomeApp` / shared
  `buildWelcomeScreen`) uses the same mascot/hero and a bottom-left footer row. Mascot art is pure
  glyph cells (never sent through bidi/Arabic shaping); launch text stays LTR.
- **Streaming chat:** SSE deltas, reasoning ticker, tool rows (`✓/✗/?/spinner` + friendly tool label + args + diff),
  approvals (`once/always/deny`, `y/a/n/d` only when the draft is empty and single-char),
  context/usage updates, errors → error card, notices, balance/credits, update notice, `/new`
  and daemon attach sessions. No socket/daemon rewiring.
- **Input editor:** multi-line composer using `src/ui/composer.ts` (bidi visual rows + caret
  mapping), cursor/arrows/Home/End, word ops, selection (`Shift+arrows/Home/End`), undo/redo
  (`Ctrl+Z`, `Ctrl+Shift+Z`/`Ctrl+Y`), kill line/word/start (`Ctrl+K`, `Ctrl+W`, `Ctrl+U` in
  editor; `Ctrl+U/D` scroll transcript), history (`Up/Down`), bracketed paste → paste chips
  `[Pasted text #1 +N lines]` with expansion on submit, `… +N lines` overflow, Enter submit /
  Shift+Enter & Ctrl+J newline, Tab completion/queue while active, Enter steering mid-turn,
  queue preview / edit-last-queued (`Shift+Left` / `Alt+Up`), mentions and RTL Arabic.
  **Prompt + caret polish:** the prompt is `❯` (U+276F, ASCII `>`) rendered bold in the accent
  color with a two-space gap (`❯  `, 3 columns, kept identical on continuation lines for LTR/RTL
  alignment). Typing shows a thin **bar cursor** `▏` (ASCII `|`) in the accent color with a soft
  blink rather than a filled block; it is inserted at the composer's visual caret cell (works for
  multi-line wraps and RTL Arabic, e.g. `▏لامش هد` at the logical end), reserves one column so
  overlays don't reflow the text, and hides completely while the palette/mention/approval/session
  overlays are open. The renderer also requests the terminal's line cursor style
  (`renderer.setCursorStyle({ style: 'line', blinking: true })`).
- **Transient local command output (v0.20.0):** local command output (`/usage`, `/help`,
  `/whoami`, empty `/sessions`, command errors) and submit-time mention errors live in a single
  replaceable local-output slot (`src/ui/localOutput.ts`) rendered after the transcript inside the
  same ScrollBox, so `/help` stays readable/scrollable while visible. Running another local
  command **replaces** the previous local output instead of stacking. Sending a message to the AI
  — submit, steer, queue, retry, queued auto-send, starting/resuming streaming — or `/clear`,
  `/new`, `/resume`/session switch **clears** that slot; after `/usage` → send "hello", the frame
  shows only the conversation and no Usage/Balance card. Submit-time mention errors may be shown
  in the transient slot after clearing prior output, and disappear when streaming starts or the
  next command/message replaces them.
- **Friendly tool labels (v0.20.2):** internal tool ids (`run_command`, `read_file`, `write_file`,
  `edit_file`, `list_files`, `grep`) never appear in the UI. `src/ui/toolFormat.ts` maps them in one
  place to short labels — `Run`, `Read`, `Write`, `Edit`, `List`, `Search` — shared by Ink and
  OpenTUI. Tool rows keep the useful detail (e.g. `✓ Write hello.py`, `Run "python hello.py"`); the
  approval panel keeps `$ <command>`/`Target: <path>` but uses the friendly label in generic
  prompts; running/error rows, `full output saved …` result text, notices and error cards humanize
  any internal ids.
- **Todo panel (v0.20.3):** `todowrite`/`todoread` map to the friendly `Tasks` label and a pinned
  compact `TodoPanel` sits above the input bar in chat and home views (`opentui/src/components/
  TodoPanel.tsx`). It shows the OpenCode-style `Tasks` header with progress counts, status glyphs
  `[✓] [•] [ ] [-]` (warning colour for `in_progress`, muted pending/completed, struck/faint
  cancelled), RTL/Arabic shaping via the shared bidi layout, height-aware item limits, and
  click-to-collapse for lists longer than 2 with `(N remaining)`. It updates live from
  `AgentState.todos` while `todowrite` runs and survives resize (80×24, 120×40 and narrow). The
  transcript tool row is `✓ Tasks <summary>` with up to 4 items and `▸ N more tasks` / `▾ hide`
  expansion (Ctrl+O or click, same as other tool rows); internal ids never appear. Captured frames:
  `docs/opentui-frames/todo-80x24.txt`, `todo-live-80x24.txt`, `todo-120x40.txt`. The Ink fallback
  renders the same panel/row via `src/ui/components/TodoPanel.tsx` and `renderTodoPanelLines()`.
- **Auto-approve mode (v0.20.2):** `/auto [on|off]` (palette entry `auto [on|off] — auto-approve
  tool calls`) toggles auto-approval and persists `autoApprove: "on"|"off"` in
  `~/.ordodev/config.json`; `ORDODEV_AUTO_APPROVE=1` (or `true`/`on`/`yes`) enables it for a run
  with env precedence. When ON, pending approvals are resolved automatically as `once` (local and
  daemon sessions), the approval panel is not shown, nothing is appended to the transcript
  (auto-approval is silent; legacy `Auto-approved …` trace entries are hidden), and the status bar
  shows an `auto-approve` chip. Default is OFF. `/auto` shows an `Auto-approve on/off` notice.
- **Animated activity spinner (v0.20.3):** the active `Working…`/`Thinking…` line uses a subtle
  Claude-style glyph cycle (`✻ ✽ ✶ ✢ ·`) advancing every 100 ms while the label, ellipsis, elapsed
  time, token count, interrupt hint and model suffix stay fixed (only the glyph animates, all
  frames are single-cell, so there is no layout jump). It stops/replaces when the turn finishes.
  ASCII mode (`ORDODEV_ASCII=1`/`NO_COLOR`) falls back to `| / - \` (or `* + x +` for thinking)
  with `...`; the Ink fallback shares the same `src/ui/spinner.ts` formatter and a static first
  frame is shown when animation is disabled (non-TTY/CI/`ORDODEV_NO_ANIMATION`).
- **Mouse text selection → clipboard (Cline-style, v0.20.3):** the selection model is copied from
  Cline CLI TUI (`cline/cline` commit `9989d143`; research matrix in
  [`SELECTION.md`](SELECTION.md)). OpenTUI's built-in mouse selection is restricted to the
  **content layer**: transcript message text, markdown/code/table content and tool output text are
  selectable; chrome is explicitly non-selectable (`selectable={false}`) — footer/status/hints,
  spinner/activity timer rows, input prompt/caret/borders, rule/border/code-fence/table-border
  rows, approval overlay, slash palette, mention popup, session picker, todo panel, queue/steering/
  toast rows, launch mascot/tagline/chips and welcome screen. Drag anchors on selectable content
  only, skips non-selectable chrome, maps wrapped visual rows/scroll offsets/resized layout, and
  clamps at edges; `@opentui/core@0.9.19` also gives double-click word / triple-click line and
  ScrollBox drag auto-scroll. Selection highlight is OpenTUI's default inverted cells (same as
  Cline; no color override). **Copy triggers on mouse-up** (not Ctrl+C), so `Ctrl+C Ctrl+C = quit`
  and `Esc Esc = interrupt` stay intact. Exact payload is `Selection.getSelectedText()` (rows
  joined with `\n`, no trailing newline, Unicode/Arabic/emoji/box chars preserved). Copy handler
  (`opentui/src/selectionCopy.ts`) mirrors Cline: empty selection ignored, OSC 52 attempted plus
  system clipboard (Windows `powershell.exe` `Set-Clipboard` UTF-8 stdout script with `clip.exe`
  UTF-16LE+BOM fallback, macOS `pbcopy`, Linux `wl-copy`/`xclip`/`xsel`), previous in-flight copy
  aborted, stale toasts suppressed; toast shows `Copied to clipboard` or `Unable to copy
  selection`. Selection clears on click elsewhere (OpenTUI), Esc (`renderer.clearSelection`) and
  new transcript/local-output entry (not on same-entry streaming deltas). Mouse tracking for the
  launch mascot, keyboard input and bracketed paste are unchanged.
- **Expand hidden tool output (v0.20.2):** collapsed tool output shows `▸ N lines hidden`; the
  hidden/hide row is marked interactive so a mouse click toggles that tool's output inside the
  transcript ScrollBox. `Ctrl+O`/`Ctrl+R` still toggles all entries (and resets per-tool overrides).
  Expanded output shows all hidden lines with the normal diff/result styling and a `▾ hide`
  affordance (also clickable); the hints row includes `Ctrl+O expand`.
- **Overlays:** real slash-command registry (`/help`, `/sessions`, `/new`, `/resume`, `/clear`,
  `/auto`, `/whoami`, `/usage`, `/logout`, `/quit`), `@` file mention resolver
  via `src/ui/mentionFs.ts`, real approval panel, real session picker (switch/resume via
  `/resume <id>` or daemon attach), confirm-logout panel, queued/steering preview.
  **Palette/mention anchoring:** the `/` command palette (and `@` mention popup) opens **directly
  above the input box** with the same left/right bounds as the input in both idle and active chat
  states, no gap, max ~8 item rows (windowed/scrolled around the selection; responsive further on
  short terminals) and flips below the input when there is no room above; it tracks multi-line
  input growth and terminal resize through the flex layout. Keyboard nav/filter/Tab/Enter/Esc are
  unchanged. Palette rows use **neutral white text** (`#f0f0f0` on dark, command name and
  description alike) and **only the selected row uses accent blue** (`#79b8ff`, bold, with a
  subtle dark row background and neutral border) so there are no stray blue/gray mixed items.
- **Transcript/sessions:** real `TranscriptEntry[]` rendered through `src/ui/entryLines.ts`
  (markdown, grid tables, code fences, diffs, reasoning, tool rows, error cards,
  compaction/system notices); ScrollBox with sticky bottom, PgUp/PgDn, Home/End (when
  draft is empty or `Ctrl+T`), scroll to end, `/clear` (hides current transcript), `/new`.
- **Exit and Esc timing (v0.20.3):** `Ctrl+Q` quits immediately. `Ctrl+C` is recognised from the
  `c` key name, raw control byte `0x03`, kitty alternate base key, and Arabic-keyboard layout
  variants (`Ctrl+Shift+C` is left untouched for terminal copy), so it works with an Arabic draft
  or during streaming; the first press shows `Ctrl+C again to quit` without interrupting the turn
  and a second press within 1.5 s quits. `Esc` needs two presses within the **same second**
  (1000 ms inclusive, measured between keydowns): active turns interrupt, an idle empty draft
  quits, and the hint resets after the window; presses ~1.2 s or ~2 s apart do not interrupt.
  Single `Esc` still closes palette/mention/picker/logout/approval overlays without arming the
  interrupt window. The renderer is destroyed and the terminal restored; daemon shutdown
  semantics are unchanged. Fatal errors still go through `src/system/errorLog.ts`
  (`~/.ordodev/logs/error-*.log`).
- **FFI warning suppression (v0.20.1):** the CLI installs a `process.on('warning')` filter at the
  very top of `src/main.ts` (before any dynamic OpenTUI import). It removes Node's default warning
  printer and swallows only `ExperimentalWarning` messages about FFI (`@opentui/core` native
  loading); all other warnings are re-logged in Node's normal `(node:PID) Name: message` format.
  Works for `ordo`, `ordo doctor`, `--version`, the TUI path, Linux and Windows without a
  `--disable-warning` flag.

## Keyboard map

| Key | Action |
| --- | --- |
| `Enter` | Submit (while streaming: steer the active turn) |
| `Shift+Enter`, `Ctrl+J`, `Alt+Enter` | Insert newline |
| `Tab` | Complete palette/mention; otherwise queue while streaming, send when idle |
| `Esc` | Close overlay / dismiss mention/palette (does not arm interrupt); active turn: arm then interrupt (double within 1000 ms inclusive); idle empty draft: arm then quit (double within 1000 ms, hint `esc again to quit`) |
| `Ctrl+C` | First press arms quit and shows `Ctrl+C again to quit` (works with Arabic drafts and streaming; does not interrupt an active turn); second within 1.5 s quits; `Ctrl+Shift+C` is not treated as quit |
| `Ctrl+Q` | Quit immediately |
| `↑/↓` | History (single-line) / move lines (multi-line) |
| `←/→`, `Home/End` | Cursor; `Ctrl+A/E` home/end; `Ctrl/Alt+←/→` word ops |
| `Shift+←/→/↑/↓`, `Shift+Home/End` | Selection (edit replaces selection; paste/delete clears) |
| `Ctrl+Z`, `Ctrl+Shift+Z` / `Ctrl+Y` | Undo / redo |
| `Ctrl+K`, `Ctrl+W`, `Ctrl+U` | Kill to line end, previous word, line start |
| `PgUp/PgDn`, `Ctrl+U/D` | Scroll transcript; `Home/End` scroll when draft empty; `Ctrl+T` top/bottom |
| `Ctrl+O` / `Ctrl+R` | Toggle expanded entries (all tools/reasoning; click a `▸ N lines hidden` / `▾ hide` row toggles one tool) |
| `Shift+Left` / `Alt+Up` | Edit last queued message |
| Approval: `y`, `a`, `n`/`d`, `↑↓←→`, `Enter`, `Esc` | Once / always / deny; select/confirm; Esc cancels (denies) the request |
| Mouse drag on transcript content | Select content (chrome skipped); releasing copies to clipboard (`Copied to clipboard` / `Unable to copy selection`); click elsewhere / Esc / new output clears selection |
| Mouse click on `▸ N lines hidden` / `▾ hide` | Toggle that tool's hidden output |
| `Ctrl+P` | Toggle command palette |

## RTL / Arabic / themes

OpenTUI writes cells directly, so the terminal no longer shapes Arabic or applies bidi. The
entry point therefore defaults `ORDODEV_SHAPING=on` before any layout; the shared
`src/ui/textLayout.ts` pipeline (`@bidiscope/core` bidi + Arabic shaping) and
`src/ui/composer.ts` provide shaped, bidi-reordered transcript/input rows and visual caret
mapping. `ORDODEV_SHAPING=off`, `ORDODEV_BIDI=off`, `ORDODEV_THEME=minimal`,
`ORDODEV_SCHEME=light|dark`, `ORDODEV_BG=#rrggbb`, `NO_COLOR=1` and `ORDODEV_ASCII=1` are
honored through the same theme/palette tokens as Ink. Assistant markdown renders token-level
styled runs (colors + bold/italic/dim/underline/strikethrough) through the same shared
`renderEntryLines` path as Ink, with the OpenTUI attribute mapping in
`opentui/src/segmentAttributes.ts`; see [`TEXT-COLORS.md`](TEXT-COLORS.md) for the Cline
research, token→color table and before/after frames.

## Build, demo, tests

```bash
npm run build            # root CLI + OpenTUI bundle + obfuscation + dist check
npm test                 # 631 tests (Ink + pure OpenTUI selection/model/mascot/clipboard/tool-label/local-output/layout tests)
npm run test:opentui     # pure OpenTUI tests + PTY/tmux e2e (requires tmux)
npm run e2e:opentui      # standalone PTY/tmux e2e script
npm run opentui:demo     # original offline spike demo (opentui/src/demo.tsx)
CAPTURE_DIR=docs/opentui-frames/phase1 npm run e2e:opentui
```

The e2e script (`scripts/e2e-opentui.sh`) boots the real OpenTUI bundle with deterministic fake
controllers (`tests/opentui/fakeApp.mjs`, `tests/opentui/welcomeHarness.mjs`), captures frames
(launch, palette, mention, reasoning, approval, Arabic+English table/code chat at 80×24 and
40×20, `/usage` before/after next-message transient-output proof, Ctrl+C arm/confirm (idle and
active turn), auto-approve via env and `/auto`, expand/collapse hidden tool output via Ctrl+O
and mouse click, mouse-drag copy toast, resize 120×40→40×20→80×24, welcome/login, clean
quit/restore) and also boots the real `ordo` CLI against
`scripts/mock-server.mjs` and `tests/opentui/pendingServer.mjs`. Captured frames live in
[`opentui-frames/`](opentui-frames/) (`launch-120x40.txt`, `launch-80x24.txt`,
`launch-resized-80x24.txt`, `launch-40x20.txt`, `.ans`/`.png` renders, `palette-80x24.txt` +
`palette-80x24.ans`, `palette-120x40.txt`, `palette-active-80x24.txt`, `cursor-80x24.txt`,
`cursor-moved-80x24.txt`, `arabic-draft-80x24.txt`, `usage-80x24.txt`/`after-usage-80x24.txt`,
`launch-ascii-80x24.txt`, `launch-light-80x24.txt`) with the original Phase 1 set in
[`opentui-frames/phase1/`](opentui-frames/phase1/).
`CAPTURE_DIR=docs/opentui-frames npm run e2e:opentui` refreshes the real-app frames
(idle compact footer attached under input, anchored palette + ANSI colors, line caret and
Arabic draft, 80×24/120×40 resize) with `ORDODEV_NO_ANIMATION=1` where needed;
`opentui/scripts/capture-frames.sh` remains the legacy offline demo capture script.

Probe/startup measurements (`ORDODEV_OPENTUI_PROBE=/tmp/probe.jsonl`, final captured run): first
frame ~75 ms after renderer boot (~299 ms since process start); streaming ~23–35 fps in tmux
80×24 during the scripted fake stream (earlier spike runs peaked 40–46 fps). See
`opentui-frames/phase1/probe.jsonl` for the raw JSONL.

## Remaining gaps (Phase 2 candidates)

- Root `optionalDependencies` currently lists `@opentui/core` only; React 19 + `@opentui/react`
  are bundled from `opentui/package.json` (see rationale above). Migrating Ink to React 19 or
  shipping a runtime package would simplify packaging.
- OpenTUI mouse selection/copy is wired to platform commands + OSC 52 fallback; Arabic/UTF-8
  command-stdin and OSC 52 payload bytes are covered by tests, but real Windows Terminal /
  PowerShell clipboard behavior is unverified on this Linux host (the Windows command path uses
  UTF-8 stdin to `Set-Clipboard` and a UTF-16LE+BOM `clip.exe` fallback). Mouse selection is
  content-only by design (see [`SELECTION.md`](SELECTION.md)): overlays, input and other chrome are
  intentionally not selectable, and the custom composer remains keyboard-selected. The transcript
  is a retained ScrollBox (no terminal scrollback integration).
- Welcome and chat are two renderer lifetimes (welcome exits, then the TUI opens after daemon
  setup), same transition timing as Ink; a single lifetime hand-off would remove the brief flash.
- Cross-platform native binary validation is only exercised on linux-x64 here (darwin/win32/
  musl packages are installed by npm but unverified on this host). Termux stays Ink-only.
- Wider editor polish (word-delete forward, persistent multi-line history folding, search in
  transcript) and a dedicated OpenTUI component snapshot suite would be Phase 2 work.
