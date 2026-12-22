import { describe, expect, it } from 'vitest';
import type { ApprovalRequest, Message, Permission } from '../src/core/types.js';
import { SessionApprover, parseApproveList } from '../src/engine/approval.js';
import { runTurn } from '../src/engine/turnLoop.js';
import { fakeToolExecutor, ScriptedApiClient } from './helpers/fakes.js';

function request(permission: Permission, tool = 'write_file'): ApprovalRequest {
  return { id: 'id-1', tool, permission, target: 'a.txt', arguments: { path: 'a.txt' } };
}

describe('approval policy', () => {
  it('does not prompt for read tools', async () => {
    let prompts = 0;
    const approver = new SessionApprover({
      mode: 'interactive',
      prompt: async () => {
        prompts += 1;
        return 'once';
      },
    });
    expect(await approver.requestApproval(request('read', 'read_file'))).toBe('once');
    expect(prompts).toBe(0);
  });

  it('prompts for write and exec tools and remembers always per session', async () => {
    const promptCalls: ApprovalRequest[] = [];
    const approver = new SessionApprover({
      mode: 'interactive',
      prompt: async (req) => {
        promptCalls.push(req);
        return 'always';
      },
    });
    expect(await approver.requestApproval(request('write'))).toBe('always');
    expect(await approver.requestApproval(request('write'))).toBe('once');
    expect(await approver.requestApproval(request('exec', 'write_file'))).toBe('once');
    expect(promptCalls).toHaveLength(1);
    expect(approver.isAlwaysAllowed('write_file')).toBe(true);

    expect(await approver.requestApproval(request('exec', 'run_command'))).toBe('always');
    expect(promptCalls).toHaveLength(2);
  });

  it('denies write/exec by default in noninteractive mode', async () => {
    const approver = new SessionApprover({ mode: 'noninteractive' });
    expect(await approver.requestApproval(request('write'))).toBe('deny');
    expect(await approver.requestApproval(request('exec'))).toBe('deny');
    expect(await approver.requestApproval(request('read', 'read_file'))).toBe('once');
  });

  it('auto-approves in --yolo mode only for write/exec decisions', async () => {
    let prompts = 0;
    const approver = new SessionApprover({
      mode: 'interactive',
      yolo: true,
      prompt: async () => {
        prompts += 1;
        return 'deny';
      },
    });
    expect(await approver.requestApproval(request('write'))).toBe('once');
    expect(await approver.requestApproval(request('exec'))).toBe('once');
    expect(prompts).toBe(0);
  });

  it('honours --approve permissions and parses the flag', async () => {
    const approver = new SessionApprover({
      mode: 'noninteractive',
      autoApprove: parseApproveList('read,write'),
    });
    expect(await approver.requestApproval(request('write'))).toBe('once');
    expect(await approver.requestApproval(request('exec'))).toBe('deny');
    expect(parseApproveList('write, exec,nope')).toEqual(['write', 'exec']);
    expect(parseApproveList(undefined)).toEqual([]);
  });
});

describe('approval integration with the turn loop', () => {
  it('asks before write/exec and sends a tool error result when denied', async () => {
    const api = new ScriptedApiClient();
    api.enqueueChat({
      events: [
        { type: 'tool_calls', calls: [{ id: 'w1', name: 'write_file', arguments: { path: 'a.txt' } }] },
        { type: 'done', finish_reason: 'tool_calls' },
      ],
    });
    api.enqueueChat({
      events: [
        { type: 'delta', text: 'understood' },
        { type: 'done', finish_reason: 'stop' },
      ],
    });
    const prompts: ApprovalRequest[] = [];
    const approver = new SessionApprover({
      mode: 'interactive',
      prompt: async (req) => {
        prompts.push(req);
        return 'deny';
      },
    });
    let executed = 0;
    const tools = fakeToolExecutor({
      permission: 'write',
      definitions: () => [{ name: 'write_file', description: 'write', parameters: { type: 'object' } }],
      execute: async () => {
        executed += 1;
        return { ok: true, content: 'ok: wrote' };
      },
    });
    const messages: Message[] = [{ role: 'user', content: 'write it' }];

    await runTurn({ api, tools, approver, messages, sessionId: 's', cwd: '/tmp' });

    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatchObject({ tool: 'write_file', permission: 'write', target: 'a.txt' });
    expect(executed).toBe(0);
    expect(api.chatRequests).toHaveLength(2);
    const toolMessage = api.chatRequests[1]!.messages[2]!;
    expect(toolMessage.role).toBe('tool');
    expect(toolMessage.content).toContain('error: permission denied');
    expect(messages[messages.length - 1]).toEqual({ role: 'assistant', content: 'understood' });
  });

  it('does not prompt for read tools and remembers always across rounds', async () => {
    const api = new ScriptedApiClient();
    api.enqueueChat({
      events: [
        { type: 'tool_calls', calls: [{ id: 'r1', name: 'read_file', arguments: { path: 'a' } }] },
        { type: 'done', finish_reason: 'tool_calls' },
      ],
    });
    api.enqueueChat({
      events: [
        {
          type: 'tool_calls',
          calls: [
            { id: 'w1', name: 'write_file', arguments: { path: 'b' } },
            { id: 'w2', name: 'write_file', arguments: { path: 'c' } },
          ],
        },
        { type: 'done', finish_reason: 'tool_calls' },
      ],
    });
    api.enqueueChat({
      events: [
        { type: 'delta', text: 'done' },
        { type: 'done', finish_reason: 'stop' },
      ],
    });

    let prompts = 0;
    const approver = new SessionApprover({
      mode: 'interactive',
      prompt: async () => {
        prompts += 1;
        return 'always';
      },
    });
    const permissions: Record<string, Permission> = {
      read_file: 'read',
      write_file: 'write',
    };
    const tools = fakeToolExecutor({
      definitions: () => [
        { name: 'read_file', description: 'r', parameters: { type: 'object' } },
        { name: 'write_file', description: 'w', parameters: { type: 'object' } },
      ],
      execute: async (call) => ({ ok: true, content: `ok: ${call.name}` }),
    });
    tools.permissionOf = (name: string) => permissions[name];
    const messages: Message[] = [{ role: 'user', content: 'go' }];

    await runTurn({ api, tools, approver, messages, sessionId: 's', cwd: '/tmp' });
    expect(prompts).toBe(1);
    expect(api.chatRequests).toHaveLength(3);
  });
});
