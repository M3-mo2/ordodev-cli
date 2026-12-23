/** Minimal logger; debug output only when ORDODEV_DEBUG is enabled. */

import type { Logger } from '../core/interfaces.js';
import { sanitizeModelText } from '../core/modelLabel.js';

export class ConsoleLogger implements Logger {
  constructor(private readonly debugEnabled: boolean) {}

  debug(message: string, ...args: unknown[]): void {
    if (this.debugEnabled) console.error(`[debug] ${sanitizeModelText(message)}`, ...args);
  }

  warn(message: string, ...args: unknown[]): void {
    console.error(sanitizeModelText(message), ...args);
  }
}
