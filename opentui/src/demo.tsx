import { CliRenderEvents, createCliRenderer } from '@opentui/core';
import { createRoot } from '@opentui/react';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { App } from './App.js';

if (!process.env.ORDODEV_SHAPING) {
  // Windows Terminal / VS Code shape Arabic natively (DirectWrite): keep base letters and let the
  // terminal shape them, otherwise shaped presentation forms fall back to a proportional font and
  // overlap in cells. Everywhere else OpenTUI must ship shaped glyphs itself.
  const nativeShaping =
    process.platform === 'win32' && Boolean(process.env.WT_SESSION || process.env.TERM_PROGRAM);
  process.env.ORDODEV_SHAPING = nativeShaping ? 'off' : 'on';
}

const probePath = process.env.ORDODEV_OPENTUI_PROBE;
const bootTime = performance.now();
const probe = {
  write(line: Record<string, unknown>) {
    if (!probePath) return;
    try {
      appendFileSync(probePath, `${JSON.stringify(line)}\n`);
    } catch {
      // Ignore probe write errors — the demo must never depend on logging.
    }
  },
};

if (probePath) {
  mkdirSync(dirname(probePath), { recursive: true });
  writeFileSync(probePath, '');
}

const renderer = await createCliRenderer({
  exitOnCtrlC: false,
  autoFocus: false,
  enableMouseMovement: true,
  targetFps: 60,
  maxFps: 60,
  gatherStats: Boolean(probePath),
});

let firstFrameLogged = false;
let frameDeltas: number[] = [];
let lastFrameAt = performance.now();
let probeTimer: ReturnType<typeof setInterval> | undefined;

if (probePath) {
  renderer.on(CliRenderEvents.FRAME, () => {
    const now = performance.now();
    if (!firstFrameLogged) {
      firstFrameLogged = true;
      probe.write({
        event: 'first-frame',
        msSinceBoot: Number((now - bootTime).toFixed(2)),
        msSinceProcessStart: Number((process.uptime() * 1000).toFixed(2)),
        width: renderer.width,
        height: renderer.height,
      });
    }
    frameDeltas.push(now - lastFrameAt);
    lastFrameAt = now;
  });
  probeTimer = setInterval(() => {
    const stats = renderer.getStats();
    const deltas = frameDeltas;
    frameDeltas = [];
    const sorted = [...deltas].sort((a, b) => a - b);
    const sum = deltas.reduce((acc, value) => acc + value, 0);
    probe.write({
      event: 'fps',
      atMs: Number((performance.now() - bootTime).toFixed(1)),
      fps: stats.fps,
      frames: deltas.length,
      avgDtMs: deltas.length > 0 ? Number((sum / deltas.length).toFixed(2)) : null,
      p95DtMs:
        sorted.length > 0
          ? Number(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]!.toFixed(2))
          : null,
      maxDtMs: sorted.length > 0 ? Number(sorted[sorted.length - 1]!.toFixed(2)) : null,
      width: renderer.width,
      height: renderer.height,
    });
  }, 1000);
  if (typeof probeTimer.unref === 'function') probeTimer.unref();
}

renderer.setTerminalTitle('OrdoDev · OpenTUI spike');
const root = createRoot(renderer);
root.render(<App />);

renderer.on('destroy', () => {
  if (probeTimer !== undefined) clearInterval(probeTimer);
  probe.write({ event: 'destroy', atMs: Number((performance.now() - bootTime).toFixed(1)) });
  try {
    root.unmount();
  } finally {
    process.exit(0);
  }
});
