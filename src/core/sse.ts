/** Incremental Server-Sent Events parser with no dependencies. */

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
    const events: SseEvent[] = [];
    this.buffer += chunk;
    let newlineIndex = this.buffer.indexOf('\n');
    while (newlineIndex !== -1) {
      let line = this.buffer.slice(0, newlineIndex);
      this.buffer = this.buffer.slice(newlineIndex + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      this.processLine(line, events);
      newlineIndex = this.buffer.indexOf('\n');
    }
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
