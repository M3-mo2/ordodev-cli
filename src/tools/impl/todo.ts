/** todowrite / todoread tools: session-scoped working plan (OpenCode-compatible semantics). */

import { ToolError } from '../../core/errors.js';
import {
  summarizeTodos,
  validateTodoArguments,
} from '../../core/todo.js';
import type { Tool, ToolContext } from '../../core/types.js';

export const todoWriteTool: Tool = {
  name: 'todowrite',
  permission: 'read',
  async execute(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    const parsed = validateTodoArguments(args);
    if (!parsed.ok) throw new ToolError(parsed.error);
    const access = ctx.todos;
    if (!access) throw new ToolError('todo list is unavailable in this tool context');
    access.write(parsed.todos);
    return summarizeTodos(parsed.todos);
  },
};

export const todoReadTool: Tool = {
  name: 'todoread',
  permission: 'read',
  async execute(_args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    const access = ctx.todos;
    if (!access) throw new ToolError('todo list is unavailable in this tool context');
    return JSON.stringify(access.read(), null, 2);
  },
};
