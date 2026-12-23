import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AgentState, TranscriptEntry } from '../src/core/types.js';
import { SseParser } from '../src/core/sse.js';
import { JsonLineDecoder } from '../src/daemon/protocol.js';
import { DaemonSessionController } from '../src/daemon/client.js';
import { buildDiff } from '../src/ui/diff.js';
import { renderEntryLines } from '../src/ui/entryLines.js';
import { parseMarkdown } from '../src/ui/markdown.js';
import { resolveTheme } from '../src/ui/theme.js';
import { getParagraphDirection, layoutStyledRuns, resolveTextRenderPolicy } from '../src/ui/textLayout.js';
import { graphemeWidth, splitGraphemes } from '../src/ui/width.js';
import { NodeProcessRunner } from '../src/system/nodeProcessRunner.js';
import { EncryptedFileSessionStore } from '../src/session/encryptedFileSessionStore.js';
import { NodeFileSystem } from '../src/system/nodeFs.js';
import { recordPerf, perfTraceHasWritten } from '../src/system/perfTrace.js';
import { FixedKeyProvider, makeTempDir } from './helpers/fakes.js';

const theme = resolveTheme({ NO_COLOR: '1' }, true);

function baseState(transcript: TranscriptEntry[]): AgentState {
  return {
    status: 'idle',
    sessionId: 's1',
    cwd: '/repo',
    model: 'mock',
    balanceCredits: null,
    costCredits: 0,
    promptTokens: 0,
    completionTokens: 0,
    lastPromptTokens: 0,
    lastCompletionTokens: 0,
    contextWindow: null,
    transcript,
    pendingApproval: null,
    error: null,
  };
}

describe('performance regression fixes', () => {
  it('fast-paths ASCII grapheme splitting and width without changing unicode handling', () => {
    expect(splitGraphemes('abc')).toEqual(['a', 'b', 'c']);
    expect(splitGraphemes('a\r\nb').join('')).toBe('a\r\nb');
    expect(graphemeWidth('A')).toBe(1);
    expect(graphemeWidth(' ')).toBe(1);
    expect(graphemeWidth('😀')).toBe(2);
    expect(getParagraphDirection('plain ascii 123')).toBe('ltr');
    expect(getParagraphDirection('123')).toBe('neutral');
    expect(getParagraphDirection('مرحبا')).toBe('rtl');
  });

  it('memoises layout runs but still reacts to env policy changes', () => {
    const runs = [{ text: 'hello **world**' }];
    const first = layoutStyledRuns(runs, 8);
    const second = layoutStyledRuns(runs, 8);
    expect(second).toEqual(first);
    const previous = process.env.ORDODEV_BIDI;
    try {
      process.env.ORDODEV_BIDI = 'off';
      expect(resolveTextRenderPolicy(process.env, 'linux').softwareBidi).toBe(false);
      process.env.ORDODEV_BIDI = 'on';
      expect(resolveTextRenderPolicy(process.env, 'linux').softwareBidi).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.ORDODEV_BIDI;
      else process.env.ORDODEV_BIDI = previous;
    }
  });

  it('memoises markdown parse results without sharing mutation hazards', () => {
    const source = '## Title\n\n- one\n- two\n\n| a | b |\n| --- | --- |\n| 1 | 2 |';
    const first = parseMarkdown(source);
    const second = parseMarkdown(source);
    expect(second).toEqual(first);
    expect(first[0]).toEqual({ type: 'heading', level: 2, text: 'Title' });
  });

  it('caps huge diffs without changing reported line counts', () => {
    const content = Array.from({ length: 100 }, (_, index) => `line ${index + 1}`).join('\n');
    const write = buildDiff('write_file', { path: 'a.ts', content }, { maxLines: 10 });
    expect(write).not.toBeNull();
    expect(write!.added).toBe(100);
    expect(write!.hidden).toBe(90);
    expect(write!.lines).toHaveLength(10);
    expect(write!.lines[0]).toEqual({ kind: 'add', text: 'line 1', lineNumber: 1 });
    expect(write!.lines[9]).toEqual({ kind: 'add', text: 'line 10', lineNumber: 10 });

    const oldString = Array.from({ length: 20 }, (_, index) => `old ${index + 1}`).join('\n');
    const newString = Array.from({ length: 30 }, (_, index) => `new ${index + 1}`).join('\n');
    const edit = buildDiff('edit_file', { path: 'a.ts', old_string: oldString, new_string: newString }, { maxLines: 25 });
    expect(edit!.added).toBe(30);
    expect(edit!.removed).toBe(20);
    expect(edit!.hidden).toBe(25);
    expect(edit!.lines).toHaveLength(25);
    expect(edit!.lines[19]).toEqual({ kind: 'del', text: 'old 20', lineNumber: 20 });
    expect(edit!.lines[20]).toEqual({ kind: 'add', text: 'new 1', lineNumber: 1 });
  });

  it('parses large SSE streams identically in one chunk and line-by-line chunks', () => {
    const events = Array.from({ length: 2000 }, (_, index) => `event: delta\ndata: {"i":${index}}\n\n`).join('');
    const whole = new SseParser().feed(events);
    const parser = new SseParser();
    const chunked: ReturnType<SseParser['feed']> = [];
    const lines = events.split(/(?<=\n)/);
    for (const line of lines) chunked.push(...parser.feed(line));
    expect(whole).toHaveLength(2000);
    expect(chunked).toEqual(whole);
  });

  it('decodes large newline-delimited JSON streams identically across chunk boundaries', () => {
    const messages = Array.from({ length: 1000 }, (_, index) => ({ id: `id-${index}`, value: 'x'.repeat(40) }));
    const payload = `${messages.map((message) => JSON.stringify(message)).join('\r\n')}\n\n`;
    const whole = new JsonLineDecoder<typeof messages[number]>().feed(payload);
    const decoder = new JsonLineDecoder<typeof messages[number]>();
    const chunked: typeof messages = [];
    for (let offset = 0; offset < payload.length; offset += 37) {
      chunked.push(...decoder.feed(payload.slice(offset, offset + 37)));
    }
    expect(chunked).toEqual(messages);
    expect(chunked).toEqual(whole);
  });

  it('caps process output in linear time across many chunks', async () => {
    class FakeStream extends EventEmitter {}
    class FakeChild extends EventEmitter {
      pid = 4242;
      stdout = new FakeStream();
      stderr = new FakeStream();
      kill() {
        return true;
      }
    }
    const chunks = 4000;
    const spawnFn = (() => {
      const child = new FakeChild();
      queueMicrotask(() => {
        for (let index = 0; index < chunks; index += 1) {
          child.stdout.emit('data', Buffer.from('x'.repeat(100)));
        }
        child.emit('close', 0, null);
      });
      return child;
    }) as never;
    const runner = new NodeProcessRunner({ spawnFn, platform: 'linux', exists: () => true });
    const result = await runner.run('echo', { cwd: '/tmp', timeoutMs: 5000, maxOutputBytes: 50_000 });
    expect(result.truncated).toBe(true);
    expect(result.stdout).toHaveLength(50_000);
    expect(result.exitCode).toBe(0);
  });

  it('lists encrypted session records once without changing summaries', async () => {
    const temp = await makeTempDir('ordodev-list-records-');
    try {
      const fs = new NodeFileSystem();
      const store = new EncryptedFileSessionStore({
        sessionsDir: join(temp.dir, 'sessions'),
        fs,
        keyProvider: new FixedKeyProvider(),
      });
      const record = {
        id: 'session-1',
        cwd: '/repo',
        title: 'Big',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z',
        messages: [
          { role: 'user' as const, content: 'hello' },
          { role: 'assistant' as const, content: 'world' },
        ],
        usage: { promptTokens: 1, completionTokens: 2, costCredits: 0 },
      };
      await store.save(record);
      expect(store.listRecords).toBeTypeOf('function');
      const records = await store.listRecords!();
      expect(records).toHaveLength(1);
      expect(records[0]!.messages).toEqual(record.messages);
      expect(await store.list()).toEqual([
        {
          id: 'session-1',
          title: 'Big',
          updatedAt: '2026-01-02T00:00:00.000Z',
          messageCount: 2,
          balanceCredits: null,
          costCredits: 0,
        },
      ]);
    } finally {
      await temp.cleanup();
    }
  });

  it('replays a long delta log in one batched pass with the same final state', async () => {
    const transcript: TranscriptEntry[] = [
      { id: 'live', kind: 'assistant', text: '' },
      ...Array.from({ length: 999 }, (_, index) => ({
        id: `entry-${index}`,
        kind: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
        text: `entry ${index}`,
      })),
    ];
    const events = [
      {
        type: 'snapshot' as const,
        seq: 1,
        state: baseState(transcript),
        daemonState: 'running' as const,
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      ...Array.from({ length: 2000 }, (_, index) => ({
        type: 'delta' as const,
        seq: index + 2,
        id: 'live',
        text: 'x',
      })),
      {
        type: 'status' as const,
        seq: 2002,
        patch: { model: 'next-model', status: 'idle' as const },
        daemonState: 'idle' as const,
        updatedAt: '2026-01-01T00:00:01.000Z',
      },
    ];
    const client = {
      async request(method: string) {
        if (method === 'subscribe') return { subscriptionId: 'sub', events, latestSeq: 2002 };
        if (method === 'list') return { sessions: [] };
        return { ok: true };
      },
      onPush() {
        return () => undefined;
      },
      close() {},
    };
    const started = performance.now();
    const controller = await DaemonSessionController.attach(client as never, 's1', { cwd: '/repo' });
    const elapsed = performance.now() - started;
    const state = controller.getState();
    expect(state.transcript).toHaveLength(1000);
    expect(state.transcript[0]!.text).toBe('x'.repeat(2000));
    expect(state.model).toBe('next-model');
    expect(state.status).toBe('idle');
    expect(elapsed).toBeLessThan(1000);
    controller.dispose();
  });

  it('normalises CRLF in rendered user entries', () => {
    const rendered = renderEntryLines({ id: 'u', kind: 'user', text: 'line1\r\nline2' }, 40, theme);
    expect(rendered.some((line) => line.segments.some((seg) => seg.text.includes('\r')))).toBe(false);
  });

  it('writes trace records only when ORDODEV_TRACE is enabled', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ordodev-trace-'));
    try {
      const file = join(dir, 'trace.ndjson');
      recordPerf('off', 1, undefined, {});
      recordPerf('on', 2, { value: 1 }, { ORDODEV_TRACE: '1', ORDODEV_TRACE_FILE: file });
      expect(perfTraceHasWritten()).toBe(true);
      const lines = readFileSync(file, 'utf8').trim().split('\n');
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0]!)).toMatchObject({ name: 'on', ms: 2, value: 1 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
