# OrdoDev on Termux (Android)

OrdoDev treats Termux as a first-class Linux terminal: `process.platform` is
`linux`, `os.arch()` is `arm64`, `$PREFIX` is
`/data/data/com.termux/files/usr`, and `$TERM` is usually `xterm-256color` or
`screen-256color`.

## Install

```bash
pkg update && pkg upgrade
pkg install nodejs-lts git
npm i -g ordodev
ordo doctor
```

Optional extras used by the agent tools (the CLI works without them):

```bash
pkg install ripgrep
```

`@napi-rs/keyring` is an **optional dependency** and has no Termux keyring
backend. Installation therefore never fails when the native module or libsecret
is unavailable; `ordo` falls back cleanly to the encrypted
`~/.ordodev/credentials.json` (AES-256-GCM, mode `0600`) keyed by
`~/.ordodev/device.key` (mode `0600`). `ordo doctor` reports `keychain:
unavailable (encrypted file fallback)`.

## Login on the same device

```bash
ordo login
```

The CLI prints the Telegram verification URL and device code. On Termux it also
launches `termux-open-url <url>` best-effort so the Telegram link opens in the
Android browser; press Start in Telegram, then switch back to Termux. Polling
continues in the background, and the token + `device_id` + `device_secret` are
stored encrypted. If the browser does not open, long-press/copy the printed URL
or install `termux-tools` (`termux-open-url` is part of it).

## First-run sign-in on the phone

Just run `ordo` without prior login. The welcome screen fits the phone terminal (including
40×20): the OrdoDev wordmark switches to the compact/plain bold variant when the width is too
small for ANSI Shadow, the bright sign-in card keeps the full Telegram link on-screen (wrapped
instead of clipped), shows a spinner with elapsed seconds (`Waiting for you to approve in
Telegram…`), and still exposes the `ordo login` alternative. On Termux the link is also sent to
`termux-open-url` best-effort so Telegram opens directly; approve there and switch back to
OrdoDev — polling continues, the same `token` + `device_id` + `device_secret` credentials are
saved to the encrypted file fallback, a success line with the account and balance is printed,
and the normal TUI opens automatically at the current terminal size without showing the banner
twice.

While waiting, an expired code fetches a fresh link automatically, weak mobile networks show
`Connection problem — retrying…` and recover with backoff, and `Esc` / `Ctrl+C` cancels cleanly
(exit `0`, cursor/raw mode restored). Rotating or resizing Termux triggers `SIGWINCH` /
`stdout.resize`; the welcome screen reflows/clears stale cells immediately and the sticky TUI
footer resets the scroll region, clamps the cursor, clears surviving reserved rows and
recomputes footer/live height before repainting, so Android soft-keyboard shrink/grow
cycles (e.g. 24→11→24 rows), rotation (60↔100 columns) and resize storms leave no torn borders,
stale gaps, mis-placed footer lines or duplicated transcript rows. Shrinking moves visible
scroll lines into normal scrollback instead of dropping them. Below 8 rows or 24 columns the
scroll region is skipped for a compact bottom-anchored repaint (composer stays visible and
accepts input down to 20×4) and growing back restores the normal 80×24 layout. If the screen
is very small (<~60 cols or <~14 rows) the compact welcome card is used and the spinner stays
on one line.

After the welcome sign-in the daemon hand-off is self-healing on slow phones: the daemon is
spawned detached with `process.execPath` and its stdout/stderr appended to
`~/.ordodev/daemon.log`; sockets live under `$TMPDIR`/`$PREFIX/tmp`/`~/.ordodev` (never a long
`$XDG_RUNTIME_DIR` path), startup waits adaptively (~20 s) quietly with no transient status message,
stale pid/socket are cleaned and the spawn retried once on an early exit, and any error includes
the daemon log tail. If the daemon still cannot start, the TUI automatically opens in local
in-process mode so you can keep working immediately.

## UI on Termux: Ink v1 fallback (v0.19+)

OpenTUI requires Node >= 26.4 plus a native `@opentui/core` binary and has **no Android/bionic
build**, so `ordo` automatically stays on the v1 Ink inline/sticky-footer UI on Termux (the
selection reason is shown by `ordo doctor`: `tui: ink (fallback) · reason: fallback:
Termux/Android (no native OpenTUI binary)`). `@opentui/core` is an optional dependency and is
skipped/failed harmlessly on Termux; all existing Ink behaviour, welcome sign-in, daemon
self-healing and Termux tests are unchanged. `ORDODEV_TUI=opentui` on Termux safely falls back
to Ink. A future Termux **Mini App / proot-distro desktop** path is deferred to Phase 2; see
[`OPENTUI.md`](OPENTUI.md).

## What is optimized for Termux

- **Shell/tools**: resolution order is `ORDODEV_SHELL` / `$SHELL` /
  `$PREFIX/bin/sh` / `/bin/bash` / `/bin/sh`, so there is no hard dependency on
  `/bin/bash` or a `sh` ENOENT. `run_command` prepends `$PREFIX/bin` to `PATH`
  so `git`, `rg`, `node`, `npm`, and other pkg-installed commands are found.
  When `ripgrep` is absent, `grep` falls back to the built-in Node scanner.
- **Temp files**: oversized tool output uses `$TMPDIR` (Termux normally sets it
  to `$PREFIX/tmp`); if `$TMPDIR` is unset and `/tmp` does not exist, the CLI
  falls back to `$PREFIX/tmp`. Temp files are written with mode `0600` and
  cleaned up best-effort.
- **Reasoning ticker**: live thinking is a fixed 5-line scrolling window (`ORDODEV_REASONING_ROWS`,
  2–8; 2 rows on tiny terminals) showing the last N wrapped visual lines (RTL-safe, no `+N lines`
  expander) inside the existing 8-row sticky live budget; finalize commits the normal folded
  `Thought` entry once without duplicating the ticker.
- **UI**: the first-run welcome sign-in screen and the default inline renderer use the terminal's normal scrollback (welcome uses no scroll region) and
  a DECSTBM scroll region (`CSI 1;<top> r`) for the sticky footer, so Android
  touch-drag scrollback works (the alternate screen is never entered unless
  `ORDODEV_FULLSCREEN=1`). Bracketed paste, multi-line pastes, `^[[3~` delete,
  `^H`/`^?` backspace, CSI/SS3 arrow variants, Ctrl+C (byte or SIGINT), and
  SIGWINCH/phone rotation are handled. Tiny screens clamp (e.g. 40x20 keeps the
  composer and status visible). Layout already handles wide glyphs and Arabic
  RTL; shaping is left to the terminal.
- **Startup**: command dispatch is lazy — `ordo --version` and `ordo --help` do
  not load Ink/React or the transcript renderer, and no commands are spawned
  per keystroke. Daemon spawn/cleanup, log capture, adaptive readiness and local
  fallback are described above in the first-run sign-in section.

## `ordo doctor`

```text
OrdoDev 0.15.0 · Ordo
platform: linux arm64 (...) · Termux
node: v20.x
term: xterm-256color · tty: yes · sticky footer: on
shell candidates: /data/data/com.termux/files/usr/bin/sh → /bin/sh
keychain: unavailable (encrypted file fallback)
temp dir: /data/data/com.termux/files/usr/tmp
home: /data/data/com.termux/files/home/.ordodev
api base: https://...
tls pins: off
```

The probe is local and cheap (no network, no secrets printed).

## Troubleshooting

- **`command not found: ordo`** — `npm i -g ordodev` installs into
  `$PREFIX/lib/node_modules` under Termux; ensure `$PREFIX/bin` is on `PATH`
  (it is by default) and reopen the shell.
- **Native keyring install warning** — harmless and expected; the encrypted
  file fallback is used. You can run `npm i -g ordodev --omit=optional` if you
  want to skip `@napi-rs/keyring` entirely.
- **`/bin/bash` missing** — do not configure `ORDODEV_SHELL=/bin/bash`; leave it
  unset or use `$PREFIX/bin/sh` / `$PREFIX/bin/bash`.
- **Backspace/arrow keys misbehave** — make sure `TERM=xterm-256color` (or
  `screen-256color`) in Termux; `ordo doctor` shows the detected `TERM` and
  sticky-footer support. `ORDODEV_STICKY=0` falls back to plain inline output if
  a custom terminal misbehaves.
- **Login link does not open** — copy the printed/wrapped URL from the welcome card or `ordo login` output into the Android browser, or run `termux-open-url '<url>'`; the device code stays valid for ~10 minutes and the welcome screen renews it automatically when it expires.
- **Old login after upgrading** — signed requests require the device secret
  issued by `POST /dev/v1/auth/token`. If the server returns
  `missing_device_secret` (or an existing token has no device secret), the next
  `ordo` opens the welcome sign-in screen with `Your sign-in needs a refresh — sign in again to continue.` (or run `ordo login` directly).
- **Network/proxy** — use `ORDODEV_API_BASE=https://...`; plain HTTP is refused
  except explicit `localhost`/`127.0.0.1` development servers.

## Tested vs. real device

CI mocks `linux/arm64` + `PREFIX=.../com.termux/usr` + `TERM=xterm-256color`
for shell resolution, PATH, temp files, keyring-unavailable fallback, raw key
variants, sticky-region escape whitelist, 40x20 clamping, the welcome screen size
matrix (120×40, 80×24, 60×20, 40×20, 30×12), keyboard open/close cycles (24→11→24
rows, 20×4 tiny), resize/rotation storms, reasoning ticker frames, and daemon
self-heal/fallback flows (adaptive wait, early-exit retry, log tail, Termux socket
paths). The actual Android soft keyboard, touch-drag scrollback, `termux-open-url`
browser handoff, and visual colours on a real phone still require a real Termux
device for final confirmation.
