/** Mounts the existing OrdoDev App on the engine2 reconciler (ORDODEV_RENDERER=v2). */

import React from 'react';
import type { AgentController, SessionRecord } from '../core/types.js';
import type { RunInkAppOptions } from '../ui/render.js';
import type { InkOutcome } from '../ui/app.js';
import { App } from '../ui/app.js';
import { createStickyTerminalSession, createTerminalSession } from '../ui/terminal.js';
import { resolveStickyFooter } from '../ui/stickyFooter.js';
import { resolveTheme } from '../ui/theme.js';
import { ensureYoga } from './layout.js';
import { renderEngine2 } from './components.js';

function resolveV2Mode(env: NodeJS.ProcessEnv, isTTY: boolean): 'inline' | 'fullscreen' {
  if (!isTTY) return 'inline';
  if (env.CI === '1' || env.CI === 'true') return 'inline';
  if (env.ORDODEV_INLINE === '1' || env.ORDODEV_INLINE === 'true') return 'inline';
  if (env.ORDODEV_FULLSCREEN === '0' || env.ORDODEV_NO_ALT_SCREEN === '1') return 'inline';
  if (env.ORDODEV_FULLSCREEN === '1' || env.ORDODEV_FULLSCREEN === 'true') return 'fullscreen';
  return 'inline';
}

export async function ensureEngine2Ready(
  loader?: () => Promise<unknown>,
): Promise<void> {
  await ensureYoga(loader);
}

export async function runInkV2App(
  controller: AgentController,
  options: RunInkAppOptions,
): Promise<InkOutcome> {
  await ensureYoga();
  const stdout = options.stdout ?? process.stdout;
  const stdin = options.stdin ?? process.stdin;
  const env = options.env ?? process.env;
  const mode = resolveV2Mode(env, Boolean(stdout.isTTY));
  const useAltScreen = mode === 'fullscreen';
  const sticky =
    mode === 'inline' &&
    resolveStickyFooter({
      env,
      isTTY: Boolean(stdout.isTTY),
    });
  const theme = resolveTheme(env, Boolean(stdout.isTTY), { theme: options.theme });
  const animateBanner =
    mode === 'inline' &&
    Boolean(stdout.isTTY) &&
    theme.color &&
    !theme.ascii &&
    env.ORDODEV_NO_ANIMATION !== '1';

  const terminal = useAltScreen
    ? createTerminalSession((data) => stdout.write(data), true)
    : createStickyTerminalSession((data) => stdout.write(data), sticky);
  let outcome: InkOutcome = { type: 'quit' };
  let restored = false;
  const restore = () => {
    if (!restored) restored = true;
    terminal.restore();
  };
  if (useAltScreen || sticky) terminal.enter();

  const onSignal = () => {
    controller.quit();
    try {
      instance?.unmount();
    } catch {
      // Already unmounted.
    }
    restore();
    process.exitCode = 0;
  };
  const onExit = () => {
    terminal.restore();
  };
  let instance: ReturnType<typeof renderEngine2> | undefined;

  const continueFromSuspend = () => {
    process.on('SIGTSTP', onSigTstp);
    if (useAltScreen || sticky) terminal.enter();
  };
  const suspend = () => {
    terminal.restore();
    process.removeListener('SIGTSTP', onSigTstp);
    process.once('SIGCONT', continueFromSuspend);
    process.kill(process.pid, 'SIGTSTP');
  };
  const onSigTstp = () => {
    suspend();
  };

  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  process.on('SIGHUP', onSignal);
  process.on('SIGBREAK', onSignal);
  process.on('SIGTSTP', onSigTstp);
  process.on('exit', onExit);

  try {
    instance = renderEngine2(
      React.createElement(App, {
        controller,
        dispatcher: options.dispatcher,
        version: options.version,
        history: options.history,
        theme,
        mode,
        sticky,
        animateBanner,
        showBanner: options.showBanner !== false,
        updateCheck: options.updateCheck,
        onSuspend: suspend,
        onOutcome: (next: InkOutcome) => {
          outcome = next;
        },
      }),
      {
        stdout: stdout as unknown as NonNullable<Parameters<typeof renderEngine2>[1]>['stdout'],
        stdin: stdin as unknown as NonNullable<Parameters<typeof renderEngine2>[1]>['stdin'],
        env,
        columns: stdout.columns,
        rows: stdout.rows,
        mode,
        sticky,
      },
    );
    await instance.waitUntilExit();
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    process.off('SIGHUP', onSignal);
    process.off('SIGBREAK', onSignal);
    process.off('SIGTSTP', onSigTstp);
    process.off('SIGCONT', continueFromSuspend);
    process.off('exit', onExit);
    try {
      instance?.unmount();
    } catch {
      // Already unmounted by useApp().exit().
    }
    restore();
    if (outcome.type === 'quit') {
      await controller.shutdown?.().catch(() => undefined);
    }
    if (useAltScreen) {
      const state = controller.getState();
      const count = state.transcript.length;
      const shortId = state.sessionId ? state.sessionId.slice(0, 8) : '-';
      stdout.write(
        `OrdoDev ${options.version} · session ${shortId} · ${count} ${count === 1 ? 'entry' : 'entries'}\n`,
      );
    } else if (outcome.type === 'quit') {
      stdout.write('Goodbye.\n');
    }
  }
  return outcome;
}

export type { SessionRecord };
