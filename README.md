# OrdoDev CLI

OrdoDev (`ordo` / `ordodev`) is an interactive terminal coding agent for **Ordo** — a Claude-Code/Codex-style REPL with normal terminal scrollback, a sticky bottom composer/status footer, local tool execution, approvals, encrypted local sessions, and an optional full-screen mode. The backend model is always shown as **Ordo**.

- **Server is the brain**: hidden system prompt, provider keys, billing/wallet and tool definitions live on the Ordo service.
- **CLI is the hands**: terminal UI, local conversation history, and tool execution inside your project directory.
- **No telemetry**: the CLI has no analytics or usage reporting; prompts go to the Ordo service over signed requests (see [Privacy](#privacy) and [`docs/PRIVACY.md`](docs/PRIVACY.md)).
- Public contact and sign-in bot: [@OrdoLabsBot](https://t.me/OrdoLabsBot).

## Install

```bash
npm i -g ordodev
```

Installs two command aliases: **`ordo`** and **`ordodev`** (the old `od` alias collided with coreutils `od` on Termux and was removed). Published npm files are limited to `dist/` (+ README/LICENSE/package.json).

**Requirements**

- **Node.js >= 20** for the CLI and Ink fallback (Node 20/22/26 are tested in CI).
- **OpenTUI desktop TUI** (default on a capable interactive TTY) needs **Node >= 26.4** and the
  optional `@opentui/core` native binary; otherwise OrdoDev automatically falls back to Ink
  (Termux/Android, non-TTY/CI, older Node or missing native module). See [`docs/OPENTUI.md`](docs/OPENTUI.md)
  and `ordo doctor`. Force a UI with `ORDODEV_TUI=opentui|ink`.
- A colour TTY is recommended for the interactive UI; `-p` and non-TTY output work without one.
- `@napi-rs/keyring` and `@opentui/core` are optional dependencies. If the native OS keychain is
  unavailable, credentials fall back automatically to `~/.ordodev/credentials.json`
  (AES-256-GCM encrypted, mode `600`).

**Termux (Android)**

```bash
pkg update && pkg install nodejs-lts git
npm i -g ordodev
ordo login
ordo doctor
```

Termux gets the inline scrollback + sticky-footer UI, `$PREFIX/bin/sh` / `$PREFIX/bin` PATH integration, `$TMPDIR`/`$PREFIX/tmp` temp files, `termux-open-url` best-effort sign-in link opening, and the encrypted file credential fallback (no libsecret required). See [`docs/TERMUX.md`](docs/TERMUX.md).

## First run & sign-in

```bash
ordo login     # prints a Telegram link + device code; press Start in @OrdoLabsBot
ordo           # interactive REPL in the current directory
```

Running `ordo` without stored credentials opens the welcome sign-in screen instead of a bare error: the responsive OrdoDev wordmark/banner and a live sign-in card with the Telegram verification link, waiting spinner, automatic code refresh/retry, and `Esc`/`Ctrl+C` cancel. On approval the signed credentials (`token` + `device_id` + `device_secret`) are stored encrypted and the normal interactive TUI launches. If stored credentials are legacy or rejected (`401`), the next `ordo` launch routes to the same welcome screen to sign in again.

Non-interactive one-shot prompts for scripts:

```bash
ordo -p "summarize README.md"
```

### OpenTUI desktop UI (v0.19.0)

On desktops running Node >= 26.4 with the native OpenTUI binary, `ordo` now opens a full-screen
Cline-inspired OpenTUI interface by default: launch/home, real streaming chat/tools/approvals,
slash command palette, `@file` mentions, session picker, multi-line composer with paste chips,
selection/undo/word ops, Arabic RTL shaping + bidi caret mapping, and clean terminal restore.
Set `ORDODEV_TUI=ink` to force the classic inline UI; all other environments fall back
automatically. `ordo doctor` shows the active TUI and why. Details, keyboard map, fallback
matrix, frame snapshots and e2e instructions: [`docs/OPENTUI.md`](docs/OPENTUI.md).

### Update notice

Once per day (cached at `~/.ordodev/update-check.json`) the CLI checks npm `ordodev` in a background non-blocking request (~3 s timeout) and prints one line after the banner on a TTY when a newer version exists:

```text
Update available 0.17.0 → 0.18.1 · npm i -g ordodev@latest
```

It is silent when offline or when the check fails, is skipped in `-p`/non-TTY runs, and can be disabled with `ORDODEV_NO_UPDATE_CHECK=1`.

## Commands

### CLI commands

| Command | Description |
| --- | --- |
| `ordo` | Interactive inline terminal chat (first run without credentials opens welcome sign-in, then launches the TUI) |
| `ordo -p "prompt"` / `ordo --print "prompt"` | Non-interactive one-shot turn loop; prints final assistant text, exits `0`/`1` |
| `ordo login` | Device-flow sign-in: shows Telegram link + code, stores token + device credentials |
| `ordo logout` | Revokes token on the server and deletes it locally |
| `ordo whoami` | Shows signed-in user and balance in credits |
| `ordo sessions` | Lists sessions from the daemon (id, state, title, updated, messages, tokens, cost, balance) |
| `ordo resume [id]` | Attaches to a stored/running daemon session interactively (no id = most recent) |
| `ordo attach [id]` | Attaches to a daemon session (same live stream; no id = most recent) |
| `ordo new` | Starts a fresh interactive session while older daemon sessions keep running until you exit |
| `ordo daemon [status\|stop\|restart]` | Inspect/control the background session daemon (`ordo daemon` starts it) |
| `ordo doctor [--report]` | Diagnostic checklist: Node, platform/Termux, config dir, credentials presence, daemon, terminal, server reachability, latest error log |
| `ordo config [get <key> \| set <key> <value>]` | Reads/writes `~/.ordodev/config.json` (e.g. `ordo config set theme minimal`) |
| `ordo --version` | Prints version |
| `ordo --help` | Prints help |

Flags: `--yolo` auto-approves all `write`/`exec` tools (prints a warning); `--approve read,write` auto-approves listed permission classes (useful with `-p`; non-interactive mode denies `write`/`exec` by default).

### Interactive slash commands (`/help`)

| Command | Behavior |
| --- | --- |
| `/help` | List slash commands and keybindings in a bordered table box |
| `/sessions` | Live session picker (↑/↓ + Enter to attach, Esc to cancel) |
| `/new` | Start a fresh session and clear the live view (the previous session keeps running until you exit) |
| `/resume [id]` | Resume by id, or open the picker when no id is given |
| `/clear` | Clear the live view without ending the session |
| `/usage` (alias `/useage`) | Show current balance in dollars + exact credits and this session's token usage |
| `/context [all]` | Show context-window usage and estimated token breakdown |
| `/whoami` | Show the signed-in user and balance in credits |
| `/logout` | Confirm, revoke + delete credentials, and print the login hint |
| `/quit`, `/exit` | Exit cleanly and stop running turns owned by this client |

Any unknown slash command (including removed commands) prints `Unknown command: /... — type /help`; a line starting with `/` is never sent to the model.

## Credits & pricing

- **Pricing**: **$0.30 per 1M input tokens** and **$1.20 per 1M output tokens** (server-side pricing; the CLI never holds provider keys or the system prompt).
- **Credits**: balances and usage costs are shown in credits (`cr`), where **1 credit = $0.03** (3 cents). Legacy servers that only return cents are converted automatically (`cents / 3`). `/usage` shows both `$USD` and exact credits.
- Balances are checked with the Ordo service; top up in the Ordo bot on Telegram ([@OrdoLabsBot](https://t.me/OrdoLabsBot)) if the server reports insufficient balance.

## Troubleshooting with `ordo doctor`

```bash
ordo doctor           # human-readable checklist with [OK]/[WARN]/[FAIL] lines and a verdict
ordo doctor --report  # same checks plus a copy-pasteable support summary
```

`ordo doctor` checks:

- Node.js version (`>=20`), platform/arch, Termux (`PREFIX`, `TERM`) and shell candidates
- config directory (`~/.ordodev` or `ORDODEV_HOME`) existence and permissions
- credential presence and device-secret presence (never prints token/secret values)
- daemon state and socket presence
- terminal TTY, size, color depth and sticky-footer support
- network reachability to the Ordo service (prints only `reachable` or `unreachable`, never the hostname/URL)
- latest local error log path (`~/.ordodev/logs/error-*.log`)

It exits `0` when there are no `FAIL` lines (warnings are allowed) and `1` when a check fails. It never prints tokens, secrets, hostnames or API base URLs.

Crash safety: a fatal TUI error restores the terminal (raw mode, cursor, alternate screen, scroll region), prints a short friendly message with the log path, and writes a sanitized log (`~/.ordodev/logs/error-<timestamp>.log`, max 256 KB, keeps the last 10 files, includes recent actions with secrets/endpoints redacted), then exits `1`.

## Privacy

- **No telemetry / no analytics**: OrdoDev does not collect or send usage analytics, crash reports, or identifiers beyond what is needed to talk to the Ordo service you are signed in to.
- **Sent to the Ordo service**: prompts, conversation messages, tool results needed for the turn, and device metadata (client version, platform, signed device headers) over signed HTTPS requests.
- **Stored locally**: encrypted session records (`~/.ordodev/sessions/`), encrypted credentials (keychain or `credentials.json`), per-session input history, config, and local sanitized error logs.
- See [`docs/PRIVACY.md`](docs/PRIVACY.md) for the full summary and [`docs/SECURITY.md`](docs/SECURITY.md) for encryption/signing details.

## Documentation

- [`docs/PRIVACY.md`](docs/PRIVACY.md) — what is stored locally and sent to the service
- [`docs/SUPPORT.md`](docs/SUPPORT.md) — contact [@OrdoLabsBot](https://t.me/OrdoLabsBot) and bug-report steps
- [`docs/TERMUX.md`](docs/TERMUX.md) — Termux/Android notes and troubleshooting
- [`docs/PROTOCOL.md`](docs/PROTOCOL.md) — server/CLI wire contract
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — layers, folders, extending
- [`docs/SECURITY.md`](docs/SECURITY.md) — encryption format, signing, path confinement

More UI details, daemon semantics and internals continue below.

### Background & concurrent sessions (daemon)

Interactive `ordo` is a thin client over a per-user local daemon, so opening a
new conversation does not stop a running one. Exiting the CLI stops the running
work it owns and shuts the daemon down when no client remains attached, unless
`ORDODEV_KEEP_SESSIONS=1` is set.

```bash
ordo                 # starts/attaches a new session via the daemon
/new                 # new session; the old one keeps streaming in the daemon
/sessions            # live picker: running / idle / needs approval; Enter attaches
Ctrl+Q               # quit (same as /quit) — stops this client's running sessions
ordo sessions        # daemon table: id, state, title, updated, messages, tokens, cost, balance
ordo attach <id>     # attach to a running/idle session from another terminal
ordo daemon status   # pid, version, socket, live/active session counts
ordo daemon stop     # stop daemon (reports interrupted running sessions)
ordo daemon restart  # restart daemon and report interrupted sessions
```

The daemon owns each session's `AgentController` (LLM stream, tool scheduler,
approval prompt, queue) and persists the existing encrypted
`~/.ordodev/sessions/<id>.enc` records. One turn runs at a time per session;
different sessions run concurrently, and `run_command` in one session never
blocks another. Up to **8** live sessions are allowed by default.

Key semantics:

- **Exiting stops running sessions** (any path: `Ctrl+Q`, `/quit`, `/exit`, `Ctrl+C`
  while idle, second `Ctrl+C` while running, window close / `SIGHUP` / `SIGTERM`).
  On exit the client cancels running turns of sessions it owns/attached to, marks them
  interrupted with a persisted notice, and the daemon shuts down once no client remains
  attached (another attached client keeps the daemon and its own sessions alive).
  Set `ORDODEV_KEEP_SESSIONS=1` to opt back into the old detach-only behaviour where
  sessions keep running after exit.
- **Ctrl+C** while idle exits cleanly (stopping owned sessions, resetting the scroll
  region/cursor/raw mode, exit 0). While a turn is running the first `Ctrl+C`
  cancels/interrupts the viewed session's turn and a second `Ctrl+C` within ~1.5s exits;
  `Esc` still interrupts the turn.
- **Ctrl+Q / `/quit` / `/exit`** quit (same stop semantics as above; not a detach).
- `/new` switches the view to a fresh session while the previous session keeps
  running in the background until you exit; the status bar shows e.g. `● 1 running`
  and a subtle `● needs approval` indicator when another session is waiting for a
  decision.
- Attaching to a `waiting_approval` session shows its approval panel and
  forwards the decision to the daemon.
- `/sessions` picker stays live while open (per-row `running` spinner / `idle` /
  `needs approval`); `ordo sessions` prints the same live state as a table.
- One-shot `ordo -p "..."` keeps its direct local path (no daemon required).

If the daemon crashes or is restarted, persisted sessions load normally and any
session that was mid-turn is marked with an `Interrupted: ...` system note and
can be resumed by sending a new message. Socket/PID/lock files are cleaned up
and atomic writes prevent corrupt session files. On slow phones/Termux startup
waits adaptively (~20 s, quietly with no transient status message), retries once after
cleaning stale pid/socket when the detached child exits early, captures daemon
stdout/stderr to `~/.ordodev/daemon.log` (included in failure messages), and if
the daemon still cannot start, automatically falls back to the in-process local
TUI (`ORDODEV_NO_DAEMON=1` behaviour) instead of dead-ending on an error screen.

Environment overrides:

| Variable | Effect |
| --- | --- |
| `ORDODEV_DAEMON_SOCKET` | Override the daemon socket/named-pipe path (useful tests/debugging) |
| `ORDODEV_DAEMON_START_TIMEOUT_MS` | Override the adaptive daemon readiness timeout (default `20000`) |
| `ORDODEV_MAX_SESSIONS` | Maximum live daemon sessions (default `8`) |
| `ORDODEV_NO_DAEMON=1` | Escape hatch: run the legacy direct in-process TUI (no daemon) |
| `ORDODEV_KEEP_SESSIONS=1` | Escape hatch: exiting detaches only; daemon sessions keep running (old behaviour) |
| `ORDODEV_FULLSCREEN=1` | Opt into the alternate-screen full-screen renderer (default is inline scrollback + sticky footer) |
| `ORDODEV_STICKY=0` | Disable the scroll-region sticky footer; fall back to plain inline output (composer after content) |
| `ORDODEV_INLINE=1` | Force inline mode (also disables the full-screen opt-in) |

Platform IPC: POSIX uses `$XDG_RUNTIME_DIR/ordodev-<uid>.sock` (fallback
`~/.ordodev/daemon.sock`); on Termux `$XDG_RUNTIME_DIR` is ignored and
`$TMPDIR`, `$PREFIX/tmp`, then `~/.ordodev` are used while keeping the socket path
within ~103 bytes. Windows uses `\\.\pipe\ordodev-<username>` and detached
spawn (`DETACHED_PROCESS`/`windowsHide` semantics, no orphan console).
See `docs/ARCHITECTURE.md` for the full daemon/IPC/session state-machine design.

### Interactive UI

```text
                       ▰  OrdoDev  ▰
                    OrdoDev 0.18.1 · Ordo
      ╭─ Welcome to OrdoDev ──────────────────────────────────────────╮
      │ Welcome to OrdoDev — your terminal agent for Ordo             │
      │ • › commands · ? shortcuts · Ctrl+Q quit                     │
      │ model Ordo · session sess-1a2b · balance 49.85 cr            │
      │ cwd ~/projects/app                                           │
      ╰───────────────────────────────────────────────────────────────╯

 › refactor the greeting helper and run the tests
 • I'll update `src/greet.ts` and run the test suite.
 ✓ edit_file src/greet.ts · +1 -1 lines
   │ 1 -export function greet(name) {
   │ 1 +export function greet(name: string): string {
 ✓ run_command "npm test" · 1 line
   └ 42 passing
```

By default the interactive UI is a **normal terminal chat**: the banner, welcome panel,
transcript, tool rows and output are printed into the terminal's own scrollback (the top of the
screen is not a pinned header, and the title/status line scrolls away naturally), so the
terminal scrollbar, mouse wheel and selection/copy work exactly like Codex/Claude Code. Only
the composer box and its status/shortcut line are pinned to the bottom using the terminal
scroll region (`CSI 1;<top>r`): lines printed above scroll inside the top region while the
bottom reserved rows redraw in place with relative cursor moves only. The few live rows above
the composer (spinner/activity, pending approval, steering/hold chips, fixed-budget streaming
tail) redraw there too with relative moves + erase-line; one coalesced frame writer per tick
keeps geometry stable during streaming (no full clears, no scrollback shifts or duplicate
prints). Finalized transcript entries are written to scrollback once and never re-rendered. The
composer is clamped to 1–5 rows, the shortcut line hides first below 12 terminal rows, the
composer stays visible for height ≥ 4 (keeping at least one scroll row), and below width 30
the borders drop to a one-line prompt. On resize the footer is repainted and the scroll region
top is recomputed without reflowing or duplicating scrollback. `/new` and session attach clear
screen + scrollback (`2J`/`3J`/`H`), reprint the banner, and replay the new transcript; after
exit (or `Ctrl+C`/`SIGINT`/`SIGTERM`/`Ctrl+Z`) the scroll region is reset (`CSI r`), footer
rows are cleared, cursor/autowrap are restored, and the alternate screen was never entered.
On terminals without scroll-region support (non-TTY/CI/`TERM=dumb`/legacy Windows, or
`ORDODEV_STICKY=0`) it falls back to plain inline output with the composer right after
content. In colour TTYs the big ANSI Shadow **OrdoDev** wordmark plays its finite ~0.5 s
gradient reveal and settles to the width-correct welcome panel; the banner scrolls away after
the first message.

**`ORDODEV_FULLSCREEN=1`** opts into the original alternate-screen viewport (`\x1b[?1049h`)
with a pinned top header + virtualized scrollable transcript + pinned bottom footer; it paints
only changed rows per frame with synchronized updates (`\x1b[?2026h`/`l`), reflows instantly
on resize, and restores the screen (`\x1b[?1049l`) with a session summary on exit.

Weak or flaky connections never blank the UI: the last transcript and chrome stay rendered
while connecting/retrying. Before any tokens of a turn arrive, transient network failures
(`fetch failed`, `ECONNRESET`, socket hang up, timeout, DNS, dropped SSE stream) auto-retry up
to 3 times with 1s / 2s / 4s backoff (activity shows `Connecting…` / `Reconnecting… (attempt
2/3)`, `Esc` cancels) and show a short inline error entry. If the stream drops after partial
text, the partial reply is kept and marked `interrupted (connection lost)` and is not
auto-resent; `Enter` on an empty composer re-sends the last prompt. In daemon mode a dropped
TUI socket shows `daemon unreachable — retrying…`, reconnects, re-subscribes and replays
automatically (or shows an error with the `ordo daemon status` hint if the daemon is gone),
always keeping the last transcript visible. Balance-refresh and session-list failures render
inline notices instead of clearing the screen.
One-shot `-p` is unchanged. `ORDODEV_STICKY=0` disables the scroll-region sticky footer
without leaving inline mode; `ORDODEV_FULLSCREEN=1` enables the alternate-screen renderer.
`ORDODEV_FPS` tunes the full-screen frame-coalescing cadence (default 60). In the full-screen
opt-in scroll with `PgUp`/`PgDn`, `Ctrl+U`/`Ctrl+D`, `Home`/`End`, arrow keys, or wheel
events; follow-tail is automatic at the bottom, and scrolling up preserves the top
entry/line anchor across resize while showing a position indicator and an `N new lines` hint
when new output arrives. In the default inline mode use the terminal's own scrollback/mouse
wheel; `Ctrl+T` still toggles the transcript view.

The wordmark is figlet **ANSI Shadow** (lazy-loaded, `Standard` in ASCII mode) with an accent
horizontal gradient (24-bit TrueColor when `COLORTERM=truecolor|24bit`, 256-colour fallback
otherwise, plain under `NO_COLOR`). On colour TTYs in inline mode an optional ~0.5 s
left-to-right gradient reveal plays in the live region, stops cleanly, and settles to the
static banner (skipped on non-TTY/`NO_COLOR`/ASCII, or with `ORDODEV_NO_ANIMATION=1`); `-p`
never renders it. The banner collapses to a single compact header line at small sizes/large
heights. On terminals narrower than 80 columns a compact single-line wordmark is used, and
`ORDODEV_ASCII=1` / non-UTF-8 locales switch the art, borders, spinners and glyphs to ASCII
(`+`, `-`, `|`, `#`).

**The model is never displayed raw**: every banner/status/activity/error surface goes through
`displayModel()` in `src/core/modelLabel.ts` and renders the literal **`Ordo`** (the raw model id
stays internal and error/log text is sanitised). The `/model` slash command was removed.

In the `ORDODEV_FULLSCREEN=1` opt-in the transcript is rendered from the model at the current width and
virtualized: only visible entries are laid out, cached per entry by `(content version, width)`,
while offscreen entries use cheap height estimates (a resize of a 1,000-entry transcript stays
inside the 16 ms frame budget). Markdown re-wraps, tables switch wide/compact, RTL paragraphs
re-layout with the new width, the composer keeps its draft + cursor, and overlays clamp to the
new size. In inline mode completed entries still flush once (into normal scrollback in sticky mode, or via Ink `<Static>` in the plain fallback) and never
re-render; markdown and highlighting are cached per entry object/id, live delta text is
accumulated in a controller buffer and throttle-flushed (~30 ms), and the UI subscribes with
~40 ms coalescing (full-screen mode flushes streaming deltas immediately and coalesces paints
per frame). Assistant and user text are never folded: during streaming the complete accumulated
answer grows live and on finalize is emitted once (no `+N lines` and no duplication). Live
reasoning is a fixed-height scrolling **ticker** showing the last `ORDODEV_REASONING_ROWS`
(default 5, clamped 2–8; 2 on tiny terminals) wrapped visual lines with a `Thinking…` header
and **no** `+N lines` expander; it reuses the 8-row sticky live budget and commits to the
transcript once on finalize. Only tool outputs keep the bounded live tail (max 8 lines,
overflow folded with `… +N lines`). Pathological entries over 50k chars are capped with an explicit `… +N chars`
marker; session saves are serialized at turn end plus background-debounced during long turns;
transcript scroll mode caches the full line document and only slices the visible rows.

In the `ORDODEV_FULLSCREEN=1` opt-in the transcript viewport scrolls directly with `PgUp`/`PgDn`,
`Ctrl+U`/`Ctrl+D`, `↑`/`↓`, `Home`/`End`, and mouse wheel events; the footer shows a
`Lx-y/total` position indicator plus an `N new lines` hint when new output arrives while scrolled
up. In inline mode `Ctrl+T` toggles the transcript view (header `/ T R A N S C R I P T`) when
history exceeds the screen; `PgUp`/`PgDn` (or `Ctrl+U`/`Ctrl+D`) also enter/step it, with the dim
`↑/↓ scroll · PgUp/PgDn page · Home top · End latest · q close` hint. `Ctrl+T`, `End`, `Esc`,
`q`, or typing/sending a message returns to the live view. Inline wheel scrolling works without
entering that mode.

The composer is a Cline-style input bar with thin top/bottom rules (borderless below 40 columns), an accent `›` prompt, a dim `What can I do for you?` placeholder, and a subtle idle rule that turns bright accent when focused/working (plain rules under `NO_COLOR`). On wide terminals the home input column is centered with a max width of 88 columns. Arabic/composer text uses the
same visual-order pipeline as transcripts: it wraps by display width, never clips at either
edge, maps the logical cursor to the visually correct grapheme/row, and keeps the `›` glyph in
the left gutter. Bracketed paste (`\x1b[?2004h`) inserts multi-line/large text as one unit and
collapses it to a `[Pasted text #1 +N lines]` chip (Backspace deletes the whole chip, `Ctrl+E`
toggles a compact preview, and the full text is still sent on submit; pastes are capped at
200 KB with a notice). Typing `@` opens an LTR path-completion popup under the session cwd
(`@src/co` → `src/code.py`, arrows/`Tab`/`Enter`/`Esc`); picked paths become accent `@path`
tokens and submit expands them into `<file path="...">…</file>` / `<folder path="...">…</folder>`
attachments (20 KB / 400 lines per file, 200 entries per folder, missing paths show an error).
While a turn runs, the activity row above the composer shows a colour-cycling braille spinner
(star frames for Thinking), animated ellipsis, elapsed time and last-request token counter, e.g.
`⠋ Working (7s · ↑1.5k · esc to interrupt)`; the running tool row shimmers and streaming
reasoning uses `✻ Thinking… (7s · ↑1.2k)` and scrolls as a 5-line ticker (no `+N lines`). Animations only tick inside the live region while a
turn is active. The status/footer below the composer renders coloured chips (model, cwd,
context, balance) plus key hints. The context meter uses only the `prompt_tokens` of the most
recent `/dev/v1/chat` request (`lastPromptTokens`), not cumulative session usage: with a positive
`context_window` from the `started` event it shows `12.3k / 1M ctx · 1% used` and a 4-segment
bar, and when the window is missing/zero it shows only `12.3k tok` with no percentage or bar.

The composer stays visible and editable while a turn is running (including while a tool is
awaiting approval). **Enter while running = steer; Tab = hold in queue.** Pressing `Enter` while
busy **steers**: the message is injected into the
current turn as a user entry (shown once immediately, with a small `↳ steering…` indicator) and
the next model call sees it — mid-stream the in-flight round is aborted and the model is called
again with the new user message; while a tool is running its result and the steer are sent
together so `tool_call` pairing stays intact. Pressing `Tab` while busy **holds** the prompt in
the queue (the explicit old behavior), shown in the Codex-style
`• Queued follow-up inputs (held)` / `  ↳ queued: …` preview with
`⇧← edit last queued message` (`Shift+Left`/`Alt+Up` pops it back into the composer); held
prompts auto-submit one by one when the turn finishes, errors, or is denied. `Esc` interrupts
the running turn and sends the first held prompt once idle. `/quit` or `Ctrl+C` twice clears
the queue (with a note) and exits.

Typography uses a real bidi library, **`@bidiscope/core`** (full UAX #9, code-context awareness,
Arabic contextual shaping and LTR fast path), behind one thin adapter module
(`src/ui/textLayout.ts`). A paragraph is modelled as a flat stream of styled grapheme clusters
(`{text, width, style}`) assembled from markdown/markup spans *before* bidi, so bold/italic/
colour/inline-code/mention/link styles travel with their characters. The paragraph's direction
is resolved once from its first strong character (`codeContext` keeps inline code, paths,
commands and `@mentions` as LTR runs); the library levels are mapped back to clusters and odd
runs are reversed at cluster level (never splitting base+harakat or emoji clusters), brackets are
mirrored, then the logical line is wrapped by display width and aligned as a block:

- **RTL paragraphs** are right-aligned (padded on the left) on **all** wrapped lines, with the
  row/list/quote/heading marker (`•`, `›`, `│`, numbering) part of the paragraph so it lands on
  the visual right and continuation indentation mirrors to the right. Embedded LTR tokens such as
  `npm test`, numbers, `hello.py`, inline code and `@src/code.py` stay intact at the correct
  visual position, and trailing punctuation lands on the correct visual side. `›` user turns,
  tool/reasoning rows, approval/palette/session-picker/mention/queue text, errors, `/help` and
  banner text all use the same pipeline; code blocks stay LTR and un-reordered.
- **LTR paragraphs** stay left-aligned and unpadded; apostrophes/parentheses and mixed RTL runs
  still reorder by UAX #9.

Software bidi is applied only on terminals without native bidi (detected from `WT_SESSION`,
`TERM_PROGRAM`, `platform === 'win32'`, `TERM`/locale hints; macOS Terminal.app and iTerm2 do
bidi natively and are left un-reordered to avoid a double flip; Windows Terminal shapes but does
not bidi, so software bidi runs while shaping stays off there). Override with
`ORDODEV_BIDI=auto|on|off` (default `auto`) and `ORDODEV_SHAPING=auto|on|off` (default `auto`,
which enables Arabic presentation-form shaping only for software-bidi terminals without native
shaping, e.g. legacy Windows consoles / `TERM=dumb`). `string-width` provides display widths (with
`Intl.Segmenter` graphemes, Arabic harakat/combining marks, emoji and East-Asian width);
`wrap-ansi`/`slice-ansi` handle ANSI-aware wrapping and truncation. GFM markdown tables (`| a | b |` + separator row, escaped pipes,
alignment colons, empty cells, inline code) render as aligned rounded/ASCII box tables with
bright bold `tableBorder` frames, a bright header separator, bold accent headers, generous cell
padding, wrapped cells, numeric and Arabic right-alignment, Latin left-alignment, consistent
header alignment, and a compact `key: value` fallback on narrow terminals. Slash palette
selection uses an accent background with contrasting foreground (no inverse/white-on-white),
dim descriptions, aligned columns, and matching approval/session picker colours (see
`docs/ARCHITECTURE.md`).

#### Keymap

| Key | Action |
| --- | --- |
| `Enter` | Send prompt; while running, steer it into the current turn; run highlighted slash command/approval selection |
| `Tab` | Complete the selected slash command; send the draft when idle; while running, hold it in the queue until the turn ends |
| `\` + `Enter`, `Ctrl+J`, `Alt+Enter` | Insert a newline (multi-line input) |
| `/` | Open the slash-command palette (type to filter, descriptions shown) |
| `@` | Open the path autocomplete popup under the session cwd (`↑`/`↓`, `Tab`/`Enter` pick, `Esc` close) |
| `↑` / `↓` | Move palette/picker/approval/mention selection; input history (or lines in multi-line text) |
| `←` / `→`, `Home`/`End` (`Ctrl+A`/`Ctrl+E`) | Move the input cursor (grapheme-aware; `Ctrl+E` toggles a pasted-chip preview when one is present) |
| `Backspace` / `Delete` | Edit graphemes before/after the cursor; delete `@mention`/`[Pasted text]` units whole |
| `Ctrl+T` | Toggle transcript view (header `/ T R A N S C R I P T`) |
| `PgUp`/`PgDn`, `Ctrl+U`/`Ctrl+D`, mouse wheel | Scroll the full-screen transcript viewport (follow-tail at bottom); in inline mode enter/step transcript scroll mode; `↑`/`↓` step one line |
| `Home` / `End` / `Esc` / `q` | Transcript mode: top / return live / return live / close; otherwise `Esc` interrupts the active turn |
| `Shift+Left` / `Alt+Up` | Pop the last held queued message back into the composer |
| `Ctrl+O` / `Ctrl+R` | Toggle expanded reasoning and tool results |
| `Ctrl+C` | Idle: exit cleanly (stops owned sessions and shuts the daemon if no other client is attached). Running: first press interrupts the turn, second press within ~1.5s clears queue and exits |
| `y` / `a` / `n` or `d` (or arrows + `Enter` with empty composer) | Approval panel: allow once / always this session / deny; typing goes to the composer/steering (Tab holds in queue) |

#### Slash commands

| Command | Behavior |
| --- | --- |
| `/help` | List slash commands and keybindings in a bordered table box |
| `/sessions` | List local sessions with an interactive picker (↑/↓ + Enter to resume, Esc to cancel) |
| `/resume [id]` | Resume by id, or open the picker when no id is given |
| `/new` | Start a fresh session and clear the transcript (same as `ordo new`); the previous session keeps running until you exit |
| `/clear` | Clear the live view without ending the session (inline scrollback above stays); new messages continue in the same session |
| `/whoami` | Show the signed-in user and balance in credits (same as `ordo whoami`) |
| `/usage` (alias `/useage`) | Show a clean balance + session-usage card: fresh balance in `$USD (exact credits كريدت)`, plus this session's tokens in/out, credits consumed and `≈$` | 
| `/context [all]` | Show a Claude-Code-style context grid (`⛁ ⛀ ⛶`), `used / window tokens (%)`, and a terse estimated token breakdown by category (System prompt, Tools, Messages, Free space); `all` adds exact counts, Window and Total. Falls back to `lastPromptTokens`/`contextWindow` estimates and a short note when no data is available |
| `/logout` | Confirm, revoke + delete credentials, and print the login hint |
| `/quit`, `/exit` | Exit cleanly: cancel running turns owned by this client, persist interrupted notices, restore the terminal (daemon stops when the last client leaves) |

Any unknown `/foo` (including `/model` and `/logo`, which were removed) shows `Unknown command: /foo — type /help`;
a line starting with `/` is never sent to the model. The model is always displayed as **`Ordo`**. Input history is persisted per session in `~/.ordodev/history.json` (capped,
plain text, never contains tokens). Colours respect `NO_COLOR` and degrade to no-colour output on
non-TTY; set `ORDODEV_ASCII=1` (or use a non-UTF-8 locale) for ASCII glyphs, borders, banner art
and spinner on limited terminals (Windows `cmd.exe`, PowerShell, Windows Terminal). Full-screen
alternate-buffer mode is the default; set `ORDODEV_INLINE=1` (or run non-TTY/CI) for the inline
scrollback renderer (recommended on Windows PowerShell if alt-screen support is limited).

Visual polish includes: semantic role theme with `vivid` (default) and `minimal` palettes;
bright `tableBorder` and `composerBorder` glow roles (TrueColor with 256-colour fallback, plain
under `NO_COLOR`; brighter minimal borders), restyled slash palette/approval/session picker with
accent selection background + contrasting foreground (`selectionBg`/`selectionFg`), dim
`description` text and no inverse white; rounded-border help box and composer;
coloured status bullets (running yellow, done green, error red, denied magenta); fenced-code
syntax highlighting for python/js/ts/json/bash/unknown (keywords, strings, comments, numbers in
distinct colours); coloured diffs with subtle add/del backgrounds, line numbers and bold
`Edited path (+a -b)` headers; dim `└` tool-result previews; accent-highlighted user turns; and a
scrollbar indicator in transcript mode. Set the theme with `ordo config set theme minimal`
or `ordo config set theme vivid`, or override per run with `ORDODEV_THEME`.

Markdown replies preserve paragraph spacing: blank-line-separated paragraphs render with exactly one
blank line between them, headings/lists/quotes/code fences stay separated, list item spacing and
code content lines are kept, leading/trailing blank runs are trimmed, and a single newline inside a
paragraph remains a soft line break (CommonMark-ish). Sign-in and welcome screens center every
logo, subtitle, card border and card row structurally after bidi shaping relative to the real
terminal width (equal margins ±1 column, including odd widths and Arabic/RTL content). After
sign-in the sign-in screen is cleared and the normal fresh animated OrdoDev banner + TUI launch
runs, with no transient starting status message anywhere.

Environment variables (state/API reads live in `src/config/`): `ORDODEV_HOME` (state dir, default `~/.ordodev`), `ORDODEV_API_BASE`, `ORDODEV_TOKEN` (overrides stored token), `ORDODEV_DEBUG=1` (show stack traces), `ORDODEV_THEME=vivid|minimal`, `ORDODEV_ASCII=1` (ASCII glyphs/spinner/wordmark), `ORDODEV_BIDI=auto|on|off` (software bidi override), `ORDODEV_SHAPING=auto|on|off` (Arabic shaping override), `ORDODEV_NO_ANIMATION=1` (skip banner reveal), `ORDODEV_INLINE=1` (force inline; default is inline scrollback + sticky footer), `ORDODEV_FULLSCREEN=1` (opt into the alternate-screen full-screen renderer), `ORDODEV_STICKY=0` (disable the scroll-region sticky footer and fall back to plain inline output), `ORDODEV_REASONING_ROWS=N` (live reasoning ticker lines, default 5, clamped 2–8), `ORDODEV_FPS=N` (full-screen frame coalescing cadence, default `60`), `ORDODEV_NO_SYNC_UPDATE=1` (disable synchronized-update markers), `ORDODEV_MAX_TOOL_ROUNDS=N` (optional tool-round cap; `0`/default = unlimited), `ORDODEV_SHELL=path` (explicit shell; on Windows PowerShell only when set here), `ORDODEV_TLS_PINS=<sha256-spki-base64,...>` (optional TLS SPKI pinning; empty/off by default — see `docs/SECURITY.md` for Cloudflare rotation caveats), `NO_COLOR=1` (disable colours), `ORDODEV_NO_UPDATE_CHECK=1` (disable the daily npm update notice).

## Tools

The Ordo server owns the six tool definitions/JSON schemas and injects them into every `/dev/v1/chat` request; the client sends **no** `tools` field and ships only a minimal handler registry (name → execute fn + permission). The local handlers execute server-issued tool calls, are confined to the session working directory, and prefix every result with `ok:` or `error:`. Unknown tool names return a clear `error: unknown tool "..."` result to the model.

| Tool | Permission | Arguments | Behavior |
| --- | --- | --- | --- |
| `read_file` | read | `path, offset?, limit?` | Line-numbered UTF-8 output; caps at 400 lines / 40k chars and says when clipped |
| `list_files` | read | `path?, depth?` | Recursive listing; skips `.git`, `node_modules`, `dist`, `.next`, `__pycache__`, `.venv` |
| `grep` | read | `pattern, path?, glob?` | Uses `rg` when available on PATH, otherwise built-in Node search; caps results |
| `write_file` | write | `path, content` | Creates parent directories; refuses escapes |
| `edit_file` | write | `path, old_string, new_string, replace_all?` | Exact match; clear error on 0 or multiple matches unless `replace_all` |
| `run_command` | exec | `command, timeout_s?` | Cross-platform shell (`cmd.exe` on Windows, `$SHELL`/`/bin/sh` + `/bin/bash` fallback on POSIX); collects stdout/stderr (cap 200k); default timeout 120s; kills process tree on timeout/abort |

Tool calls in one assistant message run through a safe scheduler: `read_file`/`list_files`/`grep` run concurrently; `write_file`/`edit_file` overlap across different files but serialize per canonical path with reads of the same path; each `run_command` is an exclusive barrier executed alone in call order. Result messages always preserve original call order. Tool rounds are unlimited by default (cancel with Ctrl+C/Esc; optional `ORDODEV_MAX_TOOL_ROUNDS` cap).

Oversized tool output (> 200 lines or > 30 KB) is written in full to `os.tmpdir()/ordodev-output-<callId>.txt`; the model receives the first 200 line-numbered lines plus `… [output truncated: N more lines — full output saved to <path>; read it in chunks with read_file]`, and the UI shows a `full output: <path>` hint. Temp files are removed best-effort when the session ends.

`/new` starts a fresh session id, clears the visible transcript/banner static output and resets tokens/context/balance while keeping the previous session encrypted on disk for `/sessions`. Resumed sessions hydrate cumulative tokens, last prompt/context window, cost and balance in credits (stored or refreshed via `/me`). Terminal resize (`stdout` resize + SIGWINCH, including Android soft-keyboard open/close and rotation) is handled immediately on the leading edge and coalesced to a frame. The sticky terminal resets the scroll region, clamps the cursor, clears surviving reserved rows and recomputes footer/live geometry so no stale gaps or duplicate rows remain; visible scroll content is preserved into scrollback when rows shrink, and below 8 rows / 24 columns it skips the scroll region for a compact bottom-anchored repaint that stays usable down to `20x4` with the draft intact and recovers to the normal `80x24` layout.

Paths are checked lexically and with `realpath` against the session `cwd`; `..` and symlink escapes (including broken symlinks) are refused.

## Security notes

- Every authenticated request is signed (`X-Ordo-Device`, `X-Ordo-Timestamp`,
  `X-Ordo-Nonce`, `X-Ordo-Signature`) with the login-issued device secret;
  transport refuses non-https origins (except localhost dev), refuses cross-host
  redirects and supports optional `ORDODEV_TLS_PINS`. Tokens and device secrets
  are stored encrypted (keychain or AES-256-GCM file, mode `600`) and wiped by
  `ordo logout`; logs/errors redact secrets. See [`docs/SECURITY.md`](docs/SECURITY.md).
- Published npm files are limited to `dist/` (+ README/LICENSE/package.json),
  with terser minification + javascript-obfuscator on final bundles; sourcemaps
  and TypeScript sources are not shipped. Pricing, model choice, provider keys,
  system prompt and tool definitions stay server-side.
- State lives in `~/.ordodev/` (mode `700`): `config.json`, token in OS keychain or `credentials.json` (mode `600`), `sessions/<id>.enc`, fallback `device.key` (mode `600`).
- Sessions are encrypted with AES-256-GCM using a random 12-byte nonce per write and a random 32-byte key kept in the keychain or `device.key`. File format: `"ODVS"` magic, version byte, reserved byte, nonce, ciphertext, 16-byte tag. Writes are atomic (temp + rename). Corrupt or tampered files fail with a clear error.
- The server system prompt never exists client-side, is never requested, stored, or printed.
- See [docs/SECURITY.md](docs/SECURITY.md) for the exact format and threat notes.

## Architecture summary

```text
ui → engine/core ← server | tools | session | credentials
main.ts = composition root (only file wiring concrete implementations)
```

- `src/core/` — types, errors, SSE parser, interfaces. Imports nothing from other layers.
- `src/engine/` — turn loop, `toolScheduler.ts` (parallel/per-path/exclusive grouping), approval policy, `OrdoAgentController` state/event stream consumed by UIs.
- `src/tools/` — minimal handler registry `src/tools/index.ts`, `toolExecutor.ts` (output budget + cleanup), `toolOutput.ts`, path safety, and one file per handler in `src/tools/impl/`.
- `src/session/`, `src/credentials/`, `src/server/` — concrete external sides behind core interfaces.
- `~/.ordodev/history.json` — per-session input history (capped; not secret).
- `src/ui/` — inline-by-default Ink app (`app.tsx`) with scrollback transcript and DECSTBM sticky composer footer (`stickyFooter.ts`, `stickyInline.tsx`), plain inline `<Static>` fallback, opt-in fullscreen renderer (`fullscreen.ts`, `fullscreenHost.tsx`), components (`components/*`), pure helpers (`width.ts`, `textLayout.ts`, `bidi.ts` compatibility facade, `composer.ts`, `entryLines.ts`, `mentions.ts`, `mentionFs.ts`, `viewport.ts`, `transcript.ts`, `queue.ts`, `banner.ts`, `logo.ts`, `gradient.ts`, `layout.ts`, `markdown.ts`, `diff.ts`, `spinner.ts`, `inputModel.ts`, `theme.ts`, `palette.tsx`), cached entry rendering + GFM tables, resize handling (`useTerminalSize.ts`), screen reset (`inkReset.ts`), terminal lifecycle (`render.tsx`, `terminal.ts`); `src/core/modelLabel.ts` is the single `Ordo` model display/sanitise helper.
- `src/cli/slashCommands.ts` + `src/cli/commands/` — pure slash registry/parse/match, shared handlers used by subcommands and REPL, and the `CommandDispatcher` implementation.
- `src/config/` — paths/config/env in one place.

Adding a tool handler: create `src/tools/impl/my_tool.ts` exporting a minimal `{ name, permission, execute }` object, import it in `src/tools/index.ts` and add it to `ALL_TOOLS`. Tool definitions/schemas are owned by the Ordo server; the client registry only routes execution.

Full docs:

- [docs/PROTOCOL.md](docs/PROTOCOL.md) — server/CLI wire contract (auth, `/chat` SSE, turn loop)
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — layers, folders, extending with tools/UIs/endpoints
- [docs/PRIVACY.md](docs/PRIVACY.md) — local data and what is sent to the Ordo service
- [docs/SUPPORT.md](docs/SUPPORT.md) — support and bug-report steps via @OrdoLabsBot
- [docs/SECURITY.md](docs/SECURITY.md) — encryption format, key/token storage, path confinement, history file

## Development

```bash
npm install
npm test          # vitest, all fakes/temp dirs + local mock server
npm run build     # dist/main.js with shebang; package bin aliases ordo/ordodev
npm run typecheck
```

### Mock server

A dependency-free mock implementing the full protocol lives at `scripts/mock-server.mjs`. It scripts several responses based on the latest user message:

| Prompt contains | Mock behavior |
| --- | --- |
| `insufficient` | SSE `error` event `insufficient_balance` |
| `402`, `401`, `500` | HTTP 402 / 401 / 500 JSON error |
| `tool` or `list files` / `list_files` | `tool_calls` for `list_files`, then a final answer after the tool result |
| `length` | Text answer with `done.finish_reason = "length"` |
| anything else (e.g. `hi`) | Streamed text answer |

Run the real built CLI against it:

```bash
node scripts/mock-server.mjs &
ORDODEV_API_BASE=http://127.0.0.1:8787 ORDODEV_TOKEN=test-token node dist/main.js -p "hi"
```

For login against the mock, the first `/auth/token` poll returns `pending` and the second succeeds:

```bash
node scripts/mock-server.mjs &
ORDODEV_HOME=$(mktemp -d) ORDODEV_API_BASE=http://127.0.0.1:8787 node dist/main.js login
```

Pack check:

```bash
npm pack --dry-run
```


### Release checklist

1. Bump the version in `package.json`, `package-lock.json` (root package entry), `src/version.ts`, and the README.
2. `npm ci`
3. `npx tsc --noEmit`
4. `npm test`
5. `npm run build`
6. `node scripts/release-check.mjs --tests-passed`
7. `npm pack --dry-run` (only `dist/` + README/LICENSE/package.json ship)
8. Commit, tag, and publish from the release branch; verify `.github/workflows/ci.yml` is green on Node 20 and 22.
