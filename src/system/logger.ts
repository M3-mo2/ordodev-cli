/** Minimal logger; debug output only when ORDODEV_DEBUG is enabled. */

import type { Logger } from '../core/interfaces.js';

export class ConsoleLogger implements Logger {
  constructor(private readonly debugEnabled: boolean) {}

  debug(message: string, ...args: unknown[]): void {
    if (this.debugEnabled) console.error(`[debug] ${message}`, ...args);
  }

  warn(message: string, ...args: unknown[]): void {
    console.error(message, ...args);
  }
}
