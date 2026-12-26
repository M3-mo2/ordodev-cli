# Mouse text selection and copy (Cline CLI model)

This document records the Cline CLI selection research (what is selectable, how
drag/copy/clear work) and how OrdoDev OpenTUI matches it.

## Cline sources examined

- Repository: <https://github.com/cline/cline>
- Commit: `9989d14323e87ca176c90916100e9437751b9129` (`chore(vscode): release
  v4.1.30`, 2026-12-16)
- Files inspected (read-only sparse checkout of `apps/cli/src/tui`):
  - `apps/cli/src/tui/index.tsx` — `createCliRenderer({ exitOnCtrlC: false,
    autoFocus: false, enableMouseMovement: true })`.
  - `apps/cli/src/tui/root.tsx` — selection copy wiring:
    `renderer.on("selection", handleSelection)`, `copyToClipboardOSC52:
    (text) => renderer.copyToClipboardOSC52(text)`, `dispose` on unmount.
  - `apps/cli/src/tui/utils/selection-copy.ts` — `createSelectionCopyHandler`:
    ignores empty selections, aborts the previous fallback, sends OSC 52
    immediately, also runs the native/system clipboard with an `AbortSignal`,
    suppresses stale toasts, reports `Copied to clipboard` or
    `Unable to copy selection`.
  - `apps/cli/src/tui/utils/clipboard.ts` — `copyTextToSystemClipboard`:
    `pbcopy` (macOS), `powershell.exe`/`pwsh.exe` with UTF-8 stdin (Windows/WSL),
    `wl-copy` and `xclip -selection clipboard` (Linux), 1500 ms timeout, abort
    kills the child, skips remote fallback inside SSH unless
    `CLINE_CLIPBOARD_FALLBACK_REMOTE=1`.
  - `apps/cli/src/tui/components/chat-entry.tsx` — chat transcript renders:
    user/user_submitted `<text selectable>`, assistant `<markdown>` (with
    `<code selectable>` for code/errors), reasoning body lines selectable,
    tool call text selectable, status/team/error/media text selectable.
  - `apps/cli/src/tui/components/tool-output.tsx` — collapsed output
    `<text selectable>`, expanded command output `<code selectable>`, generic
    output text selectable, error summary/detail selectable, ask answer
    selectable.
  - `apps/cli/src/tui/components/chat-message-list.tsx` — transcript
    `<scrollbox stickyScroll stickyStart="bottom">`; OpenTUI handles drag.
  - `apps/cli/src/tui/components/input-bar.tsx` — bordered input box with
    `<textarea>`; border is a Box (no text selection); prompt is a `<text>`.
  - `apps/cli/src/tui/components/inline-tool-response.tsx` and
    `apps/cli/src/tui/components/dialogs/tool-approval.tsx` — approval question
    and parameter text marked `selectable`.
  - `apps/cli/src/tui/views/home-view.tsx` — banner text selectable; robot,
    tagline and footer are regular text/boxes.
  - `apps/cli/src/tui/views/onboarding/screens.tsx` — login URL/code/help text
    marked `selectable`.
  - `@opentui/core@0.4.3` (pinned in `apps/cli/package.json`):
    `Selection` / `SelectionAnchor` and `Renderer.processSingleMouseEvent`,
    `startSelection`, `updateSelection`, `finishSelection`,
    `clearSelection`, `walkSelectableRenderables`, `TextBufferView` selection
    drawing and `getSelectedText`.

## Cline mechanics (reference, `@opentui/core@0.4.3`)

- **Enablement:** OpenTUI's built-in selection; renderer runs with
  `enableMouseMovement: true` (`index.tsx`).
- **What is selectable:** selection starts only when the mouse-down hit target
  is a renderable with `selectable` true and `shouldStartSelection` inside its
  bounds. In 0.4.3 `TextRenderable` / `TextBufferRenderable` defaults to
  `selectable: true`, so Cline's explicitly marked chat/tool/dialog/onboarding
  text is selectable; Box borders, spinner glyphs, robots/ASCII art and other
  non-text renderables are not. Cline explicitly passes `selectable` on
  transcript message text, markdown/`<code>` blocks, tool output text, error and
  status rows, approval parameters and onboarding URLs/code. (Because of the
  0.4.3 default, plain `<text>` chrome such as status/footer prompts is also
  technically selectable in Cline.)
- **Drag mapping:** mouse-down anchors `Selection` at the selectable renderable
  cell (anchor stored as renderable + relative cell); mouse-drag updates focus
  in global terminal cells; `walkSelectableRenderables` walks the selection
  container's children within the selection bounds and skips every renderable
  whose `selectable` is false. Dragging over non-selectable chrome therefore
  skips it and cannot anchor there. Wrapped lines are separate visual rows and
  scroll offsets are the renderables' current viewport positions.
- **Copy trigger:** mouse release (`finishSelection`) emits `"selection"`;
  `root.tsx` handles it via `createSelectionCopyHandler`. Cline does **not**
  bind Ctrl+C to copy the mouse selection.
- **Clipboard format:** `Selection.getSelectedText()` collects selected
  renderables, sorts by screen `y` then `x`, concatenates same-row segments and
  joins rows with `\n` (no trailing newline). Text is passed unchanged to OSC 52
  and the native clipboard commands (UTF-8, no latin1 round-trip).
- **Highlight style:** Cline does not set renderer selection colors; OpenTUI's
  default draws selected cells with inverted colors (`selectionBg = cell fg`,
  `selectionFg = default bg or black`).
- **Clear behavior:** OpenTUI clears the current selection on a new left
  mouse-down elsewhere unless the target prevents default; starting a new
  selection replaces it; Esc/new output are not explicitly cleared by Cline
  itself. Cline 0.4.3 has no double-click word / triple-click line selection
  and no drag auto-scroll in `Selection`.
- **Cline `@opentui/core@0.4.3` matrix:**

| UI element | Selectable in Cline source? | Copy trigger |
| --- | --- | --- |
| Chat user / submitted message | Yes (explicit `selectable`) | Mouse-up selection event |
| Assistant markdown / headings / lists / tables / code | Yes (markdown/code renderables; `<code selectable>`) | Mouse-up selection event |
| Reasoning body / thinking collapsed line | Yes (`selectable`) | Mouse-up selection event |
| Tool call row (label + args) | Yes (`selectable`) | Mouse-up selection event |
| Tool output text (collapsed + expanded code) | Yes (`selectable`) | Mouse-up selection event |
| Error / status / team / media text | Yes (`selectable`) | Mouse-up selection event |
| Approval question + parameter text | Yes (`selectable`) | Mouse-up selection event |
| Approval choice buttons | Default text selectable in 0.4.3; no explicit flag | Mouse-up selection event |
| Input box border | No (Box border) | — |
| Input textarea text | Editor renderable (`selectable: true`) with internal selection | Mouse-up selection event / editor |
| Input prompt glyph, footer/status text | Default text selectable in 0.4.3; not explicitly marked | Mouse-up selection event |
| Slash/autocomplete palette rows | Default text selectable in 0.4.3; not explicitly marked | Mouse-up selection event |
| Onboarding URL / code / login text | Yes (`selectable`) | Mouse-up selection event |
| Spinner glyph, robot/ASCII art, box borders/rules | No (non-text renderables or border cells) | — |

## OrdoDev OpenTUI match (`v0.20.3`, `@opentui/core@0.9.19`)

The task brief defines a **content-only selectable layer** (narrower than
Cline 0.4.3's default-selectable `<text>` chrome): transcript message text,
markdown/code blocks and tool output text are selectable; UI chrome is not.
Mechanics (anchor on mouse-down, drag across rows, skip non-selectable, copy on
mouse-up, inverted-cell highlight, `\n` joined payload with no trailing newline,
empty selection ignored) are the same OpenTUI selection pipeline Cline uses.

| UI element | OrdoDev selectable? | Implementation | Copy trigger |
| --- | --- | --- | --- |
| Transcript user / assistant / error / system / help content | Yes | `EntryView` -> `StyledLines` (`opentui/src/Segments.tsx`); `renderEntryLines` | Mouse-up |
| Markdown/table/code content rows | Yes | `src/ui/entryLines.ts` (table cells, code rows) | Mouse-up |
| Code/table top/bottom border rows, horizontal rules, card borders | **No** | `StyledLine.selectable = false` in `entryLines.ts` | — |
| Tool header + tool result/diff/todo text | Yes | `renderTool` lines | Mouse-up |
| Hidden-output affordance (`▸ N lines hidden` / `▾ hide`) | **No** (interactive control, keeps click-to-expand) | `StyledLine.interactive = true` + `selectable: false` | — |
| Reasoning spinner/timer header and collapsed meta | **No** | `renderReasoning*` marks header `selectable: false` | — |
| Reasoning body / thought text | Yes | body lines default selectable | Mouse-up |
| Compaction divider rule line | **No** | `renderSystemEntry` marks `selectable: false` | — |
| Launch mascot art, brand, tagline, welcome, chips | **No** | `LaunchView` `selectable={false}` | — |
| Welcome/login screen + footer | **No** | `WelcomeApp` `selectable={false}` | — |
| Footer status/hints/activity spinner+timer | **No** | `Footer.tsx` text `selectable={false}` | — |
| Input prompt, caret, placeholder, borders, overflow/notice rows | **No** | `InputBar.tsx` text `selectable={false}` | — |
| Approval overlay (question, target, buttons, hints) | **No** | `ApprovalPanel.tsx` `selectable={false}` | — |
| Slash palette / mention popup / session picker / logout confirm | **No** | `CommandPalette.tsx`, `MentionPopup.tsx`, `SessionPicker.tsx`, `RealApp.tsx` | — |
| Todo panel | **No** | `TodoPanel.tsx` `StyledLines selectable={false}` | — |
| Queue/steering/toast/update-notice rows | **No** | `RealApp.tsx` text `selectable={false}` | — |

Wiring:

- `opentui/src/selectionCopy.ts` — Cline-style copy handler
  (`createSelectionCopyHandler`): empty selection ignored, previous fallback
  aborted via `AbortController`, generation guard suppresses stale toasts,
  OSC 52 attempted first, system clipboard also attempted
  (`copyTextToSystemClipboard` reuses the UTF-8/UTF-16LE clipboard command
  picker), toast `Copied to clipboard` / `Unable to copy selection`.
- `opentui/src/RealApp.tsx` — subscribes to `CliRenderEvents.SELECTION`; copy
  happens on mouse-up. Clears selection on Esc (`renderer.clearSelection()`),
  on new transcript/local-output entry (not while dragging), and OpenTUI
  clears on a left mouse-down elsewhere; selection is not cleared by streaming
  deltas inside the same entry. `Ctrl+C Ctrl+C` (quit) and `Esc Esc` (interrupt,
  1 s window) are unchanged because copying is mouse-up driven, never Ctrl+C.
- Highlight uses OpenTUI's default inverted cells (no `selectionBg` override),
  matching Cline; the ANSI capture `selection-highlight.ans` shows `48;2;...`
  background selection cells.
- Exact payload: native `Selection.getSelectedText()` joins visual rows with
  `\n`, no trailing newline; Unicode (Arabic shaped display cells, emoji,
  box-drawing) is copied byte-for-byte as UTF-8. Clipboard tests and e2e drags
  assert exact payloads including Arabic + emoji + multi-line.

## Tests and evidence

- Unit (`tests/opentui.mouseSelection.test.ts`):
  - selectable vs non-selectable policy (assistant content/table cells/code
    rows selectable; code/table/card borders, horizontal rules, tool
    affordances, reasoning timer header non-selectable);
  - copy handler (empty ignored, OSC 52 + system clipboard, fallback toast,
    abort previous in-flight, stale toast suppression, dispose, SSH skip);
  - payload formatting via the same `Selection` class (row order, same-row
    segment order, Unicode, no trailing newline, empty selection).
- PTY/tmux e2e (`scripts/e2e-opentui.sh`, sections 2l–2q):
  - exact drag copy (`SELECT_CODE_VALUE`), no copy mid-drag (copy on mouse-up),
    inverted-cell highlight (`selection-highlight.ans`), single click empty
    selection no crash;
  - click elsewhere, Esc, and new output clear the highlight;
  - non-selectable code border, input prompt/border, footer, slash palette and
    approval overlay buttons produce no clipboard payload;
  - wrapped multi-line drag exact payload (`selection-wrap-expected.txt`);
  - Arabic + emoji exact payload (`selection-arabic-expected.txt`);
  - scrolling up a long transcript and selecting mapped rows;
  - resize 80×24 → 50×20: wrapped-line and code-row exact payloads;
  - clamp past terminal edges without copying chrome;
  - selecting visible streamed assistant text mid-stream.
- Captured selection frames: `docs/opentui-frames/selection/`
  (`selection-highlight.ans`, `selection-wrap-expected.txt`,
  `selection-arabic-expected.txt`, `selection-resize-wrap-expected.txt`,
  `selection-clamp-expected.txt`, `selection-streaming-80x24.txt`,
  `selection-after-click.ans` / `selection-after-esc.ans` /
  `selection-after-new-output.ans`).

## Intentional differences from Cline

- **Chrome opt-out:** Cline pins 0.4.3 where `TextRenderable` defaults
  `selectable: true`; OrdoDev explicitly sets `selectable={false}` on chrome
  (footer, prompts, input, overlays, palette, todo, launch art) per the task
  brief so only transcript content is selectable.
- **Input text:** OrdoDev's custom composer is not mouse-selectable (keyboard
  selection/editing remains); Cline uses OpenTUI `<textarea>` with internal
  selection.
- **Overlay/onboarding text:** Cline marks some approval/dialog/onboarding text
  selectable; OrdoDev keeps overlays, approval panel and welcome screen as
  non-selectable chrome per the brief.
- **Clear additions:** OrdoDev explicitly clears selection on Esc and on new
  transcript/local-output entry; Cline 0.4.3 relies only on click/new-selection
  and does not explicitly clear on Esc/new output.
- **Newer core features:** `@opentui/core@0.9.19` adds double-click word and
  triple-click line selection (`Selection.behavior`) and ScrollBox drag
  auto-scroll; 0.4.3 does not have them. They are kept as an enhancement.
- **Remote fallback env:** OrdoDev uses `ORDODEV_CLIPBOARD_FALLBACK_REMOTE=1`
  (Cline uses `CLINE_CLIPBOARD_FALLBACK_REMOTE=1`).
