import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { parseArgs, roundStats, stats } from './lib.mjs';

const args = parseArgs();
const root = resolve(import.meta.dirname, '..', '..');
const dist = join(root, 'dist', 'main.js');
const result = { node: process.version, platform: process.platform };

function benchSpawn(label, command, commandArgs, options = {}, runs = 8) {
  const times = [];
  for (let run = 0; run < runs; run += 1) {
    const home = mkdtempSync(join(tmpdir(), 'ordodev-startup-'));
    const started = performance.now();
    const spawned = spawnSync(command, commandArgs, {
      cwd: root,
      env: { ...process.env, ORDODEV_HOME: home, ...(options.env ?? {}) },
      encoding: 'utf8',
      timeout: 15000,
    });
    times.push(performance.now() - started);
    rmSync(home, { recursive: true, force: true });
    if (spawned.status !== 0 && options.expectFailure !== true) {
      result[label] = {
        error: `exit ${spawned.status}`,
        stderr: spawned.stderr?.slice(0, 400),
      };
      return;
    }
  }
  result[label] = { ms: roundStats(stats(times)), runs };
}

benchSpawn('nodeBaseline', process.execPath, ['-e', ''], {}, 10);
benchSpawn('version', process.execPath, [dist, '--version'], {}, 10);
benchSpawn('help', process.execPath, [dist, '--help'], {}, 5);

const distBytes = statSync(dist).size;
result.dist = {
  bytes: distBytes,
  kb: Math.round(distBytes / 1024),
  gzipBytes: Number(
    spawnSync('sh', ['-c', `gzip -c "${dist}" | wc -c`], { encoding: 'utf8' }).stdout.trim(),
  ),
};

function profileSummary(profileDir) {
  const files = readdirSync(profileDir).filter((name) => name.endsWith('.cpuprofile'));
  if (files.length === 0) return null;
  const profile = JSON.parse(readFileSync(join(profileDir, files[0]), 'utf8'));
  const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
  const selfHits = new Map();
  for (const sample of profile.samples ?? []) {
    const node = nodes.get(sample);
    if (!node) continue;
    const key = `${node.callFrame.functionName || '(anonymous)'} @ ${node.callFrame.url || '(native)'}:${node.callFrame.lineNumber + 1}`;
    selfHits.set(key, (selfHits.get(key) ?? 0) + 1);
  }
  const total = profile.samples?.length ?? 1;
  return [...selfHits.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([name, hits]) => ({ name, samples: hits, percent: Math.round((hits / total) * 10000) / 100 }));
}

{
  const home = mkdtempSync(join(tmpdir(), 'ordodev-profile-'));
  const profileDir = join(home, 'profiles');
  spawnSync('mkdir', ['-p', profileDir]);
  spawnSync(process.execPath, [
    '--cpu-prof',
    `--cpu-prof-dir=${profileDir}`,
    dist,
    '--version',
  ], {
    cwd: root,
    env: { ...process.env, ORDODEV_HOME: join(home, 'app') },
    timeout: 20000,
  });
  result.versionProfileTop = profileSummary(profileDir);
  rmSync(home, { recursive: true, force: true });
}

function daemonStartBench() {
  const home = mkdtempSync(join(tmpdir(), 'ordodev-daemon-start-'));
  const env = { ...process.env, ORDODEV_HOME: home };
  const started = performance.now();
  const startedResult = spawnSync(process.execPath, [dist, 'daemon', 'start'], {
    cwd: root,
    env,
    encoding: 'utf8',
    timeout: 15000,
  });
  const startMs = performance.now() - started;
  const stopResult = spawnSync(process.execPath, [dist, 'daemon', 'stop'], {
    cwd: root,
    env,
    encoding: 'utf8',
    timeout: 15000,
  });
  result.lazyDaemonStart = {
    ms: startMs,
    status: startedResult.status,
    stdout: startedResult.stdout?.trim().slice(0, 200),
    stderr: startedResult.stderr?.trim().slice(0, 200),
    stopStatus: stopResult.status,
  };
  rmSync(home, { recursive: true, force: true });
}
daemonStartBench();

{
  const bundleDir = mkdtempSync(join(tmpdir(), 'ordodev-tui-bundle-'));
  const bundle = join(bundleDir, 'tui-startup.mjs');
  const esbuild = join(root, 'node_modules', '.bin', 'esbuild');
  const built = spawnSync(
    esbuild,
    [
      join(root, 'scripts', 'perf', 'tui-startup.mjs'),
      '--bundle',
      '--platform=node',
      '--format=esm',
      '--jsx=automatic',
      '--alias:react-devtools-core=./scripts/perf/react-devtools-core-stub.mjs',
      '--banner:js=import { createRequire as __createRequire } from "module"; const require = __createRequire(import.meta.url);',
      '--log-level=error',
      `--outfile=${bundle}`,
    ],
    { cwd: root, encoding: 'utf8', timeout: 60000 },
  );
  if (built.status === 0) {
    const runs = [];
    for (const scenario of [
      { mode: 'fullscreen', entries: '0' },
      { mode: 'inline', entries: '0' },
      { mode: 'fullscreen', entries: '1000' },
    ]) {
      const times = [];
      let sample = null;
      for (let run = 0; run < 5; run += 1) {
        const child = spawnSync(
          process.execPath,
          [bundle, `--mode=${scenario.mode}`, `--entries=${scenario.entries}`],
          { cwd: root, encoding: 'utf8', timeout: 30000 },
        );
        if (child.status === 0 && child.stdout.trim()) {
          sample = JSON.parse(child.stdout.trim().split('\n').at(-1));
          times.push(sample.totalMs);
        } else {
          sample = { error: child.stderr?.slice(0, 400) ?? `exit ${child.status}` };
          break;
        }
      }
      runs.push({
        ...scenario,
        sample,
        totalMs: times.length > 0 ? roundStats(stats(times)) : null,
      });
    }
    result.tuiFirstFrame = runs;
  } else {
    result.tuiFirstFrame = { error: built.stderr?.slice(0, 500) ?? `esbuild exit ${built.status}` };
  }
  rmSync(bundleDir, { recursive: true, force: true });
}

if (args.json) {
  const { writeFileSync } = await import('node:fs');
  writeFileSync(args.json, `${JSON.stringify(result, null, 2)}\n`);
}
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
