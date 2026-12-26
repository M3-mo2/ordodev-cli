import { CliRenderEvents, createCliRenderer } from '@opentui/core';
import { createRoot } from '@opentui/react';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { AgentController, SessionRecord } from '../../src/core/types.js';
import type { CommandDispatcher } from '../../src/cli/commands/types.js';
import type { HistoryStore } from '../../src/cli/history.js';
import type { CliServices, CliTerminal } from '../../src/cli/context.js';
import type { ThemeMode } from '../../src/ui/theme.js';
import {
  createDeviceLoginFlow,
  formatSignedInLine,
  isDeviceLoginFailure,
  isDeviceLoginSuccess,
  type DeviceLoginSuccess,
} from '../../src/cli/deviceLogin.js';
import type { WelcomeReason } from '../../src/ui/welcomeView.js';
import { RealApp, type OpenTuiOutcome } from './RealApp.js';
import { WelcomeApp } from './WelcomeApp.js';

if (!process.env.ORDODEV_SHAPING) {
  // Windows Terminal / VS Code shape Arabic natively (DirectWrite): keep base letters and let the
  // terminal shape them, otherwise shaped presentation forms fall back to a proportional font and
  // overlap in cells. Everywhere else OpenTUI must ship shaped glyphs itself.
  const nativeShaping =
    process.platform === 'win32' && Boolean(process.env.WT_SESSION || process.env.TERM_PROGRAM);
  process.env.ORDODEV_SHAPING = nativeShaping ? 'off' : 'on';
}

export interface RunOpenTuiAppOptions {
  controller: AgentController;
  dispatcher: CommandDispatcher;
  version: string;
  history?: HistoryStore;
  theme?: ThemeMode;
  showBanner?: boolean;
  updateCheck?: () => Promise<string | null>;
  env?: NodeJS.ProcessEnv;
  autoApprove?: boolean;
}

export interface RunOpenTuiWelcomeOptions {
  services: CliServices;
  reason: WelcomeReason;
  terminal?: CliTerminal;
}

export type OpenTuiWelcomeOutcome =
  | { status: 'approved'; result: DeviceLoginSuccess; successLine: string }
  | { status: 'cancelled' }
  | { status: 'failed'; failure?: import('../../src/cli/deviceLogin.js').DeviceLoginFailure; message?: string };

interface Probe {
  write(line: Record<string, unknown>): void;
  timer?: ReturnType<typeof setInterval>;
  stop(): void;
}

function startProbe(bootTime: number, renderer: Awaited<ReturnType<typeof createCliRenderer>>): Probe {
  const probePath = process.env.ORDODEV_OPENTUI_PROBE;
  if (!probePath) {
    return { write: () => undefined, stop: () => undefined };
  }
  try {
    mkdirSync(dirname(probePath), { recursive: true });
    writeFileSync(probePath, '');
  } catch {
    return { write: () => undefined, stop: () => undefined };
  }
  const write = (line: Record<string, unknown>) => {
    try {
      appendFileSync(probePath, `${JSON.stringify(line)}\n`);
    } catch {
      // Probe logging must never break the TUI.
    }
  };
  let firstFrame = false;
  let frameDeltas: number[] = [];
  let lastFrameAt = performance.now();
  renderer.on(CliRenderEvents.FRAME, () => {
    const now = performance.now();
    if (!firstFrame) {
      firstFrame = true;
      write({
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
  const timer = setInterval(() => {
    const stats = renderer.getStats();
    const deltas = frameDeltas;
    frameDeltas = [];
    const sorted = [...deltas].sort((a, b) => a - b);
    const sum = deltas.reduce((acc, value) => acc + value, 0);
    write({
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
  if (typeof timer.unref === 'function') timer.unref();
  return {
    write,
    timer,
    stop() {
      if (timer) clearInterval(timer);
      write({ event: 'destroy', atMs: Number((performance.now() - bootTime).toFixed(1)) });
    },
  };
}

export async function runOpenTuiApp(options: RunOpenTuiAppOptions): Promise<OpenTuiOutcome> {
  const bootTime = performance.now();
  const renderer = await createCliRenderer({
    exitOnCtrlC: false,
    autoFocus: false,
    enableMouseMovement: true,
    targetFps: 60,
    maxFps: 60,
    gatherStats: Boolean(process.env.ORDODEV_OPENTUI_PROBE),
  });
  const probe = startProbe(bootTime, renderer);
  renderer.setTerminalTitle('OrdoDev');
  const root = createRoot(renderer);
  let settle: ((outcome: OpenTuiOutcome) => void) | null = null;
  const done = new Promise<OpenTuiOutcome>((resolve) => {
    settle = resolve;
  });
  let settled = false;
  const finish = (outcome: OpenTuiOutcome) => {
    if (settled) return;
    settled = true;
    settle?.(outcome);
  };
  root.render(
    <RealApp
      controller={options.controller}
      dispatcher={options.dispatcher}
      version={options.version}
      history={options.history}
      theme={options.theme}
      showBanner={options.showBanner}
      updateCheck={options.updateCheck}
      env={options.env}
      initialAutoApprove={options.autoApprove}
      onOutcome={finish}
    />,
  );
  const onSignal = () => {
    options.controller.interrupt();
    finish({ type: 'quit' });
  };
  const onTerm = () => finish({ type: 'quit' });
  process.once('SIGTERM', onTerm);
  process.once('SIGHUP', onTerm);
  process.once('SIGINT', onSignal);
  let outcome: OpenTuiOutcome = { type: 'quit' };
  try {
    outcome = await done;
  } finally {
    process.off('SIGTERM', onTerm);
    process.off('SIGHUP', onTerm);
    process.off('SIGINT', onSignal);
    probe.stop();
    try {
      root.unmount();
    } catch {
      // Ignore unmount errors after renderer teardown.
    }
    if (!renderer.isDestroyed) renderer.destroy();
  }
  return outcome;
}

export async function runOpenTuiWelcome(options: RunOpenTuiWelcomeOptions): Promise<OpenTuiWelcomeOutcome> {
  const bootTime = performance.now();
  const renderer = await createCliRenderer({
    exitOnCtrlC: false,
    autoFocus: false,
    enableMouseMovement: true,
    targetFps: 60,
    maxFps: 60,
    gatherStats: Boolean(process.env.ORDODEV_OPENTUI_PROBE),
  });
  const probe = startProbe(bootTime, renderer);
  renderer.setTerminalTitle('OrdoDev · Sign in');
  const flow = createDeviceLoginFlow(options.services, {
    renewOnExpiry: true,
    fetchBalance: true,
  });
  const root = createRoot(renderer);
  let settle: ((outcome: OpenTuiWelcomeOutcome) => void) | null = null;
  const done = new Promise<OpenTuiWelcomeOutcome>((resolve) => {
    settle = resolve;
  });
  let settled = false;
  const finish = (outcome: OpenTuiWelcomeOutcome) => {
    if (settled) return;
    settled = true;
    settle?.(outcome);
  };
  const subscription = flow.subscribe((state) => {
    if (state.phase === 'approved') {
      finish({
        status: 'approved',
        result: state.result,
        successLine: formatSignedInLine(state.result),
      });
    } else if (state.phase === 'cancelled') {
      finish({ status: 'cancelled' });
    } else if (state.phase === 'failed') {
      finish({ status: 'failed', failure: state.failure, message: state.failure.message });
    }
  });
  root.render(
    <WelcomeApp
      flow={flow}
      reason={options.reason}
      env={options.terminal?.env ?? process.env}
      onCancel={() => flow.cancel()}
      onReady={() => undefined}
    />,
  );
  void flow
    .run()
    .then((outcome) => {
      if (settled) return;
      if (outcome === 'cancelled') finish({ status: 'cancelled' });
      else if (isDeviceLoginFailure(outcome)) finish({ status: 'failed', failure: outcome, message: outcome.message });
      else if (isDeviceLoginSuccess(outcome)) {
        finish({ status: 'approved', result: outcome, successLine: formatSignedInLine(outcome) });
      } else finish({ status: 'failed', message: 'Sign-in did not complete.' });
    })
    .catch((error: unknown) => {
      if (settled) return;
      const message = error instanceof Error ? error.message : String(error);
      finish({ status: 'failed', message });
    });
  const onTerm = () => flow.cancel();
  process.once('SIGTERM', onTerm);
  process.once('SIGHUP', onTerm);
  let outcome: OpenTuiWelcomeOutcome = { status: 'cancelled' };
  try {
    outcome = await done;
  } finally {
    process.off('SIGTERM', onTerm);
    process.off('SIGHUP', onTerm);
    subscription();
    if (outcome.status !== 'approved' && outcome.status !== 'failed') flow.cancel();
    probe.stop();
    try {
      root.unmount();
    } catch {
      // Ignore.
    }
    if (!renderer.isDestroyed) renderer.destroy();
  }
  return outcome;
}

export type { SessionRecord };
