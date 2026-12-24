import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentController, AgentState } from '../src/core/types.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from '../src/cli/commands/types.js';
import { createMemoryHistoryStore } from '../src/cli/history.js';
import { ensureEngine2Ready } from '../src/ui2/renderV2.js';
import { ensureYoga } from '../src/ui2/layout.js';

vi.mock('yoga-layout', () => {
  throw new Error('simulated wasm load failure');
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class FakeController implements AgentController {
  state: AgentState = {
    status: 'idle',
    sessionId: 'sess-fallback',
    cwd: '/work/project',
    model: 'mock',
    balanceCredits: 12,
    costCredits: 0,
    promptTokens: 0,
    completionTokens: 0,
    lastPromptTokens: 0,
    lastCompletionTokens: 0,
    contextWindow: null,
    transcript: [],
    pendingApproval: null,
    error: null,
  };
  async submit(): Promise<void> {}
  approve(): void {}
  interrupt(): void {}
  async newSession(): Promise<void> {}
  quit(): void {
    this.state = { ...this.state, status: 'exited' };
  }
  getState(): AgentState {
    return this.state;
  }
  subscribe(): () => void {
    return () => undefined;
  }
}

class Disp implements CommandDispatcher {
  async dispatch(_invocation: SlashInvocation): Promise<CommandResult> {
    return { lines: [] };
  }
}

class FakeStdout extends EventEmitter {
  isTTY = true;
  columns = 80;
  rows = 24;
  chunks: string[] = [];
  write = (data: string | Uint8Array): boolean => {
    this.chunks.push(typeof data === 'string' ? data : Buffer.from(data).toString('utf8'));
    return true;
  };
}

class FakeStdin extends EventEmitter {
  isTTY = true;
  setRawMode(): void {}
  resume(): void {}
  pause(): void {}
  ref(): void {}
  unref(): void {}
  setEncoding(): void {}
  read = (): string | null => null;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('engine2.renderer fallback to v1', () => {
  it('rejects when the yoga wasm loader fails', async () => {
    await expect(ensureEngine2Ready(async () => { throw new Error('no wasm'); })).rejects.toThrow('no wasm');
    await expect(ensureYoga()).rejects.toThrow();
  });

  it('runInkApp logs a short note and falls back to v1 automatically', async () => {
    const { runInkApp } = await import('../src/ui/render.js');
    const stdout = new FakeStdout();
    const stdin = new FakeStdin();
    const stderr: string[] = [];
    const originalWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderr.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    }) as typeof process.stderr.write;
    try {
      const controller = new FakeController();
      const promise = runInkApp(controller, {
        version: '0.17.1',
        dispatcher: new Disp(),
        history: createMemoryHistoryStore(),
        env: { ORDODEV_RENDERER: 'v2', TERM: 'xterm-256color', ORDODEV_NO_ANIMATION: '1' },
        stdout: stdout as unknown as NodeJS.WriteStream,
        stdin: stdin as unknown as NodeJS.ReadStream,
      });
      await wait(80);
      stdin.emit('data', '\x03');
      const outcome = await Promise.race([promise, wait(1500).then(() => null)]);
      expect(outcome).toEqual({ type: 'quit' });
      const note = stderr.join('');
      expect(note).toMatch(/renderer v2 unavailable.*falling back to v1/i);
      expect(stdout.chunks.join('')).toContain('Goodbye.');
    } finally {
      process.stderr.write = originalWrite;
    }
  });
});
