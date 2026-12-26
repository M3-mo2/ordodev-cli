/** Opens the Ink interactive REPL for a controller, printing the --yolo warning first. */

import type { AgentController, Permission } from '../core/types.js';
import { CliCommandDispatcher } from './commands/dispatcher.js';
import type { CommandDispatcher } from './commands/types.js';
import type { CliServices } from './context.js';
import { createMemoryHistoryStore } from './history.js';
import { createUpdateChecker } from './updateNotice.js';
import { maybeRunOpenTuiApp } from '../ui/tuiRuntime.js';

export interface RunInteractiveOptions {
  yolo?: boolean;
  token?: string;
  autoApprove?: Permission[];
  cwd?: string;
  dispatcher?: CommandDispatcher;
  showBanner?: boolean;
  updateCheck?: () => Promise<string | null>;
  autoApproveEnabled?: boolean;
}

export async function runInteractive(
  services: CliServices,
  controller: AgentController,
  options: RunInteractiveOptions = {},
): Promise<void> {
  if (options.yolo) {
    services.io.errLine('Warning: --yolo auto-approves all write/exec tool actions.');
  }
  const stdin = services.terminal?.stdin ?? process.stdin;
  const isTTY = services.terminal?.isTTY ?? Boolean((stdin as unknown as { isTTY?: boolean }).isTTY);
  if (!isTTY) {
    services.io.errLine('Interactive mode requires a terminal. Use `ordo -p "your prompt"` for one-shot prompts.');
    return;
  }
  const { runInkApp } = await import('../ui/render.js');
  const history = services.history ?? createMemoryHistoryStore();
  const env = services.terminal?.env ?? process.env;
  const updateCheck =
    options.updateCheck ??
    createUpdateChecker({
      currentVersion: services.version,
      home: services.paths?.home ?? '',
      env,
      isTTY,
    });
  const autoApproveEnabled =
    options.autoApproveEnabled ?? services.config?.autoApprove ?? false;
  let current = controller;
  for (;;) {
    const dispatcher =
      options.dispatcher ??
      new CliCommandDispatcher({ services, getState: () => current.getState() });
    const inkOptions = {
      version: services.version,
      dispatcher,
      history,
      theme: services.config.theme,
      showBanner: options.showBanner,
      updateCheck,
      ...(services.terminal?.stdout ? { stdout: services.terminal.stdout } : {}),
      ...(services.terminal?.stdin ? { stdin: services.terminal.stdin } : {}),
      ...(services.terminal?.env ? { env: services.terminal.env } : {}),
      autoApproveEnabled,
    };
    const openTuiOutcome = await maybeRunOpenTuiApp(services, {
      controller: current,
      version: services.version,
      dispatcher,
      history,
      theme: services.config.theme,
      showBanner: options.showBanner,
      updateCheck,
      env: services.terminal?.env ?? process.env,
      autoApprove: autoApproveEnabled,
    });
    const outcome = openTuiOutcome ?? (await runInkApp(current, inkOptions));
    if (outcome.type === 'quit') {
      await current.shutdown?.().catch(() => undefined);
      return;
    }
    if (outcome.type === 'resume') {
      if (options.token === undefined) return;
      current = services.makeController({
        token: options.token,
        record: outcome.record,
        cwd: outcome.record.cwd,
        approvalMode: 'interactive',
        yolo: options.yolo === true,
        autoApprove: options.autoApprove,
      });
      continue;
    }
    return;
  }
}
