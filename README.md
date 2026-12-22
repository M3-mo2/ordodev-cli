# OrdoDev CLI

Interactive terminal agent for [Ordo](https://t.me/OrdoBot) — Claude-Code/Codex-style REPL with streaming transcript, client-side tools, approvals, and encrypted local sessions.

- **Server is the brain**: hidden system prompt, provider keys, billing/wallet live on the Ordo server.
- **CLI is the hands**: terminal UI, local conversation, and tool execution inside your project directory.
- Installs from npm with three command aliases: **`ordo`**, **`ordodev`**, **`od`**.

## Install

```bash
npm i -g ordodev
```

Requires Node.js >= 20. `@napi-rs/keyring` is an optional dependency: if the native OS keychain is unavailable the CLI falls back to `~/.ordodev/credentials.json` (mode `600`) automatically.

## Quick start

```bash
ordo login     # opens a Telegram deep link; press Start in the bot
ordo           # interactive REPL in the current directory
```

Or run a one-shot prompt for scripts:

```bash
ordo -p "summarize README.md"
```

First run without credentials prints a friendly message asking you to run `ordo login`.

## Commands

| Command | Description |
| --- | --- |
| `ordo` | Interactive REPL (Ink): banner, session id/cwd, streaming transcript, tool cards, approval prompts, status bar (`model · balance · tokens`) |
| `ordo -p "prompt"` / `ordo --print "prompt"` | Non-interactive one-shot turn loop; prints final assistant text, exits `0`/`1` |
| `ordo login` | Device flow: calls `/auth/device`, shows link + code, polls `/auth/token` every 2s until authorized or expired (10 min), stores token |
| `ordo logout` | Revokes token on server and deletes it locally |
| `ordo whoami` | Shows signed-in user and balance |
| `ordo sessions` | Lists locally stored sessions (id, title, updated, message count) |
| `ordo resume [id]` | Opens a stored session interactively (no id = most recent) |
| `ordo new` | Starts a fresh interactive session |
| `ordo config [get <key> \| set <key> <value>]` | Reads/writes `~/.ordodev/config.json` |
| `ordo --version` | Prints version |
| `ordo --help` | Prints help |

Flags:

- `--yolo` — auto-approve all `write`/`exec` tools and print a one-line warning at start.
- `--approve read,write` — auto-approve listed permission classes (useful with `-p`; non-interactive mode denies `write`/`exec` by default).

Interactive keys: `Enter` submit, `Ctrl+C` interrupts the current turn (press twice to exit), `Esc` also interrupts; while approving press `y` once, `a` always for this session, or `n` deny.

Environment variables (all read in `src/config/`): `ORDODEV_HOME` (state dir, default `~/.ordodev`), `ORDODEV_API_BASE` (default `http://127.0.0.1:8080`), `ORDODEV_TOKEN` (overrides stored token), `ORDODEV_DEBUG=1` (show stack traces).

## Tools

Tools are client-executed and confined to the session working directory. Every result is capped and prefixed with `ok:` or `error:`.

| Tool | Permission | Arguments | Behavior |
| --- | --- | --- | --- |
| `read_file` | read | `path, offset?, limit?` | Line-numbered UTF-8 output; caps at 400 lines / 40k chars and says when clipped |
| `list_files` | read | `path?, depth?` | Recursive listing; skips `.git`, `node_modules`, `dist`, `.next`, `__pycache__`, `.venv` |
| `grep` | read | `pattern, path?, glob?` | Uses `rg` when available on PATH, otherwise built-in Node search; caps results |
| `write_file` | write | `path, content` | Creates parent directories; refuses escapes |
| `edit_file` | write | `path, old_string, new_string, replace_all?` | Exact match; clear error on 0 or multiple matches unless `replace_all` |
| `run_command` | exec | `command, timeout_s?` | Runs `sh -c` in cwd; collects stdout/stderr (cap 200k); default timeout 120s; kills process tree on timeout |

Paths are checked lexically and with `realpath` against the session `cwd`; `..` and symlink escapes (including broken symlinks) are refused.

## Security notes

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
- `src/engine/` — turn loop, approval policy, `OrdoAgentController` state/event stream consumed by UIs.
- `src/tools/` — single registry `src/tools/index.ts` + one file per tool in `src/tools/impl/`.
- `src/session/`, `src/credentials/`, `src/server/` — concrete external sides behind core interfaces.
- `src/ui/` — Ink/React components and hooks; no business logic.
- `src/config/` — paths/config/env in one place.

Adding a tool: create `src/tools/impl/my_tool.ts` exporting a `Tool` object, import it in `src/tools/index.ts` and add it to `ALL_TOOLS`. No engine/UI changes.

Full docs:

- [docs/PROTOCOL.md](docs/PROTOCOL.md) — server/CLI wire contract (auth, `/chat` SSE, turn loop)
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — layers, folders, extending with tools/UIs/endpoints
- [docs/SECURITY.md](docs/SECURITY.md) — encryption format, key/token storage, path confinement

## Development

```bash
npm install
npm test          # vitest, all fakes/temp dirs + local mock server
npm run build     # dist/main.js with shebang; package bin aliases ordo/ordodev/od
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
