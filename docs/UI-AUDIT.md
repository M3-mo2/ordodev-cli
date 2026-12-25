# OrdoDev CLI — Full UI Audit (v0.17.1, inline/v1 renderer) — fixed in v0.18.2

**Branch:** `audit/ui-audit` (from main `9e4a0b3` = v0.17.1)
**Scope:** audit report, then fixed in the `fix/ui-p0-p1` branch for **v0.18.2**. All P0/P1 items below are marked "fixed in 0.18.2" with the shipped change; P2 items remain optional polish unless noted.
**Harness:** `tests/audit/*.audit.tsx` + `vitest.audit.config.ts` (run with `npm run audit:ui`). The default `npm test` does not include `*.audit.*`.

---

## الملخص التنفيذي (Arabic)

- **سبب الوميض والقفز لأعلى/لأسفل أثناء بث الرد النهائي مؤكد بالأدلة:**
  1. مساحة الرد الحي (`STICKY_LIVE_TAIL_ROWS = 8`) تُثبَّت في **أسفل** المنطقة المحجوزة وتُحاذى لأسفل، فأي تغيّر في عدد الأسطر يحرّك كل الأسطر ظاهرة لأعلى (عند زيادة الطول) أو **لأسفل** (عند نقص الطول).
  2. الرد يُعاد تحليله كـ Markdown من الصفر في كل لقطة (prefix)؛ إغلاق رابط `[...](...)`، أو إكمال عنصر قائمة `2`→`2.`، أو إغلاق ` ``` `، يجعل ارتفاع الكتلة **ينقص**، فيقفز النص لأسفل. الجداول تُعيد حساب عرض الأعمدة لكل حرف فتُعاد كتابة كل صفوف الجدول كل حرف (وميض).
  3. عند الإنهاء تُطبع كل أسطر الرد (أكثر من 30 سطرًا) دفعة واحدة في الـ scrollback، بينما كان الحي يعرض آخر 8 أسطر فقط؛ فينتقل المحتوى نقلة كبيرة ويبقى فراغ دائم (11–18 صفًا فارغًا فوق الـ footer).
  4. ارتفاع الـ footer متغيّر (palette/mention/queue/steering/approval/سطر جديد في الـ composer)؛ وأي زيادة تُنفَّذ عبر `\n` يمرّر منطقة الـ scroll كلها لأعلى، ثم لا يعود الحجز للصغر أبدًا (`reservedBudgetRef` أحادي الاتجاه). مثال: فتح `/` يحرّك النص للأعلى 10 صفوف، ولوحة الموافقة تجعل الحجز 23 صفًا فلا يبقى إلا صف واحد للـ transcript، وبعد إغلاقها يبقى 18 صفًا فارغًا.
  5. في المسار الاحتياطي غير اللاصق (Windows قديم بدون `WT_SESSION`، `ORDODEV_STICKY=0`، `TERM=dumb`) يعيد Ink رسم الرد كاملًا؛ وعند تجاوز ارتفاع الشاشة يرسل `\x1b[2J\x1b[3J\x1b[H` **في كل لقطة** (29 مرة في 37 إطارًا) — وميض كامل ومسح للـ scrollback.
- **نتائج أخرى مؤكدة:** لوحة الموافقة تقصّ الخيارات وحدود الإطار عند 30×12/20×6؛ الوضع المدمج (20×6) يخفي المحادثة كليًا؛ فتح لوحة المفاتيح في Termux (11 صفًا) يترك صفًا واحدًا للمحادثة أثناء البث؛ `Shift+Tab` يكتب `[Z` في المسودة؛ `y/a/n/d` أثناء الموافقة تنفّذ القرار بدل الكتابة؛ ألوان 256/16 ما زالت تُرسل TrueColor `38;2`؛ إشعار التحديث ومخرجات `/context` تقفز بالمحادثة أثناء البث؛ إعادة تحليل Markdown لكل لقطة تكلّف ~4–10ms للردود الطويلة (حتى 37ms في عيّنة).
- **العدد:** 3 مشاكل P0، 9 مشاكل P1، 7 مشاكل P2 (19 إجمالًا).
- **إعادة التشغيل:** `npm run audit:ui` (36 اختبار تدقيق، كلها تمر وتطبع `AUDIT ...`). `npx tsc --noEmit` و`npm test` يبقيان أخضرين.

---

## Executive summary (English)

The owner-reported **flicker + up/down jump while the final reply streams is reproduced and root-caused**. It is not one bug: it is the combination of (a) a bottom-anchored, 8-row live tail, (b) full re-parse/reflow of incomplete Markdown on every delta (height oscillates up and down; tables reflow every row on every character), (c) row-diff repaints that rewrite the whole live block whenever the window shifts, and (d) a sticky-footer geometry model that turns any footer height change into `\n`-scroll of the transcript and never gives the rows back.

### Top 10 issues

| # | ID | Title | Sev | Effort | Risk | Status |
|---|---|---|---|---|---|---|
| 1 | P0-1 | Reply streaming: vertical up/down jump + flicker from bottom-anchored live tail + markdown prefix reflow + full-row repaints | P0 | L | Med | fixed in 0.18.2 — incremental block/line streaming, frozen completed blocks committed to scrollback, fixed-origin/high-water live block, monotonic prefix render, suffix-only diffs |
| 2 | P0-2 | Sticky reserved geometry: footer height volatility + monotonic reserved budget → `\n`-scroll on submit/palette/queue/steering/approval/composer newline; 9–18-row permanent blank band | P0 | M | Med | fixed in 0.18.2 — stable scroll-region base band, overlays/footer extras painted relative inside stable region, activity replaces meta row, monotonic budget removed; overlays restore transcript on close |
| 3 | P0-3 | Non-sticky fallback (Windows legacy, `ORDODEV_STICKY=0`, `TERM=dumb`): Ink emits `2J/3J` clearTerminal on every frame once reply ≥ rows; width resize wipes scrollback | P0 | M | Med | fixed in 0.18.2 — bounded non-sticky live viewport with incremental frozen lines in Ink Static; no clearTerminal spam; resize preserves scrollback |
| 4 | P1-1 | Approval panel clips options 2/3 and the confirm hint at 30×12 (orphan border) and shows no options at 20×6 | P1 | S | Low | fixed in 0.18.2 — height-aware compact approval layout keeps options/border/hint; ultra-tiny is unboxed (no orphan border) |
| 5 | P1-2 | Compact sticky mode (<8 rows or <24 cols) hides the entire transcript/reply at 20×6 | P1 | S | Low | fixed in 0.18.2 — compact painter renders transcript tail above footer; narrow composer always shows overflow indicator |
| 6 | P1-3 | Termux keyboard-open (11 rows) while streaming reserves 10/11 rows, leaving 1 transcript row | P1 | S | Low | fixed in 0.18.2 — live/reasoning budgets scale with rows; stable base band leaves transcript rows visible at 11 rows |
| 7 | P1-4 | Input parser injects literal text for `Shift+Tab` / unknown CSI; burst `text\r` becomes paste; split paste-start corrupts draft | P1 | S | Low | fixed in 0.18.2 — complete CSI/SS3/focus consumed, split escape/paste-start buffering, burst trailing Enter disambiguated |
| 8 | P1-5 | Approval mode: typing `a/n/y/d` triggers tool decision; multi-char chunks miss shortcuts; `Shift+Left` discards current draft | P1 | S | Low | fixed in 0.18.2 — shortcuts only exact single key with empty draft; drafts type normally; edit-queued stashes/restores draft |
| 9 | P1-6 | Sticky renderer always emits truecolor `38;2` even in 256-colour/no-`COLORTERM`/`TERM=linux`; no 16-color depth | P1 | S | Low | fixed in 0.18.2 — sticky row SGR routes through theme.colorDepth (truecolor/256/16); TERM=dumb disables colour |
| 10 | P1-7/P1-8 | Update notice and `/context` output flushed to scrollback mid-stream shift the visible transcript; live render/transcript bookkeeping also scales O(n) per delta | P1 | M | Med | fixed in 0.18.2 — notices/local output held until idle; TranscriptProjection ledger + incremental block render cache + prefix scan for scroll items |

Severity counts: **P0 = 3**, **P1 = 9**, **P2 = 7** (19 findings total).

**v0.18.2 status:** P0-1, P0-2, P0-3, P1-1 through P1-9 are fixed (each also has a normal regression test in `tests/ui.p0p1.regression.test.tsx`, in addition to the flipped audit tests). P1-9 was verified already clear-free in the current inline fallback and is covered by regression tests. P2 items remain optional polish except P2-2/P2-6 which were cheap and included (reasoning ticker header clamp, `TERM=dumb` colour disable).

---

## Method / harness

`tests/helpers/terminalModel.ts` (`TerminalModel`) was reused as the deterministic ANSI screen emulator (DECSTBM, relative/absolute cursor moves, erase, scrollback, geometry validation). New audit harness in `tests/audit/harness.tsx`:

- Mounts the real `App` (`StickyInline` inline path, non-sticky fallback, fullscreen frame builder) with a scripted `AuditController` that exposes `setState`, `approved`, `interrupts`, `quits`, `submitted`.
- Feeds every recorded stdout write into `TerminalModel` and captures frames (`screen`, `rows`, `scrollback`, region, cursor, bounds issues, byte counts, newline counts, per-frame diffs).
- Uses `ink-testing-library` for normal App runs and a real `ink.render({debug:false})` with fake TTY stdout/stdin for the production non-sticky fallback (because `ink-testing-library` uses `debug:true`, which bypasses Ink's `outputHeight >= rows → clearTerminal` branch).
- Pure-function checks for markdown reflow (every character prefix), key parser, theme/color depth, `StickyTerminal.restore`, welcome/fullscreen/context-grid matrices.

All audit tests are **diagnostic and pass** (they log `AUDIT ...` evidence and assert the reproduced current behaviour or invariants). They are excluded from the normal `npm test` include (`tests/**/*.test.{ts,tsx}`) and run with `npm run audit:ui` (`vitest run --config vitest.audit.config.ts`). A pre-existing stale scratch test `tests/tmp-frame.test.tsx` had type drift that blocked `tsc --noEmit` at baseline; only its stale types/API names were updated (no product code).

---

## P0 deep dive — final-reply streaming flicker & up/down jump

### What happens on screen (reproduced frame sequence)

Environment: inline sticky, 44×20, `NO_COLOR=1`, streaming a single assistant entry through `App` (test `streaming.audit.tsx > reproduces up/down jumps...`). The live area has 8 reserved rows, bottom-aligned above the footer.

**Link open** (raw markdown `[text](url)` wraps to 3 lines, all shifted up into rows 11–13):

```text
--- link-open region=1-6 bytes=222 ---
 3| › hello
11| • Here is the result see [the docs
12|   page](https://example.com/some/very/long
13|   /path
14| ⠙ Working. (0s · esc to interrupt) · Ordo
15| ╭────────────────────────────────────────╮
16| │ ›  Ask OrdoDev to do anything          │
17| ╰────────────────────────────────────────╯
18| Ordo · /work/…oject · 0 tok · 12.00 cr
19| esc to interrupt
```

**One character later (`)` closes the link)** — markdown renders only the label, height drops 3→1, and the same line **jumps down 2 rows** (11→13):

```text
--- link-close region=1-6 bytes=164 ---
 3| › hello
13| • Here is the result see the docs page
14| ⠙ Working. (0s · esc to interrupt) · Ordo
15| ╭────────────────────────────────────────╮
16| │ ›  Ask OrdoDev to do anything          │
17| ╰────────────────────────────────────────╯
18| Ordo · /work/…oject · 0 tok · 12.00 cr
19| esc to interrupt
```

**List item `2` → `2. `** — while only `2` is present it is parsed as a separate paragraph (blank line + line), then `. ` turns it into a list item; height drops 4→3 and the first item **moves down 1 row** (10→11):

```text
--- list-2-start bytes=164 ---        --- list-2-dot bytes=275 ---
10| • 1. first item that is long...  11| • 1. first item that is long...
11|      wrap at forty four cols      12|      wrap at forty four cols
12|                                    13|   2. second
13|   2
```

**Pure prefix reflow over every character** (50 cols, `streaming.audit.tsx > measures pure prefix reflow`):

```text
link:         ups=2 downs=1  events: @49 UP 1->2, @79 DOWN 2->1, @92 UP 1->2
ordered-list: ups=4 downs=2  events: @22 UP 1->3, @49 UP 3->5, @51 DOWN 5->4, @97 UP 4->5, @110 UP 5->7, @112 DOWN 7->6
code-fence:   ups=4 downs=1  events: @11 UP 1->3, @33 UP 3->4, @71 UP 4->5, @74 DOWN 5->4, @77 UP 4->6
table:        ups=5 downs=0 sameHeightReflows=12 (all 5 table rows change for each of 12 cell characters)
arabic-mixed: ups=2 downs=0  events: @49 UP 1->2, @93 UP 2->3
```

**Table streaming** (60×20): across 64 single-character steps: `maxRowsChanged=6`, `avgRowsChanged=1.36`, `framesChanged>=4 = 13`, header row moved up 4 times. Because column widths are recomputed from the natural width of every cell on every character (`renderMarkdownTableLines` → `computeTableColumnWidths`), every row of the table is rewritten for each typed character — continuous flicker.

**>3-screen reply**: during streaming only the last 8 lines are visible (`liveShowsLine00=false`, first live row is `› hello` at row 7; reply starts near row 12); earlier lines are **not** in scrollback yet. At finalize, 43 lines are written into scrollback in one frame (`bytes=3520`, `scrollback=43`), and an **11-row blank band** opens above the footer at 80×24:

```text
--- finalize screen excerpt (80x24) ---
 0| assistant line 23 with enough words to occupy a row
 ...
 7| FINAL_UNIQUE_MARK
 8|                     (blank)
 ...
18|                     (blank)
19| ╭────────────────────────────────────────────────────────────────────────────╮
20| │ ›  Ask OrdoDev to do anything                                              │
21| ╰────────────────────────────────────────────────────────────────────────────╯
22| Ordo · /work/project · 0 tok · 12.00 cr
23| ? for shortcuts · / commands · Ctrl+T transcript
```

**Reasoning ticker → assistant**: the live reasoning ticker occupies rows 12–17 (6 rows) while the user row sits at row 7. On the first assistant delta the ticker is removed from live and flushed to scrollback (`scrollback+2`, 792 bytes in that frame); the user row jumps from row 7→5, `Thought` appears at row 7, and the assistant's first line appears at the bottom row 17. Region unchanged (`1-10`), but content re-anchors twice.

**Pacing**: a burst of 12 chunks per tick is coalesced to 1–2 writes per tick (183→717 bytes); trickle produces 2–4 writes per chunk (94–811 bytes; activity clock ticks every 250 ms). Bytes per frame are small when the window does **not** shift, but each height change/finalize rewrites all changed rows (and finalize rewrites everything above).

### Code path that causes each write

1. `App` (`src/ui/app.tsx:1416`) renders the live tail through `renderEntryLines(entry, contentWidth, theme, { live: true, ... })`. For an assistant entry this calls `renderMarkdownLines(text)` on the **entire accumulated prefix** (`src/ui/entryLines.ts:517-523`), reparsing markdown and inline tokens from scratch every delta.
2. `splitLiveTail` (`src/ui/viewport.ts`) keeps only the last transcript entry (plus trailing in-flight tools) live while `status === streaming`.
3. `StickyInline.paint` (`src/ui/stickyInline.tsx:142-177`) computes `targetHeight`, `liveAreaRows`, then:
   - `dynamic = withMargin(current.liveLines, ...)`;
   - `liveSlice = dynamic.slice(dynamic.length - liveAreaRows)`;
   - pads blanks **above** the slice (`paddedLive.push(blankLine())` before `paddedLive.push(...liveSlice)`);
   - `reserved = [...paddedLive, ...footer.lines]`.
   Bottom alignment means: height +1 moves every existing line up one row; height −1 moves every existing line **down** one row. The window also clips all but the last 8 lines.
4. `StickyTerminal.paintFrame` (`src/ui/stickyFooter.ts:239-273`) diffs `reserved` row-by-row against `renderedFrame` via `buildReservedDiff` (`:165-188`, relative moves + `2K`). When the 8-row window shifts, **all 8 rows differ**, so all 8 rows are rewritten in one frame (visual flicker on TrueColor/256 terminals; measured up to 811 bytes for a single-chunk reflow in the 44-col frame sequence, and 6 changed rows per table character at 60 cols).
5. On finalize (`status → idle`), `splitLiveTail` returns the assistant as finalized; `StickyInline` renders the full entry via `renderEntryLines` and appends it to `scrollback` in one `paintFrame` (`buildScrollback`, `:189-191` of `stickyFooter.ts`), while `liveLines` becomes empty. `reservedBudgetRef` keeps the old height (`stickyInline.tsx:155-158`), producing the permanent 8–11-row blank band (and 18 rows after approval, see P0-2).
6. Reasoning ticker (`renderReasoningTicker`, `src/ui/entryLines.ts:765-806`) has its own fixed window, but its entry is still removed/finalized on the first assistant delta; the scrollback flush + live reset creates the second re-anchor.

### Root-cause hypotheses (grouped)

- **Bottom-anchored live window + unbounded live entry:** any height delta moves the entire visible reply. The live area should either be top-anchored or, better, fixed-layout streaming where committed lines never move; only the active line changes.
- **Full Markdown reparse/reflow of an incomplete prefix:** markdown syntax is non-monotonic (links/bold/inline-code shrink when closed; ordered-list marker appears one char later; fenced code closing drops a line; tables recompute column widths every char; blocks gain/lose blank separators). Reparsing the whole text each delta turns these into visible vertical jumps.
- **Only last 8 live rows + commit-at-end:** early lines disappear from view until finalize and then re-enter from scrollback en masse, guaranteeing a large jump at the end of every long reply.
- **Diff granularity is a row, not a line/section identity:** any upward/downward inspection shift rewrites every row of the block, maximizing flicker on color terminals and mixing with 250 ms clock ticks (activity row updates separately).
- **Geometry hysteresis in the sticky footer** (see P0-2) amplifies all of the above whenever footer height changes during streaming.

### Suggested fix direction

1. Stream **incrementally**: parse/layout markdown by block/line and freeze completed lines/blocks; never re-layout already-emitted lines. Defer table alignment until the table block is complete (or freeze early column widths), and treat unclosed inline markers as literal text without reflowing.
2. Replace the "last 8 rows, bottom-aligned" live tail with a **fixed-origin streaming region**: keep the live block anchored to a fixed row, append new rows downward, and spill older completed rows into scrollback **as they complete** (one commit path shared with finalize), so finalize does not replay/reflow the reply.
3. Emit only the changed suffix rows; avoid rewriting the whole 8-row block on a one-row shift by keying rows by line identity, and coalesce/dedupe paints (keep `FrameScheduler`).
4. Remove the permanent reserved-height hysteresis: when idle/settled shrink the live band immediately (or keep a single fixed-size reserved band that never hides transcript content — see P0-2).

### Proof tests

- `tests/audit/streaming.audit.tsx`:
  - `reproduces up/down jumps from prefix markdown reflow inside the bottom-anchored live window`
  - `measures pure prefix reflow (height oscillates up and down while a markdown reply streams)`
  - `table streaming recomputes column widths and rewrites rows on every character`
  - `a >3-screen reply only shows the last 8 live rows, then dumps to scrollback at finalize (large jump + blank band)`
  - `records reasoning ticker → assistant transition...`
  - `fast bursts vs slow trickle...`

---

## P0 findings (detail)

### P0-1 — Reply-stream flicker + vertical up/down jump — **fixed in 0.18.2**
- **Severity:** P0 (the owner's primary complaint)
- **Repro:** `npm run audit:ui -- tests/audit/streaming.audit.tsx`; env `NO_COLOR=1` or color TTY, inline sticky, sizes 44×20 / 50×20 / 60×20 / 80×24. Stream assistant markdown prefixes as above.
- **Evidence:** Frame sequence above; reflow table: link `ups=2 downs=1` (row 11→13), list `downs=2` (row 10→11), code fence `downs=1`, table `sameHeightReflows=12`; table live run `maxRowsChanged=6` / `framesChanged>=4 = 13`; >3-screen reply clips early lines and finalize writes `scrollbackLines=43`, `blankBand=11`.
- **Likely cause:** `src/ui/stickyInline.tsx:142-177` (bottom-aligned live slice + blank padding); `src/ui/entryLines.ts:517-523` (full prefix markdown parse) and `:416-514` (per-character table column widths); `src/ui/stickyFooter.ts:165-188` (row diff rewrites full block on shift); `src/ui/viewport.ts` `splitLiveTail` (single live entry, finalized only at end).
- **Suggested fix direction:** incremental block/line streaming with frozen completed output, append-to-scrollback-on-complete, top/fixed-origin live block, suffix-only row diffs. See P0 deep dive.

### P0-2 — Footer-height volatility + monotonic reserved budget → screen scrolls up, never comes back — **fixed in 0.18.2**
- **Severity:** P0 (blocks reading transcript during approval / slash palette and leaves dead blank bands)
- **Repro:** `npm run audit:ui -- tests/audit/jitter.audit.tsx`; inline sticky, 80×24, `NO_COLOR=1`.
  - Submit with existing transcript: idle state → streaming with user entry.
  - Press `/`; type newline in composer (`Alt+Enter`); `Tab` a queued message while streaming; Enter steering while streaming; trigger an approval then resolve it.
- **Evidence (observed):**
  - submit: region `1-19 → 1-10`, `newlines=9`, `PREV_USER row 12→3`, `scrollback 6→15` (9 blank lines pushed).
  - short reply finalize: `Answer row 12→2`, `footerTop=19`, `blankBand=11`, `bytes=1292`.
  - `/` palette: `region 1-19 → 1-9`, `newlines=10`, `BG_REPLY_MARK row 11→1`, `sb 9→19`.
  - composer newline: `region 1-19 → 1-18`, `newlines=1`, `sb 9→10`.
  - queue while streaming: `region 1-10 → 1-7`, `newlines=3`, `bytes=1816`.
  - steering while streaming: `region 1-10 → 1-9`, `newlines=4`, `sb 18→22`.
  - approval while streaming: `region 1-10 → 1-1` (`newlines=9`, `bytes=2077`), resolved → still `region 1-1`, `nonblank=5`, `blankBandAfter=18`.
- **Raw write excerpt (submit):**
  ```text
  "\n\n\n\n\n\n\n\n\n\u001b[r\u001b[1;10r\u001b[10;1H\u001b[1B\r\u001b[2K ... footer rows ... \u001b[9A\r"
  ```
- **Root cause:** `StickyInline.paint` sets `targetHeight = Math.max(reservedBudgetRef.current, footer.height + liveBudget)` and never lowers `reservedBudgetRef` (`src/ui/stickyInline.tsx:142-158`); any footer growth changes `height` and `nextTop`; `StickyTerminal.buildGeometryChange` grows via `'\n'.repeat(delta)` **inside the active scroll region**, which scrolls the whole transcript up and pushes blank top rows to scrollback (`src/ui/stickyFooter.ts:142-163`); shrink erases old reserved rows but does not restore scrolled content (`:142-160`, `:194-238`). Overlay heights come from `buildStickyFooter` `extraBudget` slicing (`src/ui/fullscreen.ts:1722-1860`), so palette/mention match count, queue lines, steering line, approval panel and multi-line composer all vary footer height.
- **Suggested fix direction:** keep the scroll region top stable during a session; render footer overlays within a fixed reserved band (or as temporary absolute overlays without changing region geometry); never grow by emitting `\n` in region 1..top; reset reserved height when overlays close/stream settles; cap approval/overlay rows so transcript keeps a minimum.

### P0-3 — Non-sticky fallback: Ink `clearTerminal` on every render + resize wipes scrollback — **fixed in 0.18.2**
- **Severity:** P0 for affected environments (Windows PowerShell/ConHost without `WT_SESSION` per `resolveStickyFooter` (`src/ui/terminalSupport.ts:11-23`), `ORDODEV_STICKY=0`, `TERM=dumb`, non-sticky fallback); P1 for others using escape hatch.
- **Repro:** production Ink (`debug:false`, fake TTY 80×12), `sticky={false}`, stream 25 lines.
- **Evidence:** `frames=37 bytes=41787 clear2J=29 clear3J=29 modelSawClear=true`; sample write:
  ```text
  "\u001b[2J\u001b[3J\u001b[H › hello\n\n • Starting reply line\n line 0 ..."
  ```
  Width resize in non-sticky mode: `clear2J=true clear3J=true` (scrollback erased, static entries reprinted).
- **Root cause:** `App` non-sticky live path renders the full growing assistant entry via `StyledLinesView` (`src/ui/app.tsx:1620-1655`); Ink 5 `onRender` clears the terminal when `outputHeight >= stdout.rows` (`node_modules/ink/build/ink.js` `clearTerminal + fullStaticOutput + output`). `App` width effect writes `CLEAR_SCREEN_AND_SCROLLBACK` for non-sticky (`src/ui/app.tsx:631-639`). Live assistant is never clipped in the non-sticky path.
- **Suggested fix direction:** apply the same bounded live viewport / incremental commit strategy to the non-sticky fallback (do not put an unbounded entry in the Ink tree); never use `clearTerminal` once output exceeds rows; preserve scrollback across width changes (reprint only live region).

---

## P1 findings (detail)

### P1-1 — Approval overlay clips options/hints and leaves orphan border at small sizes — **fixed in 0.18.2**
- **Repro:** `layout.audit.tsx > approval overlay clips options...`; `buildStickyFooter` with `pendingApproval` at 80×24, 40×20, 30×12, 20×6.
- **Evidence:** `80x24: yes=true always=true deny=true press=true borderRows=4`; `40x20: ... borderRows=2`; `30x12: lines=11 yes=true always=false deny=false press=false borderRows=1`; `20x6: lines=5 yes=false ... borderRows=1`.
  ```text
  AUDIT P1 approval 30x12 frame:
   ╭──────────────────────────╮
   │ Would you like to run    │
   │ the following command?   │
   │                          │
   │ $ npm test --            │
   │ --watch=false            │
   │                          │
   │ › 1. Yes, proceed (y)    │
   ›  Ask OrdoDev to do anythi…
   Ordo · /work/…ject · 0 tok ·
   esc to interrupt
  ```
  At 20×6 only the top border + 2 question lines survive (no options, no bottom border).
- **Root cause:** `buildStickyFooter` slices `overlayLines` to `extraBudget = maxTotal - composerLines.length - statusRows` (`src/ui/fullscreen.ts:1838-1842`); `renderApprovalOverlay` emits top border, question, subject, 3 options, hint, bottom border with no priority logic (`:772-860`).
- **Fix direction:** prioritize approval options + bottom border + one-line hint; compact approval layout when height < ~16 (e.g., single-line prompt + `y/a/n` hint); let approval temporarily own the footer or reduce composer rows.

### P1-2 — Compact sticky mode hides all transcript/reply content (20×6) — **fixed in 0.18.2**
- **Repro:** `layout.audit.tsx > compact sticky...`, 20×6 with user+assistant markers.
- **Evidence:** `nonblank=2 showsTranscript=false showsAnswer=false rows=["","","",""," ›  Ask OrdoDev to…"," Ordo · /work…ject"]`. In narrow non-bordered composer (`narrowOneLine`), maxRows=1 shows only the cursor row with no `… +N lines` indicator.
- **Root cause:** `StickyInline` skips all `scrollItems` while compact (`if (compact) continue`) without even marking them printed (`src/ui/stickyInline.tsx:181-191`); `StickyTerminal.paintCompact` only paints the footer (`stickyFooter.ts:194-238`); `composerContent` hides overflow indicators when `maxRows <= 1` (`fullscreen.ts:1080-1110`).
- **Fix direction:** keep a minimal scrollable transcript line in compact mode (or print lines via simple newline writes when safe), and always show an overflow indicator when hidden rows > 0.

### P1-3 — Termux keyboard-open (11 rows) during streaming leaves 1 transcript row — **fixed in 0.18.2**
- **Repro:** `jitter.audit.tsx > resize mid-stream...`; 80×24 → 80×11 while streaming.
- **Evidence:** `region 1-1 scrollRows=1 nonblank=6`; earlier trace shows previous transcript scrolled off; shrink 24→11 pushes lines to scrollback (`sb` increases) and reserved active band takes 10/11 rows. Rotation/storm also drains scrollback (`sb 28→39→44→54`) but invariants hold (0 bounds issues/duplicates across 40×20, 30×12, 20×6, 120×40, 24×11, 80×24).
- **Root cause:** at 11 rows, footer (composer+activity+status) + `liveBudget = min(8, available)` consumes `maxReserved = rows-1 = 10`; `StickyInline` active branch (`src/ui/stickyInline.tsx:148-151`) plus `buildStickyFooter` `maxTotal = rows-1` (`fullscreen.ts:1727+`).
- **Fix direction:** scale `liveBudget` down when `rows` is small (e.g., reserve at least 40% of scroll area), and treat android keyboard-open as a compact footer layout rather than full sticky budgeting.

### P1-4 — Input parser injects literal text / misclassifies burst Enter / split paste — **fixed in 0.18.2**
- **Repro:** `input.audit.tsx` first three tests.
- **Evidence:**
  - `\x1b[Z` → `[{escape},{text:"[Z"}]`; app draft becomes `"hello[Z"`. Also `\x1b[1;5D` → `[1;5D`, `\x1b[I` → `[I`.
  - `'send me\r'` in one data chunk → `submitted=[]` and composer contains `send me` with a newline (treated as paste because `isPaste` matches `\r`).
  - Split start sequence `'\x1b[20'` + `'0~hello\x1b[201~'` → draft contains leaked `[20` / `[201~`.
  - Working items verified: Alt+Enter → newline, bracketed paste, wheel up/down, PgUp/PgDn, Home/End, Shift+Left & Alt+Up `edit-queued`, sequential Enter submits exactly once, Ctrl+C arm/confirm, Ctrl+Q quits, Ctrl+D idle is a no-op (P2), paste chips/mentions/backspace-chip work.
- **Root cause:** `parseInputChunk` (`src/ui/useTerminalInput.ts:73-135`): unknown ESC sequences consume only ESC and leave the rest as printable text; `isPaste` treats any multi-char chunk containing `\r|\n` as paste (`:76-82`); `useTerminalInput` buffers complete-in-chunk paste start but not a split `\x1b[200~` start (`:206-234`).
- **Fix direction:** consume/ignore complete CSI/SS3 sequences (add `\x1b[Z`, modify-arrow variants, focus events), buffer incomplete ESC sequences; treat `\r` in a non-bracketed chunk as Enter unless bracketed paste is active, or split `text\r` into text+enter.

### P1-5 — Approval mode interprets single `a/n/y/d` as tool decision instead of typing — **fixed in 0.18.2**
- **Repro:** `input.audit.tsx > approval mode...`.
- **Evidence:** chunk `yn` → `approved=[]` (missed shortcut and got inserted); single `y` → `[{"decision":"once"}]`; typing draft `a` → `[{"decision":"always"}]`. `d` also denies (`decisionForChar`, `ApprovalPanel.tsx`).
- **Root cause:** `handleKey` approval branch checks `decisionForChar(key.text)` on any text chunk before `editInputKey` (`src/ui/app.tsx:1078-1086`); comparison is exact full-string equality, so bursts miss and single-char drafts approve/deny.
- **Fix direction:** only map a shortcut when composer draft is empty and text is exactly one allowed key; if compose has text, type normally (or require `y` + Enter/only while approval option UI focused); handle multi-char chunks char-by-char or ignore shortcuts in bursts.

### P1-6 — Sticky renderer emits truecolor `38;2` regardless of color depth; no 16-color support — **fixed in 0.18.2**
- **Repro:** `env.audit.tsx > 256-colour...`.
- **Evidence:**
  ```text
  truecolor: depth=truecolor truecolorSgr=10 256Sgr=0
  256:       depth=256       truecolorSgr=10 256Sgr=0
  16-linux:  depth=256       truecolorSgr=10 256Sgr=0
  nocolor:   depth=none      truecolorSgr=0
  entryLines 256 output="\u001b[38;5;87mX\u001b[0m"
  ```
  `resolveColorDepth` (`src/ui/gradient.ts:18-30`) only returns `truecolor|256|none`; `TERM=linux` is treated as 256 (`depth=256`). `TERM=dumb` still has `theme.color=true depth=256`.
- **Root cause:** `renderLineAnsi` in `src/ui/fullscreen.ts:238-267` + `colorNameToAnsi` (`:269+`) converts hex directly to `38;2;r;g;b` without consulting `theme.colorDepth`; only `styledLineToAnsi` in `entryLines.ts` uses `ansiColorCode(hex, depth)`.
- **Fix direction:** route sticky row serialization through `ansiColorCode`/`theme.colorDepth` (as entryLines/welcome do); add `16` depth for `TERM=linux`/dumb/legacy Windows or downgrade DISABLE colors on `TERM=dumb`.

### P1-7 — Update notice and local command output flush into scrollback mid-stream and shift the transcript — **fixed in 0.18.2**
- **Repro:** `jitter.audit.tsx > update notice and /context output...`; 80×24, streaming while `updateCheck` resolves and while `/context` returns 12 lines.
- **Evidence:** update: `region 1-10 sb 15→17 bytes=164`; `/context`: `region 1-7→1-7 sb 20→33 bytes=1784`. Earlier palette opening also grew reserve by 3 (`region 1-10→1-7`) and never shrank. Raw update write:
  ```text
  " Update available 0.17.1 → 0.18.0 · npm i -g ordodev@latest                     \r\n                  "
  ```
- **Root cause:** `updateNotice` arrives via async `updateCheck` (`src/ui/app.tsx:474-486`) and is appended to `staticItems` (`app.tsx:462-466`); `appendLocal` adds entries to `staticEntries` immediately (`app.tsx:711-733`); `StickyInline` flushes new `scrollItems` to scrollback at cursor top, scrolling the whole scroll region (`stickyInline.tsx:180-210`). Any scrollback append while the user is reading shifts content up.
- **Fix direction:** hold update notices and non-essential local output until the turn settles/idle; render `/context` etc. as an explicit user-requested overlay or leave a disclosure marker instead of immediate bulk scrollback; prevent scrollback appends from changing the live anchor.

### P1-8 — Streaming render/CPU scales O(n) per delta; prefix cache always misses — **fixed in 0.18.2**
- **Repro:** `perf.audit.tsx`.
- **Evidence:**
  - Live markdown render: `500 chars avg 0.90ms (max 7.68)`; `5k avg 1.87 (max 6.20)`; `20k avg 3.93 (max 12.84)`; `50k avg 7.51 (max 24.47)`, `misses=20/20` every prefix. (Earlier sample run peaked at 36.7ms; variance due to machine load.)
  - Transcript bookkeeping per delta: `500 entries 1.12ms/delta`, `1000 1.73ms`, `2000 3.14ms`. App runs multiple O(n) passes per state change (`dedupeTranscriptEntries`, `entrySessionKeys`, `isDuplicateEntry`, `entryStableKey`, plus `staticItems`/`scrollItems` scans) even for a one-entry delta.
  - 500-entry session 30 stream deltas: `elapsed=1071ms writes=39 bytes=11158 avgBytesPerWrite=286` (bytes stay bounded; CPU/rescans grow).
- **Root cause:** `entryCacheKey` (`src/ui/entryLines.ts:1133-1151`) is keyed by the full text/entry identity; each delta is a new entry object → WeakMap miss; `parseMarkdown`/`layoutStyledRuns` caches keyed by full prefix, so every delta recomputes; `renderReasoningTicker`/`renderMarkdownLines` parse entire prefix. App memos recompute on each new `transcript` array (`app.tsx:288-320`); `staticItems` built every render (`app.tsx:449-472`); `StickyInline` filters all `scrollItems` every paint (`stickyInline.tsx:179-183`).
- **Fix direction:** incremental block parser with per-block render cache independent of prefix length; keep transcript-derived arrays incremental (only changed live entry) or cache by entry id/content version; keep only pending (unflushed) scroll items in the filter rather than scanning all history; throttle/cap live render work per frame.

### P1-9 — Non-sticky width resize wipes screen + scrollback — **fixed in 0.18.2 (verified no-clear + regression)**
- **Repro:** `layout.audit.tsx > non-sticky width resize...`; omit size, 100×24 → 60×24, `sticky=false`.
- **Evidence:** `clear2J=true clear3J=true keepVisible=true writes=5` (static entries reprinted after wipe).
- **Root cause:** `App` width-change effect (`src/ui/app.tsx:631-639`) calls `writeAbove(CLEAR_SCREEN_AND_SCROLLBACK)` + `resetInkStaticOutput` + `resetStatic()` for inline non-sticky.
- **Fix direction:** on width change in fallback mode only repaint the current live region; do not clear scrollback; re-render scrollback lines via normal terminal wrap if needed.

---

## P2 findings (detail)

### P2-1 — Markdown/list/URL typography defects
- **Repro:** `layout.audit.tsx > records typography defects...`.
- **Evidence:**
  - unordered list: `["• • first","  • second"]` (assistant bullet + list bullet; second item indent 2, misaligned with first).
  - ordered list: `["• 1. first","  2. second"]`.
  - long URL: `["•","  https://example.com/segments", ...]` (bullet alone on first line; widths `[1,30,30,30,22]`).
  - soft break: `["• soft line one","soft line two"]` (continuation loses 2-space assistant indent).
  - RTL table at 40 fits width 40 and renders correctly (`مسالا`, `ةبرجت`, numeric 12 right-aligned); long code lines are truncated (not wrapped) by design.
- **Root cause:** `renderMarkdownLines` prepends assistant marker to the first line and adds list marker again (`src/ui/entryLines.ts:517-667`, list case ~600); soft newlines are split in `layoutStyledRuns` before continuation indent; long-token wrapping pushes the marker line then moves URL to next line (`textLayout.ts` `wrapLogicalClusters`).
- **Fix direction:** emit assistant marker once and render list markers inside a fixed indent; keep continuation indent on explicit logical-line breaks; move marker with the first word for overlong tokens.

### P2-2 — Reasoning ticker can exceed 8-row live budget
- **Repro:** `layout.audit.tsx > ORDODEV_REASONING_ROWS=8...`.
- **Evidence:** live reasoning returns `lines=9` (`✻ Thinking (↑35)` + 8 body lines) when `ORDODEV_REASONING_ROWS=8`; `StickyInline` slices last 8 → header disappears mid-render.
- **Root cause:** `renderReasoningTicker` (`src/ui/entryLines.ts:765-806`) returns header + `rows` body without accounting for `STICKY_LIVE_TAIL_ROWS = 8`; `STICKY_LIVE_TAIL_ROWS` in `stickyInline.tsx:57`.
- **Fix direction:** clamp ticker total (including header) to the live budget, or subtract header row from body budget.

### P2-3 — Ctrl+D idle is a no-op; unknown sequence handling lacks completeness
- **Repro:** `input.audit.tsx > control matrix`.
- **Evidence:** `ctrl+D idle quits=0` (no action; Ctrl+D only scrolls down when transcript scroll mode active). Alt+Enter newline works. Unknown CSI/Alt sequences become text (P1-4); mouse wheel SGR works; focus-in/out not ignored.
- **Fix direction:** decide explicit Ctrl+D semantics (quit on empty composer or EOF) and document; ignore unknown CSI/SS3 in parser.

### P2-4 — `Shift+Left` / `Alt+Up` edit-queued discards current composer draft
- **Repro:** `input.audit.tsx > Shift+Left edit-queued...`.
- **Evidence:** `hasQueued=true hasDraft=false` — typing "my current draft" then editing the held queue replaces it with "queued message" without stashing the draft.
- **Root cause:** `edit-queued` handler (`src/ui/app.tsx:1240-1251`) does `replaceInput(createInputState(popped.text))` directly.
- **Fix direction:** stash current draft (e.g., re-enqueue or keep in a draft slot/history) and restore on submit/Esc.

### P2-5 — Banner reveal cost/transitions; welcome resize clears scrollback
- **Repro:** `jitter.audit.tsx > banner reveal...`; `welcomeView` matrix.
- **Evidence:** banner reveal: `writes=29 bytes=72365` for 12 truecolor frames at 80×24; region history `[24,13,24,19]` (animation reserved band 11 rows, then full reset `\x1b[r` by `buildGeometryChange` shrink before final region). Banner settles correctly (`hasBanner=true`). Welcome layout fits 120×40..20×6 (`overWide=0`, `hasUrl=true`); `WelcomeScreen.readSize` sets `clearScrollbackNext = previous.length > 0`, so any welcome resize emits `2J/3J` and wipes scrollback.
- **Root cause:** `logoRevealFrames` 12 full-width frames (`logo.ts`); `buildGeometryChange` always emits `RESET_SCROLL_REGION` on shrink (`stickyFooter.ts:155-160`) causing the extra region transition; `welcomeScreen.ts` resize clear.
- **Fix direction:** use narrow color-run segments instead of per-cell padding; avoid full region reset for pure height shrink (only when entering scroll region is needed); don't clear scrollback on welcome resize.

### P2-6 — `TERM=dumb` still emits color (depth 256)
- **Repro:** `env.audit.tsx > sticky support matrix`.
- **Evidence:** `TERM=dumb theme.color=true depth=256`; `resolveStickyFooter` returns false for dumb (fallback path) but `resolveTheme` only checks isTTY + `NO_COLOR`. Combined with P0-3 fallback, dumb terminals receive ANSI cursor/color output.
- **Fix direction:** treat `TERM=dumb` (and unknown) as plain/no-color unless explicitly overridden; consider minimal line mode.

### P2-7 — Session-lifetime maps / minor polish
- **Repro:** code inspection + `perf.audit.tsx`.
- **Evidence / items:**
  - `reasoningTimes` Map (`app.tsx:209,581-583`) and `flushedKeysRef` (`app.tsx:208,613-614`) grow for the life of a session (never pruned); long sessions accumulate ids/keys.
  - `entryRenderCache` WeakMap creates a variant Map per streamed entry object; each stream delta is a new object so caches are churn (`entryLines.ts:1127-1180`).
  - `writeAbove?.('Cleared N queued messages.\n')` (`app.tsx:756`) bypasses `StickyTerminal`'s scroll-region abstraction in sticky mode; writes directly at cursor top.
  - `composerInnerWidth = max(20, columns) - 10` (`app.tsx:382`) differs from actual sticky/non-sticky inner width (`columns - 8` at normal sizes), overestimating input rows by ~2 cols.
  - Paste preview always shows `state.pastes[0]` even if multiple chips/current cursor elsewhere (`InputBox.tsx`, `fullscreen.ts` composerContent).
- **Fix direction:** prune/memo these maps by session id or entry window; route queue-clear notes through the sticky scrollback writer; unify width formula; show preview for the paste token at cursor.

---

## Full findings table

| ID | Severity | Area | Title | Repro (audit test / path) | Primary file:line | Status |
|---|---|---|---|---|---|---|
| P0-1 | P0 | Streaming | Reply-stream flicker + up/down vertical jumps; >8-line clip/finalize dump | `streaming.audit.tsx` (all) | `stickyInline.tsx:142-177`, `entryLines.ts:517-523,416-514`, `stickyFooter.ts:165-188` | fixed in 0.18.2 |
| P0-2 | P0 | Geometry | Footer-height volatility + monotonic reserved budget → `\n`-scroll, 9–18 blank rows | `jitter.audit.tsx` submit/finalize/triggers/approval | `stickyInline.tsx:142-158`, `stickyFooter.ts:142-163,239-273`, `fullscreen.ts:1722-1860` | fixed in 0.18.2 |
| P0-3 | P0 | Fallback | Non-sticky Ink `clearTerminal` every frame ≥ rows; scrollback wipes | `jitter.audit.tsx` non-sticky Ink; `layout.audit.tsx` non-sticky resize | `app.tsx:1620-1655,631-639`, Ink `onRender` | fixed in 0.18.2 |
| P1-1 | P1 | Overlays | Approval panel clipped/orphan border at ≤40×20/≤30×12; no options at 20×6 | `layout.audit.tsx` approval clipping | `fullscreen.ts:772-860,1838-1842` | fixed in 0.18.2 |
| P1-2 | P1 | Small sizes | Compact sticky (<8 rows/<24 cols) hides transcript/reply; narrow draft hides overflow | `layout.audit.tsx` compact 20×6 | `stickyInline.tsx:181-191`, `stickyFooter.ts:194-238`, `fullscreen.ts:1028-1110` | fixed in 0.18.2 |
| P1-3 | P1 | Termux resize | Keyboard-open 11 rows streaming leaves 1 transcript row | `jitter.audit.tsx` resize/keyboard | `stickyInline.tsx:148-151`, `fullscreen.ts:1727+` | fixed in 0.18.2 |
| P1-4 | P1 | Input | Shift+Tab/unknown CSI inject text; burst Enter paste; split paste start | `input.audit.tsx` parse/shift-tab/burst/split-paste | `useTerminalInput.ts:73-135,206-234` | fixed in 0.18.2 |
| P1-5 | P1 | Approval UX | Single a/n/y/d approves/denies; multi-char misses; edit-queued drops draft | `input.audit.tsx` approval/edit-queued | `app.tsx:1078-1086,1240-1251` | fixed in 0.18.2 |
| P1-6 | P1 | Color | Sticky always emits truecolor `38;2` in 256/16-colour; no 16-colour depth | `env.audit.tsx` colour depth | `fullscreen.ts:238-267`, `gradient.ts:18-30` | fixed in 0.18.2 |
| P1-7 | P1 | Notices | Update notice & `/context` scroll transcript mid-stream | `jitter.audit.tsx` notices | `app.tsx:462-486,711-733`, `stickyInline.tsx:180-210` | fixed in 0.18.2 |
| P1-8 | P1 | Performance | Per-delta full markdown parse/layout + O(n) transcript rescans/cache misses | `perf.audit.tsx` | `entryLines.ts:1127-1180,517-523`, `app.tsx:288-320,449-472` | fixed in 0.18.2 |
| P1-9 | P1 | Resize | Non-sticky width resize clears screen+scrollback | `layout.audit.tsx` non-sticky resize | `app.tsx:631-639` | fixed in 0.18.2 (verified) |
| P2-1 | P2 | Typography | Double list markers, orphan URL bullet, soft-newline indent loss | `layout.audit.tsx` typography | `entryLines.ts:517-667`, `textLayout.ts` wrap |
| P2-2 | P2 | Reasoning | `ORDODEV_REASONING_ROWS=8` returns 9 lines; sticky drops header | `layout.audit.tsx` reasoning rows=8 | `entryLines.ts:765-806`, `stickyInline.tsx:57` | fixed in 0.18.2 (cheap) |
| P2-3 | P2 | Input | Ctrl+D idle no-op; CSI completeness | `input.audit.tsx` controls/parse | `app.tsx` handleKey; `useTerminalInput.ts` |
| P2-4 | P2 | Queue | Edit-queued discards current composer draft | `input.audit.tsx` edit-queued | `app.tsx:1240-1251` |
| P2-5 | P2 | Banner/Welcome | Banner reveal 53–72KB + extra region reset; welcome resize clears scrollback | `jitter.audit.tsx` banner; `welcomeScreen.ts` | `logo.ts`, `stickyFooter.ts:155-160`, `welcomeScreen.ts` |
| P2-6 | P2 | Env | `TERM=dumb` still colored (depth 256) | `env.audit.tsx` support matrix | `theme.ts`, `gradient.ts:18-30` | fixed in 0.18.2 (cheap) |
| P2-7 | P2 | Memory/polish | Unbounded maps/keys, cache churn, writeAbove bypass, width mismatch, paste preview | inspection + `perf.audit.tsx` | `app.tsx:208-209,382,756,613`, `entryLines.ts:1127+` |

---

**P2 left for later:** P2-1 typography polish (list/URL/soft-break), P2-3 Ctrl+D idle semantics, P2-4 is included in P1-5 draft-stash fix, P2-5 banner/welcome resize scrollback polish, P2-7 remaining map/cache/paste-preview polish. P2-2 (reasoning ticker total clamps to 8 rows including header) and P2-6 (`TERM=dumb` disables colour) were fixed cheaply in 0.18.2.

## What we tested (scenarios × environments × sizes)

**Recorded deterministic scenarios**
- Idle → submit → optimistic user → streaming → finalize → next message; plain paragraphs; long markdown (headings/bold/inline code/links/ordered+unordered lists/quotes/code fences/GFM tables); Arabic RTL mixed with Latin/code/emoji/ZWJ/combining marks; >3-screen replies; reasoning ticker → assistant; single-line vs multi-line deltas; 12-chunk bursts vs 1-chunk trickle; long unbroken URL.
- Reasoning ticker rows config (`ORDODEV_REASONING_ROWS=8`), finalize blank band, activity/timer ticks (250ms) with writes.
- Footer triggers: slash palette open/filter, multi-line composer growth/newline, queue hold (`Tab`) preview, steering (`Enter` while active), approval panel open/resolve, update notice mid-stream, `/context` output mid-stream, banner reveal animation.
- Resize mid-stream: 80×24 ↔ 40×20 ↔ 30×12 ↔ 20×6 ↔ 120×40 ↔ 24×11 ↔ 80×24 rotation storm; Termux keyboard 24→11; width-only changes; non-sticky width change.
- Input matrix: Ctrl+C arm/confirm, Ctrl+Q, Ctrl+D, Esc, Alt+Enter, arrows, Home/End, PgUp/PgDn, Shift+Left/Alt+Up edit-queued, bracketed paste (whole/split start), paste chips, mentions, Shift+Tab, unknown CSI/focus, mouse wheel SGR, fast burst `text\r`, double Enter, approval `y/a/n/d` chunks, approval draft starting with `a`, history (existing tests + model).
- Layout matrices: sticky App at 80×24, 40×20, 120×40, 30×12, 20×6, 200×60; fullscreen frame builder at same sizes; welcome screen 80×24, 40×20, 30×12, 20×6, 120×40; `/context` grid widths 80/50/49/40/30/20; RTL table; ASCII mode; approval overlay at 80×24/40×20/30×12/20×6.

**Environments / themes**
- `NO_COLOR=1`; `COLORTERM=truecolor`; 256-colour (`TERM=xterm-256color`, no `COLORTERM`); 16-ish (`TERM=linux`); `TERM=dumb`; `ORDODEV_ASCII=1`; sticky on/off (`ORDODEV_STICKY=0/1`, `sticky={false}`); Termux-ish (`PREFIX`, `TERMUX_VERSION`) + resize; Windows-ish supported/unsupported matrix via `resolveStickyFooter({platform:'win32', WT_SESSION...})`; non-TTY `-p` path left untouched (existing one-shot tests; no UI harness).

**Invariants checked every frame**
- No row wider than columns (wide chars/emoji/ZWJ/combining/Arabic), no bounds violations, cursor in bounds, valid scroll region, no consecutive duplicate rows, footer bottom-anchored, composer visible, no `2J/3J` during normal sticky streaming, relative cursor moves only, no scroll-region change during flat streaming windows, no line reprinted twice, no lines lost across compact growth.

**Existing suite:** `npx tsc --noEmit` and `npm test` run on the final tree (results reported in PR/final message).

---

## Prioritized fix plan

### P0 (must fix before calling v1 stable)
1. **Incremental streaming renderer (P0-1)** — effort L, risk Med: block-level markdown parser/freeze completed blocks; stable top/fixed-origin live block; commit completed rows to scrollback incrementally; suffix-only row diff; defer table column layout until block complete. Removes the owner's flicker/jump and finalize relocation.
2. **Stable sticky geometry (P0-2)** — effort M, risk Med: decouple footer/overlay height from scroll-region geometry; fixed reserved band or overlay painting without region changes; remove monotonic `reservedBudgetRef`; stop using `\n` to grow the region; shrink/restore cleanly. Fixes submit 9-row jump, palette/queue/steering/approval jumps, and permanent blank bands.
3. **Fallback renderer parity (P0-3)** — effort M, risk Med: bounded live viewport for non-sticky Ink path; never let Ink output exceed rows (no `clearTerminal` loop); preserve scrollback on resize. Protects Windows legacy/`ORDODEV_STICKY=0`/dumb users.

### P1 (clearly annoying; next release)
4. **Approval overlay priority/compact layout (P1-1)** — S, Low: keep options + border + hint visible at all sizes; compact question/command.
5. **Compact/short-height transcript visibility (P1-2, P1-3)** — S, Low: don't drop scrollback items in compact mode; scale live budget at small rows (11-row Termux).
6. **Input parser hardening (P1-4, P2-3)** — S, Low: consume/ignore complete CSI/SS3, buffer split escape sequences, disambiguate Enter vs paste, define Ctrl+D.
7. **Approval/queue key safety (P1-5, P2-4)** — S, Low: only trigger key shortcuts for exact single keys with empty draft; handle multi-char chunks; stash draft on edit-queued.
8. **Color depth (P1-6)** — S, Low: use `ansiColorCode(theme.colorDepth)` in sticky row renderer; add 16-color/dumb downgrade.
9. **Notice/output scheduling (P1-7)** — S/M, Low: hold update notice/local output until idle or render as explicit overlay; keep scrollback appends from shifting live view.
10. **Incremental performance (P1-8)** — M, Med: per-block caches, memoize transcript bookkeeping, stop full-history scans per delta; budget live render ms per frame.
11. **Non-sticky resize scrollback preservation (P1-9)** — S, Low: remove `2J/3J` on width change.

### P2 (polish)
12. Typography list/URL/soft-break fixes (P2-1), reasoning rows clamp (P2-2), banner/welcome scrollback polish (P2-5), dumb theme (P2-6), map pruning/width/paste preview/writeAbove cleanup (P2-7).

---

## Could not reproduce / needs a real terminal or hardware

- **Real Windows ConPTY/PowerShell/Terminal rendering:** sticky capability was verified via `resolveStickyFooter` platform matrix and the fallback via Ink production path on a fake TTY; actual ConPTY key encoding (`\x1b[Z`, coalesced input), resize event semantics and font widths need a Windows host.
- **Real Termux/Android soft keyboard:** resize geometry (24→11→24, rotation) was simulated with `TerminalModel` + App resize events; real timing/SIGWINCH storms and `$PREFIX/tmp` paths need a device/emulator.
- **Ctrl+Z suspend/resume (SIGTSTP/SIGCONT):** `StickyTerminal.suspend/resume` and restore were code-inspected and unmount restore tested; real job-control suspension cannot be exercised safely inside the test runner.
- **Actual terminal bidi/shaping, emoji width, font/terminal cell widths, IME composition/dead keys, mouse wheel/selection, OSC-8 hyperlinks:** modeled by display-width math and unit checks; exact glyph rendering needs real terminals (macOS Terminal/iTerm, Windows Terminal, VS Code, Termux).
- **Real SIGINT/SIGTERM/SIGHUP on a live PTY:** existing `tests/exit.lifecycle.test.tsx` exercises these with fake TTY + daemon; audit did not duplicate daemon socket lifecycle.
- **Daemon fallback/reconnect UI and welcome→sign-in handoff runtime:** code paths and welcome layout matrix were audited; live daemon/network reconnect timing and OAuth device-flow transitions rely on existing `daemon.ui`/`welcome` tests and a real endpoint/terminal.
- **Non-sticky performance on old ConHost:** measured through Ink's production renderer on a fake TTY; real ConHost repaint cost/slow redraw needs hardware.

---

## Rerun

```bash
npm install
npm run audit:ui           # vitest run --config vitest.audit.config.ts  (36 audit tests, prints AUDIT evidence)
npx tsc --noEmit
npm test
```

Audit files: `tests/audit/{harness.tsx,streaming.audit.tsx,jitter.audit.tsx,layout.audit.tsx,input.audit.tsx,env.audit.tsx,perf.audit.tsx}`.
