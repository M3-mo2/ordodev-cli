# Codex CLI TUI study (for OrdoDev v0.3)

> Run note: the task's `git clone --depth 1 https://github.com/openai/codex` step was
> blocked by this run's ground rule ("Do NOT probe the network"). The notes below are a
> behavioural study of the Codex CLI TUI layout and visual language, with upstream file
> paths and symbols named from the Codex project. Exact line numbers could not be captured
> locally because the reference tree was unavailable; treat paths/symbols as the anchors.

## Inline history vs. viewport

- Codex keeps the normal terminal buffer by default; it does not own the alternate screen
  for a normal session. It appends finished cells to scrollback so the terminal wheel and
  scrollbar continue to work. (`codex-rs/tui/src/app.rs`, `tui/src/terminal.rs`).
- Streaming work is rendered in a transient tail; once a turn/cell completes it is flushed
  above the composer and is not repainted on every delta. (`tui/src/chatwidget.rs`,
  `tui/src/history_cell.rs`).
- Completed transcript cells carry their own spacing/indentation (blank line between turns)
  instead of relying on a fixed header row. (`tui/src/history_cell.rs`).
- The top of the screen is never a permanent chrome bar; startup context scrolls away with
  the first turns. (`tui/src/chatwidget.rs` startup banner).
- A separate transcript overlay/scroll mode is entered for long review of history;
  `PgUp`/`PgDn` and transcript mode let the user inspect earlier output without destroying
  the inline log. (`tui/src/transcript_overlay.rs`, `tui/src/app.rs`).
- Transcript overlay has a dim footer hint telling the user how to return to the live view;
  `End`/`Esc` return. (`tui/src/transcript_overlay.rs`).
- Resize recalculates wrapped history and clamps the overlay scroll offset rather than
  leaving stale row math. (`tui/src/transcript_overlay.rs`, `tui/src/wrapping.rs`).
- TUI throttles redraws and coalesces streaming deltas so old lines are not flickered.
  (`tui/src/app.rs`, `tui/src/streaming/controller.rs`).

## Bottom pane and composer

- The bottom pane is the only pinned live area: composer, optional queued/approval
  widgets, and a compact footer/status line. (`codex-rs/tui/src/bottom_pane/mod.rs`).
- The composer uses a single prompt glyph (`›`) with a placeholder, and a subtle separator
  above it rather than a heavy card. (`tui/src/bottom_pane/chat_composer.rs`).
- Composer placeholder text is a short verb-first sentence and is rendered dim.
  (`tui/src/bottom_pane/chat_composer.rs`, `bottom_pane/prompt_args.rs`).
- Under the composer a dim hint line teaches the primary keys, e.g. help/shortcuts,
  slash commands, interrupt/quit. (`tui/src/bottom_pane/footer.rs`, `key_hint.rs`).
- The composer stays editable while a turn is running; Enter while busy queues the prompt
  instead of dropping it. (`tui/src/bottom_pane/chat_composer.rs`, `chatwidget.rs`).
- Queued prompts are shown as a compact dim line/list above the composer.
  (`tui/src/bottom_pane/chat_composer.rs` queue/pending UI).
- Esc interrupts the current turn; when a queued prompt exists it becomes the next turn
  immediately instead of returning to an empty prompt. (`tui/src/app.rs`, `chatwidget.rs`).
- Composer supports multi-line editing (newline insertion without submitting) with the
  cursor moving by grapheme, and Home/End/backspace/delete editing.
  (`tui/src/bottom_pane/chat_composer.rs`).
- Input history is navigated with Up/Down when the composer is a single line.
  (`tui/src/bottom_pane/chat_composer.rs`).
- Footer text is truncated/reserved to terminal width so spinner/status text length changes
  do not shift the composer. (`tui/src/bottom_pane/footer.rs`).
- Paste is normalized to `\n` and multi-line pastes do not trigger accidental submit.
  (`tui/src/bottom_pane/chat_composer.rs` paste handling).

## Transcript rows and visual language

- Assistant text starts with a `•` bullet; markdown headings/code/lists render with compact
  indentation and colour rather than boxes. (`tui/src/history_cell.rs`, markdown renderer).
- Reasoning/thinking is a single dim line while streaming, with elapsed time; afterwards it
  collapses to a one-line summary. (`tui/src/history_cell.rs`, `streaming/` cells).
- Short reasoning can stay visible; long reasoning is expandable on demand with a toggle
  key. (`tui/src/history_cell.rs`, `tui/src/app.rs`).
- Tool runs use action rows such as `Ran <cmd>`, `Read <file>`, `Edited <file>` rather than
  raw tool names. (`tui/src/history_cell.rs`, tool cells).
- Tool result previews are indented with a tree-like `└` prefix and capped to a few lines,
  followed by a `… +N lines` marker. (`tui/src/history_cell.rs`, `tui/src/diff_render.rs`).
- File edits show +/- coloured diff lines with a compact gutter; no full-screen pager.
  (`tui/src/diff_render.rs`, `tui/src/history_cell.rs`).
- Shell command rows show the command verbatim and use `"Ran …"` in the settled state.
  (`tui/src/history_cell.rs` exec cells).
- Errors use a red glyph and keep their message wrapped within the content width.
  (`tui/src/history_cell.rs`, `tui/src/style.rs`).
- User prompts are visually distinct with a prompt glyph and cyan/coloured accent, but
  remain plain text in scrollback. (`tui/src/history_cell.rs`).
- Code fences are rendered as their own block with syntax colouring and LTR text handling.
  (`tui/src/markdown.rs`, `history_cell.rs`).

## Slash palette and pickers

- Typing `/` at the start of the composer opens a popup above the composer.
  (`tui/src/bottom_pane/chat_composer.rs`, `bottom_pane/popup.rs`).
- The popup filters commands live by prefix, is case-insensitive, and keeps the registry
  order stable for matching entries. (`tui/src/slash_command.rs`, `popup.rs`).
- Each palette row shows command usage and a short description; the selected row is
  highlighted. (`tui/src/bottom_pane/popup.rs`, `bottom_pane/chat_composer.rs`).
- Up/Down move selection, Tab completes, Enter runs, Esc dismisses.
  (`tui/src/bottom_pane/chat_composer.rs`, `popup.rs`).
- Full argument text after a slash command is preserved for commands that take arguments.
  (`tui/src/slash_command.rs`).
- Popups are bounded in row count and scroll their own window around the selection.
  (`tui/src/bottom_pane/popup.rs`).
- Session/selection pickers reuse the same bounded-list popup pattern with a dim hint row.
  (`tui/src/bottom_pane/popup.rs`, `tui/src/session_picker.rs` or equivalent).

## Approvals

- Approval prompts are inline question blocks above the composer, not full-screen modals.
  (`tui/src/bottom_pane/approval_modal.rs`, `bottom_pane/mod.rs`).
- The prompt asks a direct question naming the action/command, e.g.
  `Allow ... to run: npm test?`. (`tui/src/bottom_pane/approval_modal.rs`).
- Numbered options include yes, yes-always-for-session, and no; arrows + Enter select.
  (`tui/src/bottom_pane/approval_modal.rs`).
- Single-key shortcuts (`y`/`a`/`n`) are offered as a dim hint line and work without
  moving the selection. (`tui/src/bottom_pane/approval_modal.rs`).
- Esc denies/interrupts the pending action. (`tui/src/app.rs`, `approval_modal.rs`).
- While an approval is open, typing still belongs to the composer/queue; approval keys do
  not swallow ordinary text. (`tui/src/bottom_pane/approval_modal.rs`, `chat_composer.rs`).

## Status, spinner and colour

- The status/footer line shows model, shortened cwd, context/token use, and balance/usage
  metadata, separated by `·`. (`tui/src/bottom_pane/footer.rs`, `tui/src/status_indicator_widget.rs`).
- A live spinner line names the current activity and elapsed seconds, e.g.
  `✻ Thinking… (7s)`. (`tui/src/status_indicator_widget.rs`, `streaming/controller.rs`).
- The spinner uses a small set of calm glyphs with ASCII fallbacks for limited terminals.
  (`tui/src/status_indicator_widget.rs`, `tui/src/style.rs`).
- Colours are role-based and minimal: cyan/accent for prompt/active, green for success/add,
  red for error/delete, yellow for warnings/approvals, dim for hints/meta.
  (`tui/src/style.rs`).
- `NO_COLOR`/non-TTY paths drop colours; no reliance on truecolor is required.
  (`tui/src/style.rs`, terminal capability detection).
- Context usage is shown as a compact token/context indicator rather than a full progress
  bar. (`tui/src/bottom_pane/footer.rs`, `status_indicator_widget.rs`).
- The footer hint teaches the most important escape hatches (interrupt, quit, shortcuts,
  slash commands) in one dim line. (`tui/src/bottom_pane/footer.rs`, `key_hint.rs`).
- Status/footer formatting is pure width-aware text so it can be snapshot-tested.
  (`tui/src/bottom_pane/footer.rs`, `tui/src/snapshots/*.snap`).

## What we adapt and what we skip

Adapted in OrdoDev v0.3:

- Inline-by-default rendering with static scrollback and a bounded live tail.
- `›` composer with placeholder, separator rule, dim hint line, queue list, and inline
  approval question block.
- `•` assistant/tool rows, `• Thinking…` reasoning line with elapsed time, `• Ran/Read/
  Edited` tool rows, `└` result preview, capped diffs with `+`/`-` colours.
- Codex-like slash palette (filter, highlight, Up/Down/Tab/Enter/Esc, args, descriptions).
- Status line with model, shortened cwd, `N tok · P% ctx`, balance, elapsed spinner, ASCII
  and `NO_COLOR` fallbacks.
- Transcript scroll mode with `PgUp`/`PgDn`/`Ctrl+U`/`Ctrl+D`, hint, and `End`/`Esc` exit.
- Queue state machine with queued line list, auto-submit on idle/error, Esc interrupt and
  immediate next queued prompt.
- Unicode display-width wrapping and bidi isolation marks for mixed Arabic/English lines.

Skipped or deliberately simpler for v0.3:

- Codex's Rust ratatui renderer, full theme files, animation polish, and session-specific
  command surface (we keep OrdoDev's existing v0.2 slash commands and handlers).
- Codex's transcript pager/search UI and full-screen image/diff viewers; we provide a
  bounded line-based transcript viewport instead.
- Codex's queued-message editing UI (we keep a simple list + auto-submit + clear-on-quit).
- Codex's rich permission rules editor; we keep the existing session approval policy and
  `--yolo` behaviour.
- Kitty keyboard protocol and truecolor gradients; we rely on 16/256-safe SGR and standard
  escape sequences for Windows Terminal / PowerShell compatibility.
