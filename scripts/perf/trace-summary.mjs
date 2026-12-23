import { readFileSync } from 'node:fs';
import { parseArgs, roundStats, stats } from './lib.mjs';

const args = parseArgs();
const file = args.file ?? process.argv.slice(2).find((arg) => !arg.startsWith('--'));
const lines = readFileSync(file, 'utf8').trim().split('\n').filter(Boolean);
const groups = new Map();
for (const line of lines) {
  let event;
  try {
    event = JSON.parse(line);
  } catch {
    continue;
  }
  const group = groups.get(event.name) ?? { name: event.name, count: 0, ms: [], chars: 0, lines: 0 };
  group.count += 1;
  group.ms.push(Number(event.ms) || 0);
  group.chars += Number(event.chars ?? event.chunkChars ?? 0) || 0;
  group.lines += Number(event.lines ?? event.events ?? event.messages ?? 0) || 0;
  groups.set(event.name, group);
}
const summary = [...groups.values()]
  .map((group) => ({
    name: group.name,
    count: group.count,
    totalMs: Math.round(group.ms.reduce((a, b) => a + b, 0) * 1000) / 1000,
    ms: roundStats(stats(group.ms)),
    chars: group.chars,
    linesOrEvents: group.lines,
  }))
  .sort((a, b) => b.totalMs - a.totalMs);
process.stdout.write(`${JSON.stringify({ file, events: lines.length, groups: summary }, null, 2)}\n`);
