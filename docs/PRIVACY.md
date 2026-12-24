# OrdoDev Privacy

OrdoDev is a local command-line client for the Ordo service. It has **no telemetry, analytics, or crash-reporting SDK**, and does not send usage statistics to the CLI authors.

## Data stored locally

Everything lives under `~/.ordodev/` (override with `ORDODEV_HOME`; directory mode `0700`):

- **Config**: `config.json` — non-secret settings such as theme.
- **Credentials**: token + `device_id` + `device_secret` in the OS keychain when available, otherwise `credentials.json` (AES-256-GCM encrypted, mode `0600`) keyed by the keychain or `device.key` (mode `0600`).
- **Sessions**: `sessions/<id>.enc` — conversation records encrypted with AES-256-GCM using a random nonce per write.
- **History**: `history.json` — per-session input history (plain text, capped; never contains tokens or secrets).
- **Local diagnostics**: `logs/error-<timestamp>.log` — sanitized fatal-error logs (message, stack, version, platform, recent actions) with tokens, authorization headers, device secrets and API hostnames redacted; capped at 256 KB and rotated to the last 10 files.
- **Update check cache**: `update-check.json` — last check time and latest npm version seen (no user identifier).
- **Daemon runtime files**: local pid/socket/lock files and `daemon.log` (stdout/stderr of the local background daemon, included in local daemon failure messages).

## Data sent to the Ordo service

When you use OrdoDev (chat, login, whoami, sessions, logout, update balance), the client sends only what is needed to operate:

- Your prompts, conversation messages, and tool results required for the current turn.
- Session id, working directory and model request metadata needed by the protocol.
- Device metadata: client version, platform/hostname used during device login, and signed-request headers (`X-Ordo-Device`, timestamp, nonce, HMAC signature).
- Your bearer token and device credentials as authentication/signing material (never printed by the CLI).

Requests are sent to the configured Ordo API endpoint over HTTPS (except explicit localhost development) and authenticated with signed requests after login. No analytics or third-party tracking requests are made.

## Network requests besides the Ordo service

- **npm update notice**: once per day in interactive TTY mode, OrdoDev may request `https://registry.npmjs.org/ordodev` to read the latest published version. The request contains no user data or identifiers; disable it with `ORDODEV_NO_UPDATE_CHECK=1`.
- **Telegram sign-in**: `ordo login` / the welcome screen opens a Telegram link for the @OrdoLabsBot device flow; Telegram's own privacy policy applies to that page.

## Control and deletion

- `ordo logout` revokes the token on the server (best effort) and deletes local credentials.
- Delete `~/.ordodev/` to remove all local state (sessions, credentials, history, logs, cache).
- Set `ORDODEV_NO_UPDATE_CHECK=1` to disable the daily npm version check.
- Run `ordo doctor --report` before sharing diagnostics; it never prints token/secret values, hostnames, or API URLs. Review error logs before sharing — they are redacted, but you can delete `~/.ordodev/logs/` manually.

## Contact

Questions or privacy requests: reach out via [@OrdoLabsBot](https://t.me/OrdoLabsBot). See also [`docs/SECURITY.md`](SECURITY.md) and [`docs/SUPPORT.md`](SUPPORT.md).
