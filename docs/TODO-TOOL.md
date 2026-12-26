# Todo tool (`todowrite` / `todoread`)

OrdoDev `v0.20.3` adds a session-scoped todo list tool modelled on OpenCode's
`todowrite`. The implementation keeps OpenCode's current tool id, schema and
description verbatim so models behave the same, while adapting storage, UI and
reminders to OrdoDev's server-owned tool architecture.

## OpenCode research (sources examined)

Reference repository: [`sst/opencode`](https://github.com/sst/opencode), cloned
read-only into a scratch directory and inspected at:

- **HEAD commit:** `48471e4970c477bcf9774dc006764efb05b7bf47` (2026-12-26,
  `package.json` version `2.6.7`, MIT licence).
- Files examined (paths relative to the OpenCode repo):
  - `packages/core/src/tool/plugin/todo.ts` — tool id `todowrite`, `Info`
    schema (`content`, `status`), `Input`, `Output`, `summarize`, permission
    assertion and the `experimental.todo` flag gate.
  - `packages/core/src/tool/todowrite.txt` — exact model-facing description.
  - `packages/core/test/tool-todo.test.ts` — registration/schema/summary
    expectations.
  - `packages/schema/src/config/flag.ts` — `todo` is opt-in only (`OPENCODE_FLAGS=todo`
    or `experimental.todo: true`).
  - `packages/tui/src/util/todo.ts` — `TodoStatus`, `parseTodos`, `todoMarker`,
    `sessionTodos` (latest completed `todowrite` call in the session messages).
  - `packages/tui/src/component/todo-item.tsx` — status colours and strike style.
  - `packages/tui/src/feature-plugins/sidebar/todo.tsx` — pinned sidebar panel,
    collapse/expand for lists > 2, remaining count.
  - `packages/tui/src/routes/session/index.tsx` (`TodoWrite`) and
    `packages/tui/src/mini/tool.ts` / `scrollback.writer.tsx` — inline/block list
    rendering and markers.
  - `packages/core/src/database/migration/20260127222353_familiar_lady_ursula.ts`
    — legacy `todo` table (with `priority`), retained in migrations but not used
    by the current tool.
- **Historic comparison** (fetched from tags, for compatibility notes):
  - `v1.4.12`: `packages/opencode/src/tool/todo.ts` — `todowrite` only,
    `Todo.Info` had `content`, `status`, `priority` (no `id`); stored in SQLite
    `TodoTable`; description was the long 167-line prompt; `ctx.ask({ permission:
    "todowrite", patterns: ["*"], always: ["*"] })`.
  - `v0.15.31`: `packages/opencode/src/tool/todo.ts` — both `todowrite` and
    `todoread`; `Todo.Info` had `content`, `status`, `priority`, `id`; stored at
    `Storage["todo", sessionID]`; `todoread` description `Use this tool to read
    your todo list`.
  - Searched `session/prompt.ts` in both historic tags for todo reminders/nags:
    none found. The current tree also has no reminder injection.

Licence: OpenCode is **MIT**. Only the tool description text, schema shape,
summary wording and marker semantics were adapted, with this attribution. No
unrelated OpenCode code was copied.

### Current OpenCode behaviour (parity baseline)

| Aspect | OpenCode `2.6.7` (commit `48471e4`) |
| --- | --- |
| Tool id | `todowrite` only (current); historic `v0.15` also had `todoread` |
| Input | `{ todos: Array<{ content: string; status: "pending" \| "in_progress" \| "completed" \| "cancelled" }> }` |
| Extra fields | Current schema has no `priority`/`id`/`ids`; historic versions had `priority` and sometimes `id` |
| Output | `content`: summary text from `summarize(todos)`; `output`/`metadata`: `{ todos }` |
| Summary | `Todos updated: 1/4 completed, 1 in progress, 1 pending, 1 cancelled. In progress: "Write tests"` / `Todos cleared` |
| Description | Exact 7-line text in `packages/core/src/tool/todowrite.txt` (quoted below) |
| Storage | Derived from the latest completed `todowrite` tool call input in session messages (`sessionTodos`); current tool also returns `metadata.todos`. Legacy `todo` SQLite table remains in migrations. |
| System prompt | No dedicated todo prompt injection or reminder logic in the current tree; description is the only guidance |
| Permission | `Permission.assert({ action: "todowrite", resources: ["*"], save: ["*"] })` (default permission policy falls back to ask unless allowed) |
| TUI | Per-message block list `# Todos` with `TodoItem` when completed non-empty; otherwise inline `Updating todos…` / `Cleared todos` / `Todo update failed`. Markers `[✓]`, `[•]`, `[ ]`, `[-]`; `in_progress` warning colour, cancelled struck-through/faint. Sidebar pinned `Todo` panel, collapsible for >2 items with `(N remaining)`; list derives from latest completed call. |

Exact OpenCode description (`packages/core/src/tool/todowrite.txt`):

```text
Create and update a todo list for the current session. The user sees it as your working plan.

Use it proactively when a task has 3 or more distinct steps, or when the user gives several tasks or asks for a todo list. Skip it for a single simple task or a purely conversational request. When in doubt, use it.

- Send the full list on every call; it replaces the previous one.
- Mark items `in_progress` when you start them and `completed` as soon as they're actually done.
- Only call it when the list changes.
```

## OrdoDev implementation

### Tools and schema

- `src/tools/impl/todo.ts`: `todowrite` and `todoread` tools.
  - `todowrite` validates the full list, stores it through the session-scoped
    `TodoAccess`, and returns OpenCode's summary string (`Todos cleared` or
    `Todos updated: …`).
  - Input validation (`src/core/todo.ts`) rejects non-arrays, missing/empty
    content, invalid statuses with the exact enum in the message, invalid
    optional priorities, and duplicate `id`s with a model-readable `ToolError`
    (executor turns it into `error: …`, no crash). The advertised schema stays
    the current OpenCode schema (`content`/`status`); optional legacy
    `priority`/`id` fields are accepted for old-prompt compatibility.
  - `todoread` (historic OpenCode compatibility) returns the current list as
    pretty JSON.
  - Both are registered in `src/tools/index.ts` and mapped to friendly labels
    `Tasks` in `src/ui/toolFormat.ts`; internal ids never appear in the UI.
- `src/tools/modelDefinitions.ts` holds the exact OpenCode description and
  schema mirror (`modelToolDefinitions()`), kept **outside the bundled CLI** on
  purpose: the Ordo server owns and injects tool definitions
  (`docs/PROTOCOL.md`), and `scripts/check-dist.mjs` enforces that no tool
  schemas/descriptions ship in the obfuscated client bundle. Tests assert the
  registry exposes the descriptions/schema in this payload mirror.

### State and persistence

- `TodoItem` / `TodoStatus` / `TodoPriority` / `TodoAccess` live in
  `src/core/types.ts`. `SessionRecord.todos` persists the list in the encrypted
  session file; `AgentState.todos` exposes it to both UIs.
- `OrdoAgentController` loads `record.todos` (falling back to deriving the latest
  completed `todowrite` call from `record.messages`) and injects a
  `TodoAccess` into `runTurn` → tool context. Writes update the record, state
  (live UI re-render) and session save immediately. `newSession()` resets the
  list; sessions are isolated by their record.
- Daemon snapshots/patches carry `todos` (`src/daemon/core.ts` statePatch), and
  the daemon client initialises `todos: []` so attached clients render the live
  panel too.

### Reminders

OpenCode's current tree has no todo reminder. Because the OrdoDev task asked
for the gentle bounded reminder behaviour when the model forgets, `runTurn`
injects at most **one** synthetic user message per turn (default
`todoReminderLimit = 1`) when:

- the turn reaches `finish_reason: stop`, and
- `todowrite` was **not** called during the turn, and
- the session list still has `pending` or `in_progress` items.

The message starts with `<system-reminder>\nYou have unfinished todos` and lists
only unfinished items, asking the model to update the list with `todowrite` and
finish only when tasks are completed/cancelled. It cannot loop forever because
the counter is bounded per turn. Synthetic reminders are filtered out of
reconstructed UI transcripts (`isTodoReminderMessage`), but remain in the model
history sent to the server.

### UI

- Shared renderer `renderTodoPanelLines()` in `src/ui/entryLines.ts` produces
  RTL-aware lines through the existing bidi pipeline: `Tasks` header, progress
  summary or `(N remaining)` when collapsed, status glyphs `[✓] [•] [ ] [-]`,
  warning colour for `in_progress`, muted for pending/completed, struck/faint
  for `cancelled`, and ASCII markers under `ORDODEV_ASCII`.
- **OpenTUI:** pinned `TodoPanel` above the input bar in chat/home views
  (`opentui/src/components/TodoPanel.tsx` / `RealApp.tsx`), compact max items by
  terminal height, click-to-collapse for >2 items, updates live as `todowrite`
  runs. Transcript tool rows render as `✓ Tasks <summary>` with the item list,
  and `▸ N more tasks` / `▾ hide` expansion using existing Ctrl+O/click rules.
- **Ink fallback:** `src/ui/components/TodoPanel.tsx` renders the same lines; it
  is included in inline, sticky-footer and fullscreen layouts with height-aware
  budgets, and transcript rows use the same `Tasks` label/list.
- Captured frames: `docs/opentui-frames/todo-80x24.txt`,
  `docs/opentui-frames/todo-live-80x24.txt`, `docs/opentui-frames/todo-120x40.txt`.

### Intentional differences from OpenCode

1. **Permission:** OpenCode runs `todowrite` through its `todowrite` permission
   gate; OrdoDev registers it as `read` permission because it only mutates
   session-local todo state (no filesystem/process side effects), avoiding an
   approval prompt on every plan update. It still flows through the normal tool
   scheduler/executor (`ok:` / `error:` results).
2. **Storage:** OrdoDev persists `todos` on `SessionRecord` in addition to
   deriving from history; OpenCode's current UI derives from the latest tool
   call. Fallback derivation on load keeps old records readable.
3. **`todoread`:** kept as a compatibility tool (`Use this tool to read your
   todo list`) because historic OpenCode exposed it; the current OpenCode only
   advertises `todowrite`. The current description/schema matches verbatim.
4. **Schema extras:** the advertised input schema mirrors current OpenCode
   (`content`, `status`). Optional legacy `priority`/`id` fields are accepted by
   validation (including duplicate-id rejection) but not required.
5. **Reminders:** added locally as a bounded, transcript-hidden reminder (current
   OpenCode has none, historic OpenCode had none in its prompt path).
6. **Server-owned definitions:** `docs/PROTOCOL.md` states the CLI never sends
   `tools` or a system prompt; the Ordo server injects them. The CLI exposes the
   canonical definitions via `src/tools/modelDefinitions.ts` for server sync and
   tests rather than putting schemas into the client bundle/chat payload.

## Tests

- `tests/todoTool.test.ts` — description parity exact string, schema snapshot,
  validation (status/content/duplicate id/priority), create/update/reorder/
  complete/cancel execution, summary parity, session persistence/reload,
  session isolation, bounded reminders, registry/model payload mirror.
- `tests/todoView.test.tsx` — panel markers/colours/strike/RTL/resize/collapse,
  transcript Tasks row expand/collapse, humanized internal ids, Ink component
  frames.
- `tests/opentui.toolLabels.test.ts` — `todowrite`/`todoread` → `Tasks`, no
  internal ids.
- `tests/opentui/e2e.test.ts` + `scripts/e2e-opentui.sh` — real PTY/tmux
  OpenTUI captures `todo-80x24.txt`, `todo-live-80x24.txt`, `todo-120x40.txt`
  (statuses, live update, wide layout, no internal ids).
- `npm run test:opentui`, `npm run e2e:opentui`, root `npm test`, both
  `tsc --noEmit`, `npm run build`, `npm pack --dry-run`.
