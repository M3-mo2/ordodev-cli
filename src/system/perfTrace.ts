import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';

export function perfTraceEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (
    env.ORDODEV_TRACE === '1' ||
    env.ORDODEV_TRACE === 'true' ||
    env.ORDODEV_PROFILE === '1' ||
    env.ORDODEV_PROFILE === 'true'
  );
}

function traceFile(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.ORDODEV_TRACE_FILE?.trim();
  if (configured) return configured;
  return join(env.ORDODEV_HOME?.trim() || join(homedir(), '.ordodev'), 'perf-trace.ndjson');
}

let ensuredDir: string | null = null;
let wroteOnce = false;

export function recordPerf(
  name: string,
  durationMs: number,
  meta?: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (!perfTraceEnabled(env)) return;
  try {
    const file = traceFile(env);
    const dir = dirname(file);
    if (ensuredDir !== dir) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      ensuredDir = dir;
    }
    const line = `${JSON.stringify({
      ts: Date.now(),
      name,
      ms: Math.round(durationMs * 1000) / 1000,
      ...(meta ?? {}),
    })}\n`;
    appendFileSync(file, line, 'utf8');
    wroteOnce = true;
  } catch {
    // Tracing must never break the application.
  }
}

export function traceStart(env: NodeJS.ProcessEnv = process.env): number | null {
  return perfTraceEnabled(env) ? performance.now() : null;
}

export function traceEnd(
  started: number | null,
  name: string,
  meta?: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (started === null) return;
  recordPerf(name, performance.now() - started, meta, env);
}

export function perfTraceHasWritten(): boolean {
  return wroteOnce;
}

export function resetPerfTraceState(): void {
  ensuredDir = null;
  wroteOnce = false;
}
