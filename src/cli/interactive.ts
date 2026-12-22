/** Opens the Ink interactive REPL for a controller, printing the --yolo warning first. */

import type { AgentController } from '../core/types.js';
import type { CliServices } from './context.js';

export async function runInteractive(
  services: CliServices,
  controller: AgentController,
  options: { yolo?: boolean } = {},
): Promise<void> {
  if (options.yolo) {
    services.io.errLine('Warning: --yolo auto-approves all write/exec tool actions.');
  }
  if (!process.stdin.isTTY) {
    services.io.errLine('Interactive mode requires a terminal. Use `ordo -p "your prompt"` for one-shot prompts.');
    return;
  }
  const { runInkApp } = await import('../ui/render.js');
  await runInkApp(controller, { version: services.version });
}
