/** Small in-memory ring buffer of recent sanitized CLI actions included in fatal logs. */

export const MAX_RECENT_ACTIONS = 20;

let actions: string[] = [];

export function recordAction(action: string): void {
  const cleaned = action.replace(/[\r\n]+/g, ' ').trim().slice(0, 240);
  if (!cleaned) return;
  actions.push(`${new Date().toISOString()} ${cleaned}`);
  if (actions.length > MAX_RECENT_ACTIONS) {
    actions = actions.slice(actions.length - MAX_RECENT_ACTIONS);
  }
}

export function recentActions(limit = MAX_RECENT_ACTIONS): string[] {
  if (limit <= 0) return [];
  return actions.slice(-limit);
}

export function resetActionLog(): void {
  actions = [];
}
