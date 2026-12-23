import { describe, expect, it } from 'vitest';
import {
  AuthError,
  InsufficientBalanceError,
  OrdoError,
  ServerError,
} from '../src/core/errors.js';
import type { Message } from '../src/core/types.js';
import { runTurn } from '../src/engine/turnLoop.js';
import { SessionApprover } from '../src/engine/approval.js';
import { fakeToolExecutor, ScriptedApiClient } from './helpers/fakes.js';

function approver(): SessionApprover {
  return new SessionApprover({ mode: 'interactive', prompt: async () => 'once' });
}

describe('engine turn loop', () => {
  it('handles a text-only turn', async () => {
    const api = new ScriptedApiClient();
    api.enqueueChat({
      events: [
        { type: 'started', session_id: 's1', model: 'm1' },
        { type: 'reasoning', text: 'thinking' },
        { type: 'delta', text: 'Hello' },
        { type: 'usage', prompt_tokens: 3, completion_tokens: 2, cost_cents: 1, balance_cents: 99 },
        { type: 'done', finish_reason: 'stop' },
      ],
    });
    const tools = fakeToolExecutor();
    const messages: Message[] = [{ role: 'user', content: 'hi' }];
    const events: string[] = [];
    const usages: number[] = [];
    await runTurn(
      { api, tools, approver: approver(), messages, sessionId: 's1', cwd: '/tmp' },
      {
        onEvent: (event) => events.push(event.type),
        onUsage: (usage) => usages.push(usage.prompt_tokens),
      },
    );

    expect(api.chatRequests).toHaveLength(1);
    expect(api.chatRequests[0]!.session_id).toBe('s1');
    expect(api.chatRequests[0]!.cwd).toBe('/tmp');
    expect('tools' in api.chatRequests[0]!).toBe(false);
    expect(JSON.stringify(api.chatRequests[0])).not.toContain('"tools"');
    expect(messages).toEqual([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'Hello' },
    ]);
    expect(events).toContain('delta');
    expect(usages).toEqual([3]);
  });

  it('executes a tool call and sends assistant + tool messages on the next request', async () => {
    const api = new ScriptedApiClient();
    api.enqueueChat({
      events: [
        { type: 'tool_calls', calls: [{ id: 'call-1', name: 'read_file', arguments: { path: 'a.txt' } }] },
        { type: 'done', finish_reason: 'tool_calls' },
      ],
    });
    api.enqueueChat({
      events: [
        { type: 'delta', text: 'Done reading.' },
        { type: 'done', finish_reason: 'stop' },
      ],
    });
    const tools = fakeToolExecutor({
      execute: async (call) => ({ ok: true, content: `ok: read ${JSON.stringify(call.arguments)}` }),
    });
    const messages: Message[] = [{ role: 'user', content: 'read a.txt' }];

    await runTurn({ api, tools, approver: approver(), messages, sessionId: 's1', cwd: '/tmp' });

    expect(api.chatRequests).toHaveLength(2);
    const second = api.chatRequests[1]!;
    expect(second.messages).toHaveLength(3);
    expect(second.messages[1]).toMatchObject({
      role: 'assistant',
      content: '',
      tool_calls: [{ id: 'call-1', name: 'read_file', arguments: { path: 'a.txt' } }],
    });
    expect(second.messages[2]).toEqual({
      role: 'tool',
      tool_call_id: 'call-1',
      tool_name: 'read_file',
      content: 'ok: read {"path":"a.txt"}',
    });
    expect(messages).toHaveLength(4);
    expect(messages[3]).toEqual({ role: 'assistant', content: 'Done reading.' });
  });

  it('runs multiple tool calls in a single round in order', async () => {
    const api = new ScriptedApiClient();
    api.enqueueChat({
      events: [
        {
          type: 'tool_calls',
          calls: [
            { id: 'c1', name: 'list_files', arguments: {} },
            { id: 'c2', name: 'grep', arguments: { pattern: 'x' } },
          ],
        },
        { type: 'done', finish_reason: 'tool_calls' },
      ],
    });
    api.enqueueChat({
      events: [
        { type: 'delta', text: 'Both done.' },
        { type: 'done', finish_reason: 'stop' },
      ],
    });
    const executed: string[] = [];
    const tools = fakeToolExecutor({
      execute: async (call) => {
        executed.push(call.id);
        return { ok: true, content: `ok: ${call.name}` };
      },
    });
    const messages: Message[] = [{ role: 'user', content: 'do two things' }];

    await runTurn({ api, tools, approver: approver(), messages, sessionId: 's1', cwd: '/tmp' });

    expect(executed).toEqual(['c1', 'c2']);
    const secondMessages = api.chatRequests[1]!.messages;
    expect(secondMessages.filter((m) => m.role === 'tool')).toHaveLength(2);
    expect(secondMessages[1]!.tool_calls?.map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(messages.filter((m) => m.role === 'tool').map((m) => m.tool_call_id)).toEqual(['c1', 'c2']);
  });

  it('generates a missing tool call id client-side', async () => {
    const api = new ScriptedApiClient();
    api.enqueueChat({
      events: [
        { type: 'tool_calls', calls: [{ name: 'read_file', arguments: '{"path":"x"}' }] },
        { type: 'done', finish_reason: 'tool_calls' },
      ],
    });
    api.enqueueChat({
      events: [
        { type: 'delta', text: 'ok' },
        { type: 'done', finish_reason: 'stop' },
      ],
    });
    const messages: Message[] = [{ role: 'user', content: 'x' }];
    await runTurn({ api, tools: fakeToolExecutor(), approver: approver(), messages, sessionId: 's1', cwd: '/tmp' });
    const assistant = api.chatRequests[1]!.messages[1]!;
    const toolResult = api.chatRequests[1]!.messages[2]!;
    const generatedId = assistant.tool_calls?.[0]?.id;
    expect(generatedId).toBeTruthy();
    expect(toolResult.tool_call_id).toBe(generatedId);
  });

  it('stops on finish_reason length without sending another request', async () => {
    const api = new ScriptedApiClient();
    api.enqueueChat({
      events: [
        { type: 'delta', text: 'partial answer' },
        { type: 'done', finish_reason: 'length' },
      ],
    });
    const messages: Message[] = [{ role: 'user', content: 'write a book' }];
    await runTurn({ api, tools: fakeToolExecutor(), approver: approver(), messages, sessionId: 's1', cwd: '/tmp' });
    expect(api.chatRequests).toHaveLength(1);
    expect(messages[1]).toEqual({ role: 'assistant', content: 'partial answer' });
  });

  it('maps error events to typed errors', async () => {
    const messages: Message[] = [{ role: 'user', content: 'hi' }];

    const unauthorized = new ScriptedApiClient();
    unauthorized.enqueueChat({
      events: [{ type: 'error', code: 'unauthorized', message: 'bad token' }],
    });
    await expect(
      runTurn({ api: unauthorized, tools: fakeToolExecutor(), approver: approver(), messages, sessionId: 's', cwd: '/tmp' }),
    ).rejects.toBeInstanceOf(AuthError);

    const insufficient = new ScriptedApiClient();
    insufficient.enqueueChat({
      events: [{ type: 'error', code: 'insufficient_balance', message: 'no money', balance_cents: 0 }],
    });
    await expect(
      runTurn({ api: insufficient, tools: fakeToolExecutor(), approver: approver(), messages: [...messages], sessionId: 's', cwd: '/tmp' }),
    ).rejects.toMatchObject({ code: 'insufficient_balance', balanceCredits: 0 });

    const provider = new ScriptedApiClient();
    provider.enqueueChat({
      events: [{ type: 'error', code: 'provider_error', message: 'upstream exploded' }],
    });
    await expect(
      runTurn({ api: provider, tools: fakeToolExecutor(), approver: approver(), messages: [...messages], sessionId: 's', cwd: '/tmp' }),
    ).rejects.toBeInstanceOf(OrdoError);
  });

  it('propagates HTTP 401, 402 and 5xx errors from the API client', async () => {
    const messages: Message[] = [{ role: 'user', content: 'hi' }];

    const auth = new ScriptedApiClient();
    auth.enqueueChat({ error: new AuthError() });
    await expect(
      runTurn({ api: auth, tools: fakeToolExecutor(), approver: approver(), messages: [...messages], sessionId: 's', cwd: '/tmp' }),
    ).rejects.toBeInstanceOf(AuthError);

    const balance = new ScriptedApiClient();
    balance.enqueueChat({ error: new InsufficientBalanceError(0) });
    await expect(
      runTurn({ api: balance, tools: fakeToolExecutor(), approver: approver(), messages: [...messages], sessionId: 's', cwd: '/tmp' }),
    ).rejects.toBeInstanceOf(InsufficientBalanceError);

    const server = new ScriptedApiClient();
    server.enqueueChat({ error: new ServerError(503) });
    await expect(
      runTurn({ api: server, tools: fakeToolExecutor(), approver: approver(), messages: [...messages], sessionId: 's', cwd: '/tmp' }),
    ).rejects.toBeInstanceOf(ServerError);
  });

  it('accumulates history correctly across turns', async () => {
    const api = new ScriptedApiClient();
    api.enqueueChat({
      events: [
        { type: 'delta', text: 'first reply' },
        { type: 'done', finish_reason: 'stop' },
      ],
    });
    api.enqueueChat({
      events: [
        { type: 'delta', text: 'second reply' },
        { type: 'done', finish_reason: 'stop' },
      ],
    });
    const messages: Message[] = [{ role: 'user', content: 'first' }];
    const tools = fakeToolExecutor();
    const app = approver();
    await runTurn({ api, tools, approver: app, messages, sessionId: 's', cwd: '/tmp' });
    messages.push({ role: 'user', content: 'second' });
    await runTurn({ api, tools, approver: app, messages, sessionId: 's', cwd: '/tmp' });

    expect(api.chatRequests[1]!.messages).toEqual([
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'first reply' },
      { role: 'user', content: 'second' },
    ]);
    expect(messages).toEqual([
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'first reply' },
      { role: 'user', content: 'second' },
      { role: 'assistant', content: 'second reply' },
    ]);
  });
});
