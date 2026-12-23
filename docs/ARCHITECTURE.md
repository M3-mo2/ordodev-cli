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
| `src/core/` | Domains types, error classes, SSE parser, interface ports |
| `src/config/` | `~/.ordodev` paths, `config.json`, env vars |
| `src/server/` | `HttpApiClient`: device auth, `/me`, logout, SSE chat transport |
| `src/credentials/` | Optional OS keychain, `credentials.json` fallback, session data key |
| `src/session/` | `EncryptedFileSessionStore` (AES-256-GCM, atomic writes) |
| `src/tools/` | Tool registry, executor, path safety, and `impl/<tool>.ts` files |
| `src/engine/` | Turn loop, approval policy, `OrdoAgentController` |
| `src/system/` | Node implementations of filesystem, process runner, clock, logger |
| `src/ui/` | Ink/React inline-by-default app, components, pure helpers (`width`, `bidi`, `entryLines`, `viewport`, `transcript`, `queue`, `banner`, `layout`, `markdown`, `diff`, `spinner`, `inputModel`, `theme`), opt-in fullscreen handling |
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
  banner.ts           pure one-time dim startup banner formatting
  useAgentState.ts    subscribe to AgentController, coalesce streaming deltas (~40ms)
  useTerminalInput.ts raw key parser (escape sequences, paste normalization, Ctrl/Alt keys)
  useTerminalSize.ts  stdout resize-aware columns/rows
  width.ts            pure grapheme segmentation, wcwidth-style display width, word wrap, truncation
  bidi.ts             pure paragraph direction + RLM/LRM run isolation for mixed Arabic/English lines
  entryLines.ts       pure transcript entry -> styled display lines + ANSI serializer for static flush
  viewport.ts         pure line-based transcript viewport: flatten/wrap, slice, resize clamp, split
  transcript.ts       pure transcript scroll-mode state machine (enter/step/exit/reset/resize)
  queue.ts            pure queued-message state machine (enqueue/dequeue/interrupt/clear),
                      Codex-style preview rows (3-line cap, edit-last hint) and pop-last
  layout.ts           pure truncation, header fit, viewport slice, fixed layout constants
  inputModel.ts       pure grapheme-aware cursor editing, multiline, continuation, history navigation
  markdown.ts         pure markdown block/inline tokenizer + code tokenizer
  diff.ts             pure mini-diff builder for write_file/edit_file
  spinner.ts          Codex Working activity line (•/◦ blink, elapsed, esc to interrupt),
                      token/usage/context-left/meta/footer formatting + ASCII fallback
  toolFormat.ts       compact tool argument/result formatting
  palette.tsx         slash-command palette popup + selection helpers
  theme.ts            deliberate roles/colours + NO_COLOR / ORDODEV_ASCII glyphs
  components/         EntryView/StyledLinesView, Markdown, DiffView, InputBox, ApprovalPanel,
                      SessionPicker, StatusBar (meta + footer) / ActivityBar (above composer),
                      ConfirmLogoutPanel, Header (legacy helper)
```

### Inline rendering, static flushing and bounded live region

Default mode is **inline** (`resolveUiMode` returns `inline` unless `ORDODEV_FULLSCREEN=1`
and stdout is a TTY). The alternate screen is never entered on the default path, so terminal
scrollback, mouse-wheel scrolling, selection/copy, and the terminal scrollbar all keep working.

Rendering split:

1. **One-time banner** — `formatBannerLines` produces a dim 1–2 line startup banner
   (`OrdoDev <version> · <model>` / `<cwd> · session <short-id> · <balance>`). It is the first
   item in Ink `<Static>` and is emitted once; it scrolls away naturally.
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

- `splitGraphemes` uses `Intl.Segmenter` (grapheme clusters) so combining marks, Arabic
  harakat/tanwin, emoji ZWJ clusters, and variation selectors stay attached.
- `displayWidth`/`graphemeWidth` implement a compact wcwidth-style table: combining/format
  marks (including Arabic diacritics, ZWNJ/ZWJ, RLM/LRM/isolates) are width 0, CJK/emoji are
  width 2, Arabic/Latin letters width 1.
- `wrapText` wraps on word boundaries by display columns; long words split only by graphemes,
  closing punctuation stays attached to its word, explicit newlines preserved.
- `truncateDisplay` / `truncateMiddleDisplay` / `padEndDisplay` slice by display width and use
  the provided ellipsis (`…` or `...` in ASCII mode).

`src/ui/bidi.ts` exposes pure direction helpers:

- `getParagraphDirection` picks the first strong character (`rtl`/`ltr`/`neutral`);
  `isStrongRtlCodePoint`/`isStrongLtrCodePoint` classify Arabic/Hebrew vs Latin/etc.
- `bidiText(text, { direction, forceLtr })` isolates runs: in an RTL paragraph LTR runs are
  wrapped with LRM (`\u200E`); in an LTR paragraph RTL runs are wrapped with RLM (`\u200F`);
  RTL lines ending in neutral punctuation get a trailing RLM. `forceLtr` is used for code
  blocks, file paths, and tool commands. `stripBidiMarks` is available for tests.
- `renderEntryLines`, `InputBox`, palette/status/approval all use display width; composer
  cursor movement and Backspace/Delete operate on grapheme boundaries, so Arabic editing never
  splits a letter from its harakat or deletes half a cluster.

### Theme, colour and ASCII fallback

`src/ui/theme.ts` defines glyphs (`›` prompt/user, `•` assistant/queue, `↳` queue item,
`⇧←` edit hint), role colours (`user`, `assistant`, `tool`, `error`, `warning`, `success`,
`accent`, `muted`), and gates colour on TTY + `NO_COLOR` (16-colour-safe SGR only; no
truecolor). `ORDODEV_ASCII=1` switches glyphs to `>`, `*`, `-`, `...`, `->`, `Shift+Left`,
`^`/`v`, and ASCII activity/footer text (`* Working (Ns | esc to interrupt)`). Non-TTY plain
output (`-p`) stays untouched.

Activity layout mirrors Codex: `ActivityBar` renders `• Working (Ns • esc to interrupt)` (or
`• Thinking` while a reasoning entry is live) **above** the composer; `StatusBar` below the
composer renders the meta row (model · cwd · usage · balance) and a footer hint row with
right-aligned `N% context left`. Hints switch between `? for shortcuts · / commands ·
Ctrl+T transcript`, `tab to queue message · esc to interrupt`, `esc to interrupt · Ctrl+C
twice to quit`, and `Ctrl+C again to quit`.

Tool rows use `• Ran/Read/Edited/Listed files in/Searched for …` with `(+A -D)` counts and a
4-space diff gutter with line numbers and `+`/`-` signs; command output previews show the last
3 lines with `└` and `(no output)` when empty. Approval panels use the Codex question/`$ command`
layout, numbered options with `(y)/(a)/(n)` shortcuts, selected `›` row and
`Press enter to confirm or esc to cancel` footer.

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
