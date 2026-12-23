# Codex CLI TUI study (for OrdoDev v0.3)

> Reference: public `openai/codex` cloned read-only at `/home/zerops/work/codex-ref`,
> commit `254fb6369c0ee81c68cdcf0c996116e7156410a4` (2026-12-23), inspected with
> `rg`/source reads plus the in-tree `.snap` snapshot frames. All line numbers below
> refer to that checkout. This study replaces the earlier memory-based notes; every
> claim here is anchored to the real source.

## Inline viewport, scrollback and alternate screen

- The normal session initializes an **inline viewport** in the normal terminal buffer:
  `/// Initialize the terminal (inline viewport; history stays in normal scrollback)`
  (`codex-rs/tui/src/tui.rs:514`). Finished history is written above the viewport with
  terminal escape sequences, not through the ratatui diff renderer:
  `Codex uses the terminal scrollback itself for finalized chat history`
  (`codex-rs/tui/src/insert_history.rs:1-4`).
- History insertion has two strategies: `Standard` uses a scroll region above the
  viewport (`insert_history.rs:184-230`), while `FullScreen` clears/redraws from the
  viewport top when scroll regions are unreliable (`insert_history.rs:152-183`).
  Lines are pre-wrapped for the terminal width and can preserve URL-only lines
  (`insert_history.rs:107-151`).
- Transcript ownership is explicit: `TranscriptMode::Owned` is used only when the TUI
  owns the screen and alternate screen is enabled; otherwise it is `Terminal`
  (native scrollback) (`codex-rs/tui/src/transcript_mode.rs:13-20`,
  `tui.rs:939-941`). `set_owned_screen` only enters the alternate screen when
  `owned && alt_screen_enabled` (`tui.rs:904-920`).
- `Ctrl+T` opens a transcript overlay. In an inline session that temporarily enters
  the alternate screen and restores it on close (`codex-rs/tui/src/app_backtrack.rs:205-226`,
  `app_backtrack.rs:254-270`); in an owned/fullscreen session it toggles the detailed
  transcript presentation instead (`app_backtrack.rs:206-219`).
- Completed streaming output is flushed above the composer; `enter_alt_screen` flushes
  queued history first so it belongs to the inline transcript
  (`codex-rs/tui/src/tui.rs:1361-1370`). The transcript overlay paints a clear header
  `/ T R A N S C R I P T` (`codex-rs/tui/src/pager_overlay/transcript.rs:124-128`) and
  navigation hints (`pager_overlay.rs:154-180`, `467-480`).
- The top of the screen is not permanent chrome; the banner/status context scrolls
  away with history. The live activity row, pending previews, composer and footer are
  the pinned bottom pane (`codex-rs/tui/src/bottom_pane/mod.rs:1-14`,
  `bottom_pane/mod.rs:2788-2935`).

## What stays pinned at the bottom

- The bottom pane stacks, from top to bottom: optional inline banner/status, pending
  thread approvals, pending-input preview, a blank separator, the composer (with
  popup/status/footer rows), and the footer hints (`bottom_pane/mod.rs:2788-2935`).
- The composer geometry is `composer_rect` with one row of top/bottom padding and
  `LIVE_PREFIX_COLS = 2` columns reserved for the prompt gutter
  (`codex-rs/tui/src/bottom_pane/chat_composer/composer_layout.rs:143-160`,
  `codex-rs/tui/src/ui_consts.rs:9-10`).
- The status/activity row is **above** the composer, not below it: module doc
  `A live task status row rendered above the composer while the agent is busy`
  (`codex-rs/tui/src/status_indicator_widget.rs:1`). Snapshot evidence:
  `• Investigating rendering code (0s • esc to interrupt)` appears above
  `› Summarize recent commits` (`codex-rs/tui/src/chatwidget/snapshots/codex_tui__chatwidget__tests__chatwidget_exec_and_status_layout_vt100_snapshot.snap:38-41`).
- The footer below the composer has at most two rows: a contextual status line and an
  instructional hint line (`codex-rs/tui/src/bottom_pane/footer.rs:16-24`,
  `bottom_pane/footer.rs:822-860`). A blank separator row separates activity/previews
  from the composer (`bottom_pane/mod.rs:2896-2899`).

## Composer: exact look, placeholder and editing

- Placeholder is `Ask Codex to do anything` (no ellipsis), rendered dim
  (`codex-rs/tui/src/chatwidget.rs:2322`,
  `codex-rs/tui/src/bottom_pane/chat_composer.rs:5029-5042`). Snapshot:
  `codex-rs/tui/src/bottom_pane/snapshots/codex_tui__bottom_pane__chat_composer__tests__empty.snap:6`.
- The prompt glyph is a single `›`, bold when enabled and dim when input is disabled
  (`chat_composer.rs:4948-4967`). Bash/shell mode swaps it for a red `!`
  (`chat_composer.rs:4944-4949`). The composer has no heavy horizontal rule; spacing
  rows come from the bottom-pane flex layout (`bottom_pane/mod.rs:2896-2899`).
- The composer is a multiline textarea with grapheme/word-aware editing; `Enter`
  submits and `Tab` queues while a task is running (docs in
  `chat_composer.rs:177-179`). Newline keys are configurable and default to
  `Ctrl+J`, `Ctrl+M`, `Enter` (inside the editor), `Shift+Enter` and `Alt+Enter`
  (`codex-rs/tui/src/keymap.rs:2148-2154`).
- `Up`/`Down` navigate shell-style input history when the draft/cursor conditions
  allow; persistent history is combined with in-session entries
  (`chat_composer.rs:125-130`, `3749-3767`,
  `codex-rs/tui/src/bottom_pane/chat_composer_history.rs:146-181`). `Ctrl+R`/`Ctrl+S`
  open previous/next incremental history search (`keymap.rs:2142-2143`).
- Multi-line input, paste normalization, large-paste placeholders and paste-burst
  handling are built into the composer (`chat_composer.rs:59-62`, `267-273`).
- While a task is running, `Tab` queues the draft and `Enter` submits/steers
  (`chat_composer.rs:177-179`, `3704-3720`); the footer shows `tab to queue message`
  when a draft exists and the task is running
  (`codex-rs/tui/src/bottom_pane/chat_composer/passive_hints.rs:318-330`).

## Keybindings (defaults)

- `Esc`: interrupt current turn (`keymap.rs:2120`); also dismisses popups/views
  (`chat_composer.rs:2273-2320`, `bottom_pane/mod.rs:1080-1087`).
- `Ctrl+T`: open/close transcript (`keymap.rs:2099`, `2367`); `F3` find transcript,
  `Ctrl+O` copy, `Alt+R` raw scrollback mode (`keymap.rs:2100-2109`).
- `Ctrl+C`: routed to dismiss views/history search or interrupt; the double-press
  quit shortcut is currently disabled by default (`DOUBLE_PRESS_QUIT_SHORTCUT_ENABLED: bool = false`,
  `bottom_pane/mod.rs:274`; routing doc `bottom_pane/mod.rs:1-14`).
- `Tab`: queue while running (and submit when idle); `Enter`: submit
  (`keymap.rs:2136-2137`, `chat_composer.rs:177-179`).
- `Shift+Left` / `Alt+Up`: edit the last queued message (`keymap.rs:2131`,
  `chatwidget/interaction.rs:380-394`, `chatwidget/input_restore.rs:367-388`).
- `PgUp`/`PgDn`/`Shift+Space`/`Ctrl+B`/`Ctrl+F` page, `Up`/`Down`/`j`/`k` scroll,
  `Ctrl+U`/`Ctrl+D` half-page, `Home`/`End` jump top/bottom, `q`/`Ctrl+C` close,
  `Ctrl+T` close transcript (`keymap.rs:2349-2368`).
- Approval keys: `y` approve, `a` approve-for-session, `p` approve-for-prefix,
  `d` deny, `Esc`/`n` decline, `c` cancel (`keymap.rs:2412-2427`).

## Slash-command popup

- Typing `/` opens a command popup above the composer
  (`chat_composer.rs:4712-4750`); command filtering takes the first token after `/`
  (`codex-rs/tui/src/bottom_pane/command_popup.rs:159-173`).
- Filtering is case-insensitive and tiered: exact matches are collected first, then
  prefix matches, preserving registry order within each tier
  (`command_popup.rs:196-230`, `slash_commands.rs:257-267`).
- Popup rows are `GenericDisplayRow`s with the command name plus a grey description;
  the selected row is highlighted with the shared accent/selection style and a `›`
  prefix (`command_popup.rs:270-290`, `selection_popup_common.rs:234-262`). Snapshot:
  `codex-rs/tui/src/bottom_pane/snapshots/codex_tui__bottom_pane__command_popup__tests__command_popup_filter_reset_after_scroll.snap:8-10`.
- Popup height is bounded to `MAX_POPUP_ROWS = 8` (`popup_consts.rs:14`); rows scroll
  to keep the selection visible (`command_popup.rs:184-190`, `selection_popup_common.rs:280-303`).
  Empty results render the dim italic placeholder `no matches`
  (`selection_popup_common.rs:392-405`).
- `Up`/`Down` navigate, `Tab` completes, `Enter` dispatches, `Esc` dismisses
  (`chat_composer.rs:2288-2334`, `2371-2410`, `2458-2532`); popup rows are
  measured/rendered by the shared selection renderer (`command_popup.rs:386-395`).

## Approval prompt layout

- Approvals replace the composer with an interactive selection view, not a full-screen
  modal (`codex-rs/tui/src/bottom_pane/approval_overlay.rs:204-240`,
  `approval_overlay.rs:334-365`).
- Titles are direct questions: `Would you like to run the following command?`,
  `Would you like to make the following edits?`, `Would you like to grant these
  permissions?` (`approval_overlay.rs:284-321`). The command/header block is shown
  below a blank row (`approval_overlay.rs:334-340`).
- Options are a numbered list with shortcut suffixes: `› 1. Yes, proceed (y)`,
  `2. Yes, and don't ask again for this command in this session (a)`,
  `3. No, and tell Codex what to do differently (esc)`; selected row is reversed/bold
  (`approval_overlay.rs:890-960`, `1068-1114`,
  `codex-rs/tui/src/chatwidget/snapshots/codex_tui__chatwidget__tests__approval_modal_exec.snap:7-18`).
- Footer hint is `Press enter to confirm or esc to cancel`
  (`approval_overlay.rs:679-689`, `popup_consts.rs:50-58`,
  `approval_modal_exec.snap:18`).
- Single-key shortcuts (`y`/`a`/`d`/`n`/`Esc`) work without moving the selection;
  `Esc`/`n` are decline/cancel, `d` is deny (`keymap.rs:2421-2425`,
  `approval_overlay.rs:890-960`).

## Status, spinner and thinking line

- Default activity header is `Working` (`chatwidget/status_state.rs:16`,
  `status_indicator_widget.rs:115`). When reasoning summary text has a heading, the
  status header becomes that heading and the terminal-title state becomes `Thinking`
  (`chatwidget/streaming.rs:28-68`,
  `status_indicator_widget/header.rs:24-37`).
- The live row format is `• <header> (<elapsed> • <key> to interrupt)`, e.g.
  `• Working (0s • esc to interrupt)` (`status_indicator_widget.rs:315-371`,
  snapshot `codex_tui__chatwidget__tests__persistent_footer.snap:5`). Compact
  fallbacks shorten to `(esc to stop)` / `(: stop)` when narrow
  (`status_indicator_widget.rs:339-360`, tests `514-568`).
- Elapsed formatting is `0s`, `1m 01s`, `1h 01m 01s`
  (`status_indicator_widget.rs:92-105`, test `500-510`). The interrupt hint can be
  remapped or hidden (`status_indicator_widget.rs:246-251`, `331-355`).
- The animated activity glyph is a blinking bullet (`•` / dim `◦` every 600ms);
  reduced motion uses a static `•` or hides it (`motion.rs:77-118`). The 10-frame
  braille spinner (`⠋⠙⠹…`) exists in `loading_glyph` for loading indicators, not the
  main Working status row (`motion.rs:51-74`).
- Snapshot of the different hint states:
  `• Working (0s • esc twice to interrupt)`, `• Working (0s • esc to interrupt)`,
  `esc to interrupt`, `tab to queue message · esc to interrupt`
  (`codex_tui__chatwidget__tests__streaming_interrupt_hint.snap:5-9`).

## Status/footer line contents

- Footer terminology: the configurable contextual row is the "status line" (model,
  git branch, context usage, etc.); the instructional footer teaches next actions
  (`footer.rs:16-24`). Status line items include model, reasoning, cwd, git branch,
  permissions, context remaining/used, usage limits, tokens, version, etc.
  (`bottom_pane/status_line_setup.rs:57-160`).
- The status line is enabled only when configured items exist
  (`chatwidget/constructor.rs:426`); when present it is rendered as a passive footer
  row with secondary text and ` · ` separators (`footer.rs:822-860`,
  `codex-rs/tui/src/bottom_pane/status_line_style.rs:18`). Snapshot example:
  `GPT-5.6-Sol default · /tmp/project` followed by `tab to queue message`
  (`chatwidget_exec_and_status_layout_vt100_snapshot.snap:43-44`).
- Context usage is right-aligned as `N% context left` (or `Nk used` when only tokens
  are known) (`footer.rs:950-967`); empty snapshot shows
  `? for shortcuts ... 100% context left`
  (`codex_tui__bottom_pane__chat_composer__tests__empty.snap:14`).
- Default key hints: `?` for shortcuts, `Tab` to queue message, `Esc` to interrupt
  (`footer.rs:118-134`, `passive_hints.rs:318-376`). Footer hints are fit/collapsed
  to width before the composer shifts (`footer.rs:364-460`, `passive_hints.rs:100-230`).
- `Ctrl+C` quit reminder text is `<key> again to quit` when the double-press path is
  active (`footer.rs:927-932`, `bottom_pane/mod.rs:274`).

## Transcript rows, tool runs, diffs, glyphs and colours

- User prompts use a dim bold `› ` gutter marker; markdown prompts keep the gutter and
  wrap within the content width (`history_cell/messages.rs:219-264`,
  `240-243`). Assistant replies use a dim `• ` first-line marker with two-space
  continuation indent (`messages.rs:543-555`, `744-767`). Snapshot:
  `codex_tui__chatwidget__tests__chatwidget_exec_and_status_layout_vt100_snapshot.snap:31`.
- Completed reasoning summaries are rendered as dim italic markdown prefixed by a dim
  `• ` (`messages.rs:405-430`); compact scrollback omits transcript-only reasoning
  (`messages.rs:365-374`, `436-450`).
- Tool/exec labels are action phrases: `Reading`/`Read`, `Searching for`/`Searched
  for`, `Listing files in`/`Listed files in`, `Running`/`Ran`
  (`exec_cell/render.rs:305-345`). Exploring groups render `• Exploring`/`• Explored`
  with `  └ ` rows (`exec_cell/render.rs:404-520`).
- Compact command rows show a status bullet (green for success, red for non-zero,
  activity indicator while running), a bold verb and command, then the **last 3
  output lines** prefixed `  └ ` / `    `; empty output shows `  └ (no output)`
  (`exec_cell/compact.rs:93-130`, `history_cell/activity_preview.rs:7`).
- Patch rows show `• Edited <path> (+A -D)` (or `Edited N files (+A -D)`), with
  `  └ ` per-file rows and `+N` green / `-N` red counts
  (`history_cell/patches.rs:38-44`, `diff_render.rs:425-490`). Diff bodies are
  prefixed by four spaces, right-aligned line numbers, a gutter sign `+`/`-`/space,
  and hard-wrap long lines (`diff_render.rs:491-498`, `850-940`).
- Colours are semantic: success green, failure red, attention yellow on known dark
  backgrounds, accent blue/cyan for selection (`style.rs:57-85`, `148-160`);
  user prompt fill is lighter for history than the editable composer
  (`style.rs:89-134`). Colour depth is detected as ANSI16/ANSI256/TrueColor/Unknown
  with palette fallbacks (`style.rs:40-45`, `112-134`,
  `terminal_palette.rs:22-45`); diff renderer has explicit 16/256/truecolor palettes
  (`diff_render.rs:1-30`, `119-180`).
- Errors/info use bold red/magenta markers in cells (e.g. `✘ Failed to apply patch`
  in `history_cell/patches.rs:129`); bullets are dim for neutral rows and coloured
  for command success/failure (`exec_cell/compact.rs:84-101`).

## Queued messages while running

- Input queue categories are separate: queued follow-ups, pending steers, rejected
  steers, plus history records (`chatwidget/input_queue.rs:19-45`).
- The pending-input preview renders `• Queued follow-up inputs` (dim bullet) followed
  by `  ↳ <message>` rows (dim italic), capped at 3 lines per message with `    …`
  overflow, then `    ⇧← edit last queued message` (`pending_input_preview.rs:66-86`,
  `151-183`). Snapshot: `codex_tui__chatwidget__tests__hidden_shell_paste_queued_preview.snap:7-9`.
- Pending steers use `• Messages to be submitted after next tool call` with an
  interrupt hint; rejected steers use `• Messages to be submitted at end of turn`
  (`pending_input_preview.rs:102-149`; snapshot
  `codex_tui__chatwidget__tests__compact_queues_user_messages_snapshot.snap:16-17`).
- `Tab` queues while a task is running; `Enter` submits/steers immediately
  (`chat_composer.rs:177-179`, `chatwidget/input_flow.rs:177-181`,
  `input_flow.rs:184-199`). `Shift+Left`/`Alt+Up` pop the newest queued draft back
  into the composer (`keymap.rs:2131`, `input_restore.rs:367-388`,
  `interaction.rs:380-394`). Queued follow-ups drain when the turn ends
  (`chatwidget/input_flow.rs:380-458`).

## Codex behaviour → OrdoDev v0.3 implementation

| Codex behaviour | Our implementation |
| --- | --- |
| Inline viewport + terminal scrollback for finished cells (`tui.rs:514`, `insert_history.rs:1-4`) | **Done** — Ink `<Static>` flushes finalized entries once; no alternate screen by default (`src/ui/app.tsx`, `src/ui/render.tsx`). |
| `Ctrl+T` transcript overlay with header `/ T R A N S C R I P T`, pager keys (`keymap.rs:2099`, `2349-2368`) | **Adapted** — `Ctrl+T` toggles an inline transcript view with the same header/hint; `PgUp`/`PgDn`/`Ctrl+U`/`Ctrl+D` scroll, `Home` top, `End`/`Esc`/`q` return. Full-screen pager/search/selection skipped. |
| Activity row above composer: `• Working (Ns • esc to interrupt)` with blinking bullet (`status_indicator_widget.rs:315-371`, `motion.rs:105-118`) | **Done** — `ActivityBar` renders the same format above the composer with `•`/`◦` blink, elapsed `s/m/h`, ASCII fallback; reasoning live entry uses `Thinking`. |
| Composer `›` bold prompt, dim `Ask Codex to do anything` placeholder, no heavy rule (`chat_composer.rs:4963`, `5029-5042`) | **Done** — `›` bold, `Ask OrdoDev to do anything`, dim placeholder, blank spacer instead of rule. |
| `Tab` queues, `Enter` submits; `Shift+Left`/`Alt+Up` edit last queued (`keymap.rs:2131-2137`) | **Done** — `Enter` while running steers into the current turn (mid-stream round restart or after in-flight tool results); `Tab` explicitly holds in the queue; `Shift+Left`/`Alt+Up` pop the last held message into the composer. |
| Queued preview `• Queued follow-up inputs` / `  ↳ …` / `⇧← edit last queued message` (`pending_input_preview.rs:151-183`) | **Done** — `queuePreviewLines` wraps/caps each message to 3 lines and renders the held header/arrow rows/edit hint; steering shows a separate `↳ steering…` indicator. |
| Slash popup: prefix filter exact-then-prefix, `MAX_POPUP_ROWS = 8`, selected `›` row, `no matches` (`command_popup.rs`, `popup_consts.rs:14`) | **Done** — case-insensitive prefix/exact filter, 8-row window, aligned description column, reversed/bold selected `›` row, dim italic `no matches`. |
| Approval list: question title, numbered options with `(y)/(a)/(d)/(n)`, selected `›`, `Press enter to confirm or esc to cancel` (`approval_overlay.rs:284-365`, `890-960`) | **Adapted** — same question/`$ command`/numbered shortcut layout and footer; our decisions are `once`/`always`/`deny` (`y`/`a`/`n` or `d`); `Esc` interrupts. |
| Footer status line + hints: `? for shortcuts`, `tab to queue message`, `esc to interrupt`, right-aligned `N% context left` (`footer.rs:822-967`) | **Done** — meta row (model · cwd · usage · balance) + hint row with right-aligned `% context left`; hints switch between idle/active/draft/transcript/Ctrl+C states. |
| Tool rows `• Ran/Read/Edited`, `└` tail previews (last 3 lines), diff `(+A -D)`, line-number/sign gutter (`exec_cell/render.rs:305-345`, `compact.rs:93-130`, `diff_render.rs:425-490`) | **Done** — action labels, `(+A -D)` counts, 4-space diff gutter with line numbers/signs, `└` tail previews for commands, `(no output)` when empty. |
| Semantic colours, dim bullets, 16/256/truecolor fallback (`style.rs:57-160`) | **Done** — vivid/minimal semantic role palettes, TrueColor/256/NO_COLOR depth resolution, horizontal banner gradients, role-coloured diffs/code/status chips, ASCII fallback. |
| `Esc` backtrack to edit previous message; full permission rules editor; vim mode; image paste; `Ctrl+O` copy picker (`keymap.rs`, `approval_overlay.rs`) | **Skipped** — not needed for OrdoDev's command surface; documented as future work. |

OrdoDev extras retained: Arabic bidi isolation and grapheme/display-width wrapping
(`src/ui/bidi.ts`, `src/ui/width.ts`), OrdoDev slash registry/commands
(`src/cli/slashCommands.ts`), session picker, encrypted sessions, and the
`ORDODEV_ASCII`/`NO_COLOR`/fullscreen opt-in switches.
