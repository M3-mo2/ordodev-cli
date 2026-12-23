# OrdoDev CLI — Hang / Slow-Path Investigation (v0.11.1)

Task: `ordodev-perf-investigation` (branch `perf/hang-investigation`, base `5e72486`).

## Environment and method

- Host used for measurements: Linux, Node **v24.23.0**, 1-core-shared/noisy container (run-to-run variance is visible in the raw JSON; baseline and after runs are reported with p50/p95/p99 and raw samples are reproducible via `scripts/perf/*.mjs`).
- The report owner's environment is **Windows / PowerShell / Node 22 via nvm**. Native Windows Terminal/conhost/cmd.exe latency was **not measurable on this Linux host**; Windows-specific items below are code-path analysis plus platform-injected measurements (`NodeProcessRunner` with `platform: 'win32'`, path checks, CRLF/input parsing). See the final `BLOCKED:` line.
- Synthetic sessions: 1,000 entries / 512,000 bytes (500 KiB), a 50-tool `write_file` batch, a 50,000-char streaming assistant message, a 12,000-event (10 min at 20 deltas/s) replay log, and 6 concurrent daemon sessions.
- Harnesses (all runnable from repo root with `npx vite-node`):

```bash
npx vite-node scripts/perf/render-bench.mjs --deltas 200 --json /tmp/render.json
npx vite-node scripts/perf/daemon-bench.mjs --deltas 12000 --json /tmp/daemon.json
npx vite-node scripts/perf/network-bench.mjs --events 4000 --deltas 4000 --json /tmp/network.json
npx vite-node scripts/perf/startup-bench.mjs --json /tmp/startup.json
npx vite-node scripts/perf/windows-bench.mjs --json /tmp/windows.json
npx vite-node scripts/perf/hang-repro.mjs --scenario all --deltas 12000 --json /tmp/hang.json
npx vite-node scripts/perf/react-bench.mjs --mode fullscreen --deltas 100
npx vite-node scripts/perf/sse-scale-bench.mjs --events 4000 --json /tmp/sse-scale.json
ORDODEV_TRACE=1 ORDODEV_TRACE_FILE=/tmp/trace.ndjson npx vite-node scripts/perf/hang-repro.mjs --scenario typing
npx vite-node scripts/perf/trace-summary.mjs --file /tmp/trace.ndjson
```

- `node --cpu-prof` summaries were collected for `dist/main.js --version`; the relevant finding is that the old single-file bundle eagerly imported `ink` (see Startup below). `why-is-node-running`-style handle counts are printed by `hang-repro.mjs`.
- Diagnostics: `ORDODEV_TRACE=1` (or `ORDODEV_PROFILE=1`) appends NDJSON timings to `ORDODEV_TRACE_FILE` or `$ORDODEV_HOME/perf-trace.ndjson` (`src/system/perfTrace.ts`). It is a no-I/O, no-allocation early return when off (`tests/perf.fixes.test.ts` verifies no file is written when disabled). Instrumented safe pipeline points: entry rendering, markdown parse/inline/tokenize, text layout, SSE feed, IPC decode, daemon controller state diff/subscribe/list, daemon client replay, session load/save/list, engine delta flush.

---

## 1. Event-loop blocking (what is synchronous on the hot path)

### Measured headline numbers

| Scenario | Before | After safe fixes | Units |
|---|---:|---:|---|
| 1,000-entry / 512 KB initial full render (`buildTranscriptLines`, width 100) | 6,224 | 715 | ms |
| Streaming 200 deltas, frame build (full-screen path) | p50 31.4 / p95 411.5 / p99 753.2 | p50 4.2 / p95 10.4 / p99 49.7 | ms |
| Streaming 200 deltas, paint/diff (`FramePainter`, 30x100) | p50 11.2 / p95 48.7 / p99 276.6 | p50 1.0 / p95 2.7 / p99 4.6 | ms |
| Streaming 200 deltas, frame + paint | p50 43.7 / p95 458.6 / p99 767.5 | p50 5.6 / p95 13.4 / p99 50.7 | ms |
| Single 50,000-char markdown message render | p50 792.5 / p95 1,411.8 | p50 21.7 / p95 57.1 | ms |
| 2,000-char Arabic markdown render (RTL) | p50 43.3 / p95 405.5 | p50 4.9 / p95 52.3 | ms |
| 50-tool `write_file` batch render | p50 46.6 / p95 85.2 | p50 8.9 / p95 17.1 | ms |
| 50 KB live message: frame build blocks input timer (`hang-repro typing`) | 1,655 (echo 1,686) | 170.9 (echo 175.2) | ms |
| 4,000 chunks / 400 KB process output cap (`appendText`) | 240.5 | 6.5 | ms |
| 512 KB encrypted session load (decrypt + JSON.parse, sync part) | p50 3.54 | p50 2.81 | ms |
| 512 KB encrypted session save (JSON.stringify + AES, sync part) | p50 3.64 | p50 2.85 | ms |
| Daemon `list` RTT with one 512 KB stored session | p50 5.08 | p50 2.72 | ms |
| Daemon 12,000 replay delta events applied on attach | 527.3 attach (530 timer block) | 4.4 attach (10.7 timer block) | ms |

### Synchronous call inventory on the hot path

1. **Transcript rendering / text layout (dominant UI block)** — `renderEntryLines()` → `renderMarkdownLines()` (`src/ui/entryLines.ts:486,975,1069`) → `parseMarkdown` / `parseInline` (`src/ui/markdown.ts:118,240`) → `wrapStyledSegments` / `graphemesToLine` (`src/ui/entryLines.ts:92`) → `layoutStyledRuns` / `layoutParagraph` (`src/ui/textLayout.ts:508,797`) → `Intl.Segmenter`, `string-width`, and `@bidiscope/core` `resolveBidi`. All are synchronous on the React/renderer thread.
   - Trace of one 50 KB markdown frame (`hang-repro --scenario typing`, trace on): `markdown.parse` 0.40 ms (1 call), `markdown.inline` 5.5 ms (2 calls), `text.layoutStyledRuns` 563 ms across 2 calls (largest 561.8 ms on 43,753 chars / 464 lines), `text.layoutParagraph` 199 ms (largest 198.3 ms), `entry.render` 604 ms.
   - Before fixes, `graphemeWidth()` (`src/ui/width.ts:68`) called `string-width` once per grapheme: **1 call per cell** for ASCII (43,753 calls for the 50 KB paragraph). `splitGraphemes()` always used `Intl.Segmenter`.
   - After the safe fast paths (ASCII without CR short-circuit, single printable ASCII code unit width 1, cached policy/layout, direct segment merge): trace after shows `entry.render` 79 ms, `layoutStyledRuns` 47 ms (largest 45.9 ms), `layoutParagraph` 31 ms. Still 170–175 ms for a 50 KB single paragraph, so the remaining work is UI-task incremental rendering (see patches below).
   - Markdown re-parse frequency: every streaming delta creates a new `TranscriptEntry` object (`src/engine/agentController.ts:654`, `src/daemon/client.ts:684`) and `renderEntryLines` caches by WeakMap keyed on the *entry object identity* (`src/ui/entryLines.ts:1038-1096`). Measured cache stats for 200 deltas: `renderCache {hits: 0, misses: 1204}` and `ReflowCache {hits: 117, misses: 200, hitRate: 0.369}`. The live entry is re-parsed and re-laid out from scratch **once per delta** (whole message), not incrementally. `parseMarkdown` itself is cheap (0.4 ms); layout/width/bidi dominate.
   - `ReflowCache` (`src/ui/fullscreen.ts:424-524`) is keyed by `entryVersion` which includes the whole `entry.text` (`fullscreen.ts:407-411`) and requires `record.entry === entry` (`fullscreen.ts:443`). A new object per delta therefore invalidates the cache every frame. `layoutTranscriptViewport` also calls `totalEstimateAdjusted` over all 1,000 entries every frame (`fullscreen.ts:593-600`), and `buildFullscreenFrame` fits each body line 2–3 times (`fullscreen.ts:1541,1602-1608` then `frameRows` in `FramePainter` at `fullscreen.ts:333,222`).
   - Frame rate during a stream: 20 deltas/s produces 20 paints/s on the full-screen path (`render-bench` scheduler simulation: 200 deltas / 10 s → 200 paints, 20 fps; `FrameScheduler` leading-edge coalesces bursts up to 60 fps by default, `src/ui/fullscreen.ts:92-130`). React commits: `runInkApp` uses `useAgentState(controller, mode === 'fullscreen' ? { throttleMs: 0 } : undefined)` (`src/ui/app.tsx:139`), so *every* daemon/controller delta causes a React commit in full-screen mode. Measured with `React.Profiler` (`react-bench.mjs`, 1,000-entry transcript, 100 deltas): fullscreen **102 commits / 100 deltas**, `actualDuration` p50 0.64 ms / p95 3.1 ms / p99 10.4 ms; inline throttle coalesces to **3 commits** (p50 wall per delta 0.005 ms). The fullscreen host returns `null` (imperative paint in `useLayoutEffect`), so React commit cost is modest; the expensive part is the synchronous frame build + paint it triggers.

2. **Engine state updates** — `OrdoAgentController.flushLivePending()` (`src/engine/agentController.ts:654`) calls `findIndex` over the whole transcript and `slice()` (O(N) copy of 1,000 entries) per flush; `handleToolUpdate` (`agentController.ts:539`) previously `.map()`ed all entries (fixed to slice + replace). With 1,000 entries and 4,000 deltas: per-delta p50 0.014 ms / p95 0.026 ms / p99 0.225 ms; 4,000 deltas total 290 ms (`network-bench`). Background saves snapshot `record.messages` every 1.5 s (`agentController.ts:686-698`) and `queueSave` (`agentController.ts:721`) enqueues a full encrypted save; sync serialize+AES is 2.8–3.6 ms per 512 KB record, async write/rename aside. Shallow snapshot copies reduce per-save heap churn (messages are immutable after append in `turnLoop`).

3. **Daemon core state fan-out** — `DaemonCore.onControllerState()` (`src/daemon/core.ts:782`) runs synchronously in the daemon process on every controller state notification: `emitTranscriptDiff` (`core.ts:832`) scans the transcript prefix and calls `startsWith` on the growing live text (O(N + message length) per delta), clones changed entries, appends an event to the unbounded `session.events` array (`core.ts:874`), computes `signatureOf(JSON.stringify(...))` (`core.ts:974`), and may call `broadcastSessions()` → `listSummaries()` (`core.ts:326`) which loads/decrypts stored sessions. Measured 12,000 delta updates for one 1,000-entry session: 2,560 ms total, p50 0.188 ms / p95 0.352 ms / p99 0.775 ms, event log 12,002 events / 1.19 MB replay JSON; 6 sessions × 2,000 updates = 12,000 updates: 2,655 ms (0.221 ms/update). Not a hard freeze by itself, but it scales with transcript length and event-log size.

4. **Session store crypto / JSON** — `EncryptedFileSessionStore.load()` (`src/session/encryptedFileSessionStore.ts:57`) does synchronous AES-256-GCM decrypt + `JSON.parse`; `save()` (`:82`) does synchronous `JSON.stringify` + AES encrypt; `list()`/`listRecords()` (`:29,43`) decrypt+parse every file. `DaemonCore.listSummaries()` previously called `list()` (which loaded every record) and then `load(id)` again for each stored session, decrypting/parsing each session **twice** per `list`/`status`/`broadcastSessions`. Fixed via optional `listRecords()` (one pass); measured `list` RTT 5.08 → 2.72 ms for one 512 KB session. With 6 stored sessions this is ~6× the per-session cost on daemon `list`, session picker refresh, and status broadcasts.

5. **Process output** — `NodeProcessRunner.appendText()` (`src/system/nodeProcessRunner.ts:181`) recomputed `Buffer.byteLength(stdout) + Buffer.byteLength(stderr)` on every chunk, making the 200 KB output cap O(n²). Measured 4,000 × 100-byte chunks: **240.5 ms** before, **6.5 ms** after (linear byte counter). A verbosely logging build command or a fast `run_command` stream stalls the daemon/CLI event loop for hundreds of ms.

6. **SSE / IPC line decoding** — `SseParser.feed()` (`src/core/sse.ts:19`) and `JsonLineDecoder.feed()` (`src/daemon/protocol.ts:133`) previously re-sliced the remaining buffer per line (`this.buffer = this.buffer.slice(...)`). Rewritten to scan with a cursor and slice once. Direct legacy-vs-current microbenchmark (`sse-scale-bench.mjs`, 4,000 events, 190 KB SSE): 8.38 → 6.62 ms p50 (21% win); 4,000 JSON lines 427 KB: 2.55 vs 2.93 ms (within host noise on V8 sliced strings). Per-event cost in `network-bench` is ~9.3 µs/event for 4,000 events.

---

## 2. Render pipeline cost per frame (full-screen path)

Raw numbers from `scripts/perf/render-bench.mjs` (1,000 entries / 512 KB transcript, width 100, height 30, truecolor):

| Metric (200 deltas, live message grows to 5,400 chars) | Before p50 / p95 / p99 | After p50 / p95 / p99 |
|---|---:|---:|
| Frame build (`buildFullscreenFrame`) | 31.4 / 411.5 / 753.2 ms | 4.2 / 10.4 / 49.7 ms |
| Paint (`FramePainter.paint`: fit + ANSI + row diff) | 11.2 / 48.7 / 276.6 ms | 1.0 / 2.7 / 4.6 ms |
| Frame + paint | 43.7 / 458.6 / 767.5 ms | 5.6 / 13.4 / 50.7 ms |
| Bytes written to stdout per frame | 846.6 B (7.4 changed rows) | same (no behavior change) |
| `ReflowCache` | hits 117 / misses 200 (36.9%) | same |
| `renderEntryLines` cache | hits 0 / misses 1,204 | same (still 0 hits for live entry) |

Size curve after safe fixes (`sizeCurveMs`, frame + paint, fresh cache per run): 1 KB p50 9.1 ms; 5 KB 11.3 ms; 15 KB 12.1 ms; 50 KB p50 81.2 ms / p95 89.2 ms. A 10-minute stream at 20 deltas/s is 12,000 frames; at the measured 5.6 ms p50 (5 KB live message) that is ~67 s of render CPU, and once a long reply reaches the 50 KB `MAX_ENTRY_CHARS` cap (`src/ui/entryLines.ts:31,1053`), each frame is ~81 ms p50 (≈16 minutes CPU for 12,000 frames), because the live entry is still fully re-rendered each delta. This is why the owner sees intermittent 0.2–1.7 s freezes while streaming and a large reply feels progressively worse.

Markdown/layout facts:
- Markdown is re-parsed **per frame for the whole live message** (1 `parseMarkdown` call per delta; 2 `parseInline` calls for a 50 KB heading+paragraph; trace count). Parse is cheap; `layoutStyledRuns`/`layoutParagraph` + per-grapheme width were ~563/199 ms of the 604 ms `entry.render` trace on the 50 KB case.
- RTL `layoutParagraph` cost: 2,000-char Arabic markdown render 43.3 ms → 4.9 ms p50 after ASCII/policy/memo fast paths (existing `rtl.*` tests remain green). `resolveBidi` is still called for RTL text; ASCII is now bypassed (`textLayout.ts:340`).
- `string-width` calls per cell: before, `graphemeWidth()` called it for every grapheme (1/cell ASCII; ~43,753 calls per 50 KB layout). After, printable ASCII returns 1 without calling `string-width` (`src/ui/width.ts:68-75`): 0 calls/cell for ASCII, still used for non-ASCII/emoji.
- `useAgentState` state copying: controller creates a new transcript array per delta (`flushLivePending`/daemon client), and `app.tsx:221-232` creates `transcriptEntries = state.transcript.slice(hiddenBefore)`, `allEntries = [...transcriptEntries, ...extras]`, and `splitLiveTail` copies/slices again on every render. At 1,000 entries this is ~3,000 reference copies per delta (~0.85 ms p50 wall in `react-bench`, including React commit); the expensive work is downstream frame build/paint.

---

## 3. Daemon / IPC path

Measured with `scripts/perf/daemon-bench.mjs` (actual Unix socket server + client for IPC; in-process fake controller for 12,000-event log):

| Metric | Before | After |
|---|---:|---:|
| Delta event encoded size (1,000-entry transcript) | 152 B p50/p95/p99 | 153 B p50, 154 B p99 |
| Snapshot event encoded size (1,000 entries, 512 KB) | 517,125 B | 517,125 B |
| Subscribe replay after 200 deltas / 12,000 deltas | 528,172 B (202 events) | 12,002 events / 1,190,178 B (12,000 deltas) |
| Raw subscribe RTT (1,000 entries) | p50 22.9 ms (1 sample) | p50 ~9.6–15.5 ms (noise) |
| Attach (`DaemonSessionController.attach`, 1,000 entries) | p50 9.8 ms / p95 13.3 ms | p50 9.0 ms / p95 10.3 ms |
| Attach replay blocked by 12,000 delta events (`hang-repro switch`) | 527.3 ms (input timer 530 ms) | 4.4 ms (input timer 10.7 ms) |
| ping RPC RTT | p50 0.080 ms / p95 1.08 / p99 4.72 | p50 0.082 ms / p95 0.32 / p99 0.93 |
| `list` RTT (one 512 KB stored session) | p50 5.08 / p95 7.28 | p50 2.72 / p95 27.2 (noise) |
| `send` RTT (start turn, 1,000-entry session) | 52.8 ms (first sample/noise) | 7.8 ms |
| `approve` RTT (pending tool approval) | 46.3 ms (first sample/noise) | 3.8 ms |
| 512 KB session save / load sync part | p50 3.64 / 3.54 ms | p50 2.85 / 2.81 ms |

- **Are full transcripts sent per event?** No: incremental events are small `delta` events (~153 B) for text appends; `entry`/`entry-update` send one entry; `snapshot` (on first subscribe/register) carries the full state + transcript (517–558 KB for 1,000 entries). However, **all historical events are retained and replayed on attach**: after a 10-minute stream at 20 deltas/s the log is ~12,000 events and replay JSON is ~1.19 MB per session; 6 concurrent sessions ≈ 7 MB of replay payload plus event objects/buffers retained in the daemon process (`session.events`, `src/daemon/core.ts:75,874`). Log compaction (snapshot + recent deltas, or byte cap) is a behavior/protocol change and was left as a proposed patch (below).
- **Client replay blocking**: old `DaemonSessionController.applyEvents` called `applyEvent` per delta; each delta did `findIndex` over 1,000 entries + `slice()` of the transcript array (`src/daemon/client.ts:684-768`). 12,000 replay events = 12M ref copies and 12,000 objects on the TUI event loop: 527 ms measured. Fixed by batching in `applyEvents` with a draft transcript + id→index map: 4.4 ms (120×), and `Ctrl+C`/input timer delay during attach drops 530 ms → 10.7 ms.
- **Daemon and TUI blocking each other**: they are separate processes in normal daemon mode, so a slow TUI frame does not directly block the daemon; however, both share the same socket and each side has synchronous work: daemon `JSON.parse`/`encodeMessage` on request/event, `onControllerState` diff per delta, session encrypt/parse for `list`, and TUI `JSON.parse` of snapshots + replay + frame build. The 12,000-event replay shows the TUI's event loop blocked for 527 ms before fixes; the daemon core spends ~0.19–0.22 ms per delta (2.56 s CPU per 10-minute session; 2.66 s for 12,000 updates across 6 sessions). Socket reads are newline-delimited with no explicit pause/backpressure in `DaemonServer.handleConnection`/`DaemonClient.open` (`src/daemon/server.ts:110-139`, `client.ts:92-101`): a fast producer queues writes in Node's socket buffer; `socket.write` return/drain is not awaited. Large snapshot writes (>64 KB) arrive over multiple chunks; `JsonLineDecoder` handles splits correctly (tests + harness: 524 KB payload in 8 × 64 KB chunks, p50 0.16 ms per chunk, total 0.75 ms one-shot).
- **Event log / append / fsync**: `session.events.push` is in-memory only; there is no fsync of the event log. `DaemonCore` persists meta state (`daemon-state.json`) via atomic temp+rename on state transitions (`src/daemon/core.ts:220-243`), and session save is async file write + rename after synchronous serialize/encrypt (`src/session/encryptedFileSessionStore.ts:82-95`). `flushMeta` serializes small JSON. No blocking `fsync` was found. The unbounded in-memory event log is the main memory hazard for long sessions.

---

## 4. Network / stream handling

Measured with `scripts/perf/network-bench.mjs` (4,000 SSE events ≈ 219 KB, 4,000 streamed deltas):

| Metric | Result |
|---|---:|
| SSE parse, one-shot (4,002 events) | 37.3 ms (~9.3 µs/event) |
| SSE parse, 8 KB chunks | 29.2 ms |
| SSE parse, line-by-line chunks | 74.5 ms |
| `HttpApiClient.chat` end-to-end with fake stream + `JSON.parse` events | 85.0 ms for 4,001 events (~21 µs/event) |
| Engine controller state updates (1,000-entry transcript, 4,000 deltas) | total 290 ms; per-delta p50 0.014 / p95 0.026 / p99 0.225 ms; 4,005 notifications |
| Retry backoff (controller with always-failing `NetworkError`) | timer ticks continued (max gap 11.0 ms over 10 ms interval); abort latency 0.77 ms |
| Abort mid-stream | abort latency 0.33 ms; status returns to `idle` |

- `HttpApiClient.chat` (`src/server/httpApiClient.ts:82-121`) reads `reader.read()` asynchronously and feeds `SseParser`; `handlers.onEvent(parseServerEvent(...))` runs synchronously for every event in the read chunk. With 20 deltas/s this is small (~20 µs/event) unless the chunk is huge; no timer holds the event loop. SSE comments/CRLF are handled.
- Per-delta state updates are throttled in the engine to 30 ms (`DELTA_FLUSH_MS`, `src/engine/agentController.ts:27,629`), but the TUI full-screen path disables `useAgentState` throttle (`app.tsx:139`), so each flushed delta becomes a paint (20–33 frames/s at 20 deltas/s).
- Retry timers (`NETWORK_RETRY_DELAYS_MS = [1000, 2000, 4000]`, `agentController.ts:30,260`) use `clock.sleep` + `sleepUnlessAborted` (`:389`); they do **not** block input/event-loop timers (measured max tick gap 11 ms). `interrupt()` aborts the sleep immediately (0.77 ms). Network `AbortSignal` is passed to `fetch` and `reader.read` stops with `AbortedError`; abort handled in ~0.3 ms.
- Weak-internet retry after partial output is non-retrying by design (`turnHadOutput` guard) and marks partial output interrupted; retry notices are upserted in-place. No blocking wait on network in the TUI process; weak internet stalls are wall-clock waits, not event-loop freezes.
- The old SSE `this.buffer = this.buffer.slice(...)` per line was quadratic; safe cursor-scan fix applied (legacy vs current: 8.38 → 6.62 ms p50 for 4,000 events).

---

## 5. Windows-specific suspects (analysis + injected-platform measurements)

Native Windows timings are not obtainable on this Linux host; these are code-path findings and deterministic harness measurements with `platform: 'win32'` / platform-specific helpers.

- **Startup**: previously `--version` loaded Ink/React/bidiscope/string-width via the bundled dynamic UI import; on Windows / weak disk this magnifies cold-start cost. Fixed by `tsup` code splitting (see Startup) — `main.js` no longer imports `ink`/`react`.
- **`taskkill` spawn per cancel/timeout**: `NodeProcessRunner.killTree()` (`src/system/nodeProcessRunner.ts:200-218`) spawns `taskkill /T /F /PID <pid>` (hidden window) on win32 before `child.kill('SIGKILL')`; POSIX uses `process.kill(-pid, 'SIGKILL')` with no spawn. Harness with fake win32 spawn measured **2 spawns per cancel** (`cmd.exe ... /d /s /c "\"ping 127.0.0.1\""` then `taskkill /T /F /PID 4242`), both with `windowsHide: true`, `detached: false`. Actual Windows taskkill process-creation latency needs a Windows host (likely tens of ms and visible if the tool output is streaming); the cancel path itself is async and does not block the loop, but each cancel/timeout pays an extra process creation.
- **Shell spawn overhead / flags**: win32 candidates are `ComSpec || cmd.exe` (+ `cmd.exe` duplicate deduped); configured `ORDODEV_SHELL` is honored, PowerShell/Pwsh only when configured (fallback logic does not auto-select PowerShell). `cmd.exe` uses `/d /s /c "<command>"` with `windowsVerbatimArguments: true`; `spawn` uses `windowsHide: true`, `detached: false`. Resolution cost on injected win32: 2,000 iterations 4.6 ms (~2.3 µs/call). Linux shell spawn baseline (`true`): p50 7.4 ms; Windows cmd spawn is expected higher but not measured.
- **Path case-folding / `fs.realpath` storms**: `resolveSafePath()` (`src/tools/pathSafety.ts:7-47`) calls `fs.realpath(cwd)` plus `fs.realpath(candidate)` for existing paths (measured 2 realpath calls/tool call); `turnLoop` additionally calls `tools.canonicalPath()` (`src/engine/turnLoop.ts:322-324` → `src/tools/toolExecutor.ts:35-44,121-134`), adding a third realpath. Missing nested paths walk parent directories: measured 5 realpath + 3 lstat for a 2-missing-level path under a 16-deep path; each missing level adds a realpath/lstat pair. `normalizeForPlatform()` lowercases only on win32 for lock keys; `pathSafety` containment uses `node:path.relative` (win32 relative is case-insensitive, but `realpath` preserves actual casing; no explicit case-fold in `isContained`). Proposed cache: resolve `realCwd` once per session/controller and reuse, and pass it from `resolveSafePath` to lock resolution to avoid the duplicate realpath.
- **CRLF handling**: markdown (`src/ui/markdown.ts:503` normalize), diff (`src/ui/diff.ts:34`), user paste (`src/ui/useTerminalInput.ts:78,98`), `read_file` (`/\r?\n/`), and tool result summaries normalize CRLF. Before this task, `renderUser`/`error`/default raw entries did not: `windows-bench` measured `userLineContainsCr: true`; after normalizing at `renderEntryLinesUncached` (`src/ui/entryLines.ts:975-986`), `false`. `renderLineAnsi` does not emit `\r` itself.
- **stdin raw-mode chunking / conhost**: `parseInputChunk('a')` per key for 5,000 chunks = 7.4 ms total (~1.5 µs/key) vs 1.0 ms for 50 batched 100-char chunks; parsing is not the bottleneck, but each key causes a React `setInput` state update. `useTerminalInput` (`src/ui/useTerminalInput.ts:184-239`) attaches one `stdin.on('data')`, enables bracketed paste, and treats any non-ESC chunk of length ≥512 or containing CR/LF as paste (`:73-79`). Windows Terminal sends bracketed paste sequences; conhost/legacy consoles may deliver keys one at a time with `\r` for Enter (handled: `\r` → enter, `\r\n` → newline). No debounce per keystroke; typing latency is dominated by synchronous frame rebuilds, not parsing.
- **Windows Terminal input latency**: not measurable here; the worst observed local input delay is the synchronous frame/paint stall (1.69 s before, 175 ms after for a 50 KB live message). The proposed UI-task incremental render removes that stall; `taskkill`/cmd spawn latency remains a host-measured follow-up.

---

## 6. Startup time

| Metric | Before | After |
|---|---:|---:|
| `node dist/main.js --version` wall | p50 492–733 ms / p95 1,535–1,560 ms (two runs; host noise) | p50 **85.8 ms** / p95 100.4 ms |
| `node dist/main.js --help` | p50 697–791 ms | p50 86.0 ms |
| Lazy daemon start (`ordo daemon start`, temp home) | 941–1,985 ms | **228.6 ms** |
| TUI first frame fullscreen, 0 entries (bundled harness) | p50 370.0 ms / p95 707 ms | p50 258.4 ms / p95 339 ms |
| TUI first frame inline, 0 entries | p50 456.8 ms / p95 1,230.7 ms | p50 187.3 ms / p95 824.7 ms (noisy host) |
| TUI first frame fullscreen, 1,000 entries | p50 435.0 ms / p95 480.8 ms | p50 165.3 ms / p95 594.9 ms |
| `dist/main.js` size / gzip | 483 KB / 110,040 B (single bundle) | 171.8 KB / 40,051 B + lazy `render-*.js` 270.8 KB |
| Node baseline (`node -e ''`) | 40–108 ms | 40–108 ms (same host) |

- **Root cause of slow CLI startup**: `src/cli/interactive.ts:29` uses `await import('../ui/render.js')`, but `tsup.config.ts` had `splitting: false`. tsup inlined the dynamic import into `main.js` and hoisted its external imports (`ink`, `react`, `react/jsx-runtime`, `string-width`, `wrap-ansi`, `slice-ansi`, `@bidiscope/core`) to top-level static imports, so **`--version` loaded Ink/React/bidiscope** even though it never opens the UI. Direct import timing on this host: `import('ink')` **737 ms** alone; `react` 12 ms, `string-width` 52 ms, `wrap-ansi` 34 ms, `@bidiscope/core` 8 ms. CPU profile of `--version` showed ESM compile/load (`node:internal/modules/esm/*`), `string-width` init, undici require, and GC as top self-time buckets, consistent with eager module graph loading.
- **Fix**: `splitting: true` in `tsup.config.ts:11`. `main.js` is now 172 KB (40 KB gzip) with no `ink`/`react` imports; `render-*.js` (271 KB) is loaded only when interactive UI starts; `server-*.js` chunk is lazy for stale socket cleanup. `tests/bundle.test.ts` asserts `dist/main.js` has no `from "ink"` / `from "react` and a render chunk still contains Ink.
- **Attach existing session**: 1,000-entry / 512 KB attach on a live socket: p50 9.0 ms after batching (vs 527 ms for 12,000-event replay before); first subscribe payload still transfers ~518–558 KB snapshot JSON (~15 ms serialize at RTT) and `DaemonSessionController.attach` waits for `subscribe` + `list` (`src/daemon/client.ts:364-374`).
- Lazy daemon start now ~229 ms (spawn + wait socket; 50 ms poll interval in `lifecycle.ts`).

---

## 7. Hang reproduction scenarios (deterministic harnesses)

All reproduced by `scripts/perf/hang-repro.mjs`; timelines are in JSON output.

1. **Typing stops echoing while streaming** (`--scenario typing`)
   - Setup: 1,000-entry / 512 KB transcript + a 50,000-char live assistant markdown message; schedule a 0 ms input timer, then synchronously build + paint one frame (the full-screen path's `useLayoutEffect` → `FrameScheduler.request()` leading-edge paint).
   - Baseline timeline: `frame.build.start 0 ms` → `frame.build.end 1655.0 ms` (30 lines, live entry `entry.render` 604 ms in trace) → `frame.paint.end 1686.2 ms` → `input.timer.fired 1686.4 ms`. **Echo/input delayed 1.686 s.**
   - Culprit: `src/ui/fullscreen.ts:1310 buildFullscreenFrame` → `layoutTranscriptViewport` (`:548`) → `ReflowCache.getLines` (`:465`) → `renderEntryLines` (`src/ui/entryLines.ts:1069`) → `renderMarkdownLines` (`:486`) → `layoutStyledRuns`/`layoutParagraph` (`src/ui/textLayout.ts:797,508`), plus `width.ts:68` per-grapheme `string-width`. Live entry cache misses because every delta supplies a new `TranscriptEntry` object (`client.ts:684`, `agentController.ts:654`).
   - After safe fixes: `frame.build` 170.9 ms, paint 4.0 ms, input timer 175.2 ms (9.6× better; still >16 ms because the 50 KB single paragraph is re-laid out from scratch per delta — UI-task incremental patch below).
   - Async profile: `node --cpu-prof` (`startup-bench` / typing) top self-time in baseline is ESM/ink load during startup; for the render stall, long tasks are synchronous JS (no await points): `--cpu-prof` on `hang-repro --scenario typing` shows the same `layoutParagraph`/`layoutStyledRuns` frames; `--trace-gc` shows only minor GC (max stall is CPU-bound layout, not GC).

2. **Switch session freezes 0.5 s** (`--scenario switch`)
   - Setup: daemon replay log with snapshot of 1,001 entries (558 KB) + 12,000 delta events (1.2 MB replay JSON); fake daemon client resolves `subscribe` immediately; call `DaemonSessionController.attach()` while an input/Ctrl+C timer is scheduled.
   - Baseline: attach blocked **527.3 ms**; input timer fired at **530.0 ms**; result transcript 1,001 entries, live text 48,000 chars.
   - Culprit: `src/daemon/client.ts:684 applyEvents` → `applyEvent` (`:712/747`) per delta: `findIndex` over 1,001 entries + `slice()` copy per event; plus replay payload includes the entire unbounded log (`src/daemon/core.ts:610-633 subscribe`, `:874 pushEvent`).
   - After safe fix: attach **4.4 ms**, input timer **10.7 ms** (120× faster attach); replay still transfers ~1.2 MB per 10-minute session (proposed compaction below).

3. **Ctrl+C ignored because reader loop / replay blocks** (`--scenario ctrl-c`; same run as switch)
   - Timer delay 530 ms before / 10.7 ms after. The signal handler itself (`render.tsx` SIGINT, `app.tsx` key handler) is never reached until synchronous replay or frame build returns; the fix is to yield during replay (batch) and keep per-frame work below ~16 ms.

4. **Reader/command stall from fast output** (`windows-bench` outputCap)
   - 4,000 stdout chunks × 100 B: first chunk timings make the event loop busy 240 ms before / 6.5 ms after due to O(n²) `Buffer.byteLength` recomputation in `NodeProcessRunner.appendText` (`src/system/nodeProcessRunner.ts:181`). A 200 KB-capped chatty command blocked the process for ~0.24 s in this harness.

5. **Startup stalls** (`startup-bench`): old `--version` 0.5–1.5 s with `ink` eager import; after code splitting ~86 ms. Logged in `/tmp` only by harness; re-run with command above.

Active handles during the typing scenario: 2 handles (stdin/stdout + timer) — no leaked `why-is-node-running`-style handles were found; stalls are synchronous CPU, not a hung I/O handle.

---

## 8. Ranked causes and fixes

| # | Cause | Measured cost (p50/p95/p99 unless noted) | Where (file:line) | Proposed / applied fix | Estimated win |
|---|---|---|---|---|---:|
| 1 | Full re-layout/render of live transcript entry every delta; per-grapheme `Intl.Segmenter`/`string-width`/bidi; cache invalidation by new entry object; double row fitting | 50 KB frame **1,655 ms** and input delay **1,686 ms** before; 200-delta frame+paint p50 43.7 / p95 458.6 / p99 767.5 ms; after safe fixes 175 ms 50 KB, stream p50 5.6 / p95 13.4 / p99 50.7 ms | `entryLines.ts:486,975,1038-1096`; `textLayout.ts:508,797`; `width.ts:68`; `fullscreen.ts:407-524,548-600,1541,1602-1608` | Applied: ASCII width/grapheme fast paths, policy/layout/markdown memo, direct segment merge, CRLF normalize. **Left for UI task**: incremental live-block render, content/version cache in `ReflowCache`, avoid duplicate fit + O(N) total estimate scan | Remaining ~10× to <16 ms/frame on 50 KB; ~8× already realized |
| 2 | Daemon attach/replay blocks TUI event loop: per-event `findIndex`+`slice` over 1,000 entries; unbounded event log replayed from `sinceSeq:0` | 12,000-event attach **527.3 ms**, Ctrl+C/input delay **530.0 ms**; replay JSON **1.19 MB**; snapshot 517–558 KB | `daemon/client.ts:684-768`; `daemon/core.ts:326,610-633,751-842,874` | Applied: batched replay with draft transcript + id map (4.4 ms attach). Proposed: compact event log to snapshot + tail / cap bytes | 120× attach; ~1.2 MB/attach → cap |
| 3 | Startup eagerly loads Ink/React/bidiscope because tsup inlined dynamic UI import and hoisted external imports | `--version` **492–733 ms** p50 / 1.5 s p95; `import('ink')` alone **737 ms**; `main.js` 483 KB / 110 KB gzip | `tsup.config.ts:11`; `cli/interactive.ts:29` | Applied: `splitting: true`; lazy `render-*.js` chunk; test asserts no Ink/React import in `main.js` | **6–8×** CLI startup (86 ms p50); daemon start 941–1985 → 229 ms |
| 4 | O(n²) process output capping recomputes UTF-8 byte lengths of accumulated output per chunk | 4,000 chunks / 400 KB **240.5 ms**; 200 KB retained | `system/nodeProcessRunner.ts:181-197` | Applied: increments byte counter (`usedBytes`), only copies when truncating | **37×** (6.5 ms); prevents 0.1–1 s stalls for chatty tools |
| 5 | Daemon `list`/status/broadcast decrypts and JSON-parses every stored session twice; session save/load has sync AES+JSON on loop; broadcast on signature change | `list` RTT **5.08 ms** for one 512 KB session; save/load sync p50 ~3.5 ms each; 6 sessions ≈ 6× cost per list/broadcast | `daemon/core.ts:326-368`; `session/encryptedFileSessionStore.ts:29,43,57,82` | Applied: optional `SessionStore.listRecords()` one-pass; `list` 2.72 ms; controller snapshots shallow-copied. Proposed: cache decrypted summaries keyed by mtime, throttle `broadcastSessions` | **~2×** list/broadcast; avoids repeated AES on 6 sessions |
| 6 | Daemon `onControllerState` O(N) scan + `startsWith` over growing text per delta; event log grows without bound | 12,000 deltas one session **2,560 ms** (p50 0.188 / p95 0.352 / p99 0.775 ms); 6 sessions/12,000 updates **2,655 ms**; log 1.19 MB/session | `daemon/core.ts:782-842,874,974` | Proposed (daemon): controller-provided delta events / append-aware diff; snapshot+tail log compaction; avoid `JSON.stringify` signature per delta | ~2–5× daemon CPU on long streams + bounded memory |
| 7 | SSE/line decoder repeated buffer slicing per line | 4,000 SSE events 8.38 → 6.62 ms (21%); ~9.3 µs/event | `core/sse.ts:19`; `daemon/protocol.ts:133` | Applied: cursor scan + single slice; equivalence tests | ~20%; avoids quadratic copies on huge chunks |
| 8 | Per-grapheme width/bidi for RTL/Arabic and all-ASCII fast paths missing; `resolveTextRenderPolicy` re-evaluated per layout | 2,000-char Arabic render **43.3 ms** → 4.9 ms p50; ASCII 50 KB layout 563 → 47 ms trace | `textLayout.ts:210,340,508,797`; `width.ts:14,68` | Applied: policy cache keyed by relevant env, ASCII direction/levels fast path, ASCII grapheme/width fast paths, bounded layout/markdown memo | **5–9×** RTL/ASCII layout |
| 9 | Per-delta React commits in fullscreen (`throttleMs: 0`) + repeated O(N) transcript slices; double fit/paint path | 102 commits/100 deltas in fullscreen vs 3 inline; React actualDuration p50 0.64 ms / p95 3.1 ms; paint p50 1.0 ms after fixes | `app.tsx:139,221-232`; `fullscreen.ts:222,333,1602-1608` | Proposed UI task: coalesce fullscreen state to a frame cadence, derive live slice without 3 copies, avoid re-fit rows, move paint trace | ~0.5–2 ms/frame React + 1–3 ms/frame fit |
| 10 | Windows-specific: `taskkill` spawn per cancel/timeout; 3 realpath per path tool call; per-key stdin state updates | Injected win32 cancel: 2 spawns/cancel (cmd + taskkill); path tool: 2 realpath + canonical 1 = 3; missing nested path 5 realpath+3 lstat; Linux shell spawn p50 7.4 ms | `nodeProcessRunner.ts:200-218`; `pathSafety.ts:7-47`; `toolExecutor.ts:35-44,121`; `turnLoop.ts:322` | Proposed: reuse `realCwd`/canonical path, avoid duplicate realpath; consider `process.kill`/tree-kill strategy without taskkill spawn if safe; cache path safety | ~2–3 fs syscalls saved/path call; 1 process spawn saved/cancel |

---

## 9. Safe fixes implemented on this branch

All are behavior-preserving (existing 308 tests + 11 new regression tests green; `npx tsc --noEmit`, `npm test`, `npm run build` verified).

1. **`src/ui/width.ts`** — printable-ASCII `graphemeWidth` fast path and ASCII/no-CR `splitGraphemes` fast path. No change for emoji/combining/RTL/CRLF-adjacent text (tests + `rtl.*` suite).
2. **`src/ui/textLayout.ts`** — per-grapheme `stripBidiMarks` fast path (skips regex when no mark code units), policy memo keyed on all env vars, ASCII directions/levels fast paths, bounded `layoutStyledRuns` memo keyed on runs/width/options/policy, cluster reuse. RTL behavior unchanged (20 `rtl.pipeline` + 10 `ui.rtl` tests).
3. **`src/ui/markdown.ts`** — bounded LRU memo for `parseMarkdown` / `parseInline` / `tokenizeCode` (caps entries and key size; skips huge keys for inline).
4. **`src/ui/diff.ts`** — cap diff line objects without changing `added`/`removed`/`hidden`/line numbering.
5. **`src/ui/entryLines.ts`** — merge graphemes directly into styled segments (avoids per-grapheme intermediate objects); normalize CRLF in rendered entry text.
6. **`src/core/sse.ts`, `src/daemon/protocol.ts`** — cursor-based line scanning (single buffer slice per chunk) for SSE and newline-delimited JSON.
7. **`src/system/nodeProcessRunner.ts`** — incremental byte counter for output cap (exact truncation semantics preserved; test with 4,000 chunks).
8. **`src/core/interfaces.ts`, `src/session/encryptedFileSessionStore.ts`, `src/daemon/core.ts`** — optional `listRecords()` so daemon summaries decrypt/parse stored sessions once; fallback preserves custom store behavior; list summaries identical.
9. **`src/daemon/client.ts`** — batched `applyEvents` replay (draft transcript + id→index map); semantics identical for snapshot/transcript/entry/entry-update/delta/status/seq ordering; 2,000-delta test verifies final state across 1,000 entries.
10. **`src/engine/agentController.ts`** — shallow-copy message arrays for save snapshots (messages immutable after append) and slice+replace in `handleToolUpdate` (same state shape).
11. **`tsup.config.ts`** — `splitting: true`, verified by `tests/bundle.test.ts` structural assertion and startup microbenchmark.
12. **`src/system/perfTrace.ts` + instrumentation** — `ORDODEV_TRACE=1`/`ORDODEV_PROFILE=1` NDJSON timings, zero file/alloc work when off; safe-file pipeline hooks; `scripts/perf/trace-summary.mjs`.
13. **`scripts/perf/*.mjs` + `tests/perf.fixes.test.ts`** — reproducible benchmarks and regression/equivalence tests (11 tests: width/unicode, policy/memo, markdown memo, diff caps, SSE chunking, IPC chunking, output cap, session listRecords, bulk replay, CRLF, trace off/on).

### Test tally

- Baseline: 308 existing tests; one pre-existing daemon lifecycle race was observed on the first baseline run (`ENOTEMPTY` on temp cleanup), then base tests passed 307/308 depending on parallel timing.
- Final clean run: **41 test files, 319 tests passed** (308 existing + 11 new), exit 0; `npx tsc --noEmit` clean; `npm run build` clean (`dist/ check passed`). Raw output: `Test Files 41 passed (41)`, `Tests 319 passed (319)`.
- Observed existing-suite flakes under heavy parallel CPU load (also reproducible on base): (a) `tests/daemon.test.ts` version-mismatch test fires `DaemonServer.start` in an un-awaited async `spawnDaemon` callback, so temp-dir cleanup can race `writeRuntimeFiles` (ENOENT/ENOTEMPTY); (b) `tests/fullscreen.ux.test.tsx` occasionally reads an empty `view.lastFrame()` when the 25 ms wait expires under load. Both targets pass in isolation (`daemon.test.ts` 17/17 ×3; `fullscreen.ux.test.tsx` 8/8) and in the final full-suite run.

---

## 10. Patches intentionally left for the parallel UI task (do not edit here)

These touch files owned by the concurrent UI rewrite (`src/ui/app.tsx`, `src/ui/fullscreen*.ts*`, `src/ui/render.tsx`, `src/cli/interactive.ts`) and are therefore documented, not applied.

### A. `src/ui/fullscreen.ts` — incremental/live and viewport caching

1. `ReflowCache` currently keys by `entry.id` but rejects records on object identity (`if (!record || record.entry !== entry || record.version !== version)`, lines 440–448) and builds `entryVersion` from the whole text (`lines 407-411`). Change `recordFor` to keep the record by id/content fingerprint and only recreate when the id or non-text fields change; for `assistant`/`reasoning` streaming text, keep a prefix-aware entry cache (e.g., cache rendered lines for stable markdown blocks or store `(length, lastBlockHash)` and re-render only the tail block). Minimal safe first step: key by `entry.id` + `entry.text.length` + tool fields, avoid stringifying full text twice, and preserve a `lastVersion` fast check for unchanged prefix.
2. `layoutTranscriptViewport` (lines 548–620) calls `totalEstimateAdjusted(exactBlocks)` which loops all 1,000 entries each frame (`lines 593-600`). Maintain a running total estimate in `ReflowCache` (sum of `estimateLines` per id) and only adjust for entries whose version changed, rather than recomputing the sum over all entries every frame.
3. `buildFullscreenFrame` fits every line twice: once in `middleLines = viewport.lines.map(line => fitStyledLine(...))` (line 1541) and again in the final body map (lines 1602–1609); `FramePainter.renderFrameRows` fits a third time (line 222/232). Cache `fitStyledLine` results or skip fitting when line width already equals content width; `fitStyledLine` can fast-path ASCII segments without `splitGraphemes`/`graphemeWidth` (same trick as `width.ts` fast paths).
4. Add trace hooks (for diagnostics completeness) around frame build/paint in `src/ui/fullscreenHost.tsx` `paint()`:
   ```ts
   import { traceStart, traceEnd } from '../system/perfTrace.js';
   const trace = traceStart();
   ... buildFullscreenFrame ...
   traceEnd(trace, 'fullscreen.frame.build', { width: frame.width, height: frame.height, lines: frame.lines.length });
   ```
   and around `painter.paint(...)` with `changedRows`/`bytes`. Off-path overhead is one boolean check.

### B. `src/ui/app.tsx` — reduce O(N) copies and per-delta commits

1. Line 139: `useAgentState(controller, mode === 'fullscreen' ? { throttleMs: 0 } : undefined)` forces a React commit for every delta in full-screen mode. Since `FullscreenHost` paints via `FrameScheduler` (leading-edge, 60 fps cap), consider `{ throttleMs: 16 }` (or 33) in fullscreen too; the scheduler already coalesces, and this only delays state propagation to the next frame, not paint cadence at 20–33/s.
2. Lines 221–232: `transcriptEntries = state.transcript.slice(hiddenBefore); allEntries = [...transcriptEntries, ...extras]; splitEntries = splitLiveTail(transcriptEntries, active)` creates 2–3 full-array copies per delta. Pass `state.transcript` plus `hiddenBefore` to `FullscreenHost` and derive live tail index/a live slice from indices; or memoize `allEntries` by `(state.transcript, hiddenBefore, extras)` only when reference changes (it does each delta, but avoid the extra `splitLiveTail` copy when `active` is true: compute `liveCount`/`liveFromIndex` directly from length + trailing in-flight tools).
3. For the live entry, keep a ref to its rendered lines and update only the changed tail; or have `renderEntryLines` accept an incrementally-parsed model (see markdown memo already added: unchanged blocks now hit `layoutStyledRuns`/`parseInline`/`parseMarkdown` memos, but a single 50 KB paragraph still re-layouts).

### C. Proposed daemon patch (safe later, behavior/protocol visible; not applied)

- `src/daemon/core.ts`: cap/compact `session.events` when length > e.g. 2,048: replace prefix with a new `snapshot` event carrying current state and adjust `sinceSeq`/subscription filtering so a client reattaching from 0 receives snapshot + tail; retain `latestSeq` monotonic. This bounds replay memory/payload from 1.19 MB/session after 10 minutes to ~snapshot + tail (~0.5–0.6 MB) and prevents unbounded heap growth.
- `emitTranscriptDiff` (lines 832–872): avoid `startsWith` over the entire growing message by emitting deltas from the controller's own delta events (or checking `prevEntry === nextEntry` and only comparing the changed tail entry via `length`/suffix check). Also avoid `JSON.stringify` in `signatureOf` per state change by comparing fields directly.

### D. Proposed Windows/path patch (safe later)

- `src/tools/pathSafety.ts` / `toolExecutor.ts` / `engine/turnLoop.ts`: cache `realCwd` per session/controller (`resolveSafePath` currently calls `fs.realpath(cwd)` per tool call) and pass the already-resolved real path from `resolveSafePath`/tool context into `canonicalPath`, eliminating 2 of the 3 realpath calls per path tool execution. In `NodeProcessRunner.killTree`, consider killing the child tree without spawning `taskkill` when the child has no grandchildren, or reuse a single taskkill path on timeout.

---

## 11. Deliverable summary

- **Report**: this file (`docs/PERF-REPORT.md`) with measured baseline/after numbers, reproduction commands, ranked table, CPU/GC/handle evidence, and documented UI-task patches.
- **Harnesses**: `scripts/perf/{render-bench,daemon-bench,network-bench,startup-bench,windows-bench,hang-repro,react-bench,sse-scale-bench,trace-summary}.mjs` + shared `lib.mjs`.
- **Safe fixes**: 12 areas listed in §9, microbenchmarked above, covered by 11 new tests + existing 308 tests.
- **Top 5 causes**: (1) synchronous whole-entry layout/render per delta (1.69 s stall on 50 KB, 43.7 ms p50 frame+paint; fixed to 175 ms / 5.6 ms, remaining UI incremental patch), (2) daemon replay per-event copies + unbounded log (527 ms → 4.4 ms via batching; log compaction proposed), (3) eager Ink/UI import in single bundle (492–733 ms → 86 ms via tsup splitting), (4) O(n²) process output cap (240 ms → 6.5 ms), (5) double session decrypt/parse on daemon list (5.08 ms → 2.72 ms; cache proposed).
- **PR**: opened draft against `main` on `M3-mo2/ordodev-cli` (see commit/PR URL in final response).
