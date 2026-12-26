import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  deriveTodosFromMessages,
  hasUnfinishedTodos,
  isTodoReminderMessage,
  summarizeTodos,
  todoMarker,
  todoReminderText,
  validateTodoArguments,
  validateTodoItems,
} from '../src/core/todo.js';
import type { JsonValue, Message, SessionRecord, TodoAccess, TodoItem } from '../src/core/types.js';
import { OrdoAgentController } from '../src/engine/agentController.js';
import { SessionApprover } from '../src/engine/approval.js';
import { runTurn } from '../src/engine/turnLoop.js';
import { EncryptedFileSessionStore } from '../src/session/encryptedFileSessionStore.js';
import { NodeFileSystem } from '../src/system/nodeFs.js';
import { DefaultToolExecutor } from '../src/tools/toolExecutor.js';
import { ALL_TOOLS } from '../src/tools/index.js';
import {
  TODO_READ_DESCRIPTION,
  TODO_WRITE_DESCRIPTION,
  TODO_WRITE_INPUT_SCHEMA,
  modelToolDefinitions,
} from '../src/tools/modelDefinitions.js';
import {
  FakeClock,
  FixedKeyProvider,
  ScriptedApiClient,
  fakeToolExecutor,
  makeTempDir,
  nodeRuntime,
} from './helpers/fakes.js';

const PLAN: TodoItem[] = [
  { content: 'Write tests', status: 'in_progress' },
  { content: 'Ship it', status: 'pending' },
  { content: 'Read the code', status: 'completed' },
  { content: 'Rewrite everything', status: 'cancelled' },
];

const TODO_WRITE_TEXT = `Create and update a todo list for the current session. The user sees it as your working plan.

Use it proactively when a task has 3 or more distinct steps, or when the user gives several tasks or asks for a todo list. Skip it for a single simple task or a purely conversational request. When in doubt, use it.

- Send the full list on every call; it replaces the previous one.
- Mark items \`in_progress\` when you start them and \`completed\` as soon as they're actually done.
- Only call it when the list changes.
`;

describe('OpenCode parity: todowrite description and schema', () => {
  it('keeps the exact OpenCode todowrite.txt description (commit 48471e4)', () => {
    expect(TODO_WRITE_DESCRIPTION).toBe(TODO_WRITE_TEXT);
    expect(TODO_READ_DESCRIPTION).toBe('Use this tool to read your todo list');
  });

  it('exposes the current OpenCode input schema (todos[].content/status)', () => {
    const schema = TODO_WRITE_INPUT_SCHEMA as {
      properties: {
        todos: {
          type: string;
          description: string;
          items: { required: string[]; properties: Record<string, unknown> };
        };
      };
    };
    expect(schema.properties.todos.type).toBe('array');
    expect(schema.properties.todos.description).toBe('The updated todo list');
    expect(schema.properties.todos.items.required).toEqual(['content', 'status']);
    expect(schema.properties.todos.items.properties.status).toMatchObject({
      enum: ['pending', 'in_progress', 'completed', 'cancelled'],
    });
  });
});

describe('todo validation and helpers', () => {
  it('validates statuses, content, optional priority/id and rejects duplicates cleanly', () => {
    expect(validateTodoItems(PLAN)).toEqual({ ok: true, todos: PLAN });
    expect(validateTodoItems([])).toEqual({ ok: true, todos: [] });
    expect(validateTodoArguments({})).toEqual({
      ok: false,
      error: 'todos is required (send the full updated list)',
    });
    expect(validateTodoItems('nope')).toMatchObject({ ok: false });
    expect(validateTodoItems([{ content: ' ', status: 'pending' }])).toMatchObject({
      ok: false,
      error: 'todos[0].content must be a non-empty string',
    });
    expect(validateTodoItems([{ content: 'x', status: 'done' }])).toMatchObject({
      ok: false,
      error: 'todos[0].status must be one of: pending, in_progress, completed, cancelled',
    });
    expect(
      validateTodoItems([
        { content: 'a', status: 'pending', id: 'dup' },
        { content: 'b', status: 'pending', id: 'dup' },
      ]),
    ).toEqual({ ok: false, error: 'duplicate todo id "dup"' });
    expect(
      validateTodoItems([{ content: 'a', status: 'pending', priority: 'urgent' }]),
    ).toMatchObject({ ok: false });
    expect(
      validateTodoItems([
        { content: 'a', status: 'pending', priority: 'high', id: 'one' },
      ]),
    ).toMatchObject({ ok: true });
  });

  it('mirrors OpenCode summarize and markers', () => {
    expect(summarizeTodos(PLAN)).toBe(
      'Todos updated: 1/4 completed, 1 in progress, 1 pending, 1 cancelled. In progress: "Write tests"',
    );
    expect(summarizeTodos([])).toBe('Todos cleared');
    expect(summarizeTodos([{ content: 'a', status: 'completed' }])).toBe('Todos updated: 1/1 completed');
    expect(todoMarker('completed')).toBe('[✓]');
    expect(todoMarker('in_progress')).toBe('[•]');
    expect(todoMarker('pending')).toBe('[ ]');
    expect(todoMarker('cancelled')).toBe('[-]');
    expect(todoMarker('in_progress', true)).toBe('[>]');
  });

  it('derives todos from the latest completed todowrite call and ignores errors', () => {
    const messages: Message[] = [
      { role: 'user', content: 'plan' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [{ id: 'c1', name: 'todowrite', arguments: { todos: PLAN as unknown as JsonValue } }],
      },
      { role: 'tool', tool_call_id: 'c1', tool_name: 'todowrite', content: 'ok: Todos updated' },
      { role: 'assistant', content: 'done' },
    ];
    expect(deriveTodosFromMessages(messages)).toEqual(PLAN);
    const failed: Message[] = [
      ...messages.slice(0, 2),
      { role: 'tool', tool_call_id: 'c1', tool_name: 'todowrite', content: 'error: nope' },
    ];
    expect(deriveTodosFromMessages(failed)).toEqual([]);
  });

  it('builds a gentle bounded reminder for unfinished todos', () => {
    expect(hasUnfinishedTodos(PLAN)).toBe(true);
    expect(hasUnfinishedTodos([{ content: 'done', status: 'completed' }])).toBe(false);
    const text = todoReminderText(PLAN);
    expect(isTodoReminderMessage(text)).toBe(true);
    expect(text).toContain('[in_progress] Write tests');
    expect(text).toContain('[pending] Ship it');
    expect(text).not.toContain('Read the code');
    expect(text).toContain('todowrite');
  });
});

describe('todowrite / todoread tool execution', () => {
  let temp: { dir: string; cleanup: () => Promise<void> };
  let executor: DefaultToolExecutor;

  beforeEach(async () => {
    temp = await makeTempDir();
    executor = new DefaultToolExecutor(nodeRuntime());
  });

  afterEach(async () => {
    await temp.cleanup();
  });

  it('creates, updates, reorders, completes and cancels session-scoped todos', async () => {
    const created = await executor.execute(
      { id: 'c1', name: 'todowrite', arguments: { todos: PLAN as unknown as JsonValue } },
      { cwd: temp.dir, sessionId: 's1' },
    );
    expect(created).toEqual({
      ok: true,
      content:
        'ok: Todos updated: 1/4 completed, 1 in progress, 1 pending, 1 cancelled. In progress: "Write tests"',
    });

    const updated = [
      { content: 'Read the code', status: 'completed' },
      { content: 'Write tests', status: 'completed' },
      { content: 'Ship it', status: 'cancelled' },
      { content: 'Rewrite everything', status: 'pending' },
    ];
    const second = await executor.execute(
      { id: 'c2', name: 'todowrite', arguments: { todos: updated } },
      { cwd: temp.dir, sessionId: 's1' },
    );
    expect(second.ok).toBe(true);
    expect(second.content).toContain('2/4 completed, 1 pending, 1 cancelled');

    const read = await executor.execute(
      { id: 'r1', name: 'todoread', arguments: {} },
      { cwd: temp.dir, sessionId: 's1' },
    );
    expect(read.ok).toBe(true);
    expect(JSON.parse(read.content.replace(/^ok:\s?/, ''))).toEqual(updated);

    const other = await executor.execute(
      { id: 'r2', name: 'todoread', arguments: {} },
      { cwd: temp.dir, sessionId: 's2' },
    );
    expect(JSON.parse(other.content.replace(/^ok:\s?/, ''))).toEqual([]);

    const cleared = await executor.execute(
      { id: 'c3', name: 'todowrite', arguments: { todos: [] } },
      { cwd: temp.dir, sessionId: 's1' },
    );
    expect(cleared).toEqual({ ok: true, content: 'ok: Todos cleared' });
  });

  it('turns validation failures into model-readable tool errors without crashing', async () => {
    const badStatus = await executor.execute(
      { id: 'bad1', name: 'todowrite', arguments: { todos: [{ content: 'x', status: 'nope' }] } },
      { cwd: temp.dir, sessionId: 's1' },
    );
    expect(badStatus.ok).toBe(false);
    expect(badStatus.content).toContain('error: todos[0].status must be one of');

    const duplicate = await executor.execute(
      {
        id: 'bad2',
        name: 'todowrite',
        arguments: {
          todos: [
            { content: 'a', status: 'pending', id: 'dup' },
            { content: 'b', status: 'pending', id: 'dup' },
          ],
        },
      },
      { cwd: temp.dir, sessionId: 's1' },
    );
    expect(duplicate).toEqual({ ok: false, content: 'error: duplicate todo id "dup"' });

    const missing = await executor.execute(
      { id: 'bad3', name: 'todowrite', arguments: {} },
      { cwd: temp.dir, sessionId: 's1' },
    );
    expect(missing.ok).toBe(false);
    expect(missing.content).toContain('todos is required');

    const stillEmpty = await executor.execute(
      { id: 'r', name: 'todoread', arguments: {} },
      { cwd: temp.dir, sessionId: 's1' },
    );
    expect(JSON.parse(stillEmpty.content.replace(/^ok:\s?/, ''))).toEqual([]);
  });
});

describe('todo registry exposure (server-owned tool payload mirror)', () => {
  it('registers todowrite/todoread and exposes their schema + description for the model', () => {
    const names = ALL_TOOLS.map((tool) => tool.name);
    expect(names).toContain('todowrite');
    expect(names).toContain('todoread');
    const executor = new DefaultToolExecutor(nodeRuntime());
    expect(executor.permissionOf('todowrite')).toBe('read');
    expect(executor.permissionOf('todoread')).toBe('read');

    const definitions = modelToolDefinitions();
    const write = definitions.find((definition) => definition.name === 'todowrite');
    expect(write?.description).toBe(TODO_WRITE_TEXT);
    expect(write?.inputSchema).toEqual(TODO_WRITE_INPUT_SCHEMA);
    expect(definitions.find((definition) => definition.name === 'todoread')?.description).toBe(
      TODO_READ_DESCRIPTION,
    );
    expect(JSON.stringify(definitions)).not.toContain('"tools"');
  });
});

describe('todo persistence, session isolation and reminders in the controller', () => {
  let temp: { dir: string; cleanup: () => Promise<void> };
  let sessions: EncryptedFileSessionStore;
  let clock: FakeClock;

  beforeEach(async () => {
    temp = await makeTempDir();
    sessions = new EncryptedFileSessionStore({
      sessionsDir: join(temp.dir, 'sessions'),
      fs: new NodeFileSystem(),
      keyProvider: new FixedKeyProvider(),
    });
    clock = new FakeClock();
  });

  afterEach(async () => {
    await temp.cleanup();
  });

  function toolCalls(calls: Array<{ id: string; name: string; arguments: unknown }>) {
    return {
      events: [
        {
          type: 'tool_calls' as const,
          calls: calls.map((call) => ({ ...call, arguments: call.arguments as JsonValue })),
        },
        { type: 'done' as const, finish_reason: 'tool_calls' as const },
      ],
    };
  }

  function stop(text: string) {
    return {
      events: [
        { type: 'delta' as const, text },
        { type: 'done' as const, finish_reason: 'stop' as const },
      ],
    };
  }

  it('persists todos across turns, reloads them, and isolates sessions', async () => {
    const api = new ScriptedApiClient();
    const tools = new DefaultToolExecutor(nodeRuntime());
    api.enqueueChat(toolCalls([{ id: 't1', name: 'todowrite', arguments: { todos: PLAN as unknown as JsonValue } }]));
    api.enqueueChat(stop('Plan ready.'));
    const ids = ['session-a', 'session-b'];
    let idIndex = 0;
    const controller = new OrdoAgentController({
      api,
      tools,
      sessions,
      clock,
      cwd: temp.dir,
      approvalMode: 'interactive',
      generateId: () => ids[idIndex++] ?? 'extra-session',
    });

    await controller.submit('make a plan');
    expect(controller.getState().todos).toEqual(PLAN);
    expect((await sessions.load('session-a'))?.todos).toEqual(PLAN);
    expect(controller.getState().transcript.find((entry) => entry.kind === 'tool')?.tool?.name).toBe(
      'todowrite',
    );

    const nextPlan: TodoItem[] = [
      { content: 'Write tests', status: 'completed' },
      { content: 'Ship it', status: 'completed' },
    ];
    api.enqueueChat(toolCalls([{ id: 't2', name: 'todowrite', arguments: { todos: nextPlan } }]));
    api.enqueueChat(stop('Plan updated.'));
    await controller.submit('finish it');
    expect(controller.getState().todos).toEqual(nextPlan);
    expect((await sessions.load('session-a'))?.todos).toEqual(nextPlan);

    await controller.newSession();
    expect(controller.getState().sessionId).toBe('session-b');
    expect(controller.getState().todos).toEqual([]);
    const otherPlan: TodoItem[] = [{ content: 'Only in B', status: 'pending' }];
    api.enqueueChat(toolCalls([{ id: 't3', name: 'todowrite', arguments: { todos: otherPlan } }]));
    api.enqueueChat(stop('B plan ready.'));
    await controller.submit('make another plan');
    expect(controller.getState().todos).toEqual(otherPlan);
    expect((await sessions.load('session-a'))?.todos).toEqual(nextPlan);
    expect((await sessions.load('session-b'))?.todos).toEqual(otherPlan);

    const record = await sessions.load('session-a');
    const reloaded = new OrdoAgentController({
      api: new ScriptedApiClient(),
      tools,
      sessions,
      clock,
      cwd: temp.dir,
      approvalMode: 'interactive',
      record,
    });
    expect(reloaded.getState().todos).toEqual(nextPlan);
  });

  it('injects one bounded reminder when a turn ends with unfinished todos and no todowrite', async () => {
    const record: SessionRecord = {
      id: 'reminder-session',
      cwd: temp.dir,
      title: 'Work',
      createdAt: clock.now().toISOString(),
      updatedAt: clock.now().toISOString(),
      messages: [{ role: 'user', content: 'do the work' }],
      usage: { promptTokens: 0, completionTokens: 0, costCredits: 0 },
      todos: [
        { content: 'First task', status: 'in_progress' },
        { content: 'Second task', status: 'pending' },
      ],
    };
    const api = new ScriptedApiClient();
    api.enqueueChat(stop('Done.'));
    api.enqueueChat(stop('Still done.'));
    const controller = new OrdoAgentController({
      api,
      tools: new DefaultToolExecutor(nodeRuntime()),
      sessions,
      clock,
      cwd: temp.dir,
      approvalMode: 'interactive',
      record,
    });
    await controller.submit('continue');
    expect(api.chatRequests).toHaveLength(2);
    const reminderMessage = api.chatRequests[1]!.messages[api.chatRequests[1]!.messages.length - 1]!;
    expect(reminderMessage.role).toBe('user');
    expect(isTodoReminderMessage(reminderMessage.content)).toBe(true);
    expect(reminderMessage.content).toContain('First task');
    expect(controller.getState().transcript.some((entry) => entry.text.includes('You have unfinished todos'))).toBe(
      false,
    );
    const reloaded = new OrdoAgentController({
      api: new ScriptedApiClient(),
      tools: new DefaultToolExecutor(nodeRuntime()),
      sessions,
      clock,
      cwd: temp.dir,
      approvalMode: 'interactive',
      record: await sessions.load('reminder-session'),
    });
    expect(reloaded.getState().transcript.some((entry) => entry.text.includes('You have unfinished todos'))).toBe(
      false,
    );
  });

  it('does not remind when todos are complete or when todowrite ran in the turn', async () => {
    const api = new ScriptedApiClient();
    api.enqueueChat(stop('Completed.'));
    const todos: TodoItem[] = [{ content: 'done', status: 'completed' }];
    const access: TodoAccess = { read: () => todos, write: () => undefined };
    const messages: Message[] = [{ role: 'user', content: 'hi' }];
    await runTurn({
      api,
      tools: fakeToolExecutor(),
      approver: new SessionApprover({ mode: 'interactive', prompt: async () => 'once' }),
      messages,
      sessionId: 's1',
      cwd: temp.dir,
      todos: access,
    });
    expect(api.chatRequests).toHaveLength(1);

    const api2 = new ScriptedApiClient();
    api2.enqueueChat(toolCalls([{ id: 't1', name: 'todowrite', arguments: { todos: PLAN as unknown as JsonValue } }]));
    api2.enqueueChat(stop('Plan updated.'));
    const planned: Message[] = [{ role: 'user', content: 'hi' }];
    await runTurn({
      api: api2,
      tools: new DefaultToolExecutor(nodeRuntime()),
      approver: new SessionApprover({ mode: 'interactive', prompt: async () => 'once' }),
      messages: planned,
      sessionId: 's2',
      cwd: temp.dir,
      todos: { read: () => PLAN, write: () => undefined },
    });
    expect(api2.chatRequests).toHaveLength(2);
    expect(api2.chatRequests.every((request) => request.messages.every((m) => !isTodoReminderMessage(m.content)))).toBe(
      true,
    );
  });
});
