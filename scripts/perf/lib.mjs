import { performance } from 'node:perf_hooks';

export function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

export function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((total, value) => total + value, 0);
  return {
    n: sorted.length,
    min: sorted[0] ?? 0,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted[sorted.length - 1] ?? 0,
    mean: sorted.length > 0 ? sum / sorted.length : 0,
  };
}

export function round(value, digits = 3) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function roundStats(s, digits = 3) {
  const out = {};
  for (const [key, value] of Object.entries(s)) out[key] = key === 'n' ? value : round(value, digits);
  return out;
}

export function makeTranscript(entryCount = 1000, targetBytes = 500 * 1024) {
  const entries = [];
  const perEntry = Math.max(64, Math.floor(targetBytes / entryCount));
  const assistantTemplate = (index, body) =>
    `## Answer ${index}\n\n${body}\n\n- item ${index} with **bold** and \`inline_code\`\n- second item for ${index}\n\n\`\`\`ts\nconst value${index} = ${index};\nconsole.log(value${index});\n\`\`\``;
  const userTemplate = (index, body) => `question ${index}: ${body}`;
  let totalBytes = 0;
  for (let index = 0; index < entryCount; index += 1) {
    const isAssistant = index % 2 === 1;
    const template = isAssistant ? assistantTemplate(index, '') : userTemplate(index, '');
    const fillerLen = Math.max(16, perEntry - template.length);
    const fillerUnit = isAssistant ? 'streaming markdown paragraph with words ' : 'user context ';
    const filler = fillerUnit.repeat(Math.ceil(fillerLen / fillerUnit.length)).slice(0, fillerLen);
    const text = isAssistant ? assistantTemplate(index, filler) : userTemplate(index, filler);
    totalBytes += Buffer.byteLength(text, 'utf8');
    entries.push({
      id: `${isAssistant ? 'a' : 'u'}${index}`,
      kind: isAssistant ? 'assistant' : 'user',
      text,
    });
  }
  return { entries, totalBytes };
}

export function makeToolBatch(count = 50) {
  const entries = [];
  for (let index = 0; index < count; index += 1) {
    const content = Array.from({ length: 80 }, (_, line) => `line ${line} value ${index}`).join('\n');
    entries.push({
      id: `tool-${index}`,
      kind: 'tool',
      text: 'write_file',
      tool: {
        name: 'write_file',
        arguments: { path: `src/file-${index}.ts`, content },
        status: 'done',
        result: 'ok: wrote file',
      },
    });
  }
  return entries;
}

export function measure(fn) {
  const started = performance.now();
  const value = fn();
  return { value, ms: performance.now() - started };
}

export function parseArgs(argv = process.argv.slice(2)) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq !== -1) {
      args[arg.slice(2, eq)] = arg.slice(eq + 1);
      continue;
    }
    const key = arg.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) {
      args[key] = true;
    } else {
      args[key] = next;
      index += 1;
    }
  }
  return args;
}
