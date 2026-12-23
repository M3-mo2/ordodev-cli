import { describe, expect, it } from 'vitest';
import { AbortedError } from '../src/core/errors.js';
import type { ApprovalRequest, JsonValue, Message, Permission, ToolResult } from '../src/core/types.js';
import { SessionApprover } from '../src/engine/approval.js';
import { runTurn, type ToolUpdate } from '../src/engine/turnLoop.js';
import { normalizeSchedulerPath } from '../src/engine/toolScheduler.js';
import { fakeToolExecutor, ScriptedApiClient } from './helpers/fakes.js';

function approver(): SessionApprover {
  return new SessionApprover({ mode: 'noninteractive', autoApprove: ['read', 'write', 'exec'] });
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

function batchApi(calls: Array<{ id: string; name: string; arguments?: JsonValue }>): ScriptedApiClient {
  const api = new ScriptedApiClient();
  api.enqueueChat({
    events: [
      { type: 'tool_calls', calls },
      { type: 'done', finish_reason: 'tool_calls' },
    ],
  });
  api.enqueueChat({
    events: [
      { type: 'delta', text: 'done' },
      { type: 'done', finish_reason: 'stop' },
    ],
  });
  return api;
}

describe('parallel tool execution scheduler', () => {
  it('runs all read-only tools concurrently and reports results in original call order', async () => {
    const api = batchApi([
      { id: 'c1', name: 'read_file', arguments: { path: 'a.txt' } },
      { id: 'c2', name: 'list_files', arguments: {} },
      { id: 'c3', name: 'grep', arguments: { pattern: 'x' } },
    ]);
    const resolvers = new Map<string, () => void>();
    const started: string[] = [];
    let active = 0;
    let maxActive = 0;
    const tools = fakeToolExecutor({
      permissionOf: () => 'read',
      execute: async (call) => {
        started.push(call.id);
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise<void>((resolve) => resolvers.set(call.id, resolve));
        active -= 1;
        return { ok: true, content: `ok: ${call.id}` };
      },
    });
    const messages: Message[] = [{ role: 'user', content: 'read all' }];
    const updates: ToolUpdate[] = [];
    const promise = runTurn(
      { api, tools, approver: approver(), messages, sessionId: 's', cwd: '/tmp' },
      { onToolUpdate: (update) => updates.push(update) },
    );
    await waitFor(() => started.length === 3);
    expect(maxActive).toBe(3);
    resolvers.get('c3')!();
    resolvers.get('c1')!();
    resolvers.get('c2')!();
    await promise;

    expect(messages.filter((m) => m.role === 'tool').map((m) => m.tool_call_id)).toEqual(['c1', 'c2', 'c3']);
    expect(messages.filter((m) => m.role === 'tool').map((m) => m.content)).toEqual([
      'ok: c1',
      'ok: c2',
      'ok: c3',
    ]);
    expect(updates.filter((u) => u.status === 'running').map((u) => u.id)).toEqual(['c1', 'c2', 'c3']);
    expect(updates.filter((u) => u.status === 'done').map((u) => u.id)).toEqual(['c1', 'c2', 'c3']);
  });

  it('overlaps writes to distinct files', async () => {
    const api = batchApi([
      { id: 'w1', name: 'write_file', arguments: { path: 'a.txt', content: 'a' } },
      { id: 'w2', name: 'write_file', arguments: { path: 'b.txt', content: 'b' } },
    ]);
    const started: string[] = [];
    const gates = new Map<string, ReturnType<typeof deferred>>();
    let active = 0;
    let maxActive = 0;
    const tools = fakeToolExecutor({
      permissionOf: () => 'write',
      execute: async (call) => {
        started.push(call.id);
        active += 1;
        maxActive = Math.max(maxActive, active);
        const gate = deferred();
        gates.set(call.id, gate);
        await gate.promise;
        active -= 1;
        return { ok: true, content: `ok: ${call.id}` };
      },
    });
    const messages: Message[] = [{ role: 'user', content: 'write two' }];
    const promise = runTurn({ api, tools, approver: approver(), messages, sessionId: 's', cwd: '/tmp' });
    await waitFor(() => started.length === 2);
    expect(maxActive).toBe(2);
    gates.get('w1')!.resolve();
    gates.get('w2')!.resolve();
    await promise;
    expect(messages.filter((m) => m.role === 'tool').map((m) => m.tool_call_id)).toEqual(['w1', 'w2']);
  });

  it('serialises same-path writes (including lexical aliases) in original order', async () => {
    const api = batchApi([
      { id: 'w1', name: 'write_file', arguments: { path: 'a.txt', content: 'one' } },
      { id: 'w2', name: 'write_file', arguments: { path: './a.txt', content: 'two' } },
    ]);
    const events: string[] = [];
    let active = 0;
    let maxActive = 0;
    const tools = fakeToolExecutor({
      permissionOf: () => 'write',
      execute: async (call) => {
        events.push(`start:${call.id}`);
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, call.id === 'w1' ? 20 : 1));
        active -= 1;
        events.push(`end:${call.id}`);
        return { ok: true, content: `ok: ${call.id}` };
      },
    });
    const messages: Message[] = [{ role: 'user', content: 'write same' }];
    await runTurn({ api, tools, approver: approver(), messages, sessionId: 's', cwd: '/tmp/project' });
    expect(maxActive).toBe(1);
    expect(events).toEqual(['start:w1', 'end:w1', 'start:w2', 'end:w2']);
  });

  it('normalises Windows paths by case-folding for lock keys', () => {
    expect(normalizeSchedulerPath('C:\\Work', 'SRC\\A.TXT', 'win32')).toBe(
      normalizeSchedulerPath('c:\\work', 'src/a.txt', 'win32'),
    );
  });

  it('orders read-after-write and write-after-read on the same resolved file', async () => {
    const events: string[] = [];
    const makeTools = () =>
      fakeToolExecutor({
        permissionOf: (name: string): Permission | undefined =>
          name === 'write_file' || name === 'edit_file' ? 'write' : 'read',
        execute: async (call) => {
          events.push(`start:${call.id}`);
          await new Promise((resolve) => setTimeout(resolve, call.id === 'w1' ? 20 : 25));
          events.push(`end:${call.id}`);
          return { ok: true, content: `ok: ${call.id}` };
        },
      });

    const api1 = batchApi([
      { id: 'w1', name: 'write_file', arguments: { path: 'same.txt', content: 'x' } },
      { id: 'r1', name: 'read_file', arguments: { path: 'same.txt' } },
    ]);
    await runTurn({
      api: api1,
      tools: makeTools(),
      approver: approver(),
      messages: [{ role: 'user', content: 'write then read' }],
      sessionId: 's',
      cwd: '/tmp/project',
    });
    expect(events).toEqual(['start:w1', 'end:w1', 'start:r1', 'end:r1']);

    events.length = 0;
    const api2 = batchApi([
      { id: 'r1', name: 'read_file', arguments: { path: 'same.txt' } },
      { id: 'w1', name: 'write_file', arguments: { path: 'same.txt', content: 'x' } },
    ]);
    await runTurn({
      api: api2,
      tools: makeTools(),
      approver: approver(),
      messages: [{ role: 'user', content: 'read then write' }],
      sessionId: 's',
      cwd: '/tmp/project',
    });
    expect(events).toEqual(['start:r1', 'end:r1', 'start:w1', 'end:w1']);
  });

  it('runs run_command exclusively and in call order relative to other tools', async () => {
    const api = batchApi([
      { id: 'r1', name: 'read_file', arguments: { path: 'a' } },
      { id: 'r2', name: 'list_files', arguments: {} },
      { id: 'x1', name: 'run_command', arguments: { command: 'one' } },
      { id: 'w1', name: 'write_file', arguments: { path: 'b', content: 'b' } },
      { id: 'x2', name: 'run_command', arguments: { command: 'two' } },
      { id: 'r3', name: 'grep', arguments: { pattern: 'z' } },
    ]);
    const events: string[] = [];
    let active = 0;
    let maxActive = 0;
    let maxExclusiveOverlap = 0;
    let exclusiveActive = false;
    const tools = fakeToolExecutor({
      permissionOf: (name: string): Permission | undefined => {
        if (name === 'run_command') return 'exec';
        if (name === 'write_file') return 'write';
        return 'read';
      },
      execute: async (call) => {
        const exclusive = call.name === 'run_command';
        if (exclusive) exclusiveActive = true;
        events.push(`start:${call.id}`);
        active += 1;
        maxActive = Math.max(maxActive, active);
        if (exclusive) maxExclusiveOverlap = Math.max(maxExclusiveOverlap, active);
        if (!exclusive && exclusiveActive) maxExclusiveOverlap = Math.max(maxExclusiveOverlap, active);
        await new Promise((resolve) => setTimeout(resolve, exclusive ? 8 : 12));
        active -= 1;
        if (exclusive) exclusiveActive = false;
        events.push(`end:${call.id}`);
        return { ok: true, content: `ok: ${call.id}` };
      },
    });
    const messages: Message[] = [{ role: 'user', content: 'mixed' }];
    await runTurn({ api, tools, approver: approver(), messages, sessionId: 's', cwd: '/tmp/project' });
    expect(events.slice(0, 2).sort()).toEqual(['start:r1', 'start:r2']);
    expect(events.slice(2, 4).sort()).toEqual(['end:r1', 'end:r2']);
    expect(events.slice(4)).toEqual(['start:x1', 'end:x1', 'start:w1', 'end:w1', 'start:x2', 'end:x2', 'start:r3', 'end:r3']);
    expect(maxActive).toBe(2);
    expect(maxExclusiveOverlap).toBe(1);
    expect(messages.filter((m) => m.role === 'tool').map((m) => m.tool_call_id)).toEqual([
      'r1',
      'r2',
      'x1',
      'w1',
      'x2',
      'r3',
    ]);
  });

  it('aborts all running tool calls and reports them cancelled', async () => {
    const api = batchApi([
      { id: 'r1', name: 'read_file', arguments: { path: 'a' } },
      { id: 'r2', name: 'read_file', arguments: { path: 'b' } },
      { id: 'r3', name: 'grep', arguments: { pattern: 'x' } },
    ]);
    let started = 0;
    let aborted = 0;
    const tools = fakeToolExecutor({
      permissionOf: () => 'read',
      execute: async (_call, ctx) => {
        started += 1;
        return new Promise<ToolResult>((_resolve, reject) => {
          ctx.signal?.addEventListener(
            'abort',
            () => {
              aborted += 1;
              reject(new Error('aborted'));
            },
            { once: true },
          );
        });
      },
    });
    const controller = new AbortController();
    const messages: Message[] = [{ role: 'user', content: 'slow' }];
    const updates: ToolUpdate[] = [];
    const promise = runTurn(
      {
        api,
        tools,
        approver: approver(),
        messages,
        sessionId: 's',
        cwd: '/tmp',
        signal: controller.signal,
      },
      { onToolUpdate: (update) => updates.push(update) },
    );
    await waitFor(() => started === 3);
    const expectation = expect(promise).rejects.toBeInstanceOf(AbortedError);
    controller.abort();
    await expectation;
    expect(aborted).toBe(3);
    expect(updates.filter((u) => u.status === 'cancelled').map((u) => u.id)).toEqual(['r1', 'r2', 'r3']);
    expect(messages.filter((m) => m.role === 'tool').map((m) => m.tool_call_id)).toEqual(['r1', 'r2', 'r3']);
    expect(messages.filter((m) => m.role === 'tool').every((m) => m.content === 'error: cancelled')).toBe(true);
  });

  it('requests approvals in call order before executing concurrent writes', async () => {
    const api = batchApi([
      { id: 'w1', name: 'write_file', arguments: { path: 'a', content: 'a' } },
      { id: 'w2', name: 'edit_file', arguments: { path: 'b', old_string: 'x', new_string: 'y' } },
    ]);
    const approvals: string[] = [];
    const gate = delayedApprover(approvals);
    const tools = fakeToolExecutor({
      permissionOf: () => 'write',
      execute: async (call) => ({ ok: true, content: `ok: ${call.id}` }),
    });
    const messages: Message[] = [{ role: 'user', content: 'write' }];
    await runTurn({ api, tools, approver: gate, messages, sessionId: 's', cwd: '/tmp/project' });
    expect(approvals).toEqual(['w1', 'w2']);
  });
});

function delayedApprover(approvals: string[]): SessionApprover {
  return new SessionApprover({
    mode: 'interactive',
    prompt: async (request: ApprovalRequest) => {
      approvals.push(request.id);
      return 'once';
    },
  });
}
