/** Minimal logger; debug output only when ORDODEV_DEBUG is enabled. Secrets are redacted. */

import type { Logger } from '../core/interfaces.js';
import { sanitizeModelText } from '../core/modelLabel.js';
import { redactArgs, redactString } from '../core/redact.js';

export class ConsoleLogger implements Logger {
  constructor(
    private readonly debugEnabled: boolean,
    private readonly secrets: readonly string[] = [],
  ) {}

  debug(message: string, ...args: unknown[]): void {
    if (this.debugEnabled) {
      console.error(
        `[debug] ${sanitizeModelText(redactString(message, this.secrets))}`,
        ...redactArgs(args, this.secrets),
      );
    }
  }

  warn(message: string, ...args: unknown[]): void {
    console.error(
      sanitizeModelText(redactString(message, this.secrets)),
      ...redactArgs(args, this.secrets),
    );
  }
}
