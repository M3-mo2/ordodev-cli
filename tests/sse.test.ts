import { describe, expect, it } from 'vitest';
import { SseParser } from '../src/core/sse.js';

describe('SseParser', () => {
  it('parses events split across arbitrary chunk boundaries', () => {
    const parser = new SseParser();
    const chunks = [
      'event: delta\nda',
      'ta: {"text":"hel',
      'lo"}\n\n',
    ];
    const events = chunks.flatMap((chunk) => parser.feed(chunk));
    expect(events).toEqual([{ event: 'delta', data: '{"text":"hello"}' }]);
  });

  it('parses multiple events from one chunk', () => {
    const parser = new SseParser();
    const events = parser.feed(
      'event: started\ndata: {"session_id":"s","model":"m"}\n\n' +
        'event: delta\ndata: {"text":"a"}\n\n' +
        'event: done\ndata: {"finish_reason":"stop"}\n\n',
    );
    expect(events).toHaveLength(3);
    expect(events.map((event) => event.event)).toEqual(['started', 'delta', 'done']);
    expect(JSON.parse(events[1]!.data)).toEqual({ text: 'a' });
  });

  it('ignores ping comment lines and parses JSON data', () => {
    const parser = new SseParser();
    const events = parser.feed(': ping\n\n: another comment\n\nevent: usage\ndata: {"prompt_tokens":1}\n\n');
    expect(events).toEqual([{ event: 'usage', data: '{"prompt_tokens":1}' }]);
  });

  it('joins multi-line data fields with newlines and handles CRLF', () => {
    const parser = new SseParser();
    const events = parser.feed(': ping\r\n\r\nevent: delta\r\ndata: line1\r\ndata: line2\r\n\r\n');
    expect(events).toEqual([{ event: 'delta', data: 'line1\nline2' }]);
  });

  it('flushes a trailing unterminated event via finish()', () => {
    const parser = new SseParser();
    expect(parser.feed('event: delta\ndata: {"text":"tail"}')).toEqual([]);
    expect(parser.finish()).toEqual([{ event: 'delta', data: '{"text":"tail"}' }]);
  });
});
