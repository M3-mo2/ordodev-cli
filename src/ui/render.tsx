/** Ink render entry point for the interactive UI. */

import React from 'react';
import { render } from 'ink';
import type { AgentController } from '../core/types.js';
import { InkApp } from './inkApp.js';

export async function runInkApp(
  controller: AgentController,
  options: { version: string },
): Promise<void> {
  const instance = render(
    React.createElement(InkApp, { controller, version: options.version }),
    { exitOnCtrlC: false },
  );
  await instance.waitUntilExit();
}
