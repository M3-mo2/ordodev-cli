/** Formats CLI errors as friendly one-liners; stack traces only with ORDODEV_DEBUG. */

export function formatCliError(error: unknown, debug: boolean): string {
  if (debug && error instanceof Error && error.stack) return error.stack;
  if (error instanceof Error) return error.message || error.name;
  return String(error);
}
