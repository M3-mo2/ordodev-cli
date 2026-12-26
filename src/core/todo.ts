/** Pure todo-list validation, summaries, markers and reminder helpers (OpenCode-compatible). */

import type { Message, TodoItem, TodoPriority, TodoStatus } from './types.js';

export const TODO_STATUSES: readonly TodoStatus[] = [
  'pending',
  'in_progress',
  'completed',
  'cancelled',
];

export const TODO_PRIORITIES: readonly TodoPriority[] = ['high', 'medium', 'low'];

const STATUS_SET = new Set<string>(TODO_STATUSES);
const PRIORITY_SET = new Set<string>(TODO_PRIORITIES);

export type TodoValidationResult =
  | { ok: true; todos: TodoItem[] }
  | { ok: false; error: string };

export function validateTodoItems(value: unknown): TodoValidationResult {
  if (!Array.isArray(value)) {
    return { ok: false, error: 'todos must be an array' };
  }
  const todos: TodoItem[] = [];
  const ids = new Set<string>();
  for (let index = 0; index < value.length; index += 1) {
    const raw = value[index];
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: `todos[${index}] must be an object` };
    }
    const record = raw as Record<string, unknown>;
    if (typeof record.content !== 'string' || record.content.trim() === '') {
      return { ok: false, error: `todos[${index}].content must be a non-empty string` };
    }
    if (typeof record.status !== 'string' || !STATUS_SET.has(record.status)) {
      return {
        ok: false,
        error: `todos[${index}].status must be one of: ${TODO_STATUSES.join(', ')}`,
      };
    }
    const item: TodoItem = {
      content: record.content,
      status: record.status as TodoStatus,
    };
    if (record.priority !== undefined) {
      if (typeof record.priority !== 'string' || !PRIORITY_SET.has(record.priority)) {
        return {
          ok: false,
          error: `todos[${index}].priority must be one of: ${TODO_PRIORITIES.join(', ')}`,
        };
      }
      item.priority = record.priority as TodoPriority;
    }
    if (record.id !== undefined) {
      if (typeof record.id !== 'string' || record.id.trim() === '') {
        return { ok: false, error: `todos[${index}].id must be a non-empty string` };
      }
      if (ids.has(record.id)) {
        return { ok: false, error: `duplicate todo id "${record.id}"` };
      }
      ids.add(record.id);
      item.id = record.id;
    }
    todos.push(item);
  }
  return { ok: true, todos };
}

export function validateTodoArguments(args: Record<string, unknown>): TodoValidationResult {
  if (!Object.prototype.hasOwnProperty.call(args, 'todos')) {
    return { ok: false, error: 'todos is required (send the full updated list)' };
  }
  return validateTodoItems(args.todos);
}

/** Tolerant parser for UI rendering and legacy persisted records. */
export function parseTodosLoose(value: unknown): TodoItem[] {
  let current: unknown = value;
  if (typeof current === 'string') {
    try {
      current = JSON.parse(current);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(current)) return [];
  const todos: TodoItem[] = [];
  const ids = new Set<string>();
  for (const raw of current) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const record = raw as Record<string, unknown>;
    if (typeof record.content !== 'string' || record.content === '') continue;
    const status = typeof record.status === 'string' && STATUS_SET.has(record.status)
      ? (record.status as TodoStatus)
      : 'pending';
    const item: TodoItem = { content: record.content, status };
    if (typeof record.priority === 'string' && PRIORITY_SET.has(record.priority)) {
      item.priority = record.priority as TodoPriority;
    }
    if (typeof record.id === 'string' && record.id !== '' && !ids.has(record.id)) {
      ids.add(record.id);
      item.id = record.id;
    }
    todos.push(item);
  }
  return todos;
}

/** Extract a todo list from tool call arguments (object or JSON string). */
export function todosFromArguments(args: unknown): TodoItem[] {
  let value: unknown = args;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  return parseTodosLoose((value as Record<string, unknown>).todos);
}

/** Exact OpenCode TodoTool.summarize behavior (packages/core/src/tool/plugin/todo.ts). */
export function summarizeTodos(todos: readonly TodoItem[]): string {
  if (todos.length === 0) return 'Todos cleared';
  const count = (status: TodoStatus) => todos.filter((todo) => todo.status === status).length;
  const counts = [
    `${count('completed')}/${todos.length} completed`,
    ...(['in_progress', 'pending', 'cancelled'] as const).flatMap((status) =>
      count(status) ? [`${count(status)} ${status.replace('_', ' ')}`] : [],
    ),
  ].join(', ');
  const active = todos
    .filter((todo) => todo.status === 'in_progress')
    .map((todo) => JSON.stringify(todo.content));
  return `Todos updated: ${counts}${active.length ? `. In progress: ${active.join(', ')}` : ''}`;
}

/** Compact header summary for the UI/tool row (e.g. `2/5 completed`). */
export function todoProgressSummary(todos: readonly TodoItem[]): string {
  if (todos.length === 0) return 'cleared';
  const completed = todos.filter((todo) => todo.status === 'completed').length;
  const inProgress = todos.filter((todo) => todo.status === 'in_progress').length;
  const pending = todos.filter((todo) => todo.status === 'pending').length;
  const cancelled = todos.filter((todo) => todo.status === 'cancelled').length;
  return [
    `${completed}/${todos.length} completed`,
    ...(inProgress ? [`${inProgress} in progress`] : []),
    ...(pending ? [`${pending} pending`] : []),
    ...(cancelled ? [`${cancelled} cancelled`] : []),
  ].join(', ');
}

export function todoMarker(status: TodoStatus, ascii = false): string {
  if (status === 'completed') return ascii ? '[x]' : '[✓]';
  if (status === 'in_progress') return ascii ? '[>]' : '[•]';
  if (status === 'cancelled') return '[-]';
  return '[ ]';
}

export function hasUnfinishedTodos(todos: readonly TodoItem[]): boolean {
  return todos.some((todo) => todo.status === 'pending' || todo.status === 'in_progress');
}

export function unfinishedTodos(todos: readonly TodoItem[]): TodoItem[] {
  return todos.filter((todo) => todo.status === 'pending' || todo.status === 'in_progress');
}

/** Latest completed `todowrite` call in conversation history (OpenCode's sessionTodos rule). */
export function deriveTodosFromMessages(messages: readonly Message[]): TodoItem[] {
  const calls = new Map<string, { name: string; arguments: unknown }>();
  let latest: { id: string; arguments: unknown } | null = null;
  let latestResult: string | null = null;
  for (const message of messages) {
    if (message.role === 'assistant') {
      for (const call of message.tool_calls ?? []) {
        calls.set(call.id, { name: call.name, arguments: call.arguments });
        if (call.name === 'todowrite') {
          latest = { id: call.id, arguments: call.arguments };
          latestResult = null;
        }
      }
      continue;
    }
    if (message.role === 'tool' && message.tool_call_id) {
      const call = calls.get(message.tool_call_id);
      if (!call || call.name !== 'todowrite') continue;
      if (latest && latest.id === message.tool_call_id) {
        latestResult = message.content;
      }
    }
  }
  if (!latest || latestResult === null || latestResult.startsWith('error:')) return [];
  return todosFromArguments(latest.arguments);
}

export const TODO_REMINDER_PREFIX = '<system-reminder>\nYou have unfinished todos';

export function todoReminderText(todos: readonly TodoItem[]): string {
  const lines = unfinishedTodos(todos).map(
    (todo) => `- [${todo.status}] ${todo.content}`,
  );
  return [
    TODO_REMINDER_PREFIX,
    ...lines,
    'Update the todo list with the todowrite tool as you work, and mark items completed as soon as they are actually done. Only stop when all tasks are completed or cancelled.',
    '</system-reminder>',
  ].join('\n');
}

export function isTodoReminderMessage(content: string): boolean {
  return content.startsWith(TODO_REMINDER_PREFIX);
}

export function todoListFingerprint(todos: readonly TodoItem[]): string {
  return JSON.stringify(todos.map((todo) => [todo.id ?? '', todo.content, todo.status, todo.priority ?? '']));
}
