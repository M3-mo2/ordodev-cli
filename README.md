# OrdoDev CLI

Interactive terminal agent for [Ordo](https://t.me/OrdoBot) — Claude-Code-style full-screen REPL with a stable streaming transcript, slash-command palette, markdown rendering, mini diffs, client-side tools, approvals, and encrypted local sessions.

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
| `ordo` | Interactive full-screen REPL (Ink + alternate screen): fixed header, scrollable transcript viewport, pinned input, status/spinner line |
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

### Interactive UI

```text
 OrdoDev 0.2.0 · ~/projects/app · claude-sonnet · sess-1a2b3c4d              $12.34
 ❯ refactor the greeting helper and run the tests
 ⏺ I'll update `src/greet.ts` and run the test suite.
   ✓ read_file src/greet.ts
   ✓ edit_file src/greet.ts
     - export function greet(name) {
     + export function greet(name: string): string {
   ✓ run_command "npm test"  … +42 lines
 ✻ Thought (3s · 1.2k tokens)
   (collapsed; Ctrl+O expands reasoning and tool results)

 ❯ █
 ✻ Thinking… (7s · ↑ 1.2k ↓ 340)
 ? help · / commands · Esc interrupt · Ctrl+C twice to quit
```

The app owns the alternate screen buffer (`\x1b[?1049h`) and restores the cursor/screen on every
exit path (Ctrl+C twice, `/quit`, SIGINT/SIGTERM, process exit). Non-TTY/`-p` output stays plain.
Finalized entries are memoized and rendered once (Ink `<Static>` in inline mode; a fixed-height
viewport in full-screen mode), live deltas are coalesced (~40ms), and only the live tail re-renders.

#### Keymap

| Key | Action |
| --- | --- |
| `Enter` | Send prompt; run highlighted slash command |
| `\` + `Enter`, `Ctrl+J` | Insert a newline (multi-line input) |
| `/` | Open the slash-command palette (type to filter, descriptions shown) |
| `Tab` | Complete the selected slash command |
| `↑` / `↓` | Move palette/picker selection; input history (or lines in multi-line text) |
| `←` / `→`, `Home`/`End` (`Ctrl+A`/`Ctrl+E`) | Move the input cursor |
| `Backspace` / `Delete` | Edit text before/after the cursor |
| `PgUp`/`PgDn`, `Ctrl+U`/`Ctrl+D` | Scroll the transcript viewport; `Esc` jumps back to follow |
| `Ctrl+O` | Toggle expanded reasoning and tool results |
| `Esc` | Close palette/picker/confirm, jump to bottom, or interrupt the current turn |
| `Ctrl+C` | Once: interrupt active turn (or arm quit); twice: quit cleanly |
| `y` / `a` / `n` (or arrows + `Enter`) | Approval panel: allow once / always this session / deny |

#### Slash commands

| Command | Behavior |
| --- | --- |
| `/help` | List slash commands and keybindings |
| `/sessions` | List local sessions with an interactive picker (↑/↓ + Enter to resume, Esc to cancel) |
| `/resume [id]` | Resume by id, or open the picker when no id is given |
| `/new` | Start a fresh session and clear the transcript (same as `ordo new`) |
| `/clear` | Clear the visible transcript without ending the session; new messages continue in the same session |
| `/model` | Show the model in use (read-only) |
| `/whoami` | Show the signed-in user and balance (same as `ordo whoami`) |
| `/logout` | Confirm, revoke + delete credentials, and print the login hint |
| `/config [key value]` | Show or set config keys (`/config`, `/config get k`, `/config set k v`, or `/config k v`) |
| `/quit`, `/exit` | Exit cleanly and restore the terminal |

Any unknown `/foo` shows `Unknown command: /foo — type /help`; a line starting with `/` is never
sent to the model. Input history is persisted per session in `~/.ordodev/history.json` (capped,
plain text, never contains tokens). Colours respect `NO_COLOR` and degrade to no-colour output on
non-TTY; set `ORDODEV_ASCII=1` for ASCII glyphs/spinner on limited terminals (Windows `cmd.exe`,
PowerShell) and `ORDODEV_NO_ALT_SCREEN=1` to use inline `<Static>` scrollback mode.

Environment variables (state/API reads live in `src/config/`): `ORDODEV_HOME` (state dir, default `~/.ordodev`), `ORDODEV_API_BASE`, `ORDODEV_TOKEN` (overrides stored token), `ORDODEV_DEBUG=1` (show stack traces), `ORDODEV_ASCII=1` (ASCII glyphs/spinner), `ORDODEV_NO_ALT_SCREEN=1` (inline scrollback mode), `NO_COLOR=1` (disable colours).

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
- `~/.ordodev/history.json` — per-session input history (capped; not secret).
- `src/ui/` — Ink/React full-screen app (`app.tsx`), components (`components/*`), pure helpers (`layout.ts`, `markdown.ts`, `diff.ts`, `spinner.ts`, `inputModel.ts`, `theme.ts`, `palette.tsx`), and terminal/alt-screen handling (`render.tsx`, `terminal.ts`).
- `src/cli/slashCommands.ts` + `src/cli/commands/` — pure slash registry/parse/match, shared handlers used by subcommands and REPL, and the `CommandDispatcher` implementation.
- `src/config/` — paths/config/env in one place.

Adding a tool: create `src/tools/impl/my_tool.ts` exporting a `Tool` object, import it in `src/tools/index.ts` and add it to `ALL_TOOLS`. No engine/UI changes.

Full docs:

- [docs/PROTOCOL.md](docs/PROTOCOL.md) — server/CLI wire contract (auth, `/chat` SSE, turn loop)
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — layers, folders, extending with tools/UIs/endpoints
- [docs/SECURITY.md](docs/SECURITY.md) — encryption format, key/token storage, path confinement, history file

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
