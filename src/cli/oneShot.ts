/** Non-interactive one-shot mode: run one turn loop and print the final assistant text. */

import { sanitizeModelText } from '../core/modelLabel.js';
import { parseApproveList } from '../engine/approval.js';
import type { CliServices } from './context.js';

export interface OneShotOptions {
  prompt: string;
  yolo?: boolean;
  approve?: string;
}

export async function runOneShot(services: CliServices, options: OneShotOptions): Promise<number> {
  const token = await services.credentials.getToken();
  if (!token) {
    const { printNonInteractiveSignIn } = await import('./welcomeLogin.js');
    await printNonInteractiveSignIn(services);
    return 1;
  }

  if (options.yolo) {
    services.io.errLine('Warning: --yolo auto-approves all write/exec tool actions.');
  }

  const controller = services.makeController({
    token,
    record: null,
    cwd: services.cwd,
    approvalMode: 'noninteractive',
    yolo: options.yolo === true,
    autoApprove: parseApproveList(options.approve),
  });

  await controller.submit(options.prompt);
  const state = controller.getState();
  if (state.status === 'error' || state.error) {
    services.io.errLine(sanitizeModelText(state.error ?? 'Request failed.'));
    return 1;
  }

  const entries = state.transcript;
  let lastToolIndex = -1;
  for (let index = 0; index < entries.length; index += 1) {
    if (entries[index]?.kind === 'tool') lastToolIndex = index;
  }
  const tail = lastToolIndex >= 0 ? entries.slice(lastToolIndex + 1) : entries;
  const assistantEntries = tail.filter((entry) => entry.kind === 'assistant');
  const finalText = assistantEntries[assistantEntries.length - 1]?.text ?? '';
  if (finalText) services.io.outLine(finalText);
  controller.quit();
  return 0;
}
