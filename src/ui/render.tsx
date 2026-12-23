/** Ink render entry point with alternate screen, clean restore on every exit path. */

import React from 'react';
import { render } from 'ink';
import type { AgentController, SessionRecord } from '../core/types.js';
import type { CommandDispatcher } from '../cli/commands/types.js';
import type { HistoryStore } from '../cli/history.js';
import { App, type InkOutcome } from './app.js';
import { createTerminalSession } from './terminal.js';

export interface RunInkAppOptions {
  version: string;
  dispatcher: CommandDispatcher;
  history?: HistoryStore;
}

export async function runInkApp(
  controller: AgentController,
  options: RunInkAppOptions,
): Promise<InkOutcome> {
  const stdout = process.stdout;
  const useAltScreen =
    Boolean(stdout.isTTY) && process.env.ORDODEV_NO_ALT_SCREEN !== '1';

  const terminal = createTerminalSession((data) => stdout.write(data), Boolean(stdout.isTTY));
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
        mode: useAltScreen ? 'fullscreen' : 'inline',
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
