/** Formats CLI errors as friendly one-liners; stack traces only with ORDODEV_DEBUG. */

import { sanitizeModelText } from '../core/modelLabel.js';
import { redactString } from '../core/redact.js';

export function formatCliError(error: unknown, debug: boolean): string {
  if (debug && error instanceof Error && error.stack) {
    return sanitizeModelText(redactString(error.stack));
  }
  if (error instanceof Error) return sanitizeModelText(redactString(error.message || error.name));
  return sanitizeModelText(redactString(String(error)));
}
