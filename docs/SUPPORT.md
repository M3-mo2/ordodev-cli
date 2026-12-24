# OrdoDev Support

## Contact

The public support and sign-in bot is [@OrdoLabsBot on Telegram](https://t.me/OrdoLabsBot). This is the only public contact link for OrdoDev.

## Before reporting a bug

1. Update to the latest CLI:

   ```bash
   npm i -g ordodev@latest
   ordo --version
   ```

2. Run the diagnostic checklist:

   ```bash
   ordo doctor
   ```

   `ordo doctor` checks Node >= 20, platform/Termux, config directory/permissions, credentials presence/device secret, daemon socket/state, terminal TTY/size/color, server reachability (prints only `reachable`/`unreachable`), and the latest local error log path. Exit code is `0` when no check is `FAIL`.

3. Generate a sanitized support report:

   ```bash
   ordo doctor --report
   ```

   The report never prints tokens, secrets, hostnames, or API base URLs.

4. If the CLI crashed, check the newest sanitized log:

   ```bash
   ls -t ~/.ordodev/logs/error-*.log | head -1
   ```

   Logs are capped at 256 KB, keep the last 10 files, and redact tokens, `authorization`, `device_secret`, and API hostnames. Still review the log before sharing and remove anything you consider private.

5. If the background daemon is involved, also check:

   ```bash
   ordo daemon status
   ordo daemon restart
   ```

   and the daemon log at `~/.ordodev/daemon.log`.

## What to include in a bug report

Send a message to [@OrdoLabsBot](https://t.me/OrdoLabsBot) with:

- `ordo --version`, OS/arch, terminal app (Termux, iTerm2, Windows Terminal, etc.)
- Exact steps to reproduce and what you expected vs. saw
- The output of `ordo doctor --report`
- The relevant portion of the latest `~/.ordodev/logs/error-*.log` (or `~/.ordodev/daemon.log`) if there was a crash or daemon issue

**Never share** your `~/.ordodev/credentials.json`, `~/.ordodev/device.key`, `ORDODEV_TOKEN`, or any `device_secret`. The CLI never prints them; do not add them to reports manually.

## Common fixes

- **`ordo login` / welcome screen issues**: ensure your system clock is correct, check network/proxy connectivity, then try `ordo login` again. On Termux, install `termux-tools` if the browser does not open automatically and copy the printed link.
- **Terminal rendering issues**: try `ORDODEV_ASCII=1`, `NO_COLOR=1`, `ORDODEV_INLINE=1`, or `ORDODEV_STICKY=0`; see [`docs/TERMUX.md`](TERMUX.md).
- **Daemon won't start**: the CLI falls back to local in-process mode automatically; `ordo daemon restart` cleans stale pid/socket files.
- **Insufficient balance**: top up in [@OrdoLabsBot](https://t.me/OrdoLabsBot), then retry.
- **Network errors / rate limits**: the client retries transient failures with backoff and shows friendly offline/timeout/rate-limit messages; wait if the server asks you to retry after a stated time.
