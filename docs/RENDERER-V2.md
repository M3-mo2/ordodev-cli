# Renderer v2 (`engine2`)

`src/ui2/` is an experimental, opt-in terminal renderer engine built in the
spirit of modern terminal UIs (custom `react-reconciler` host config + Yoga
flexbox + packed cell screen buffer + diff painting + inline/alt-screen +
synchronized output). The existing UI and its default Ink v1 path are
untouched: `ORDODEV_RENDERER` unset, `v1` or `1` behaves byte-for-byte as
before.

## Opting in

```sh
ORDODEV_RENDERER=v2 ordo
# or
ORDODEV_RENDERER=2 ordo
```

- `ORDODEV_RENDERER=v1|2|v2` (default `v1`). `2`/`v2` select engine2.
- If the Yoga wasm module cannot load (or engine2 fails to initialise), the
  CLI prints one short note to stderr and **automatically falls back to v1**;
  it never crashes or leaves a blank screen.
- `ordo doctor` reports `renderer: v1` or `renderer: v2`.

### Other environment knobs

| Variable | Effect |
| --- | --- |
| `ORDODEV_RENDERER` | `v1` (default) or `v2`/`2` |
| `ORDODEV_FULLSCREEN=1` | Alt-screen fullscreen mode (same semantics as v1) |
| `ORDODEV_STICKY=0/1` | Force-disable/enable the DECSTBM sticky footer in inline mode |
| `ORDODEV_SYNC_OUTPUT=0/1` | Override DEC 2026 synchronized-output detection |
| `ORDODEV_COLOR_DEPTH` | `truecolor`, `256`, `16`, or `none` override |
| `NO_COLOR=1` | Disable all SGR styling |
| `ORDODEV_HYPERLINKS=0` | Disable OSC-8 hyperlink emission |
| `ORDODEV_MOUSE=1` | Enable SGR mouse tracking (wheel scroll events) |
| `ORDODEV_FPS=60` | Frame coalescing cap (leading-edge + trailing scheduler) |
| `ORDODEV_TRACE=1` | Log commit/frame timings and warn on slow frames (>16 ms) |
| `ORDODEV_BIDI`, `ORDODEV_SHAPING` | Shared with v1 text layout policy |

## Architecture

```text
App / compat components
        │  React elements (<Box>, <Text>, <Static>, <Transform>, <Link>, …)
        ▼
src/ui2/reconciler.ts   → react-reconciler mutation host config
        │  EngineNode tree (box, text, virtual-text, static, link, transform)
        ▼
src/ui2/layout.ts       → Yoga flexbox (dynamic import of yoga-layout wasm)
        │  ComputedLayout on every node + measure funcs for text
        ▼
src/ui2/painter.ts      → paints shaped text, borders, backgrounds, links
        │
src/ui2/screen.ts       → packed front/back cell planes + minimal ANSI diff
        ▼
src/ui2/renderer.ts     → inline/sticky/alt-screen frame host + sync output
```

### Reconciler and node model

- `react-reconciler` 0.29 (React 18.3) host config in mutation mode.
- Host node types: `box`, `text`, `virtual-text` (nested text), `static`,
  `link` (OSC-8) and `transform`, plus internal `raw-text` for strings.
- Supported layout props: `flexDirection`, `flexGrow/Shrink/Basis`,
  `justifyContent`, `alignItems/alignSelf`, `gap`, `width/height`
  (number, `%`, `auto`), `min/maxWidth/Height`, `padding*`, `margin*`,
  `borderStyle` (`single`/`round`/`bold`/`double`) + `borderColor` and
  per-side border colors, `position` (`relative`/`absolute` + `top/left/right/bottom`),
  `overflow` (`visible`/`hidden`) and `display` (`flex`/`none`).
- Text styles: `color` (named, 16/256 index, `#rrggbb`, `rgb()`),
  `backgroundColor`, `bold`, `dim`, `italic`, `underline`, `strikethrough`,
  `inverse`, `wrap` (`wrap`, `truncate`, `truncate-start`, `truncate-middle`,
  `truncate-end`).
- `resetAfterCommit` runs layout **before** React's `commitLayoutEffects`, so
  `useLayoutEffect` and `measureElement` see computed `layout` values.
- The tree is rebuilt with fresh Yoga nodes per commit and the previous tree is
  freed with `freeRecursive()`; if Yoga fails to load, an internal pure-JS
  fallback layout keeps direct unit tests usable, while the CLI path falls
  back to v1.

### Text shaping (shared rules with v1)

`src/ui2/text.ts` reuses `src/ui/textLayout.ts` (`@bidiscope/core` bidi +
Arabic shaping), `src/ui/width.ts` (`string-width`, grapheme segmentation,
wide chars, combining marks) and `src/ui/entryLines.ts` segment styles.
Alignment/padding is applied structurally after shaping, never mixed into the
bidi text. Truncation modes operate on the shaped grapheme cells.

### Pools and packed screen buffer

- `ScreenBuffer` stores every cell as five `Int32Array` fields:
  codepoint, display width, interned style id, interned hyperlink id and
  interned string-cluster id. Wide graphemes occupy their first cell plus a
  zero-width continuation cell.
- `StylePool`, `StringPool` and `HyperlinkPool` intern repeated values across
  frames; pools are reused (no per-frame rebuild).
- Front/back planes are diffed cell-by-cell. The differ emits only changed
  spans using relative/absolute cursor moves, caches the current SGR state so
  unchanged styles are never re-emitted, uses erase-line (`CSI K`), erase-chars
  (`CSI n X`) and full-row erase (`CSI 2K`) when cheaper, and falls back to a
  full repaint on dimension change or resize.

### Styling and colour fallback

- Colour depth resolves from `ORDODEV_COLOR_DEPTH`, `COLORTERM`, `TERM`,
  `NO_COLOR` and `isTTY`: truecolor → 256 → 16 → none. Named colours always
  use basic 16-colour SGR; RGB colours quantize for lower depths.
- `NO_COLOR` suppresses all SGR styling.
- Synchronized output wraps each frame in `CSI ?2026h` / `CSI ?2026l` when
  detected (`ORDODEV_SYNC_OUTPUT` overrides; `TERM=dumb`/CI disabled).

### Inline, sticky and alt-screen modes

- **Inline + scrollback** (default): `<Static>` items are laid out once,
  painted off-screen and emitted above the dynamic area exactly once (the
  engine tracks committed item keys). The dynamic tree is diff-rendered in
  place. When sticky footer support is available, a DECSTBM scroll region
  (`CSI 1;<top>r`) keeps the dynamic region at the bottom and `Static` lines
  scroll through the top region into native scrollback. Fallbacks match v1:
  small screens (<8 rows or <24 cols compact), `ORDODEV_STICKY=0`, `TERM=dumb`,
  non-TTY, CI, Windows without `WT_SESSION`.
- **Alt-screen fullscreen** (`ORDODEV_FULLSCREEN=1`): enters `?1049h`, disables
  autowrap, hides cursor, full-screen cell diff painting, and restores cursor,
  autowrap and `?1049l` on unmount/signal/suspend. `runInkV2App` writes the
  same summary line as v1 on exit.
- **Resize (SIGWINCH / Termux keyboard shrink)**: coalesced through the frame
  scheduler; resets the scroll region, clamps the cursor into the new screen,
  resets the diff plane, re-layouts with Yoga and repaints without orphan rows
  or duplicated lines.

### Input

`src/ui2/input.ts` provides a stateful `KeyParser` compatible with the v1
`ParsedKey` contract: printable/UTF-8 text, arrows, Home/End/PgUp/PgDn,
Delete/Backspace, Tab/Shift-Tab, Esc sequences, bracketed paste across chunks,
Ctrl/Alt combos, Kitty keyboard protocol sequences, focus in/out, and SGR/X10
mouse wheel (`ORDODEV_MOUSE=1`). Incomplete CSI sequences are buffered across
chunks so fast paste bursts are never dropped. `renderEngine2` dispatches parsed
keys to `useInput` handlers; the existing `useTerminalInput` hook also routes
through `KeyParser` when running under engine2.

### Performance

- Frame updates are coalesced by `FrameScheduler` (`ORDODEV_FPS`, default 60):
  leading-edge first paint plus trailing coalesced paint, bounding streaming
  token updates to ~60 fps with no unbounded queue.
- `VirtualList` / `virtualizeLines` keep only visible transcript rows mounted;
  clipping additionally skips painting nodes outside the clip rectangle.
- Memory pools and buffer typed arrays are reused between frames.

### Compatibility layer

`src/ui/ink.ts` re-exports `Box`, `Text`, `Static`, `Transform`, `useInput`,
`useApp`, `useStdout`, `useStdin`, `measureElement` and `render`, dispatching to
Ink v1 or engine2 based on the active renderer context/flag. `src/ui/**` imports
this shim; the v1 branch forwards directly to Ink. `src/ui2/renderV2.tsx`
(also re-exported from `src/ui/renderV2.tsx`) mounts the existing `<App>` on
the v2 reconciler.

## Limitations / known gaps

- Experimental: v1 remains the default; non-sticky inline fallback under
  `ORDODEV_STICKY=0` is rendered by engine2 for the real App, while the default
  sticky and fullscreen hosts still use the existing imperative frame
  builders so frames match v1.
- The engine has no built-in transcript scroll model; it exposes `VirtualList`
  and clipping helpers for virtualization (the App supplies its own viewport).
- Kitty keyboard protocol responses and mouse tracking are best-effort; focus
  events are parsed but App-level behavior is unchanged.
- Text bidi/shaping follows the same environment-driven policy as v1
  (`resolveTextRenderPolicy`).
