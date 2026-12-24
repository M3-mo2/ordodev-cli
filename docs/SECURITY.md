# OrdoDev Security Notes

## Local state layout

Everything lives under `~/.ordodev/` (override with `ORDODEV_HOME`). The home directory is created with mode `0700`.

| Path | Mode | Contents |
| --- | --- | --- |
| `config.json` | default | Non-secret config such as theme and server endpoint override (never printed) |
| `credentials.json` | `0600` | AES-256-GCM encrypted token + `device_id` + `device_secret` fallback when no OS keychain is available (magic `ODVC`) |
| `device.key` | `0600` | Fallback 32-byte session data key when no OS keychain is available |
| `sessions/<id>.enc` | `0600` | Encrypted session records |
| `history.json` | default | Per-session input history (plain text, capped; never contains tokens or secrets) |

Directories are sorted/created with `0700`; atomic writes use a temp file in the same directory followed by `rename()`.

## Token storage

Lookup order:

1. `ORDODEV_TOKEN` environment variable (override; never written to disk by the CLI).
2. OS keychain via optional `@napi-rs/keyring` (service `ordodev`, accounts `token`, `device-id`, `device-secret`). The module is an optional dependency and loaded with dynamic `import()` in a `try/catch`; if it is missing, has no platform binary, Termux has no libsecret, or it fails, the CLI falls back silently.
3. `~/.ordodev/credentials.json` (`0600`), written atomically. Token and device credentials are encrypted with AES-256-GCM using the same 32-byte data key as sessions (OS keychain `data-key` or `~/.ordodev/device.key`, mode `0600`). Format: `ODVC` (4) | version 1 (1) | reserved 0 (1) | nonce (12) | ciphertext | GCM tag (16); header is AAD. Legacy plaintext `credentials.json` files are read once for migration and rewritten encrypted on the next login/token write. Plaintext token/device secret never appear on disk.

`ordo logout` (and `/logout` in the REPL, after confirmation) calls `POST /dev/v1/auth/logout` (best effort) and deletes the token **and** device id/secret from both keychain and file.

The token is never printed by the CLI and is only sent in the `Authorization: Bearer ...` header to the configured API base. Logs, CLI error output and debug stack traces pass through secret redaction (`src/core/redact.ts`): bearer tokens, `token`/`device_secret`/`authorization` key/value pairs and JSON fields are replaced with `[REDACTED]`; callers may also supply known secret strings.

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

## Signed requests (device binding)

Every authenticated request after login is signed in a single place
(`src/server/httpApiClient.ts` + `src/server/requestSignature.ts`). Bootstrap
endpoints `POST /dev/v1/auth/device` and `POST /dev/v1/auth/token` are the only
unsigned calls. Login stores the server-issued `device_id` and `device_secret`
(base64url, 32 random bytes) encrypted; if an old token has no device secret the
CLI reports `missing_device_secret` and asks the user to run `ordo login` again.

Headers on every signed request (`/dev/v1/me`, `/dev/v1/chat` SSE initial POST,
`/dev/v1/auth/logout`, and every other authenticated endpoint):

- `X-Ordo-Device: <device_id>`
- `X-Ordo-Timestamp: <unix seconds>`
- `X-Ordo-Nonce: <random 16-byte hex>`
- `X-Ordo-Signature: hex(HMAC-SHA256(device_secret, canonical))`
- `X-Ordo-Client-Version: <CLI version>`
- `X-Ordo-Build-Hash: <build hash>` (informational integrity marker)

Canonical string:

```text
METHOD + "\n" + PATH + "\n" + lowercase_hex(sha256(exact_request_body_bytes)) + "\n" + TIMESTAMP + "\n" + NONCE
```

`PATH` is the URL pathname only (no query/host). GET/no-body requests hash the
empty byte string
`e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`.
`device_secret` is used as UTF-8 bytes of the issued string (matching the shared
test vector: secret `test-secret`, `POST /dev/v1/chat`, body `{"a":1}`, timestamp
`1700000000`, nonce `abc123` → `224aa5701bfe4ae8b33a3842ddbc1b9c084d88eac32862c808ee3e3fbff26394`).

Server error codes `bad_signature`, `stale_timestamp`, `replayed_nonce`,
`missing_signature` and `missing_device_secret` are surfaced clearly and never
retried in a loop (`missing_device_secret` tells the user to re-login; stale
timestamps are reported because the client cannot change the device clock).

### Transport hardening

- Non-`https://` API origins are refused except explicit localhost development
  (`localhost`, `127.0.0.1`, `::1`).
- Redirects to a different host are refused; same-host redirects are re-signed
  for the new pathname.
- Normal TLS certificate verification is left to Node/undici.
- Optional SPKI pinning: `ORDODEV_TLS_PINS` is a comma-separated list of
  base64 sha256 SPKI hashes (empty = off). The peer certificate's SPKI is
  checked before the first request to an origin. **Caveat:** rotating the
  Cloudflare/origin certificate chain changes the SPKI; update or clear the pins
  during rotation, or leave pinning off to avoid an outage.

## Packaging and source protection

The npm package publishes **only** `dist/` plus `package.json`, `README.md` and
`LICENSE` (`files: ["dist"]`); `src/`, `tests/`, `docs/`, sourcemaps and `*.map`
are excluded and verified by `tests/bundle.test.ts` (`npm pack --dry-run`).

`npm run build` compiles with tsup (`sourcemap: false`), minifies every bundle
with terser (comments/debugger stripped), then runs `javascript-obfuscator` on
the final bundles with string-array base64 encoding, string-array rotate/shuffle,
control-flow flattening, dead-code injection, self-defending, `identifiersPrefix:
"_"`, and console output left intact (`disableConsoleOutput: false`). The
`#!/usr/bin/env node` shebang and `bin` entries (`ordo`, `ordodev`, `od`) are
preserved. `ORDODEV_BUILD_HASH` is embedded at build time and sent as
`X-Ordo-Build-Hash` for server-side logging/acceptance; there is no disruptive
client-side anti-tamper check.

**What this protects:** casual inspection of the published npm files is
obfuscated, sourcemaps and TypeScript sources are absent, and real authority is
server-side: hidden system prompt, pricing, provider keys, model choice, token
billing and tool definitions live only on the Ordo server; every request is
authenticated, signed and replay/timestamp checked; local sessions, credentials
and device secrets are encrypted at rest; temp output files are `0600` and
removed best-effort.

**Limits:** obfuscation is deterrence, not cryptography — a determined attacker
with the running bundle can still reconstruct behavior dynamically. Never put
long-lived provider keys or pricing logic in the CLI. TLS pinning is optional
and has rotation operational cost. Local end-user devices are ultimately under
the user's control; the server stays the source of truth for authorization and
billing.

## Server-side secrets

The hidden system prompt, provider API keys, wallet/billing logic, tool definitions, and conversation archive live only on the Ordo server. The CLI sends full message history but no `tools` field or tool schemas, and never receives or prints a system prompt. Oversized tool output is written to an `ordodev-output-<callId>.txt` temp file under the OS temp dir (`$TMPDIR` on Termux) with mode `0600` and removed best-effort at session end. Server error messages are surfaced as user-facing text; stack traces are hidden unless `ORDODEV_DEBUG=1` and are redacted.
