# OrdoDev Security Notes

## Local state layout

Everything lives under `~/.ordodev/` (override with `ORDODEV_HOME`). The home directory is created with mode `0700`.

| Path | Mode | Contents |
| --- | --- | --- |
| `config.json` | default | Non-secret config such as `apiBase` |
| `credentials.json` | `0600` | Fallback token store when no OS keychain is available |
| `device.key` | `0600` | Fallback 32-byte session data key when no OS keychain is available |
| `sessions/<id>.enc` | `0600` | Encrypted session records |
| `history.json` | default | Per-session input history (plain text, capped; never contains tokens or secrets) |

Directories are sorted/created with `0700`; atomic writes use a temp file in the same directory followed by `rename()`.

## Token storage

Lookup order:

1. `ORDODEV_TOKEN` environment variable (override; never written to disk by the CLI).
2. OS keychain via optional `@napi-rs/keyring` (service `ordodev`, account `token`). The module is an optional dependency and loaded with dynamic `import()` in a `try/catch`; if it is missing, has no platform binary, or fails (e.g. headless Linux without a secret service), the CLI falls back silently.
3. `~/.ordodev/credentials.json` (`0600`), written atomically.

`ordo logout` (and `/logout` in the REPL, after confirmation) calls `POST /dev/v1/auth/logout` (best effort) and deletes the token from both keychain and file.

The token is never printed by the CLI and is only sent in the `Authorization: Bearer ...` header to the configured API base.

## Session encryption

Every session is encrypted before it touches disk with AES-256-GCM using a random 32-byte data key. The data key is stored in the OS keychain (service `ordodev`, account `data-key`, base64). When the keychain is unavailable, a random key is written to `~/.ordodev/device.key` with mode `0600` using temp file + rename. Existing keys are reused; `device.key` may be raw 32 bytes or 64 hex characters.

### File format (`sessions/<id>.enc`)

```text
┌──────────┬─────────┬──────────┬────────────┬─────────────────────┬────────────┐
│ "ODVS"   │ version │ reserved │ nonce      │ ciphertext          │ GCM tag    │
│ 4 bytes  │ 1 byte  │ 1 byte   │ 12 bytes   │ N bytes             │ 16 bytes   │
└──────────┴─────────┴──────────┴────────────┴─────────────────────┴────────────┘
^           ^         ^          ^                                   ^
offset 0    4         5          6                                   len-16
```

- Magic header: ASCII `ODVS`.
- Version: `1`. Reserved byte: `0`.
- Nonce: fresh random 12 bytes **per write** (never reused), using Node `crypto.randomBytes(12)`.
- AAD (additional authenticated data): the first 6 header bytes (`magic || version || reserved`), so header tampering is authenticated.
- Ciphertext: AES-256-GCM encryption of the UTF-8 JSON session record.
- Tag: 16-byte GCM authentication tag appended at the end.
- Plaintext JSON record: `id`, `cwd`, `title` (first user message line clipped to 60 chars), `createdAt`, `updatedAt`, `messages` (only `user`/`assistant`/`tool` — there is no system prompt client-side), and cumulative token/cost usage.

Decryption failures (wrong key, tampered bytes, truncated file, wrong magic, unsupported version, invalid JSON) throw a clear `SessionStoreError`. The CLI reports the error and never crashes or emits a stack trace (unless `ORDODEV_DEBUG=1`). Session ids are validated against `[A-Za-z0-9_-]{1,128}` before building file paths.

## Input history

`~/.ordodev/history.json` stores recent submitted input lines keyed by session id (plain JSON,
newline-delimited strings, capped per session and by number of sessions). It is intentionally not
encrypted and is **not** a secret: the UI never writes tokens, credentials, or server responses to
it. Deleting the file only resets Up/Down input recall.

## Tool confinement

Every tool that touches a path resolves it inside the session `cwd`:

1. Lexical containment check (rejects `..`, absolute paths outside, or paths resolving outside).
2. `realpath` containment check against the real `cwd`.
3. For not-yet-existing targets, the nearest existing ancestor is resolved; broken symlinks are refused so a symlink cannot point outside to a file that does not exist yet.

Symlink escapes (existing or broken) and `..` escapes are refused. `read` tools are auto-approved. `write` and `exec` tools require explicit approval in interactive mode (`[y] once`, `[a] always for this session`, `[n] deny`). `--yolo` auto-approves everything and prints a warning. Non-interactive `-p` mode denies `write`/`exec` by default unless `--yolo` or `--approve <permissions>` is supplied. A denial becomes an `error: ...` tool result and the session continues.

`run_command` resolves the platform shell (`cmd.exe` on Windows, `$SHELL`/`/bin/sh` with `/bin/bash` fallback on POSIX, explicit `ORDODEV_SHELL` override), runs in the session cwd, caps collected output (200 KB), and on timeout/abort kills the process tree (`taskkill /T /F /PID` on Windows, process-group `SIGKILL` on POSIX) so child processes do not leak.

## Server-side secrets

The hidden system prompt, provider API keys, wallet/billing logic, tool definitions, and conversation archive live only on the Ordo server. The CLI sends full message history but no `tools` field or tool schemas, and never receives or prints a system prompt. Oversized tool output is written to an `ordodev-output-<callId>.txt` temp file under the OS temp dir and removed best-effort at session end. Server error messages are surfaced as user-facing text; stack traces are hidden unless `ORDODEV_DEBUG=1`.
