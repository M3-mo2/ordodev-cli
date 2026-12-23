import { EventEmitter } from 'node:events';
import { performance } from 'node:perf_hooks';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeProcessRunner, resolveShellCandidates } from '../../src/system/nodeProcessRunner.ts';
import { resolveSafePath } from '../../src/tools/pathSafety.ts';
import { DefaultToolExecutor, normalizeLockPath } from '../../src/tools/toolExecutor.ts';
import { NodeFileSystem } from '../../src/system/nodeFs.ts';
import { parseInputChunk } from '../../src/ui/useTerminalInput.ts';
import { parseMarkdown } from '../../src/ui/markdown.ts';
import { renderEntryLines } from '../../src/ui/entryLines.ts';
import { resolveTheme } from '../../src/ui/theme.ts';
import { parseArgs, roundStats, stats } from './lib.mjs';

const args = parseArgs();
const result = { node: process.version, platform: process.platform };

class FakeStream extends EventEmitter {}

class FakeChild extends EventEmitter {
  constructor(pid = 4242) {
    super();
    this.pid = pid;
    this.stdout = new FakeStream();
    this.stderr = new FakeStream();
    this.killed = false;
    this.destroyed = false;
  }
  kill() {
    this.killed = true;
    queueMicrotask(() => this.emit('close', null, 'SIGKILL'));
    return true;
  }
  destroy() {
    this.destroyed = true;
    this.emit('close', null, null);
  }
}

async function outputCapBench() {
  const chunks = 4000;
  const chunk = Buffer.from('x'.repeat(100));
  const spawnCalls = [];
  const spawnFn = (command, commandArgs, options) => {
    spawnCalls.push({ command, commandArgs, options });
    const child = new FakeChild();
    queueMicrotask(() => {
      for (let index = 0; index < chunks; index += 1) child.stdout.emit('data', chunk);
      child.emit('close', 0, null);
    });
    return child;
  };
  const runner = new NodeProcessRunner({ spawnFn, platform: 'linux', exists: () => true });
  const started = performance.now();
  const runResult = await runner.run('echo', { cwd: '/tmp', timeoutMs: 5000, maxOutputBytes: 200_000 });
  const ms = performance.now() - started;
  result.outputCap = {
    chunks,
    bytesEmitted: chunks * chunk.length,
    ms,
    truncated: runResult.truncated,
    stdoutBytes: Buffer.byteLength(runResult.stdout),
  };
}

async function winCancelBench() {
  const spawnCalls = [];
  let child;
  const spawnFn = (command, commandArgs, options) => {
    spawnCalls.push({ command, commandArgs, options });
    if (command === 'taskkill') {
      const killer = new FakeChild(9999);
      return killer;
    }
    child = new FakeChild(4242);
    return child;
  };
  const runner = new NodeProcessRunner({ spawnFn, platform: 'win32', env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' }, exists: () => true });
  const controller = new AbortController();
  const started = performance.now();
  const promise = runner.run('ping 127.0.0.1', {
    cwd: 'C:\\work',
    timeoutMs: 5000,
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(), 5);
  const runResult = await promise;
  result.win32Cancel = {
    ms: performance.now() - started,
    spawnCount: spawnCalls.length,
    spawnCommands: spawnCalls.map((call) => ({
      command: call.command,
      args: call.commandArgs,
      windowsHide: call.options?.windowsHide,
      detached: call.options?.detached,
    })),
    aborted: runResult.aborted,
  };
}

function shellResolutionBench() {
  const iterations = 2000;
  const started = performance.now();
  let count = 0;
  for (let index = 0; index < iterations; index += 1) {
    count += resolveShellCandidates({ platform: 'win32', env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' } }).length;
  }
  const ms = performance.now() - started;
  const configuredStarted = performance.now();
  for (let index = 0; index < iterations; index += 1) {
    resolveShellCandidates({ platform: 'win32', env: { ORDODEV_SHELL: 'powershell.exe' } });
  }
  result.shellResolution = {
    iterations,
    defaultMs: ms,
    configuredMs: performance.now() - configuredStarted,
    defaultCandidates: count / iterations,
  };
}

async function pathBench() {
  const dir = await mkdtemp(join(tmpdir(), 'ordodev-win-path-'));
  try {
    const nested = join(dir, 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o', 'p');
    await mkdir(nested, { recursive: true });
    const existing = join(nested, 'file.txt');
    await writeFile(existing, 'hello');
    const missing = join(nested, 'missing', 'deep', 'file.txt');
    const baseFs = new NodeFileSystem();
    const calls = { realpath: 0, lstat: 0, stat: 0, access: 0, readFile: 0 };
    const countedFs = new Proxy(baseFs, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        if (typeof value === 'function' && prop in calls) {
          return (...methodArgs) => {
            calls[prop] += 1;
            return value.apply(target, methodArgs);
          };
        }
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const existingTimes = [];
    for (let run = 0; run < 10; run += 1) {
      calls.realpath = 0;
      calls.lstat = 0;
      const started = performance.now();
      await resolveSafePath(countedFs, dir, 'a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/file.txt');
      existingTimes.push(performance.now() - started);
      result.pathSafetyExistingCalls = { ...calls };
    }
    const missingTimes = [];
    for (let run = 0; run < 10; run += 1) {
      calls.realpath = 0;
      calls.lstat = 0;
      const started = performance.now();
      await resolveSafePath(countedFs, dir, 'a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/missing/deep/file.txt');
      missingTimes.push(performance.now() - started);
      result.pathSafetyMissingCalls = { ...calls };
    }
    const executor = new DefaultToolExecutor({ fs: countedFs, processes: { run: async () => ({ exitCode: 0, signal: null, timedOut: false, aborted: false, stdout: '', stderr: '', truncated: false }) } });
    calls.realpath = 0;
    const canonicalStarted = performance.now();
    await executor.canonicalPath(dir, 'a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/file.txt');
    const canonicalMs = performance.now() - canonicalStarted;
    result.pathBench = {
      existingMs: roundStats(stats(existingTimes)),
      missingMs: roundStats(stats(missingTimes)),
      canonicalMs,
      canonicalRealpathCalls: calls.realpath,
      nestedDepth: 16,
    };
    const lockTimes = [];
    for (let run = 0; run < 5000; run += 1) {
      const started = performance.now();
      normalizeLockPath('C:\\Work\\Project', 'src\\sub\\File.ts', 'win32');
      lockTimes.push(performance.now() - started);
    }
    result.lockPathNormalization = { iterations: 5000, ms: roundStats(stats(lockTimes)) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function inputBench() {
  const singleStarted = performance.now();
  let keys = 0;
  for (let index = 0; index < 5000; index += 1) {
    keys += parseInputChunk('a').length;
  }
  const singleMs = performance.now() - singleStarted;
  const batchStarted = performance.now();
  let batchKeys = 0;
  for (let index = 0; index < 50; index += 1) {
    batchKeys += parseInputChunk('a'.repeat(100)).length;
  }
  const batchMs = performance.now() - batchStarted;
  result.inputParsing = {
    singleKeyChunks: { chunks: 5000, keys, ms: singleMs },
    batchedChunks: { chunks: 50, keys: batchKeys, ms: batchMs },
  };
}

function crlfBench() {
  const theme = resolveTheme({ NO_COLOR: '1' }, true);
  const lines = Array.from({ length: 2000 }, (_, index) => `line ${index} **bold** and \`code\``).join('\n');
  const lf = `## Title\n\n${lines}`;
  const crlf = lf.replace(/\n/g, '\r\n');
  const lfStarted = performance.now();
  const lfBlocks = parseMarkdown(lf);
  const lfMs = performance.now() - lfStarted;
  const crlfStarted = performance.now();
  const crlfBlocks = parseMarkdown(crlf);
  const crlfMs = performance.now() - crlfStarted;
  const userCrlf = `hello\r\nworld\r\nnext`;
  const rendered = renderEntryLines({ id: 'crlf', kind: 'user', text: userCrlf }, 40, theme);
  result.crlf = {
    chars: lf.length,
    lfMs,
    crlfMs,
    lfBlocks: lfBlocks.length,
    crlfBlocks: crlfBlocks.length,
    userLineContainsCr: rendered.some((line) => line.segments.some((seg) => seg.text.includes('\r'))),
  };
}

async function linuxSpawnBench() {
  const times = [];
  const runner = new NodeProcessRunner({ platform: 'linux' });
  for (let run = 0; run < 10; run += 1) {
    const started = performance.now();
    await runner.run('true', { cwd: process.cwd(), timeoutMs: 5000 });
    times.push(performance.now() - started);
  }
  result.linuxShellSpawn = { ms: roundStats(stats(times)) };
}

await outputCapBench();
await winCancelBench();
shellResolutionBench();
await pathBench();
inputBench();
crlfBench();
if (args.spawn !== 'false') await linuxSpawnBench();

if (args.json) {
  const { writeFileSync } = await import('node:fs');
  writeFileSync(args.json, `${JSON.stringify(result, null, 2)}\n`);
}
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
