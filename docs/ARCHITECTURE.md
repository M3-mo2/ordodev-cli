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
- `src/ui/` only sees `AgentController` (`getState`, `subscribe`, `submit`, `approve`, `interrupt`, `newSession`, `quit`) and `AgentState`/transcript types. Components contain presentation and key-forwarding only.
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
| `src/ui/` | Ink/React app, hooks, render entry point |
| `src/cli/` | Commander program, subcommands, one-shot mode |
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

## Adding a UI

Implement a new file under `src/ui/` (for example a plain readline UI) that:

1. Takes an `AgentController` created by the same `makeController` factory.
2. Renders `controller.getState()` and subscribes with `controller.subscribe(listener)`.
3. Calls `controller.submit(text)`, `controller.approve(id, 'once' | 'always' | 'deny')`, `controller.interrupt()`, `controller.newSession()`, and `controller.quit()`.

Then switch the import in `src/cli/interactive.ts` (or add a flag and choose there). The engine, tools, session store and server are unchanged. Because business logic lives in `OrdoAgentController`, tests and future web UIs can drive it directly.

## Adding a server endpoint

1. Add a method to the `ApiClient` interface in `src/core/interfaces.ts`.
2. Implement it in `src/server/httpApiClient.ts` using the shared `request()`/`raiseHttpError()` helpers.
3. Add a fake implementation to `tests/helpers/fakes.ts`.
4. Document the wire contract in `docs/PROTOCOL.md` and cover success/error paths in tests.

Only `src/main.ts` constructs `HttpApiClient`, so alternate transports (WebSocket, in-process) can be swapped there.
