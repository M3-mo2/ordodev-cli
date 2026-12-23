/** Formats CLI errors as friendly one-liners; stack traces only with ORDODEV_DEBUG. */

import { sanitizeModelText } from '../core/modelLabel.js';

export function formatCliError(error: unknown, debug: boolean): string {
  if (debug && error instanceof Error && error.stack) return sanitizeModelText(error.stack);
  if (error instanceof Error) return sanitizeModelText(error.message || error.name);
  return sanitizeModelText(String(error));
}
