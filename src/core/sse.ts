/** Incremental Server-Sent Events parser with no dependencies. */
import { traceEnd, traceStart } from '../system/perfTrace.js';

export interface SseEvent {
  event: string | undefined;
  data: string;
}

/**
 * Feed arbitrary string chunks (which may split events anywhere) and receive
 * complete SSE events. Comment lines (`: ping`) are ignored. Multi-line data
 * fields are joined with `\n`.
 */
export class SseParser {
  private buffer = '';
  private eventName: string | undefined;
  private dataLines: string[] = [];

  feed(chunk: string): SseEvent[] {
    const trace = traceStart();
    const events: SseEvent[] = [];
    const combined = this.buffer.length === 0 ? chunk : this.buffer + chunk;
    let cursor = 0;
    let newlineIndex = combined.indexOf('\n', cursor);
    while (newlineIndex !== -1) {
      let line = combined.slice(cursor, newlineIndex);
      cursor = newlineIndex + 1;
      if (line.endsWith('\r')) line = line.slice(0, -1);
      this.processLine(line, events);
      newlineIndex = combined.indexOf('\n', cursor);
    }
    this.buffer = cursor === 0 ? combined : combined.slice(cursor);
    traceEnd(trace, 'sse.feed', { chunkChars: chunk.length, events: events.length });
    return events;
  }

  /** Flush a trailing event that was not terminated by a blank line. */
  finish(): SseEvent[] {
    const events: SseEvent[] = [];
    if (this.buffer.length > 0) {
      const line = this.buffer.endsWith('\r') ? this.buffer.slice(0, -1) : this.buffer;
      this.buffer = '';
      this.processLine(line, events);
    }
    this.dispatch(events);
    return events;
  }

  private processLine(line: string, events: SseEvent[]): void {
    if (line === '') {
      this.dispatch(events);
      return;
    }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') {
      this.eventName = value;
    } else if (field === 'data') {
      this.dataLines.push(value);
    }
  }

  private dispatch(events: SseEvent[]): void {
    if (this.dataLines.length === 0 && this.eventName === undefined) return;
    events.push({ event: this.eventName, data: this.dataLines.join('\n') });
    this.eventName = undefined;
    this.dataLines = [];
  }
}
