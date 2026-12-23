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
| `src/ui/` | Ink/React full-screen app, components, pure helpers (`layout`, `markdown`, `diff`, `spinner`, `inputModel`, `theme`), terminal/alt-screen handling |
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

```text
src/ui/
  render.tsx          Ink render + alt-screen enter/restore on exit/SIGINT/SIGTERM/process exit
  terminal.ts         ANSI sequences ([?1049h, cursor show/hide) + restore helper
  app.tsx             full-screen frame: header / scrollable transcript / overlay / input / status
  useAgentState.ts    subscribe to AgentController, coalesce streaming deltas (~40ms)
  useTerminalInput.ts raw key parser (escape sequences, paste normalization, Ctrl keys)
  useTerminalSize.ts  stdout resize-aware columns/rows
  layout.ts           pure truncation, header fit, viewport slice, resize layout math
  inputModel.ts       pure cursor editing, multiline, continuation, history navigation
  markdown.ts         pure markdown block/inline tokenizer + code tokenizer
  diff.ts             pure mini-diff builder for write_file/edit_file
  spinner.ts          braille spinner + elapsed/token formatting
  toolFormat.ts       compact tool argument/result formatting
  palette.tsx         slash-command palette popup + selection helpers
  theme.ts            NO_COLOR / ORDODEV_ASCII glyphs and colour gating
  components/         Header, EntryView, Markdown, DiffView, InputBox, ApprovalPanel,
                      SessionPicker, StatusBar/ConfirmLogoutPanel
```

Flicker/jump prevention: the full-screen app owns a fixed height frame (`rows`), the transcript
viewport gets the remaining height (`computeLayout`), and overlay panels shrink the viewport rather
than moving the pinned input. Finalized entries are memoized (`React.memo`) and never re-render per
token; only the live tail changes, and deltas are coalesced by `useAgentState` before reaching React
(Ink also throttles its own render at ~32ms). In inline mode (`ORDODEV_NO_ALT_SCREEN=1` or no TTY)
finalized entries are written once through Ink `<Static>`; in full-screen mode the viewport gives
PgUp/PgDn/Ctrl+U/D scrolling with follow-at-bottom. Non-TTY/`-p` output remains plain.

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
