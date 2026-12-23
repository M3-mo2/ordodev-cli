import { performance } from 'node:perf_hooks';
import { SseParser } from '../../src/core/sse.ts';
import { JsonLineDecoder } from '../../src/daemon/protocol.ts';
import { parseArgs, roundStats, stats } from './lib.mjs';

class LegacySseParser {
  constructor() { this.buffer = ''; this.eventName = undefined; this.dataLines = []; }
  feed(chunk) {
    const events = [];
    this.buffer += chunk;
    let newlineIndex = this.buffer.indexOf('\n');
    while (newlineIndex !== -1) {
      let line = this.buffer.slice(0, newlineIndex);
      this.buffer = this.buffer.slice(newlineIndex + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (line === '') { if (this.dataLines.length || this.eventName !== undefined) { events.push({ event: this.eventName, data: this.dataLines.join('\n') }); this.eventName = undefined; this.dataLines = []; } }
      else if (!line.startsWith(':')) {
        const colon = line.indexOf(':');
        const field = colon === -1 ? line : line.slice(0, colon);
        let value = colon === -1 ? '' : line.slice(colon + 1);
        if (value.startsWith(' ')) value = value.slice(1);
        if (field === 'event') this.eventName = value;
        else if (field === 'data') this.dataLines.push(value);
      }
      newlineIndex = this.buffer.indexOf('\n');
    }
    return events;
  }
}

class LegacyJsonLineDecoder {
  constructor() { this.buffer = ''; }
  feed(chunk) {
    this.buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    const out = [];
    for (;;) {
      const newline = this.buffer.indexOf('\n');
      if (newline === -1) break;
      const line = this.buffer.slice(0, newline).replace(/\r$/u, '');
      this.buffer = this.buffer.slice(newline + 1);
      if (line.trim() === '') continue;
      out.push(JSON.parse(line));
    }
    return out;
  }
}

const args = parseArgs();
const count = Number.parseInt(args.events ?? '4000', 10);
const sse = Array.from({ length: count }, (_, i) => `event: delta\ndata: {"i":${i},"text":"tok${i}"}\n\n`).join('');
const lines = Array.from({ length: count }, (_, i) => JSON.stringify({ id: `id-${i}`, text: 'x'.repeat(80) })).join('\n') + '\n';

function measure(fn, runs = 5) {
  const times = [];
  let result;
  for (let run = 0; run < runs; run += 1) {
    const started = performance.now();
    result = fn();
    times.push(performance.now() - started);
  }
  return { value: result, ms: roundStats(stats(times)) };
}

const legacySse = measure(() => new LegacySseParser().feed(sse).length);
const currentSse = measure(() => new SseParser().feed(sse).length);
const legacySseChunked = measure(() => {
  const parser = new LegacySseParser();
  let total = 0;
  for (let offset = 0; offset < sse.length; offset += 8192) total += parser.feed(sse.slice(offset, offset + 8192)).length;
  return total;
});
const currentSseChunked = measure(() => {
  const parser = new SseParser();
  let total = 0;
  for (let offset = 0; offset < sse.length; offset += 8192) total += parser.feed(sse.slice(offset, offset + 8192)).length;
  return total;
});
const legacyJson = measure(() => new LegacyJsonLineDecoder().feed(lines).length);
const currentJson = measure(() => new JsonLineDecoder().feed(lines).length);
const result = {
  events: count,
  sseBytes: sse.length,
  jsonBytes: lines.length,
  sseOneShot: { legacy: legacySse, current: currentSse },
  sseChunk8k: { legacy: legacySseChunked, current: currentSseChunked },
  jsonOneShot: { legacy: legacyJson, current: currentJson },
};
if (args.json) {
  const { writeFileSync } = await import('node:fs');
  writeFileSync(args.json, `${JSON.stringify(result, null, 2)}\n`);
}
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
