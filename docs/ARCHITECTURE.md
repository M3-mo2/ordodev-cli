# OrdoDev Architecture

## One-way dependencies

```text
                       ┌──────────────────────────────┐
                       │        src/ui/ (Ink)         │
                       │  consumes AgentController    │
                       └───────────────┬──────────────┘
                                       │
┌──────────────────────────────────────▼──────────────────────────────────────┐
│ src/engine/ + src/core/                                                     │
│   engine: turn loop, approval policy, AgentController implementation        │
│   core:   types, errors, SSE parser, interfaces (imports NOTHING from app)  │
└───────▲──────────────────▲───────────────────▲───────────────────▲──────────┘
        │                  │                   │                   │
┌───────┴──────┐  ┌────────┴───────┐  ┌────────┴────────┐  ┌───────┴─────────┐
│ src/server/  │  │   src/tools/   │  │   src/session/  │  │ src/credentials/│
│ HTTP + SSE   │  │ registry + impl│  │ AES-GCM store   │  │ keychain/file   │
└──────────────┘  └────────────────┘  └─────────────────┘  └─────────────────┘
        ▲                  ▲                   ▲                   ▲
        └──────────────────┴─────────┬─────────┴───────────────────┘
                                     │
                           ┌─────────┴─────────┐
                           │ src/cli/ + main  │
                           │ composition root  │
                           └───────────────────┘
```

Rules enforced by convention and code review:

- `src/core/` imports nothing from other layers.
- `src/engine/` depends only on core types and interface ports (`ApiClient`, `ToolExecutor`, `Approver`, `SessionStore`, `CredentialStore`, `Clock`). No engine/core/tools/session/server file imports `../ui` or `../cli`.
- `src/ui/` only sees `AgentController` (`getState`, `subscribe`, `submit`, `approve`, `interrupt`, `newSession`, `quit`), `AgentState`/transcript types, the `CommandDispatcher` interface (`src/cli/commands/types.ts`, type-only), and pure slash registry helpers. Components contain presentation and key-forwarding only; business logic lives in `src/cli/commands/` and `src/engine/`.
- `src/main.ts` is the only composition root; it creates concrete implementations and injects them into the CLI/controller factory.
- All environment variable reads live in `src/config/env.ts`. Path and config resolution live in `src/config/`.

## Folders

| Path | Responsibility |
| --- | --- |
| `src/core/` | Domain types, error classes, SSE parser, interface ports, `modelLabel.ts` (single `Ordo` display/sanitise helper) |
| `src/config/` | `~/.ordodev` paths, `config.json`, env vars |
| `src/server/` | `HttpApiClient`: device auth, `/me`, logout, SSE chat transport |
| `src/credentials/` | Optional OS keychain, `credentials.json` fallback, session data key |
| `src/session/` | `EncryptedFileSessionStore` (AES-256-GCM, atomic writes) |
| `src/tools/` | Tool registry, executor, path safety, and `impl/<tool>.ts` files |
| `src/engine/` | Turn loop, approval policy, `OrdoAgentController` |
| `src/system/` | Node implementations of filesystem, process runner, clock, logger |
| `src/ui/` | Ink/React inline-by-default app, components, pure helpers (`width`, `bidi`, `entryLines` with per-entry render cache + GFM tables, `viewport`, `transcript`, `queue`, `banner`, `logo`, `gradient`, `layout`, `markdown`, `diff`, `spinner`, `inputModel`, `theme`), opt-in fullscreen handling |
| `src/cli/` | Commander program, subcommands, slash registry (`slashCommands.ts`), command dispatcher/handlers (`commands/*`), history store, one-shot mode |
| `src/main.ts` | Composition root |
| `scripts/` | Dependency-free mock server implementing `docs/PROTOCOL.md` |
| `tests/` | Vitest suites using fakes/temp dirs and the mock server |

## Adding a tool (3 lines)

1. Create `src/tools/impl/my_tool.ts` exporting a `Tool` object:
   `{ name, description, parameters (JSON schema), permission: 'read' | 'write' | 'exec', async execute(args, ctx) }`.
   Use `resolveSafePath(ctx.runtime.fs, ctx.cwd, path)` for any filesystem path, and `ctx.runtime.fs` / `ctx.runtime.processes` rather than importing Node APIs directly.
2. Import it in `src/tools/index.ts`.
3. Add it to `ALL_TOOLS` in `src/tools/index.ts`.

No engine or UI change is required. The executor prefixes results with `ok:`/`error:`, catches thrown errors, and the engine automatically asks for approval for `write`/`exec`.

## UI structure (`src/ui/`)

See `docs/CODEX-STUDY.md` for the Codex CLI TUI study that drives the visual language
(`•` rows, `›` composer, inline approval question, transcript mode, status/footer, etc.).

```text
src/ui/
  render.tsx          Ink render entry: inline by default; ORDODEV_FULLSCREEN=1 opts into alt screen
  terminal.ts         opt-in fullscreen ANSI sequences + restore helper (not used in default path)
  app.tsx             inline frame: one-time <Static> banner/transcript + bounded live region + overlays
                      + queue + rule + composer + status; transcript mode; queue auto-submit
  banner.ts           pure startup banner: figlet wordmark rows + tagline + bordered welcome panel (responsive/ASCII)
  logo.ts             lazy figlet ANSI Shadow/Standard "OrdoDev" wordmark, compact/ASCII variants,
                      gradient styling, pure finite reveal-animation frames
  gradient.ts         pure TrueColor/256 colour depth, RGB gradients, xterm-256 quantisation, shimmer, ANSI SGR
  useAgentState.ts    subscribe to AgentController, coalesce streaming deltas (~40ms)
  useTerminalInput.ts raw key parser (escape sequences, paste normalization, Ctrl/Alt keys)
  useTerminalSize.ts  stdout resize-aware columns/rows
  width.ts            pure grapheme segmentation (Intl.Segmenter), display width (string-width),
                      word wrap, ANSI-aware wrap/slice (wrap-ansi/slice-ansi), truncation
  bidi.ts             Unicode Bidi Algorithm (bidi-js) on grapheme clusters: logical -> visual order,
                      bracket mirroring, RTL detection/alignment for mixed Arabic/English lines
  entryLines.ts       pure transcript entry -> styled display lines + ANSI serializer for static flush,
                      per-entry WeakMap render cache, char cap/fold, GFM table layout/renderer
  viewport.ts         pure line-based transcript viewport: flatten/wrap, slice, resize clamp, split
  transcript.ts       pure transcript scroll-mode state machine (enter/step/exit/reset/resize)
  queue.ts            pure queued-message state machine (enqueue/dequeue/interrupt/clear),
                      Codex-style preview rows (3-line cap, edit-last hint) and pop-last
  layout.ts           pure truncation, header fit, viewport slice, fixed layout constants
  inputModel.ts       pure grapheme-aware cursor editing, multiline, continuation, history navigation
  markdown.ts         pure markdown block/inline tokenizer incl. GFM tables + code tokenizer
  diff.ts             pure mini-diff builder + semantic role colours/backgrounds for diffs
  spinner.ts          activity frame generator (braille/star spinner, animated ellipsis, shimmer),
                      token-aware activity line, context bar, usage/context-left/meta/footer + ASCII fallback
  toolFormat.ts       compact tool argument/result formatting
  palette.tsx         rounded slash-command palette popup with pure selection style resolver + column helpers
  theme.ts            vivid/minimal semantic role palettes (incl. selectionBg/selectionFg/description),
                      glyph/table glyph set, NO_COLOR / ORDODEV_ASCII / ORDODEV_THEME resolution
                      and colour-depth gating
  components/         EntryView/StyledLinesView, Markdown, DiffView, InputBox, ApprovalPanel,
                      SessionPicker, StatusBar (meta + footer) / ActivityBar (above composer),
                      ConfirmLogoutPanel, Header (legacy helper)
```

### Inline rendering, static flushing and bounded live region

Default mode is **inline** (`resolveUiMode` returns `inline` unless `ORDODEV_FULLSCREEN=1`
and stdout is a TTY). The alternate screen is never entered on the default path, so terminal
scrollback, mouse-wheel scrolling, selection/copy, and the terminal scrollbar all keep working.

Rendering split:

1. **One-time banner** — `formatBannerLines` composes `renderLogoLines` (a lazy-loaded figlet
   **ANSI Shadow** 6-row **OrdoDev** wordmark, 59 columns, horizontal TrueColor/256-colour
   gradient, figlet `Standard` ASCII fallback) with a tagline (`OrdoDev <version> · Ordo`) and a
   rounded/bordered welcome panel containing tips, model (`Ordo`), session, balance and cwd.
   Terminals narrower than 80 columns get the compact single-line wordmark. On colour TTYs a
   pure, finite ~0.72 s gradient-sweep reveal (`logoRevealFrames`) runs in the live region then
   settles to the static banner; it is skipped on non-TTY/`NO_COLOR`/ASCII/`ORDODEV_NO_ANIMATION=1`,
   never enters alt-screen, and stops its timer. The static banner is the first item in Ink
   `<Static>` and is emitted once; it scrolls away naturally. `/logo` (alias `/banner`) emits
   another copy on demand; `-p` never renders it.
2. **Static transcript** — `splitFinalizedEntries(entries, active)` keeps the last transcript
   entry live only while the controller is `streaming`/`awaiting_approval`. Everything else
   (plus local command/system entries) is appended to an append-only `staticEntries` list and
   rendered once through Ink `<Static>` using `renderEntryLines` / `EntryView`. Ink writes
   finalized items above the live area and never re-renders them. `App` tracks flushed keys
   (`sessionId:entryId`) so duplicate renders/state updates cannot emit an entry twice.
3. **Bounded live tail** — only the active tail entry is rendered live via `StyledLinesView`
   after `clipStyledLines(..., MAX_LIVE_ENTRY_LINES, theme)` (max 8 lines; overflow becomes
   `… +N lines`). The composer, overlays, queue lines, and 2-row status/footer are the only
   other re-rendering parts. Spinner/live elapsed updates tick via a small timer; finalized
   entries are untouched. Status/footer strings are width-truncated so length changes do not
   shift the composer.

`/clear` and `/new` bump `staticGeneration` so the `<Static>` list restarts for the live view;
already-printed terminal scrollback above stays (inline scrollback is sacred). `/new` also
clears the transcript; `/clear` continues the session.

### Transcript scroll mode

Inline wheel scrolling needs no mode. `Ctrl+T` toggles a Codex-style transcript view (header `/ T R A N S C R I P T`) when
history is taller than the page; `PgUp`/`PgDn` and `Ctrl+U`/`Ctrl+D` also enter/step it:

- `src/ui/viewport.ts` flattens entries through `renderEntryLines` (display-width wrapped,
  blank line between entries) and `sliceLines` returns the visible slice plus
  `hiddenAbove`/`hiddenBelow`/`maxScrollTop`; `resetViewportOnResize` / `clampLinesScrollTop`
  clamp scroll offsets on resize or narrow widths.
- `src/ui/transcript.ts` is the pure state machine: `enterTranscript`, `scrollTranscript`,
  `pageUpTranscript`, `pageDownTranscript`, `exitTranscript`, `resetOnMessage`,
  `resizeTranscript`. It only enters when `totalLines > height`.
- `App` shows the slice under the dim `/ T R A N S C R I P T` header and
  `↑/↓ scroll · PgUp/PgDn page · Home top · End latest · q close` hint; `Ctrl+T`,
  `End`, `Esc`, `q`, or typing/sending a message returns to live view. `Home` jumps to
  the top and `↑`/`↓` step one line in this mode.
- The composer remains pinned at the bottom and always editable; Enter while a turn is active
  queues instead of dropping text.

### Queue while streaming

`src/ui/queue.ts` implements `createQueue`, `enqueue`, `dequeue`, `interruptAndTakeFirst`,
`clearQueue`, `peekQueue`, `queueLength`. While `streaming` or `awaiting_approval`:

- typing edits the composer normally; `Enter` or `Tab` queues the trimmed prompt (unless it is a
  slash command, which runs immediately) and shows the Codex-style preview above the composer:
  `• Queued follow-up inputs`, `  ↳ <text>` (dim italic, each message capped at 3 lines with
  `…`), and `    ⇧← edit last queued message`. `Shift+Left` / `Alt+Up` pops the newest queued
  message back into the composer.
- During approval, `y`/`a`/`n`, arrows, and Enter on an empty composer belong to the approval;
  other typing goes into the composer; Enter with text queues it.
- When the controller transitions from active (`streaming`/`awaiting_approval`) to inactive
  (`idle`/`error`), an effect dequeues the first message and submits it; the next active→idle
  transition submits the next, until empty. `Esc`/`Ctrl+C` once interrupts; the queued first
  message is submitted when the controller becomes idle. `/quit` or `Ctrl+C` twice clears the
  queue (writes a short cleared note) and exits.

### Typography: display width and bidi

All width math lives in `src/ui/width.ts` (no code-point counting):

Typography pipeline (logical text → bidi → width → wrap → render):

1. **Graphemes** — `splitGraphemes` uses `Intl.Segmenter` so combining marks, Arabic
   harakat/tanwin, emoji ZWJ clusters and variation selectors stay attached.
2. **Bidi** — `src/ui/bidi.ts` uses **`bidi-js`** (pure JS UAX #9 conformance implementation,
   zero deps) to compute embedding levels per grapheme cluster. `bidiClusters` applies L2
   reordering on whole clusters (never splitting base+harakat) and mirrors brackets/parentheses
   at odd levels; `bidiText` returns terminal visual order, `isRtlParagraph` drives right
   alignment for RTL paragraphs, and `forceLtr`/base `ltr` keeps code blocks, paths and
   commands LTR. Why: hand-rolled RLM/LRM isolation cannot correctly place trailing
   punctuation, parentheses or numbers in mixed sentences.
3. **Width** — `displayWidth`/`graphemeWidth` delegate to **`string-width`** (wcwidth-aware,
   ANSI-stripping, East-Asian/emoji/combining-mark correct), with a fast ASCII path.
4. **Wrap/truncate** — `wrapText` wraps on word boundaries by display columns (long words split
   only by graphemes, closing punctuation stays attached, explicit newlines preserved);
   **`wrap-ansi`** and **`slice-ansi`** provide ANSI-aware wrapping and column truncation
   (`wrapAnsiText`, `sliceAnsiText`, `truncateDisplay` preserves SGR sequences).
5. **Render** — `wrapStyledSegments` wraps logical segments, then reorders/mirrors per line
   preserving styles; `renderEntryLines` emits `StyledLine`s; ANSI serialization respects
   `NO_COLOR`/colour depth.

GFM tables: `parseMarkdown` parses header + separator rows into a `table` block (alignment
colons `:---`/`---:`/`:---:`, escaped `\|` pipes, empty cells, pipes inside inline code).
`renderMarkdownTableLines` in `entryLines.ts` computes column widths with display width, wraps
cells, right-aligns numeric columns and RTL cells, emphasises headers, draws rounded box borders
(`theme.glyphs.table`, ASCII `+ - |` fallback), and falls back to a compact `key: value` layout
on narrow terminals. All colour roles degrade under `NO_COLOR`.

`renderEntryLines`, `InputBox`, palette/status/approval all use display width; composer cursor
movement and Backspace/Delete operate on grapheme boundaries, so Arabic editing never splits a
letter from its harakat or deletes half a cluster.

### Theme, colour and ASCII fallback

`src/ui/theme.ts` defines semantic role palettes (`user`, `assistant`, `tool`, `error`,
`warning`, `success`, `accent`, `accentAlt`, `muted`, `description`, `border`, `selectionBg`,
`selectionFg`, `userBg`,
`diffAdd`/`diffDel` + backgrounds, `codeKeyword`/`codeString`/`codeComment`/`codeNumber`/
`codePunct`, `gradientStart`/`gradientEnd`) with a `vivid` default and a `minimal` option.
Choose a theme with config key `theme` (`ordo config set theme minimal`) or `ORDODEV_THEME`;
config precedence is env > `config.json` > default. `src/ui/gradient.ts` resolves colour depth:
TrueColor when `COLORTERM=truecolor|24bit`, 256-colour quantisation otherwise, or no colour
under `NO_COLOR`/non-TTY. `colorName`/`ansiColorCode` clamp all hex role colours to the active
depth, and the entry ANSI serializer handles 24-bit (`38;2`) and 256 (`38;5`) SGR plus
background codes. Only standard SGR is emitted (no OSC/cursor tricks), so Windows
PowerShell/Windows Terminal stay safe.

`src/ui/theme.ts` also owns the glyph set (`›` prompt/user, `•` assistant/queue, `↳` queue item,
`⇧←` edit hint, box-drawing borders `╭─╮│╰╯`, `▰`/`▱` context bar, `↑`/`↓`, `✓`/`✗`, scrollbar
`█`/`│`, braille spinner and star thinking frames). `ORDODEV_ASCII=1` (or a non-UTF-8 locale)
switches glyphs to `>`, `*`, `-`, `...`, `->`, `Shift+Left`, `^`/`v`, ASCII box `+-|`, `#`/`-`
context bar/spinner, and ASCII activity/footer text (`| Working (Ns | ^1.2k | esc to interrupt)`).
Non-TTY plain output (`-p`) stays untouched.

Activity layout mirrors Codex with richer motion: `ActivityBar` renders a colour-cycling
braille spinner (`✻`/star frames for Thinking), animated ellipsis, elapsed time and live token
counter (`⠋ Working (7s · ↑1.5k · esc to interrupt)`) **above** the composer; timers only run
while the controller is active and stop when idle. `StatusBar` below the composer renders
coloured meta chips (model, cwd, token usage, context bar `▰▱▱▱`, balance) and a footer hint row
with right-aligned `N% context left`. Hints switch between `? for shortcuts · / commands ·
Ctrl+T transcript`, `tab to queue message · esc to interrupt`, `esc to interrupt · Ctrl+C
twice to quit`, and `Ctrl+C again to quit`. The composer is a rounded box (classic ASCII border
in ASCII mode) that collapses to borderless below 40 columns.

Tool rows use a coloured status bullet (running yellow, done green, error red, denied magenta),
`Ran/Read/Edited/Listed files in/Searched for …` with `(+A -D)` counts and a bold header. Live
running rows shimmer (`shimmerSegments`) and get an animated ellipsis. Diffs use green/red role
colours with subtle add/del backgrounds, a 4-space gutter, line numbers and `+`/`-` signs;
command output previews show the last 3 lines with a dim `└` connector and `(no output)` when
empty. Markdown fenced code uses `tokenizeCode` language-aware highlighting (python/js/ts/json/
bash/unknown) for keywords, strings, comments, numbers and punctuation in distinct colours.
Queued messages render as `↳ queued: …` chips. Approval panels, the session picker, the slash
palette and `/help` are bordered boxes with aligned columns. Selection uses a pure resolver
(`paletteRowStyle` / `approvalOptionStyle` / `selectionColors`): accent `selectionBg` plus
contrasting `selectionFg`, bold name, dim `description`, no terminal `inverse` (avoiding
white-on-white/washed-out grey); session picker uses the same roles.
Transcript scroll mode appends a scrollbar column (`█` thumb / `│` track; `#`/`|` in ASCII).

### Model label, caching and performance

`src/core/modelLabel.ts` owns `MODEL_LABEL = 'Ordo'`, `displayModel()` (always returns `Ordo`)
and `sanitizeModelText()` (replaces raw model ids/known provider patterns in error/log text).
Banner/status/activity/header/help/dispatcher/error paths call these helpers; raw `state.model`
stays internal and is never interpolated by UI modules (guarded by a test).

Long-session performance:

- `renderEntryLines` caches per entry object in a `WeakMap` (bounded variants, key includes
  width/theme/options; tick ignored for completed entries) so finalized markdown/highlighting
  is parsed once and clock ticks only re-render the live header. Stats are exposed for tests.
- `App` memoizes `transcriptEntries`/`allEntries`, builds the full transcript line document
  lazily on demand (transcript mode only) with a cache keyed by stable entries identity, then
  slices the visible viewport O(visible) per scroll key; live mode never measures the whole
  transcript. Completed entries flush once via Ink `<Static>`.
- `OrdoAgentController` accumulates live delta text in chunks and throttle-flushes (~30 ms,
  unref'd timers) instead of copying the transcript per delta; session saves are serialized
  (turn-end awaited + background-debounced during long turns). History appends are queued async.
- Live area stays bounded (max 8 lines); entries over 50k chars fold with `… +N chars`.
- Timers run only while a turn/animation is active; `useAgentState` coalesces updates (~40 ms).

### Legacy fullscreen opt-in

`ORDODEV_FULLSCREEN=1` (TTY only) restores the alternate-screen viewport path in `render.tsx`
via `terminal.ts`; it is off by default and not recommended on Windows PowerShell. All the
above pure modules are shared by both modes.

## Command dispatcher

Slash commands are pure data + parsing in `src/cli/slashCommands.ts` (`SLASH_COMMANDS`,
`parseSlash`, `matchCommands`). `CommandDispatcher` (`src/cli/commands/types.ts`) is the interface
the UI calls; `CliCommandDispatcher` (`src/cli/commands/dispatcher.ts`) maps an invocation to shared
handlers in `src/cli/commands/handlers.ts` and returns text lines plus optional effects
(`quit`, `new`, `clear`, `confirm-logout`, `show-sessions`, `resume`). The same handlers back the
`ordo sessions|resume|whoami|logout|config` subcommands, so CLI and REPL behavior cannot drift.
Tests can inject a fake dispatcher.

### Adding a slash command (3 lines)

1. Add `{ name: 'mycmd', args: '[x]', description: 'What it does' }` to `SLASH_COMMANDS` in `src/cli/slashCommands.ts`.
2. Add a `case 'mycmd'` in `CliCommandDispatcher.dispatch` (`src/cli/commands/dispatcher.ts`) that calls or returns its `CommandResult` (reuse a handler in `src/cli/commands/handlers.ts` for shared CLI logic).
3. Add `{ type: ... }` effect handling in `src/ui/app.tsx` only if the command changes UI state; add a test in `tests/slashCommands.test.ts` / `tests/dispatcher.test.ts`.

UI tests live in `tests/ui.components.test.tsx`, `tests/ui.codex.test.tsx`, `tests/typography.test.ts`, and `tests/transcript.test.ts` (no real TTY; ink-testing-library).

The palette, `/help`, unknown-command handling, and "never send `/` to the model" rule pick it up automatically.

## Adding a UI

Implement a new file under `src/ui/` (for example a plain readline UI) that:

1. Takes an `AgentController` created by the same `makeController` factory and a `CommandDispatcher`.
2. Renders `controller.getState()` and subscribes with `controller.subscribe(listener)`.
3. Calls `controller.submit(text)`, `controller.approve(id, 'once' | 'always' | 'deny')`, `controller.interrupt()`, `controller.newSession()`, and `controller.quit()`.

Then switch the import in `src/cli/interactive.ts` (or add a flag and choose there). The engine, tools, session store and server are unchanged. Because business logic lives in `OrdoAgentController`, tests and future web UIs can drive it directly.

## Adding a server endpoint

1. Add a method to the `ApiClient` interface in `src/core/interfaces.ts`.
2. Implement it in `src/server/httpApiClient.ts` using the shared `request()`/`raiseHttpError()` helpers.
3. Add a fake implementation to `tests/helpers/fakes.ts`.
4. Document the wire contract in `docs/PROTOCOL.md` and cover success/error paths in tests.

Only `src/main.ts` constructs `HttpApiClient`, so alternate transports (WebSocket, in-process) can be swapped there.
