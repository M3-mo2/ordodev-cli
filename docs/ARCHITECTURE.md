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
- `src/engine/` depends only on core types and interface ports (`ApiClient`, `ToolExecutor`, `Approver`, `SessionStore`, `CredentialStore`, `Clock`) plus the pure env reader `src/config/env.ts` for the optional tool-round cap. No engine/core/tools/session/server file imports `../ui` or `../cli`.
- `src/ui/` only sees `AgentController` (`getState`, `subscribe`, `submit`, `approve`, `interrupt`, `newSession`, `quit`), `AgentState`/transcript types, the `CommandDispatcher` interface (`src/cli/commands/types.ts`, type-only), and pure slash registry helpers. Components contain presentation and key-forwarding only; business logic lives in `src/cli/commands/` and `src/engine/`.
- `src/main.ts` is the only composition root; it creates concrete implementations and injects them into the CLI/controller factory.
- All environment variable reads live in `src/config/env.ts`. Path and config resolution live in `src/config/`.

## Folders

| Path | Responsibility |
| --- | --- |
| `src/core/` | Domain types, error classes, SSE parser, interface ports, `modelLabel.ts` (single `Ordo` display/sanitise helper) |
| `src/config/` | `~/.ordodev` paths, `config.json`, env vars |
| `src/server/` | `HttpApiClient`: device auth, `/me`, logout, SSE chat transport; `requestSignature.ts` canonical HMAC signing; `tlsPins.ts` optional SPKI pinning |
| `src/credentials/` | Optional OS keychain, AES-256-GCM `credentials.json` fallback (token + device secret), session data key |
| `src/session/` | `EncryptedFileSessionStore` (AES-256-GCM, atomic writes) |
| `src/tools/` | Minimal handler registry (no descriptions/schemas), executor, output-budget temp files, path safety, and `impl/<tool>.ts` files |
| `src/engine/` | Turn loop, safe parallel tool scheduler, approval policy, `OrdoAgentController` |
| `src/system/` | Node implementations of filesystem, cross-platform shell process runner, clock, logger |
| `src/ui/` | First-run welcome sign-in view/painter (`welcomeView.ts`, `welcomeScreen.ts`) + Ink/React inline-chat app with normal scrollback + sticky bottom composer footer (DECSTBM scroll region) and explicit full-screen opt-in, components, pure helpers (`width`, `textLayout`, `bidi` facade, `entryLines` with per-entry render cache + GFM tables, `viewport`, `transcript`, `queue`, `banner`, `logo`, `gradient`, `layout`, `markdown`, `diff`, `spinner`, `inputModel`, `theme`), `stickyFooter.ts`/`stickyInline.tsx` scroll-region host, `fullscreen.ts`/`fullscreenHost.tsx` opt-in alt-screen renderer (frame scheduler, diff painter, reflow cache, anchors) |
| `src/cli/` | Shared Telegram device login state machine (`deviceLogin.ts`), welcome orchestration (`welcomeLogin.ts`), Commander program, subcommands (`daemon`, `attach`, `resume`, `sessions`, ...), slash registry (`slashCommands.ts`), command dispatcher/handlers (`commands/*`), daemon CLI glue, history store, one-shot mode |
| `src/daemon/` | Local daemon core (`DaemonCore` owns concurrent sessions and event logs), socket server, IPC client/`DaemonSessionController`, detached lifecycle/lock/version handshake |
| `src/main.ts` | Composition root |
| `scripts/` | Dependency-free mock server implementing `docs/PROTOCOL.md` |
| `tests/` | Vitest suites using fakes/temp dirs and the mock server |

## Background daemon and multi-session TUI (v0.9.0)

Interactive `ordo` is a **thin client** over a per-user local daemon. The daemon
(`ordo daemon`, auto-started on demand) owns the live `AgentController`s, LLM
streams, tool schedulers, approvals and queues; the TUI only connects, lists /
creates / resumes sessions, sends input and renders events from subscriptions.
One-shot `ordo -p` keeps its direct local path and never starts the daemon.
`ORDODEV_NO_DAEMON=1` is a debugging escape hatch that runs the legacy
one-process/one-session path in interactive mode as well.

### Process, socket and lazy start

- POSIX IPC: `$XDG_RUNTIME_DIR/ordodev-<uid>.sock`, falling back to
  `~/.ordodev/daemon.sock`; Windows: `\\.\pipe\ordodev-<username>`.
  `ORDODEV_DAEMON_SOCKET` overrides both. On Termux/Android (`$PREFIX` /
  `$TMPDIR` under `com.termux`), `$XDG_RUNTIME_DIR` is deliberately ignored and
  the socket is chosen from `$TMPDIR`, `$PREFIX/tmp`, then `~/.ordodev`, always
  keeping the Unix socket path within the ~103-byte safe budget (very long home
  paths fall back to `/tmp/od-<uid>.sock`).
- Runtime files under `~/.ordodev`: `daemon.pid`, `daemon.version`,
  `daemon.json`, `daemon-state.json` (live-state journal), `daemon.lock`
  (O_EXCL lazy-start election) and `daemon.log` (captured detached daemon
  stdout/stderr). `ordodev-<uid>.sock` is chmod `0600`.
- Lazy start and self-healing: connect first; if unreachable, acquire
  `daemon.lock` (writing pid/token), re-check the socket, clean stale
  socket/pid files, spawn the daemon detached with `process.execPath`,
  `detached: true`, `unref()` and stdout/stderr redirected to
  `~/.ordodev/daemon.log`, then wait with an adaptive timeout (default ~20 s,
  `ORDODEV_DAEMON_START_TIMEOUT_MS` override) quietly (no transient status
  text is printed). If the child exits early, the starter kills any
  stale pid, cleans socket/pid and retries the spawn once; failure messages
  include the tail of `daemon.log`. If both the daemon start and the local
  fallback fail, the user sees that error; otherwise interactive startup falls
  back automatically to the same in-process TUI used by `ORDODEV_NO_DAEMON=1`
  so the session is usable immediately. A second concurrent client sees the
  live lock and waits for the same daemon. Dead-pid locks, corrupt/old locks
  and dead sockets are cleaned up; a live lock is never stolen.
- Windows detached spawn uses Node's `detached: true` + `windowsHide: true`
  (`DETACHED_PROCESS` semantics, no inherited console/orphan window) and named
  pipes; there is no socket file to unlink on Windows.
- Every client sends `hello { version, ... }`. Versions must match. On mismatch:
  if the daemon has no active (`running`/`waiting_approval`) sessions the client
  shuts it down and starts the matching version; otherwise it prints a clear
  message naming the active session count and `ordo daemon restart`.
  `ordo daemon restart` stops the daemon, reports interrupted active sessions,
  and starts a fresh one (startup recovery marks them interrupted).
- `ordo daemon status|stop|restart` inspect/control the process; `ordo daemon`
  starts it in the background. `sudo`/launchd/systemd-style supervision is not
  needed: lazy start + stale cleanup recover from crashes.

### IPC protocol

Newline-delimited JSON over the local socket (see `src/daemon/protocol.ts`):
requests `{ id, method, params }`, responses `{ id, ok, result | error }`, and
server pushes `{ type: 'event', subscriptionId, sessionId, event }`,
`{ type: 'sessions', sessions }` or `{ type: 'daemon-notice', message }`.
Methods: `hello`, `ping`, `status`, `list`, `create { cwd, yolo?, approve? }`,
`send { sessionId, text, attachments? }`, `cancel { sessionId }`,
`approve { sessionId, callId, decision }`,
`subscribe { sessionId, sinceSeq? }`, `unsubscribe { subscriptionId }`,
`watch`, `rename { sessionId, title }`, `delete { sessionId }`,
`get { sessionId }`, `shutdown`.

`subscribe` returns replayed events (`seq > sinceSeq`) plus a subscription that
streams subsequent events. Each session has a monotonically increasing event
log: `snapshot` (full `AgentState`), `transcript` (reset), `entry` (append),
`delta` (assistant/reasoning text suffix), `entry-update` (tool/edited entry),
and `status` (status/pendingApproval/model/usage/balance patch). A client that leaves explicitly stops its owned turns per the exit lifecycle below;
an abrupt socket close/drop leaves the daemon turn unaffected. Reconnecting or a
new client replays from seq 0 (snapshot + entries/deltas) or from any mid-seq
and continues live from there. Sequence dedup makes replay/push overlap safe.

### Session lifecycle and state machine

Each live session has its own `OrdoAgentController` (turn loop, scheduler,
queue, approver), its persisted `SessionRecord` (`~/.ordodev/sessions/<id>.enc`,
same v0.8 encrypted format with backward-compatible optional `notices`), and a
daemon state:

```text
idle ──send──▶ running ──tool needs write/exec──▶ waiting_approval
  ▲                │                                  │
  │                ├─done/error───────────────────────┤
  │                │                                  │ approve/deny
  │                ▼                                  ▼
  └─────────────── idle ◀── cancel (Interrupted) ── running
                   │
                   └─ turn/provider failure ─▶ error ──next send──▶ running
```

`send` starts a turn when idle; while a turn is running it **steers** the text
into the current turn (`controller.steer`, same path as local Enter) unless the
caller passes `hold: true` (explicit Tab-hold queue), in which case it is queued
and drained after the current turn settles. Separate sessions run concurrently
in one event loop, so a long `run_command` in one session never blocks another. `ORDODEV_MAX_SESSIONS` (default 8) caps live
sessions; the 9th `create`/attach fails with a clear `session_limit` message.
`sessions` directory and file format stay identical to v0.8; existing records
load without migration. `list` combines live summaries (state, pendingApproval,
tokens/context/balance, updatedAt) with persisted idle sessions.

### Attach / detach semantics and TUI

- `/new` creates a new daemon session and switches the view; the previous
  session keeps running (status bar shows `● 1 running`). `/sessions` opens a
  live picker with per-row state (`running` spinner, `idle`, `needs approval`);
  selecting a row (`/resume <id>`) unsubscribes the old view and subscribes to
  the selected session from seq 0. Switching to a `waiting_approval` session
  displays its transcript and approval panel; the decision is forwarded via
  `approve` and unblocks the daemon turn.
- `Ctrl+C` while idle exits cleanly (restoring the scroll region/cursor/raw mode,
  printing a short goodbye line, exit code 0), stopping running turns of sessions
  this client owns/attached to. While a turn is running, the first `Ctrl+C`
  cancels/interrupts the viewed session's turn and a second `Ctrl+C` within ~1.5 s
  exits; `Esc` still interrupts the turn. `SIGINT`/`SIGTERM`/`SIGHUP`/`SIGBREAK`
  are handled directly so the process always exits and restores the terminal even if
  stdin is raw. `Ctrl+Z` resets the scroll region and restores the cursor before
  suspending. `Ctrl+Q` and `/quit`/`/exit` quit with the same stop semantics (no
  longer detach-only); `ORDODEV_KEEP_SESSIONS=1` restores the old detach behavior.
  `Esc` keeps its approval / transcript behavior.
- **Exit lifecycle and ownership.** On TUI exit the client calls `leave` on the
  daemon. The daemon records client attachments from `watch`/`subscribe`/`create`;
  for every running session owned/attached to the leaving client that has no other
  attached client it aborts the stream/tools, clears the queue, appends a persisted
  `Interrupted: the OrdoDev client exited while this session was running...` notice
  and marks the session `idle`. If no attached client remains, the daemon cancels
  every still-live turn, persists its records/state, and shuts down (its shutdown
  hook closes the socket server). If another client is still attached, the daemon
  stays up and that client's sessions keep running; the leaving client's own
  sessions stop. `/new` keeps the previous session running while the TUI is alive
  (owned by the same client, so it also stops when that client exits). With
  `ORDODEV_KEEP_SESSIONS=1` (`readEnv().keepSessions`) `leave` only detaches: no turn
  is cancelled and the daemon stays up even with zero attached clients.
- Background session events update only the compact live-session summary
  (running count / other approval indicator) and the picker, never re-rendering
  the viewed transcript wholesale. The viewed session still uses the v0.5-v0.8
  render cache, throttled deltas, static flushing, markdown/RTL/tables,
  composer/paste/@-mentions, parallel tool rows, truncation, resize reflow and
  token/context/balance hydration per session.

### Transcript identity, dedupe and notice keys

- Every transcript entry has a stable `id` (`user-N`, `assistant-N`, `tool:<callId>`,
  `notice:<key>` for record notices, `daemon-notice-<key>` for client notices).
  User entries also carry the app-generated `clientMessageId`; optimistic local
  echoes and canonical controller/daemon echoes share it. `src/core/transcript.ts`
  is the single dedupe rule: by `id`, by `(role, user, clientMessageId)`, and by
  `noticeKey`; first-seen order wins, latest content for the same identity is kept.
- The UI renders one combined transcript (`mergedEntries`) plus committed static
  entries. An entry identity (id/clientMessageId/noticeKey) is committed to
  scrollback exactly once (`flushedKeysRef`, stable scroll keys); the live renderer
  filters out anything already committed, so a transient ordering change (for
  example a daemon `entry` event before its `status` patch) can never draw the same
  user row in both live and scrollback. Optimistic echoes are hidden from the
  composer while the same text is still displayed there, and the daemon emits the
  `status` patch before the transcript diff on state transitions.
- System/error notices use stable keys: `Interrupted:` record notice text hash,
  `client-exit`/daemon record notices deduped by text, `daemon-unreachable`,
  `sessions-list-error`, `send-error`, `balance-notice`, and `network-<userId>`.
  Each event appends/updates exactly one entry with its key; replay/reconnect and
  duplicate recovery never append a second copy.
- Notice writes are idempotent: daemon stop/recovery, client-exit `stopSessionTurn`
  and controller `quit` all append through `appendNoticeToRecord`, which skips a
  notice when the last transcript/notice already is the same normalized notice
  (message anchors let a later interruption after new activity add one new notice).
  On load, `EncryptedFileSessionStore.load` and controller construction collapse
  adjacent duplicate system notices (same kind and normalized text, regardless of
  id/`noticeKey`) and persist the cleaned record back atomically, healing old
  records without `noticeKey`. Attach/replay renders the stored transcript only
  and never synthesizes a second text copy.
- `/new` and session attach/switch clear scrollback and static committed state
  (`resetForSessionSwitch`), reset flushed keys/optimistic entries, and replay the
  new transcript from a clean generation.

### Crash recovery and atomicity

Live state transitions are journaled atomically to `daemon-state.json`
(temp file + rename, mode 0600). On startup, any session journaled as
`running` or `waiting_approval` is marked interrupted: its record gets a
system notice appended to `notices` (`Interrupted: the OrdoDev daemon stopped
while this session was running...`) and saved atomically through the encrypted
store, its live state resets to `idle`, and it can be resumed by sending a new
message. Session files are written by `EncryptedFileSessionStore` via temp
file + rename with `0600` permissions, so a crash never leaves a partially
written `.enc`. `shutdown` (stop/restart) saves live records and leaves running
meta states intact so the next startup records the interruption.

## Server-owned tool definitions and local handlers

The Ordo server owns the six tool definitions and JSON schemas and injects them into every
`/dev/v1/chat` request. The CLI **never** sends a `tools` field and contains no tool
descriptions or JSON-schema objects (a test/build assertion scans `src/` and `dist/` for
leftover schema text). `ChatRequest` only carries `session_id`, `cwd`, and `messages`.

The client keeps only a minimal handler registry (`src/tools/index.ts`) mapping name →
`{ name, permission: 'read' | 'write' | 'exec', execute(args, ctx) }`. Unknown names return
`error: unknown tool "<name>"` to the model without crashing.

## Tool execution scheduler (`src/engine/toolScheduler.ts` + `turnLoop.ts`)

Multiple tool calls in one assistant message are grouped deterministically:

1. **Approvals** are requested sequentially in original call order (only `write`/`exec`).
2. **Grouping**: each `run_command` (exec) is its own exclusive singleton group and acts as a
   barrier. Consecutive non-exec calls form one concurrent group. Groups execute in call order.
3. **Within a concurrent group**, read-only tools (`read_file`, `list_files`, `grep`) start
   together (`Promise.all`). Mutating file tools (`write_file`, `edit_file`) overlap across
   distinct canonical paths, while a per-path async mutex (`PathLock`, keyed by resolved path,
   case-folded on Windows, symlinks followed best-effort) serialises calls touching the same
   path — reads wait for pending writes/edits of that path and vice-versa, in original order.
4. **`run_command`** runs alone between groups, never overlapping any other tool.
5. **Results/UI**: running updates can show several live tool rows at once; done/error/denied
   updates and `role: "tool"` messages are emitted in original call order. AbortSignal cancels
   every running/queued call and reports them `cancelled` (`error: cancelled`).

Tool rounds are unlimited by default (`maxToolRounds = 0`); optional cap via
`ORDODEV_MAX_TOOL_ROUNDS` or `RunTurnOptions.maxToolRounds`. Cancellation (Ctrl+C/Esc) is the
normal exit from a long loop.

## Oversized tool output (`src/tools/toolOutput.ts`)

If a result exceeds 200 lines or 30 KB, the full content is written to
`os.tmpdir()/ordodev-output-<callId>.txt` (Windows/POSIX path handling). The model receives the
first 200 line-numbered lines followed by
`… [output truncated: N more lines — full output saved to <abs path>; read it in chunks with read_file]`.
The UI renders the normal preview plus `full output: <path>`. The executor tracks temp files
and removes them best-effort on session end (`newSession`, `quit`).

## Cross-platform shell (`src/system/nodeProcessRunner.ts`)

`run_command` resolves the shell per platform instead of hard-coding `sh`:

- **win32**: `ComSpec || 'cmd.exe'` with `/d /s /c "<command>"` (verbatim args, quoting handled);
  PowerShell (`powershell.exe`/`pwsh`) is used only when explicitly configured via `ORDODEV_SHELL`.
- **POSIX**: `ORDODEV_SHELL || $SHELL || /bin/sh`, verified and falling back to `/bin/bash`, then
  `/bin/sh` on `ENOENT`; all failures produce a clear tool error, never a process crash.

Spawned with merged env + session `cwd`, UTF-8 `StringDecoder` (replacement), stdout/stderr
capture with byte cap, reported exit code/signal, timeout and AbortSignal tree kills
(`taskkill /T /F /PID` on win32; negative-PID process-group `SIGKILL` on POSIX).

## Adding a tool handler (3 lines)

1. Create `src/tools/impl/my_tool.ts` exporting a minimal `Tool` object:
   `{ name, permission: 'read' | 'write' | 'exec', async execute(args, ctx) }` — no description
   or JSON schema (the server owns definitions). Use `resolveSafePath(...)` and
   `ctx.runtime.fs` / `ctx.runtime.processes` rather than Node APIs directly.
2. Import it in `src/tools/index.ts`.
3. Add it to `ALL_TOOLS` in `src/tools/index.ts`.

No engine or UI change is required. The executor prefixes results with `ok:`/`error:`, catches
thrown errors, applies the output budget, and the engine asks for approval for `write`/`exec`.

## UI structure (`src/ui/`)

See `docs/CODEX-STUDY.md` for the Codex CLI TUI study that drives the visual language
(`•` rows, `›` composer, inline approval question, transcript mode, status/footer, etc.).

```text
src/ui/
  render.tsx          Ink render entry: inline chat with sticky footer by default; ORDODEV_FULLSCREEN=1 opts into alt-screen; summary/goodbye on restore
  terminal.ts         alt-screen/cursor/autowrap/scroll-region ANSI sequences + clean restore helpers (sticky session)
  stickyFooter.ts     DECSTBM scroll-region controller: footer reserved rows, relative-only footer redraws, scrollback writes, resize/restore
  stickyInline.tsx    React host for default inline chat: scrollback items once, live throbber/approval/queue above pinned composer+status
  fullscreen.ts       pure opt-in full-screen renderer: FrameScheduler, FramePainter (diff + synchronized update), ReflowCache/layoutTranscriptViewport,
                      buildFullscreenFrame (banner/header, virtualized transcript, overlays, queue, composer, status), sticky footer builder
  fullscreenHost.tsx  imperative FramePainter host: stdout/SIGWINCH subscribers, same-tick leading paint, trailing frame, anchor/scroll sync
  app.tsx             state/input/slash/queue orchestration; sticky footer in default inline mode, <Static> fallback when sticky is off, full-screen host on opt-in
  banner.ts           pure startup banner: figlet wordmark rows + tagline + bordered welcome panel (responsive/ASCII)
  logo.ts             lazy figlet ANSI Shadow/Standard "OrdoDev" wordmark, compact/ASCII variants,
                      gradient styling, pure finite reveal-animation frames
  gradient.ts         pure TrueColor/256 colour depth, RGB gradients, xterm-256 quantisation, shimmer, ANSI SGR
  useAgentState.ts    subscribe to AgentController, coalesce streaming deltas (~40ms)
  useTerminalInput.ts raw key parser (escape sequences, bracketed paste, burst-paste fallback, Ctrl/Alt incl. Ctrl+C/Z)
  useTerminalSize.ts  instant stdout/SIGWINCH resize-aware columns/rows (no debounce; frame coalescing in renderer, sticky region recompute)
  inkReset.ts         best-effort Ink static-output reset for inline-mode /new and width resize clears (not used in full-screen mode)
  width.ts            pure grapheme segmentation (Intl.Segmenter), display width (string-width),
                      word wrap, ANSI-aware wrap/slice (wrap-ansi/slice-ansi), truncation
  textLayout.ts       the ONLY module importing @bidiscope/core: terminal bidi/shaping policy
                      (ORDODEV_BIDI / ORDODEV_SHAPING + env/platform detection), styled-grapheme
                      paragraph layout (levels -> cluster reorder -> bracket mirroring -> width
                      wrap -> RTL/LTR block alignment), LTR atomic-text reorder for the composer
  bidi.ts             thin compatibility facade re-exporting textLayout helpers (bidiText,
                      bidiClusters, direction/strip helpers); no bidi algorithm of its own
  composer.ts         pure composer layout: logical text + tokens -> wrapped visual rows via the
                      textLayout adapter, logical<->visual caret mapping, max-row windowing
  mentions.ts         pure @-mention query parsing, fuzzy/prefix path matching, attachment
                      formatting/caps (20 KB / 400 lines per file, 200 folder entries)
  mentionFs.ts        Node fs path source for mention completion + confinement-safe expansion
  entryLines.ts       pure transcript entry -> styled display lines + ANSI serializer for static flush,
                      per-entry WeakMap render cache, char cap/fold, GFM table layout/renderer
  viewport.ts         pure line-based transcript viewport: flatten/wrap, slice, resize clamp, split
  transcript.ts       pure transcript scroll-mode state machine (enter/step/exit/reset/resize)
  queue.ts            pure queued-message state machine (enqueue/dequeue/interrupt/clear),
                      Codex-style preview rows (3-line cap, edit-last hint) and pop-last
  layout.ts           pure truncation, header fit, viewport slice, fixed layout constants
  inputModel.ts       pure grapheme-aware cursor editing, multiline, continuation, history navigation,
                      paste chip insertion/expansion/cap and atomic mention/paste token editing
  markdown.ts         pure markdown block/inline tokenizer incl. GFM tables + code tokenizer
  diff.ts             pure mini-diff builder + semantic role colours/backgrounds for diffs
  spinner.ts          activity frame generator (braille/star spinner, animated ellipsis, shimmer),
                      token-aware activity line, context bar, usage/context-left/meta/footer + ASCII fallback
  toolFormat.ts       compact tool argument/result formatting
  palette.tsx         rounded slash-command palette popup with pure selection style resolver + column helpers
  theme.ts            vivid/minimal semantic role palettes (incl. selectionBg/selectionFg/description,
                      bright tableBorder/composerBorder), glyph/table glyph set, NO_COLOR /
                      ORDODEV_ASCII / ORDODEV_THEME resolution and colour-depth gating
  components/         EntryView/StyledLinesView, Markdown, DiffView, InputBox, MentionPopup,
                      ApprovalPanel, SessionPicker, StatusBar (meta + footer) / ActivityBar
                      (above composer), ConfirmLogoutPanel, Header (legacy helper)
```

### Inline chat default (sticky footer) and full-screen opt-in

Default mode on an interactive TTY is **inline terminal chat** (like v0.8–v0.10 /
Codex / Claude Code): transcript, banner and tool output are printed into the terminal's
**normal scrollback**, terminal scrollbar/mouse-wheel/selection keep working, and no
alternate screen buffer is entered (`\x1b[?1049h` only appears on explicit opt-in).
`resolveUiMode` returns `inline` unless the terminal is a TTY and `ORDODEV_FULLSCREEN=1`
(and not `ORDODEV_INLINE=1`/CI/`ORDODEV_NO_ALT_SCREEN=1`). The full-screen renderer below is
kept as an explicit opt-in only.

`render.tsx` selects inline sticky mode when `resolveStickyFooter` says the terminal supports
scroll regions (`TERM` not `dumb`/`unknown`, not CI/non-TTY, not legacy `win32` without
`WT_SESSION`, and not `ORDODEV_STICKY=0`). Otherwise it falls back to the original v0.8
inline renderer (composer right after content, no scroll region), never crashing or
leaving garbage. `ORDODEV_STICKY=0` is also supported on capable terminals as an escape hatch.
One-shot `-p` is untouched.

### Inline sticky footer via terminal scroll region (default)

- **Normal scrollback transcript** — `StickyInline` (`src/ui/stickyInline.tsx`) prints the
  launch banner, welcome panel, finalized entries and local command/error/help output once
  into the top scroll region with normal newline scrolling. The banner is the same animated
  ANSI Shadow figlet wordmark + welcome panel from v0.5 (`banner.ts`/`logo.ts`, width math
  kept from v0.11.1: panel/composer use one consistent content width with right edges intact,
  narrow terminals use the compact wordmark). On colour TTYs the pure finite gradient-sweep
  reveal runs in the live region then settles to the static banner (skipped on
  non-TTY/`NO_COLOR`/ASCII/`ORDODEV_NO_ANIMATION=1`); after the first message the banner scrolls
  away naturally. There is no pinned top header and no `/logo` command.
- **Sticky bottom footer** — `StickyTerminal` (`src/ui/stickyFooter.ts`) reserves the bottom
  rows with DECSTBM (`CSI 1;<top>r`), anchored to the bottom of the terminal. The composer box + status/shortcut rows (plus activity/overlay/queue and the streaming live tail when
  present) are repainted in place with **relative cursor moves only** inside the reserved
  bottom rows; content printed above scrolls inside `1..<top>` and never clears/scrolls the
  footer. During a turn the live tail has a **stable row budget** (`STICKY_LIVE_TAIL_ROWS = 8`)
  above the footer with blank padding; the reserved total height is kept stable across streaming
  and after finalize so the scroll region top, cursor and footer never move. The live tail shows
  only its last budget rows in place; the settled entry is flushed once to scrollback when the
  turn finalizes. All redraws use relative cursor moves + erase-line (`2K`) in a single coalesced
  frame write per tick (never `2J`/`3J`, never reprinting scrollback). Typing only repaints the
  footer, never the transcript. Completed entries use `splitFinalizedEntries` + flushed-key
  tracking + id-based transcript dedupe (`dedupeTranscriptEntries` / daemon client `dedupeEntries`)
  so a user/assistant entry cannot be emitted twice during local send, streaming, finalize,
  daemon replay or attach.
- **Frame writer invariants** — `StickyInline` coalesces React renders through a single
  `FrameScheduler` and calls `StickyTerminal.paintFrame({ reserved, scrollback })` once per
  tick: reserved live/footer rows are diffed and updated in place with relative moves +
  erase-line, and newly settled scrollback lines are appended in the same terminal write.
  Streaming never emits `2J`/`3J`, absolute cursor jumps, scroll-region changes or repeated
  transcript lines; every row padded to full terminal width, so footer/status width changes
  never re-wrap the box.
- **Height/width clamping and small-size thresholds** — composer box total height is clamped
  to 1–5 rows; the shortcut line is hidden first when height < 12 (meta status still shown),
  the bordered composer drops to a borderless one-line prompt below 8 rows (and below 30
  columns), then status details shrink, but the composer stays visible for `H >= 4` and at
  least one scroll row is preserved while the sticky region is active. Overlays/queue are
  fitted above the composer and sliced if space is tight. Below **8 rows or 24 columns**
  `StickyTerminal` skips DECSTBM entirely (`isCompactStickySize`) and keeps only a compact
  bottom-anchored live/footer repaint (absolute rows clamped to `1..rows`, no scrollback
  writes) so the app stays usable and input is accepted down to `20x4`; growing back restores
  the normal scroll-region layout and flushes any pending scrollback items.
- **Resize / Android soft-keyboard repaint protocol** — `useTerminalSize` fires on stdout
  resize/`SIGWINCH` without debounce; the leading-edge frame is painted in the same tick and
  later events are coalesced by `FrameScheduler`. `StickyTerminal.resize` always performs:
  (1) reset the old scroll region (`CSI r`), (2) erase only previously drawn reserved rows
  that still intersect the new geometry, (3) clamp the cursor to a valid row in the new
  `rows`, (4) reset the reserved/rendered frame cache and (5) let the next frame recompute
  footer height/top and repaint live area + footer from the model. On a height shrink the
  visible scroll-region lines that would be overwritten by the new reserved band are scrolled
  into normal scrollback (`\n` within the full-screen region) before painting, so text is not
  silently lost. Committed scrollback is never reprinted (printed-key tracking survives
  resize), and the repaint is idempotent with no reliance on stale old-height screen
  coordinates. `Ctrl+Z` suspend blocks trailing scheduler paints until `SIGCONT`/resume.
- **`/new`, attach/replay, `/clear`** — `/new` and session attach reset the scroll region,
  clear screen + scrollback (`CSI 2J`/`3J`/`H`), reset Ink/sticky print keys and reprint the
  banner then the new/replayed transcript into scrollback; the footer is re-established
  immediately. `/clear` resets static generation without clearing existing terminal scrollback.
- **Exit/signal cleanup** — `StickyTerminal.restore()` resets the scroll region (`CSI r`),
  clears only the footer rows, restores autowrap and shows the cursor; `Ctrl+C`/`/quit`/
  `Ctrl+Q`, `SIGINT`/`SIGTERM`, and unmount all run it (plus `setRawMode(false)` from
  `useTerminalInput`). `Ctrl+Z` suspends the same way. After exit the alternate screen was
  never entered, cursor is visible, and the terminal is left clean; a short `Goodbye.` line is
  printed on inline quit, and the full-screen opt-in keeps its session summary line.

### Ctrl+C / exit table

| Situation | Behaviour |
| --- | --- |
| Idle + `Ctrl+C` | quit cleanly (cancel owned/attached running turns, persist interrupted notices, stop daemon if last attached client, reset region/cursor/raw mode, goodbye line, exit 0) |
| Turn running + first `Ctrl+C` | interrupt current turn, arm exit for ~1.5 s |
| Turn running + second `Ctrl+C` within 1.5 s | quit cleanly as above |
| `Esc` while running | interrupt turn (no exit); approval/transcript/newline behaviour unchanged |
| `Ctrl+Q` / `/quit` / `/exit` | quit cleanly (same stop semantics; `ORDODEV_KEEP_SESSIONS=1` restores detach-only) |
| `Ctrl+Z` | reset scroll region, restore cursor/autowrap, suspend; re-establishes region on resume/input |
| `SIGINT` / `SIGTERM` / `SIGHUP` / `SIGBREAK` | quit controller (cancel owned/attached turns, leave daemon), unmount UI, reset region/cursor/raw mode, exit |

### Full-screen opt-in renderer (`ORDODEV_FULLSCREEN=1`)

With `ORDODEV_FULLSCREEN=1` on a TTY (not inline/CI), `render.tsx` enters the alternate
screen (`\x1b[?1049h`), disables autowrap, hides the cursor, and on exit restores
autowrap/cursor/alternate screen (`\x1b[?1049l`) and prints a one-line session summary.

Renderer design (`src/ui/fullscreen.ts` + `fullscreenHost.tsx`):

- **Fixed three-band layout** — every frame is a pure `StyledLine[]` screen with:
  1. **Top header** — a compact `OrdoDev <version> · Ordo …` line on every ordinary size;
     on an empty new session it expands to the welcome panel (tagline + bordered box) when it
     fits. The welcome panel is drawn with the same content width as the composer: all border
     rows have the same display width, right corners align, content is padded/wrapped/truncated
     to the inner width, and long content never widens or clips the right border.
  2. **Middle transcript** — a scrollable, virtualized viewport that grows to fill the rows
     between header and footer. It shows the welcome panel/calm empty area on a new session,
     the transcript on an existing session, live streaming text while running, a subtle
     `Loading session…` placeholder while an attach/replay is in flight, and a calm empty-state
     placeholder when there is nothing else to show. Offscreen entries contribute cheap height
     estimates; only visible entries are laid out and cached.
  3. **Pinned bottom footer** — `activity`/overlay/queue rows when space allows, then the
     composer box (or a 1-line borderless fallback at tiny sizes) and the status/footer rows
     (`auto · cwd · ctx · balance` + shortcuts), anchored to the last rows of the screen at
     every size. The transcript scrolls only in the band above it; the footer never moves with
     transcript length. At tiny sizes the welcome panel is hidden first, then the composer
     shrinks, but the composer stays visible while `H >= 4`.
  Frame invariants: chrome (header when space allows, composer, status) is always painted,
  the footer is always the bottom band, every row is fitted to exact terminal width, and a
  frame builder that would otherwise have no body rows fills with the empty-state placeholder
  instead of blank cells. `/new`, session attach/replay, errors and daemon reconnects never
  clear the alternate screen (`resetForSessionSwitch` only writes a clear in inline mode), so
  there are no blank/black transition frames. Scroll position is our viewport state
  (`PgUp`/`PgDn`, `Ctrl+U`/`Ctrl+D`, arrows, `Home`/`End`, SGR mouse wheel); `follow` sticks to
  the tail, and scrolling up shows `Lx-y/total` plus an `N new lines` hint when new output
  arrives without yanking the view.
- **Instant resize + frame loop** — `useTerminalSize` subscribes to stdout `resize` and
  `SIGWINCH` with no debounce. `FullscreenHost` paints leading-edge in the same tick as the
  event, while `FrameScheduler` coalesces later requests to at most one paint per frame window
  (`ORDODEV_FPS`, default 60 => ~16 ms) and always runs a trailing paint at the final size.
  Streaming deltas are not throttled in full-screen mode; they update state immediately and are
  coalesced only at paint time.
- **Diff painter** — `FramePainter` serializes every row to exact terminal width (ANSI-aware
  truncation + padding), compares against the previous frame, and emits only changed rows using
  absolute cursor addressing, wrapped in synchronized-update markers (`\x1b[?2026h`…`l`). It
  never emits `\x1b[2J`/`\x1b[3J` between frames; resize repaints all rows of the new size
  without clearing. Fully unchanged frames write nothing.
- **Reflow cache** — `ReflowCache` keeps per-entry laid-out lines keyed by content version +
  width + options, while offscreen entries only contribute cheap height estimates. Resize only
  re-lays-out visible entries (`layoutTranscriptViewport` renders backwards from the tail for
  follow mode or forward from the scroll anchor); markdown re-wraps, tables switch wide/compact,
  RTL paragraphs re-layout, composer draft + cursor are recomputed from `layoutComposer`, and
  overlays/banner clamp to the new size. Tiny sizes (10x3, 20x5) degrade safely and recover.
- **Scroll anchor** — when scrolled up, the top visible entry id + line offset is preserved
  across width changes (off-screen heights are estimates; the anchor entry is laid out exactly
  and placed at the top), and new output below never moves the view.
- **Inline default** — without `ORDODEV_FULLSCREEN=1` (the default) the inline sticky-footer
  path above is used; `inkReset`/static-reset paths are only touched in the non-sticky inline
  fallback. The alternate screen is never entered on the inline path, so terminal scrollback,
  mouse-wheel scrolling, selection/copy, and the terminal scrollbar keep working.

### Weak-network retry policy and daemon reconnect

Transport failures are retried only when it is safe (the server charges per completed reply):

- `HttpApiClient` wraps fetch rejections and mid-stream reader errors in `NetworkError`;
  `turnLoop` also treats an SSE stream that ends without a `done` event as an interrupted
  stream. `isTransientNetworkError()` covers `fetch failed`, `ECONNRESET`, socket hang up,
  timeouts, DNS errors, dropped SSE streams and connection resets.
- **Before any tokens of a turn arrive** (`started` alone does not count; deltas/reasoning/tool
  calls do), `OrdoAgentController` retries up to **3 times** with backoff **1s / 2s / 4s**
  using the injected `Clock` (so tests advance instantly). While in flight the state carries
  `Connecting…`, then `Reconnecting… (attempt n/3)`; a single inline error entry shows the
  human message and retry attempt. `Esc` interrupts the abort signal, cancels the backoff and
  stops retrying. On success the retry notice is removed. After all retries fail, the inline
  error entry explains the retry path; `Enter` on an empty composer re-sends the last prompt.
- **After partial text arrives**, the controller never auto-retries (no double charge). It
  keeps the partial transcript entry visible, appends `interrupted (connection lost)`, adds an
  inline notice with the resend hint, and leaves the previous content and chrome on screen.
- **Daemon mode** — the daemon owns the turn. A dropped TUI socket keeps the last transcript
  and chrome, sets `daemon unreachable — retrying…` (with reconnect attempt count), and the
  IPC client reconnects, re-subscribes and replays `snapshot` + events automatically without
  clearing the screen. If reconnects keep failing, an inline error with the hint
  `ordo daemon status` is added while the last transcript stays visible.
- **Balance and `/sessions`** — a rejected `/me` refresh appends a visible inline notice while
  keeping the last known balance/transcript; a failed session list appends an inline notice
  with the `ordo daemon status` hint and rejects the command so the UI shows the failure
  instead of offering an empty picker.

### Inline fallback rendering, static flushing and bounded live region

When the terminal cannot use scroll regions (non-TTY/CI/`TERM=dumb`/legacy Windows or
`ORDODEV_STICKY=0`) the alternate screen is still never entered; the original Ink `<Static>`
inline renderer below is used (composer right after content, no scroll region). It also keeps
normal terminal scrollback, mouse-wheel scrolling, selection/copy, and the terminal scrollbar
working.

Rendering split:

1. **One-time banner** — `formatBannerLines` composes `renderLogoLines` (a lazy-loaded figlet
   **ANSI Shadow** 6-row **OrdoDev** wordmark, 59 columns, horizontal TrueColor/256-colour
   gradient, figlet `Standard` ASCII fallback) with a tagline (`OrdoDev <version> · Ordo`) and a
   rounded/bordered welcome panel containing tips, model (`Ordo`), session, balance and cwd.
   Terminals narrower than 80 columns get the compact single-line wordmark. On colour TTYs a
   pure, finite ~0.5 s gradient-sweep reveal (`logoRevealFrames`) runs in the live region then
   settles to the static banner; it is skipped on non-TTY/`NO_COLOR`/ASCII/`ORDODEV_NO_ANIMATION=1`,
   never enters alt-screen, and stops its timer. The static banner is the first item in Ink
   `<Static>` and is emitted once; it scrolls away naturally. There is no `/logo` command
   (typing it behaves like any other unknown slash command); `-p` never renders it.
2. **Static transcript** — `splitFinalizedEntries(entries, active)` keeps the last transcript
   entry live only while the controller is `streaming`/`awaiting_approval`. Everything else
   (plus local command/system entries) is appended to an append-only `staticEntries` list and
   rendered once through Ink `<Static>` using `renderEntryLines` / `EntryView`. Ink writes
   finalized items above the live area and never re-renders them. `App` tracks flushed keys
   (`sessionId:entryId`) so duplicate renders/state updates cannot emit an entry twice.
3. **Live tail** — the active tail entry is rendered live via `StyledLinesView`. Assistant
   answers and user text are **never folded** during streaming: the full accumulated answer
   grows live and is flushed in full to the static transcript on finalize (once, no `+N lines`,
   no duplication). Reasoning uses the fixed-height ticker window above (last N wrapped
   visual lines, no `+N lines`); only tool outputs use `clipStyledLines(...,
   MAX_LIVE_ENTRY_LINES, theme)` (max 8 lines; overflow becomes `… +N lines`). The composer,
   overlays, queue lines, and 2-row status/footer are the only other re-rendering parts.
   Spinner/live elapsed updates tick via a small timer; finalized entries are untouched.
   Status/footer strings are width-truncated so length changes do not shift the composer.

`/clear` bumps `staticGeneration` so the `<Static>` list restarts for the live view while
already-printed terminal scrollback above stays (inline scrollback is sacred). `/new` also
clears the transcript, clears the visible screen + scrollback (`CLEAR_SCREEN_AND_SCROLLBACK`),
resets Ink's cached static output, re-renders the banner/empty state, resets tokens/context/
balance, and keeps the previous session file on disk for `/sessions`.

Width changes from the instant terminal resize listener clear/reset the inline static output
and re-flush finalized entries at the new width; live entries, markdown/tables, composer draft/
cursor, palette, approval panel, session picker, mention popup, status bar and banner all
recompute from the clamped layout (`computeLayout` clamps tiny sizes without negative widths).

### Session hydration and status line

`SessionRecord` persists `lastPromptTokens`, `lastCompletionTokens`, `contextWindow`,
`balanceCredits` and cumulative `usage.costCredits` (decimal credits, 6dp) alongside usage.
Loading `/resume`, `/sessions` pick or startup resume hydrates `AgentState` (tokens, last
prompt/context %, cost, balance) and fetches a fresh balance from `/dev/v1/me` when the stored
balance is missing, so resumed sessions do not show `0 tok`/`0%`/`balance —`. Legacy stored
records with cents are read by converting cents / 3. Balances display with up to 2 decimals
(`49.85 cr`) and costs with up to 4 decimals (`0.0132 cr`); 1 credit = $0.03.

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
  steers into the current turn, and Tab holds the draft in the queue instead of dropping text.

### Queue while streaming

`src/ui/queue.ts` implements `createQueue`, `enqueue`, `dequeue`, `interruptAndTakeFirst`,
`clearQueue`, `peekQueue`, `queueLength`. While `streaming` or `awaiting_approval`:

- typing edits the composer normally. `Enter` while busy **steers** (mid-turn delivery) and
  runs a slash command immediately; `Tab` while busy **holds** the trimmed prompt in the queue
  (explicit old behavior) and shows the Codex-style preview above the composer:
  `• Queued follow-up inputs (held)`, `  ↳ <text>` (dim italic, each message capped at 3 lines
  with `…`), and `    ⇧← edit last queued message`. `Shift+Left` / `Alt+Up` pops the newest held
  message back into the composer.
- During approval, `y`/`a`/`n`, arrows, and Enter on an empty composer belong to the approval;
  other typing goes into the composer; Enter with text steers the active turn, Tab holds it in
  the queue.
- When the controller transitions from active (`streaming`/`awaiting_approval`) to inactive
  (`idle`/`error`), an effect dequeues the first held message and submits it; the next
  active→idle transition submits the next, until empty. `Esc`/`Ctrl+C` once interrupts; the
  queued first message is submitted when the controller becomes idle. `/quit` or `Ctrl+C` twice
  clears the queue (writes a short cleared note) and exits.

### Mid-turn steering flow (Enter while running)

```text
UI Enter (active) ──▶ controller.submit(text) ──▶ steer(text)
                         │                          ├─ append user entry to transcript (once)
                         │                          ├─ push text to pendingSteers
                         │                          └─ abort ONLY the in-flight model stream
                         ▼
turnLoop model round (aborted) ──▶ keep partial assistant message in history
                         │           discard incomplete tool_calls, call onRoundRestart
                         ├─▶ drain pendingSteers in order → messages.push(user)
                         └─▶ next /chat request (same turn) sees the new user message
tool batch in flight ────▶ wait for approval/tool result (never orphans tool_call)
                         └─▶ append tool results, then drain pendingSteers → same next request
turn finishes / error ───▶ drain any remaining steers into record.messages (abort-safe)
```

- Steering keeps a single transcript entry per message (id-based dedupe; replay reconstructs the
  same order because steers are recorded in `messages` where they were injected). The UI shows a
  transient `↳ steering…` line without repeating the user text.
- `Tab` never calls `steer`; held messages stay in the local `queue.ts` state (or daemon
  `send { hold: true }`) and are submitted after the turn settles.
- `DaemonCore.send` checks the live session state: active + `hold !== true` calls
  `controller.steer(text)` and returns `{ queued: false, steered: true }`; `hold: true` or a
  controller without `steer` falls back to the session queue. Daemon events emit the user entry
  immediately, so attach/replay from seq 0 reproduces the same order once.

### Typography: display width and styled-cluster bidi

All width math lives in `src/ui/width.ts` (no code-point counting). Bidi goes through a single
adapter module, **`src/ui/textLayout.ts`**, which wraps **`@bidiscope/core`** (npm 0.1.0, zero
dependencies): full UAX #9 (embeddings, isolates, bracket pairing), code-context awareness
(strings/comments/paths/URLs), Arabic contextual shaping, ANSI preservation and an LTR fast
path. The library was chosen over `bidi-shaper` because of its code-context awareness (inline
code, paths, commands and `@mentions` stay LTR inside Arabic sentences) plus optional shaping;
we use its per-codepoint embedding levels and `paragraphDirection` and perform the final
reordering ourselves at **grapheme-cluster** level so styles and combining marks stay attached.
No component imports the bidi library directly — only `textLayout.ts` does.

**Pipeline** (one styled-cluster stream per paragraph):

1. **Styled clusters** — a paragraph is built as a flat `StyledGrapheme[]`
   (`{text, width, style}`) from markdown/markup spans (bold, italic, inline code, link, colour,
   mention token) *before* bidi. `splitGraphemes` uses `Intl.Segmenter` so combining marks,
   Arabic harakat/tanwin, emoji ZWJ clusters and variation selectors stay attached.
2. **Paragraph direction** — resolved once from the first strong character of the whole
   paragraph (`auto`, `ltr`, `rtl`, or `forceLtr` for code blocks/commands); wrapped lines and
   continuation lines inherit that one direction. There is no per-line direction detection.
3. **Library bidi** — `layoutParagraph` calls `@bidiscope/core.resolveBidi(plain, {
   baseDirection, codeContext: true, shaping: false })` to get embedding levels per codepoint
   and the paragraph direction. If shaping is enabled by policy, `shapeArabic` is applied first
   (1:1 presentation forms, merging lam-alef ligatures) so shaping does not double-apply.
   `@mention` prefixes are promoted to the LTR run so `@src/code.py` stays intact.
4. **Cluster reorder + mirroring** — levels are mapped to clusters (max over the cluster's
   codepoints), L2 run reversal is applied at cluster level (never splitting base+harakat or
   emoji), and brackets/parentheses at odd levels are mirrored. `softwareBidi: false` skips
   reordering/mirroring (terminals with native bidi) but keeps direction/alignment.
5. **Wrap** — logical clusters are wrapped by display width on word boundaries (no word split;
   overlong tokens split by grapheme only when unavoidable). Continuation lines receive the
   continuation indent in logical order, so LTR indents on the left and RTL indents on the right.
6. **Align** — RTL paragraphs are right-aligned by padding left to the block width on every
   wrapped line; LTR paragraphs stay left-aligned and unpadded. Markers (list `•`/numbering,
   blockquote `│`, assistant/tool/reasoning bullets, user `›`, table cells, queue/mention chips)
   are part of the paragraph stream, so in RTL they land on the visual right with the text
   flowing right-to-left, and in LTR they stay on the left.
7. **Render** — `layoutParagraph` returns `{lines, direction, align}`; `entryLines.ts` converts
   clusters back to `StyledLine`s preserving styles, and ANSI serialization respects
   `NO_COLOR`/colour depth. Code blocks are LTR and never reordered. Markdown headings,
   paragraphs, lists (incl. nested/continuation), quotes, inline code, tables (RTL cells
   right-aligned), user turns, reasoning, tool rows/result previews, approval panel,
   status/footer/activity lines, palette rows, session picker, queue preview, mention popup,
   paste chips, errors, `/help` and the banner all route through this pipeline.

**Terminal bidi / shaping detection** (`resolveTextRenderPolicy(env, platform)`, overridable via
`ORDODEV_BIDI=auto|on|off` and `ORDODEV_SHAPING=auto|on|off`, defaults `auto`):

| Environment / platform | Software bidi | Arabic shaping (auto) | Reason |
| --- | --- | --- | --- |
| `ORDODEV_BIDI=on` / `off` | forced on / off | `ORDODEV_SHAPING` decides | explicit override |
| `platform === 'win32'` (no `WT_SESSION`) | on | on | legacy Windows console: no bidi/shaping |
| `WT_SESSION` (Windows Terminal) | on | off | shapes natively, no bidi |
| `TERM_PROGRAM=vscode` | on | off | VS Code terminal: no native bidi |
| `TERM_PROGRAM=Apple_Terminal` / `iTerm.app` / `iTerm2` (macOS) | off | off | native bidi + shaping (no double flip) |
| `TERM` containing `iterm`/`apple` | off | off | native bidi terminal |
| `LC_ALL`/`LC_CTYPE`/`LANG` RTL locale (`ar`, `he`, `fa`, `ur`, …) | on | off | RTL locale hint |
| `TERM=dumb` | on | on | no shaping |
| other Linux/Unix terminals (default) | on | off | assume no native bidi, modern shaping |

`ORDODEV_SHAPING=auto` only enables presentation-form shaping when software bidi is on **and**
the terminal does not shape natively; `on`/`off` force it. Code blocks and tool diffs stay LTR
and un-reordered regardless.

**Composer** — `src/ui/composer.ts` is a pure visual layout for `InputBox` that uses the same
`textLayout` adapter: it splits explicit lines, treats `@mention` and paste-chip tokens as
atomic LTR cells, wraps by display width, reorders cells with the paragraph's base direction
from the shared engine, and maps the logical cursor boundary to a visual row/cell/column via a
bidi marker probe. `InputBox` renders the visible row window (max `MAX_INPUT_ROWS`, overflow
`… +N lines`), keeps the prompt glyph in the left gutter, highlights the visually correct
grapheme/space, and right-aligns RTL rows. Left/right/Home/End/Backspace/Delete remain logical
operations; Backspace/Delete remove whole `@mention`/paste-chip units at their boundary while
still allowing normal grapheme editing inside a mention.

**@ mentions and paste** — `src/ui/mentions.ts` parses the `@` token at the cursor, filters
cwd paths with prefix/fuzzy matching (skipping `.git`, `node_modules`, `dist`, `.next`,
`__pycache__`, `.venv`), formats capped attachments and expands mentions on submit.
`mentionFs.ts` performs confinement-safe (lexical + `realpath`) directory listing/reading;
`MentionPopup.tsx` renders the popup through the shared layout and never opens alongside the
`/` command palette. `useTerminalInput.ts` enables bracketed paste (`\x1b[?2004h`) and buffers
split paste chunks; `inputModel.ts` normalizes CRLF, caps pastes at 200 KB with a notice,
collapses large pastes to `[Pasted text #N +L lines]` chips (full text stored and expanded on
submit; Backspace deletes the whole unit; `Ctrl+E` toggles a compact preview).

GFM tables: `parseMarkdown` parses header + separator rows into a `table` block (alignment
colons `:---`/`---:`/`:---:`, escaped `\|` pipes, empty cells, pipes inside inline code).
`renderMarkdownTableLines` in `entryLines.ts` computes column widths with display width, wraps
cells through `textLayout`, right-aligns numeric columns and Arabic cells, left-aligns Latin
cells, keeps header alignment consistent with its column, emphasises headers (bold accent),
draws bright bold `tableBorder` frames with generous 2-space cell padding and a bright separator
under the header (`theme.glyphs.table`, ASCII `+ - |` fallback), and falls back to a compact
`key: value` layout on narrow terminals. All colour roles degrade under `NO_COLOR`; `minimal`
uses brighter borders.

`renderEntryLines`, `InputBox`, palette/status/approval all use display width; composer cursor
movement and Backspace/Delete operate on grapheme boundaries, so Arabic editing never splits a
letter from its harakat or deletes half a cluster.

### Theme, colour and ASCII fallback

`src/ui/theme.ts` defines semantic role palettes (`user`, `assistant`, `tool`, `error`,
`warning`, `success`, `accent`, `accentAlt`, `muted`, `description`, `border`, `tableBorder`,
`composerBorder`, `selectionBg`, `selectionFg`, `userBg`,
`diffAdd`/`diffDel` + backgrounds, `codeKeyword`/`codeString`/`codeComment`/`codeNumber`/
`codePunct`, `gradientStart`/`gradientEnd`) with a `vivid` default and a `minimal` option.
`tableBorder` (bright cyan/white-ish) and `composerBorder` (bright cyan) are bold high-contrast
roles quantised to 256 colours when needed and plain under `NO_COLOR`; `minimal` uses brighter
borders too.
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
braille spinner (`✻`/star frames for Thinking), animated ellipsis, elapsed time and last-request
token counter (`⠋ Working (7s · ↑1.5k · esc to interrupt)`) **above** the composer; timers only
run while the controller is active and stop when idle. `StatusBar` below the composer renders
coloured meta chips (model, cwd, context usage, bar, balance) and a footer hint row; there is
no duplicate far-right context-left label. Hints switch between `? for shortcuts · / commands ·
Ctrl+T transcript`, `enter steer · tab hold in queue · esc to interrupt`, `esc to interrupt ·
Ctrl+C twice to quit`, and `Ctrl+C again to quit`. The composer is a luminous rounded box with
`composerBorder` (classic ASCII border in ASCII mode, plain under `NO_COLOR`) that collapses
to borderless below 40 columns.

**Context meter formula.** `OrdoAgentController` tracks `lastPromptTokens` (the `prompt_tokens`
of the most recent `/dev/v1/chat` request) separately from cumulative `promptTokens`/
`completionTokens` kept for session totals/cost. `started.context_window` (positive number) is
stored in nullable `AgentState.contextWindow`; both are reset per turn. `contextPercentUsed` =
`round(clamp(lastPromptTokens / contextWindow, 0, 1) * 100)`, and the 4-segment bar fills by that
percentage. With a window the status line shows one unambiguous pair, `12.3k / 1M ctx · 1% used`
(no second `x% context left`); with a missing/zero window it shows only `12.3k tok` and no
percentage/bar. The streaming activity counters use last-request numbers when available.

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
- Live tool area stays bounded (max 8 lines); reasoning uses the fixed ticker window
  described below; assistant/user answers grow complete and finalize once; entries over 50k
  chars fold with `… +N chars`.

### Live reasoning ticker window

- Live reasoning renders as a fixed-height **ticker**: `REASONING_WINDOW_ROWS = 5` wrapped
  visual body lines by default, configurable via `ORDODEV_REASONING_ROWS` (clamped 2–8; on
  terminals `<= 8` rows it shrinks to 2 and `<= 12` rows to 3). New lines push the oldest
  line out of the top (top-to-bottom, newest at the bottom), padded above while fewer lines
  exist so the block height never changes during streaming.
- Body lines are produced by the shared `textLayout`/`entryLines` pipeline (display-width
  wrap, bidi reorder/RTL alignment) before windowing. A subtle `Thinking…` header row with
  spinner/elapsed/token metadata sits above the body when there is room (suppressed at 2
  rows and at height 8 so the 8-row sticky live budget is never exceeded). There is **no**
  `+N lines` / `+N more` expander or counter in the live reasoning area.
- The live block reuses the existing sticky live-tail row budget (`STICKY_LIVE_TAIL_ROWS =
  8`) without moving the footer; deltas update it with relative cursor moves + erase-line
  only. On finalize the normal reasoning entry is committed once through the existing
  fold/expanded rules (`Thought (…)`, full body only when expanded or short) — the ticker is
  never duplicated into transition frames. The full-screen opt-in and sticky/plain inline
  paths all pass `terminalRows` into the same `renderReasoningTicker` helper.
- Timers run only while a turn/animation is active; `useAgentState` coalesces updates (~40 ms).

### Inline vs full-screen summary

Default `src/ui/stickyFooter.ts`/`stickyInline.tsx` own the normal-scrollback transcript and
DECSTBM sticky bottom footer (with the `<Static>` inline fallback when scroll regions are
unavailable). `ORDODEV_FULLSCREEN=1` opts into `src/ui/fullscreen.ts`/`fullscreenHost.tsx`
(alternate-screen viewport + diff loop). All pure modules (`entryLines`, `composer`,
`markdown`, `textLayout`, `banner`, `spinner`, `palette`) are shared by both renderers.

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


## Termux support and client hardening (v0.14.0)

- **Termux**: `src/system/nodeProcessRunner.ts` resolves `$PREFIX/bin/sh` and
  prepends `$PREFIX/bin` to the spawned `PATH`; temp output resolution
  (`src/tools/toolOutput.ts`) honours `$TMPDIR` and `$PREFIX/tmp`; the optional
  `@napi-rs/keyring` module is loaded lazily and falls back to the encrypted
  file store. `src/ui/terminalSupport.ts` keeps sticky-footer capability
  detection free of React/Ink imports so `--version`/`--help`/`doctor` stay
  fast (`ordo doctor` prints the probe).
- **Signed requests**: `HttpApiClient` signs every authenticated call in one
  request layer with `X-Ordo-Device/Timestamp/Nonce/Signature` +
  `X-Ordo-Client-Version`; transport refuses non-https origins (except
  localhost), refuses cross-host redirects, re-signs same-host redirects and
  verifies optional `ORDODEV_TLS_PINS` SPKI hashes.
- **Credentials**: `FileCredentialStore` encrypts token + device id/secret with
  AES-256-GCM (`ODVC` magic) using the keychain/`device.key` data key; atomic
  temp+rename writes and `0600` file/`0700` directory permissions. Logout wipes
  token and device credentials from keychain and file. `src/core/redact.ts`
  strips secrets from logs/errors/stacks.
- **Packaging**: `scripts/obfuscate-dist.mjs` runs terser + javascript-obfuscator
  on `dist/`; `files: ["dist"]` keeps sources/tests/docs/sourcemaps out of npm;
  `scripts/check-dist.mjs` and `tests/bundle.test.ts` enforce the publish list,
  absence of tool schemas/sourcemaps/`src/` paths and obfuscation markers.

## First-run welcome / device-login state machine (v0.15.0)

`src/cli/deviceLogin.ts` is the single implementation used by both `ordo login` (line mode,
`renewOnExpiry: false`) and the interactive welcome screen (`renewOnExpiry: true`,
`fetchBalance: true`). `src/cli/welcomeLogin.ts` maps its state into the pure responsive layout
(`src/ui/welcomeView.ts`) painted without a scroll region or alt screen by
`src/ui/welcomeScreen.ts`.

```text
idle
  └─(run)─▶ requesting code ──(POST /dev/v1/auth/device ok, url+device_code)──▶ waiting
                 ▲                                                               │
                 │ network error + backoff (Connection problem — retrying…)     │ poll /dev/v1/auth/token every 2s
                 └───────────────────────────────────────────────────────────────┤
                                                                                 ├─ pending ──▶ sleep 2s ──▶ waiting (elapsed ticks in UI)
                                                                                 ├─ ok ──▶ persist token + device_id + device_secret
                                                                                 │          └─ best-effort GET /me balance
                                                                                 │          └─▶ approved ──▶ clear sign-in screen + print `Signed in as … · N cr`
                                                                                 │                              └─▶ launching: fresh animated banner + normal TUI
                                                                                 ├─ expired / unknown_code
                                                                                 │    ├─ welcome: renewals++ ──▶ requesting fresh code ──▶ waiting (new link)
                                                                                 │    └─ login: failed(expired/unknown_code)
                                                                                 ├─ network error ──▶ retrying (card kept, exponential backoff 1s→5s)
                                                                                 │                    └─ next poll result ──▶ waiting / approved
                                                                                 └─ Esc/Ctrl+C / cancel() ──▶ cancelled ──▶ stop() restores cursor/raw mode, exit 0
```

- **Entry gate**: `runDefaultCommand`/`startInteractive` calls `resolveStartupAuth` before the
  daemon/TUI. Missing token → `welcome(first-run)`; stored token without `device_id`/`device_secret`
  → `welcome(refresh)`; `GET /dev/v1/me` returning an `AuthError` (`missing_device_secret`,
  `bad_signature`, `401 unauthorized`, …) → `welcome(refresh)` with
  `Your sign-in needs a refresh — sign in again to continue.`. Network/5xx errors during this
  probe do not block the normal TUI.
- **Non-interactive**: when stdin/stdout are not a TTY (including `ordo -p` without credentials),
  `printNonInteractiveSignIn` calls `/auth/device` once, prints the link and a one-line
  `ordo login` hint on stderr, and exits `1` without polling.
- **Persistence & hand-off**: approval stores credentials atomically through the same
  `CredentialStore.setCredentials` path as v0.14 (`token` + `device_id` + `device_secret`,
  encrypted file fallback with 0600/0700 permissions). `WelcomeScreen.stop({ clear: true })`
  erases the sign-in screen and scrollback, the success line is printed, then the normal logged-in
  launch path runs once with `showBanner: true` so the fresh animated OrdoDev banner sweep and
  inline TUI start exactly like a cold `ordo` invocation (no duplicated banner, no leftover card
  rows, no transient `Starting OrdoDev…` status). The first signed request already resolves the
  new device secret.
- **Responsive layout & resize**: `buildWelcomeScreen` picks ANSI Shadow (≥80 cols), compact
  wordmark (50–79) or plain bold `OrdoDev` (<50), selects a compact card below ~60 cols / ~14
  rows, wraps the full sign-in URL without clipping (OSC-8 when colour TTY), keeps all border
  rows the same width ≤ terminal width, and clamps to terminal rows. `WelcomeScreen` listens to
  `stdout.resize` + `SIGWINCH`, coalesces via a microtask to a single frame, clears old cells on
  resize, and restores cursor/raw mode on every exit. The sticky TUI footer also clears old
  footer rows on geometry changes (`StickyTerminal.resize`) so shrink/grow/rotation storms leave
  no orphan borders or broken scroll region.


## UX polish v0.16.0

- **Structural centering** — `welcomeView.ts` shapes/wraps each logo, subtitle and card row first,
  then pads structurally with `centerWelcomeLine` against the real terminal width (`±1` col on odd
  widths). Padding never enters the bidi paragraph, so Arabic/RTL content stays centered.
- **Clean post-login launch** — approval clears the sign-in screen/scrollback and hands off to the
  normal `showBanner: true` launch (fresh banner animation); daemon startup progress is quiet and
  never prints a transient `Starting OrdoDev…` line.
- **Commands** — `/config` removed (CLI `ordo config` and `ordo doctor` never expose the server
  endpoint or key name; errors redact URLs); `/cost` replaced by `/usage` (alias `/useage`) with a
  fresh signed `/me` balance in `$USD (exact credits كريدت)` plus session tokens/credits/`≈$`;
  `/context [all]` renders a theme-coloured `⛁/⛀/⛶` grid, usage line and category percentages from
  the optional streamed `context` frame, with `lastPromptTokens`/`contextWindow` fallback, compact
  single-column layout under 50 columns, LTR-safe labels and no model names.
- **Markdown spacing** — markdown blocks are separated by exactly one blank line (lists keep item
  spacing, soft breaks stay line breaks, outer blank runs trim); `StyledLineView` emits a space
  for empty lines so Ink does not collapse the paragraph separator.

## Termux keyboard/resize and daemon self-healing (v0.15.1)

- **Ticker reasoning** — see "Live reasoning ticker window": last N visual lines, no `+N`
  expander, fixed height inside the 8-row sticky live budget, RTL/wrap-safe, 2 rows tiny.
- **Keyboard/resize** — Android soft-keyboard rows shrink/grow and rotation use the resize
  protocol above: reset scroll region → clamp cursor → clear surviving reserved rows →
  recompute footer/live → repaint idempotently; visible scroll lines are preserved into
  scrollback on shrink, pending scrollback is not reprinted, and below `8 rows`/`24 cols`
  sticky switches to a compact no-scroll-region repaint that remains usable at `20x4`.
  Final recovery to `80x24` matches the normal footer geometry.
- **Daemon launch on Termux** — socket paths use `$TMPDIR`/`$PREFIX/tmp`/`~/.ordodev` with
  a <=103-byte path budget (no XDG dependency), detached spawn uses `process.execPath` with
  stdout/stderr appended to `~/.ordodev/daemon.log`, stale pid/socket/lock cleanup retries
  once on early exit, readiness waits adaptively (~20 s default, quietly with no transient status message),
  error messages include the daemon log tail, and interactive startup falls back to the
  in-process local controller/TUI when the daemon cannot start (only reporting an error if
  both fail).


## Streaming commit model and stable sticky geometry (v0.18.2)

- **Incremental streaming renderer (`src/ui/entryLines.ts`, `AssistantStream`).** Assistant markdown is consumed line-by-line. Closed fences/headings/blocks and stable paragraph lines are rendered once (with a bounded fragment cache) into immutable `frozenLines`; only the active tail is re-rendered. Tables stay in a stable raw form while incomplete and align to the grid only when their block completes. Incomplete inline markers are rendered with monotonic width so closing `[...](...)`, `**bold**`, or code fences never shrinks an already-rendered line. `App` exports newly frozen line slices as `StickyScrollItem { kind: 'lines' }` (or Ink `Static` items in the fallback), so completed rows enter scrollback incrementally and finalize only emits the remaining active tail — no bulk replay and no >8-row clip.
- **Transcript/performance ledger (`src/core/transcript.ts`, `TranscriptProjection`).** Dedupe/identity keys are maintained incrementally for a stable prefix with a tail snapshot, so streaming a new delta is O(tail) instead of rescanning the whole transcript. `App` reuses the deduped prefix, finalized-entry split, and finalized flush cursor; `StickyInline` scans new scroll items from a cached prefix cursor; reasoning timing maps are pruned.
- **Stable sticky geometry (`src/ui/stickyFooter.ts`, `src/ui/stickyInline.tsx`, `fullscreen.ts:stickyBaseHeight`).** The scroll region is `1..(rows - baseHeight)` where `baseHeight` depends only on terminal size/width/home (not status/overlay/input), so footer height volatility never changes DECSTBM geometry. Actual footer lines are split into a fixed bottom base band plus extra overlay rows; extra rows and the fixed-origin live block are painted with relative moves only. Before scrolling committed lines the terminal clears old overlay rows back to its tracked tail so overlays cannot leak into scrollback; when overlays close the tail restores the transcript. Live headroom is created only when active live rows would cover committed transcript (never on idle submit) and the high-water anchor prevents downward reflow jumps. Compact sizes use a full-screen diff painter that keeps a transcript tail above the footer without a scroll region.
- **Non-sticky fallback and colour depth.** The inline fallback renders only a bounded live viewport (frozen chunks are Ink `Static` items) so dynamic output stays shorter than `rows` and Ink never takes its `clearTerminal` branch; width resize repaints without `2J/3J`. Sticky row serialization routes SGR through `ansiColorCode(theme.colorDepth)` (`truecolor`/`256`/`16`/`none`); `TERM=dumb` resolves to no colour.
