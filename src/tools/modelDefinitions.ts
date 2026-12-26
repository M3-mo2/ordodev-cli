/**
 * Model-facing tool descriptors (name, description, JSON schema) kept out of the
 * obfuscated client bundle by design: the Ordo server owns and injects tool
 * definitions (see docs/PROTOCOL.md). This module is the canonical client-side
 * mirror used by tests and by server-side tool registration sync.
 */

import type { JsonValue } from '../core/types.js';

/** Exact OpenCode `packages/core/src/tool/todowrite.txt` description (v2.6.7, commit 48471e4). */
export const TODO_WRITE_DESCRIPTION = `Create and update a todo list for the current session. The user sees it as your working plan.

Use it proactively when a task has 3 or more distinct steps, or when the user gives several tasks or asks for a todo list. Skip it for a single simple task or a purely conversational request. When in doubt, use it.

- Send the full list on every call; it replaces the previous one.
- Mark items \`in_progress\` when you start them and \`completed\` as soon as they're actually done.
- Only call it when the list changes.
`;

/** Historical OpenCode v0.15 `todoread` description, kept for model compatibility. */
export const TODO_READ_DESCRIPTION = 'Use this tool to read your todo list';

export const TODO_ITEM_SCHEMA: JsonValue = {
  type: 'object',
  properties: {
    content: {
      type: 'string',
      description: 'Brief description of the task',
    },
    status: {
      type: 'string',
      enum: ['pending', 'in_progress', 'completed', 'cancelled'],
      description: 'Current status of the task: pending, in_progress, completed, cancelled',
    },
    priority: {
      type: 'string',
      enum: ['high', 'medium', 'low'],
      description: 'Optional priority level of the task: high, medium, low',
    },
    id: {
      type: 'string',
      description: 'Optional unique identifier for the todo item',
    },
  },
  required: ['content', 'status'],
};

export const TODO_WRITE_INPUT_SCHEMA: JsonValue = {
  type: 'object',
  properties: {
    todos: {
      type: 'array',
      description: 'The updated todo list',
      items: TODO_ITEM_SCHEMA,
    },
  },
  required: ['todos'],
};

export const TODO_READ_INPUT_SCHEMA: JsonValue = {
  type: 'object',
  properties: {},
};

export interface ModelToolDefinition {
  name: string;
  description: string;
  inputSchema: JsonValue;
}

/** Tool definitions that must be advertised to the model (server-side injection point). */
export const TODO_TOOL_DEFINITIONS: readonly ModelToolDefinition[] = [
  {
    name: 'todowrite',
    description: TODO_WRITE_DESCRIPTION,
    inputSchema: TODO_WRITE_INPUT_SCHEMA,
  },
  {
    name: 'todoread',
    description: TODO_READ_DESCRIPTION,
    inputSchema: TODO_READ_INPUT_SCHEMA,
  },
];

export function modelToolDefinitions(): ModelToolDefinition[] {
  return TODO_TOOL_DEFINITIONS.map((definition) => ({ ...definition }));
}
