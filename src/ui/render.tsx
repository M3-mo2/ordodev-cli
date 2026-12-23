/** Ink render entry point: inline by default, opt-in fullscreen (ORDODEV_FULLSCREEN=1), clean restore. */

import React from 'react';
import { render } from 'ink';
import type { AgentController, SessionRecord } from '../core/types.js';
import type { CommandDispatcher } from '../cli/commands/types.js';
import type { HistoryStore } from '../cli/history.js';
import { App, type InkOutcome } from './app.js';
import { createTerminalSession } from './terminal.js';
import { resolveTheme, type ThemeMode } from './theme.js';

export interface RunInkAppOptions {
  version: string;
  dispatcher: CommandDispatcher;
  history?: HistoryStore;
  theme?: ThemeMode;
}

export function resolveUiMode(
  env: NodeJS.ProcessEnv = process.env,
  isTTY: boolean = Boolean(process.stdout.isTTY),
): 'inline' | 'fullscreen' {
  return isTTY && env.ORDODEV_FULLSCREEN === '1' ? 'fullscreen' : 'inline';
}

export async function runInkApp(
  controller: AgentController,
  options: RunInkAppOptions,
): Promise<InkOutcome> {
  const stdout = process.stdout;
  const mode = resolveUiMode(process.env, Boolean(stdout.isTTY));
  const useAltScreen = mode === 'fullscreen';
  const theme = resolveTheme(process.env, Boolean(stdout.isTTY), { theme: options.theme });
  const animateBanner =
    Boolean(stdout.isTTY) && theme.color && !theme.ascii && process.env.ORDODEV_NO_ANIMATION !== '1';

  const terminal = createTerminalSession((data) => stdout.write(data), useAltScreen);
  let outcome: InkOutcome = { type: 'quit' };
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    terminal.restore();
  };

  if (useAltScreen) terminal.enter();

  const onSignal = () => {
    controller.quit();
    instance?.unmount();
    restore();
  };
  const onExit = () => {
    terminal.restore();
  };

  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  process.on('exit', onExit);

  let instance: ReturnType<typeof render> | undefined;
  try {
    instance = render(
      React.createElement(App, {
        controller,
        dispatcher: options.dispatcher,
        version: options.version,
        history: options.history,
        theme,
        mode,
        animateBanner,
        onOutcome: (next: InkOutcome) => {
          outcome = next;
        },
      }),
      { exitOnCtrlC: false },
    );
    await instance.waitUntilExit();
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    process.off('exit', onExit);
    try {
      instance?.unmount();
    } catch {
      // Already unmounted by useApp().exit().
    }
    restore();
  }

  return outcome;
}

export type { SessionRecord };
