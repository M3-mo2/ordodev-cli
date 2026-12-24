# OrdoDev Server Protocol (v1)

This is the contract between the OrdoDev CLI and the Ordo server. Both sides implement it exactly. All bodies are UTF-8 JSON unless noted. Authentication uses `Authorization: Bearer <token>`.

Base URL resolution order: `ORDODEV_API_BASE` environment variable → server endpoint override in `~/.ordodev/config.json` → built-in production endpoint (trailing slashes are stripped). The endpoint is never printed by commands or error messages.

The CLI never sends a system prompt and never stores one. Provider keys, billing and the hidden system prompt live only on the server.

## Device auth

### `POST /dev/v1/auth/device` (no auth)

Request:

```json
{ "client_version": "0.1.0", "platform": "linux", "hostname": "my-laptop" }
```

Response `200`:

```json
{
  "device_code": "opaque-code",
  "verification_url": "https://t.me/OrdoLabsBot?start=...",
  "expires_in": 600
}
```

The CLI displays `verification_url` (and the device code) and tells the user to open the link in Telegram and press Start.

### `POST /dev/v1/auth/token` (no auth)

Request:

```json
{ "device_code": "opaque-code" }
```

Responses:

| Status | Body | Meaning |
| --- | --- | --- |
| `200` | `{ "token": "...", "user": { "telegram_id": 1, "username": "alice", "first_name": "Alice" }, "device_id": "...", "device_secret": "<base64url 32 random bytes>" }` | Authorized; store token + device credentials encrypted |
| `202` | `{ "status": "pending" }` | Not approved yet; poll again (CLI polls every 2s) |
| `410` | `{ "code": "expired" }` | Device code expired |
| `404` | `{ "code": "unknown_code" }` | Unknown device code |

The CLI stops polling when `expires_in` elapses (default 10 min) and reports that login expired.

## Request signing (all authenticated endpoints)

Bootstrap calls `POST /dev/v1/auth/device` and `POST /dev/v1/auth/token` are the
only unsigned calls. Every other `/dev/v1/*` and `/api/*` call — including the
initial `POST /dev/v1/chat` SSE stream — must carry:

```text
X-Ordo-Device: <device_id>
X-Ordo-Timestamp: <unix seconds>
X-Ordo-Nonce: <random 16-byte hex>
X-Ordo-Signature: <hex(HMAC-SHA256(device_secret, canonical))>
X-Ordo-Client-Version: <CLI version>
```

```text
canonical = METHOD + "\n" + PATH + "\n" + lowercase_hex(sha256(exact_body_bytes)) + "\n" + TIMESTAMP + "\n" + NONCE
```

- `PATH` is the URL pathname only (e.g. `/dev/v1/chat`).
- GET/no body hashes the empty byte string
  `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`.
- `device_secret` is the UTF-8 string returned by login.
- Shared vector: secret `test-secret`, `POST /dev/v1/chat`, body `{"a":1}`,
  timestamp `1700000000`, nonce `abc123` →
  `224aa5701bfe4ae8b33a3842ddbc1b9c084d88eac32862c808ee3e3fbff26394`.

Signature failures return HTTP 401 with JSON `{ "code": "..." }` using
`bad_signature`, `stale_timestamp`, `replayed_nonce`, `missing_signature`, or
`missing_device_secret` (old token without device binding → CLI asks the user
to run `ordo login` again).

### `GET /dev/v1/me` (auth)

Response `200`:

```json
{
  "user": { "telegram_id": 1, "username": "alice", "first_name": "Alice" },
  "balance_credits": 49.85,
  "balance_cents": 1495.5,
  "currency": "USD"
}
```

`balance_credits` is the current balance in decimal **credits** (1 credit = $0.03). `balance_cents` is kept for old clients; new clients prefer `balance_credits` and fall back to `balance_cents / 3` when talking to an old server.

### `POST /dev/v1/auth/logout` (auth)

Revokes the presented device token.

Response `200`: `{ "ok": true }`

## Chat

### `POST /dev/v1/chat` (auth, `Accept: text/event-stream`)

Request body:

```json
{
  "session_id": "uuid-or-local-id",
  "cwd": "/path/to/project",
  "messages": [
    { "role": "user", "content": "list files" },
    {
      "role": "assistant",
      "content": "",
      "tool_calls": [
        { "id": "call_1", "name": "list_files", "arguments": { "path": ".", "depth": 1 } }
      ]
    },
    {
      "role": "tool",
      "tool_call_id": "call_1",
      "tool_name": "list_files",
      "content": "ok: src/\nsrc/main.ts"
    }
  ]
}
```

Notes:

- `messages` is the complete local conversation history (roles `user`, `assistant`, `tool` only). No system prompt is ever included.
- `messages[].tool_calls[].arguments` may be a JSON value or a JSON-encoded string; clients must accept both and servers should preserve the value they receive.
- `session_id` is the local session id; the server may keep its own copy for the admin panel.
- The client never sends a `tools` field; the Ordo server owns and injects the tool definitions/schemas itself.

### SSE response

Response headers include `Content-Type: text/event-stream`. Every event is:

```text
event: NAME
data: {"...json..."}

```

Comment lines such as `: ping` may appear anywhere as heartbeats and are ignored by the parser. Events may be split across arbitrary network chunk boundaries.

Events:

| Event | Data | Notes |
| --- | --- | --- |
| `started` | `{ "session_id": "...", "model": "...", "context_window"?: 1000000 }` | Sent at the start of each streamed request; optional positive `context_window` enables the CLI context meter |
| `context` | `{ "window": 400000, "system_prompt": 4000, "tools": 2000, "messages": 28600, "total": 34600 }` | Optional per-turn context breakdown token estimates consumed by `/context`; when absent the CLI falls back to `lastPromptTokens` + `context_window` estimates |
| `delta` | `{ "text": "..." }` | Assistant text chunk |
| `reasoning` | `{ "text": "..." }` | Optional reasoning chunk (rendered dimmed; may be empty) |
| `tool_calls` | `{ "calls": [{ "id"?: "...", "name": "...", "arguments": ... }] }` | Complete calls; if `id` is missing the CLI generates one client-side |
| `usage` | `{ "prompt_tokens": 10, "completion_tokens": 5, "reasoning_tokens"?: 0, "cost_credits": 0.0003, "balance_credits": 49.8497, "cost_cents"?: 1, "balance_cents"?: 999 }` | Cumulative session totals; costs/balances are decimal credits (1 credit = $0.03), with deprecated cents fields kept for old clients. `prompt_tokens` of the most recent request is also the context meter's `lastPromptTokens` |
| `done` | `{ "finish_reason": "stop" \| "tool_calls" \| "length" \| "error" }` | Terminates the streamed request |
| `error` | `{ "code": "...", "message": "...", "balance_credits"?: 0, "balance_cents"?: 0 }` | Error event; codes below |

Error codes: `unauthorized`, `insufficient_balance`, `rate_limited`, `provider_error`, `invalid_request`.

Errors may also arrive as non-2xx HTTP responses with JSON `{ "code": "...", "message": "...", "balance_credits"?: ..., "balance_cents"?: ... }` before streaming starts:

- `401` / `unauthorized`: CLI says token is invalid and to run `ordo login`.
- `402` / `insufficient_balance`: CLI shows the credits balance and how to top up in the Telegram bot.
- `429` / `rate_limited`: CLI asks the user to wait and retry.
- `5xx`: CLI shows a clear server error message (no stack trace unless `ORDODEV_DEBUG=1`).

### Client turn loop

1. Send the full history (no `tools` field; the server injects tool definitions).
2. Consume SSE events until `done`, `error`, or connection end.
3. If `done.finish_reason == "tool_calls"`:
   - Append `{ role: "assistant", content, tool_calls }` to local history.
   - Run calls through the safe scheduler: reads concurrently, writes per-path locked across files, each `run_command` alone in call order. `read` tools run automatically; `write`/`exec` tools require approval (unless `--yolo` or auto-approved).
   - A denied call becomes a tool result with `error: permission denied ...`; execution continues.
   - Append one `{ role: "tool", tool_call_id, tool_name, content }` per call in original call order. Every result is prefixed with `ok:` or `error:`; oversized results are saved to a temp file with a preview + path marker.
   - POST `/dev/v1/chat` again with the complete updated history.
4. Stop on `stop`, `length`, or error. Tool rounds are unlimited by default; optional `ORDODEV_MAX_TOOL_ROUNDS` cap (0 = unlimited).
