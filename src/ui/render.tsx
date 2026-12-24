/** Ink render entry point: inline terminal chat by default, full-screen only with ORDODEV_FULLSCREEN=1, clean restore. */

import React from 'react';
import { render } from './ink.js';
import type { AgentController, SessionRecord } from '../core/types.js';
import type { CommandDispatcher } from '../cli/commands/types.js';
import type { HistoryStore } from '../cli/history.js';
import { App, type InkOutcome } from './app.js';
import { createStickyTerminalSession, createTerminalSession } from './terminal.js';
import { resolveStickyFooter } from './stickyFooter.js';
import { resolveTheme, type ThemeMode } from './theme.js';
import { resolveRenderer } from '../ui2/flag.js';

export interface RunInkAppOptions {
  version: string;
  dispatcher: CommandDispatcher;
  history?: HistoryStore;
  theme?: ThemeMode;
  showBanner?: boolean;
  updateCheck?: () => Promise<string | null>;
  /** Test seams; production uses process.stdout/stdin/env. */
  stdout?: NodeJS.WriteStream;
  stdin?: NodeJS.ReadStream;
  env?: NodeJS.ProcessEnv;
}

export function resolveUiMode(
  env: NodeJS.ProcessEnv = process.env,
  isTTY: boolean = Boolean(process.stdout.isTTY),
): 'inline' | 'fullscreen' {
  if (!isTTY) return 'inline';
  if (env.CI === '1' || env.CI === 'true') return 'inline';
  if (env.ORDODEV_INLINE === '1' || env.ORDODEV_INLINE === 'true') return 'inline';
  if (env.ORDODEV_FULLSCREEN === '0' || env.ORDODEV_NO_ALT_SCREEN === '1') return 'inline';
  if (env.ORDODEV_FULLSCREEN === '1' || env.ORDODEV_FULLSCREEN === 'true') return 'fullscreen';
  return 'inline';
}

export async function runInkApp(
  controller: AgentController,
  options: RunInkAppOptions,
): Promise<InkOutcome> {
  const stdout = options.stdout ?? process.stdout;
  const stdin = options.stdin ?? process.stdin;
  const env = options.env ?? process.env;
  if (resolveRenderer(env) === 'v2') {
    try {
      const { runInkV2App } = await import('../ui2/renderV2.js');
      return await runInkV2App(controller, options);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      try {
        process.stderr.write(
          `[ordodev] renderer v2 unavailable (${detail}); falling back to v1\n`,
        );
      } catch {
        // Ignore stderr write failures.
      }
    }
  }
  const rendererEnv: NodeJS.ProcessEnv =
    resolveRenderer(env) === 'v2' ? { ...env, ORDODEV_RENDERER: 'v1' } : env;
  const mode = resolveUiMode(env, Boolean(stdout.isTTY));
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
    if (!restored) {
      restored = true;
    }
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

  let instance: ReturnType<typeof render> | undefined;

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
    instance = render(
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
        exitOnCtrlC: false,
        env: rendererEnv,
        ...(options.stdout ? { stdout: options.stdout } : {}),
        ...(options.stdin ? { stdin: options.stdin } : {}),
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
