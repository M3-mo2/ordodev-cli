/** CLI `ordo daemon ...` commands plus daemon-backed interactive startup helpers. */

import { readEnv } from '../config/env.js';
import { resolveDaemonPaths, type DaemonPaths } from '../config/paths.js';
import { DEFAULT_MAX_SESSIONS, type DaemonSessionState, type LiveSessionSummary } from '../daemon/protocol.js';
import { DaemonCore } from '../daemon/core.js';
import { DaemonServer } from '../daemon/server.js';
import {
  DaemonSessionController,
} from '../daemon/client.js';
import type { ChildProcess } from 'node:child_process';
import {
  DAEMON_START_MESSAGE,
  ensureDaemon,
  getDaemonStatus,
  readDaemonLogTail,
  resolveDaemonStartTimeoutMs,
  spawnDetachedDaemon,
  stopDaemonProcess,
  type DaemonStatusResult,
} from '../daemon/lifecycle.js';
import { isTermuxEnv } from '../config/paths.js';
import { parseApproveList } from '../engine/approval.js';
import type { SessionSummary } from '../core/types.js';
import { formatBalanceCredits, formatCostCredits } from '../core/credits.js';
import { formatCliError } from './errorFormat.js';
import { requireToken } from './authToken.js';
import { CliCommandDispatcher } from './commands/dispatcher.js';
import type { CliServices } from './context.js';
import { runInteractive } from './interactive.js';

export interface DaemonCommandOptions {
  foreground?: boolean;
}

export function daemonPathsFor(services: CliServices): DaemonPaths {
  return resolveDaemonPaths(readEnv(), services.paths);
}

function spawnFor(services: CliServices): () => void | ChildProcess {
  if (services.spawnDaemon) return services.spawnDaemon;
  const entry = process.env.ORDODEV_DAEMON_ENTRY?.trim() || process.argv[1] || '';
  const paths = daemonPathsFor(services);
  return () => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ORDODEV_HOME: services.paths.home,
      ORDODEV_DAEMON_SOCKET: paths.socketPath,
    };
    return spawnDetachedDaemon(entry, { logFile: paths.logFile, env });
  };
}

function startTimeoutMs(): number {
  return resolveDaemonStartTimeoutMs(process.env, isTermuxEnv(process.env) ? 20000 : 20000);
}

function maxSessions(): number {
  return readEnv().maxSessions ?? DEFAULT_MAX_SESSIONS;
}

export async function runDaemonForeground(services: CliServices): Promise<number> {
  const paths = daemonPathsFor(services);
  let server: DaemonServer;
  let core: DaemonCore;
  try {
    core = await DaemonCore.create({
      version: services.version,
      paths,
      sessions: services.sessions,
      clock: services.clock,
      credentials: services.credentials,
      makeController: (options) => services.makeController(options),
      maxSessions: maxSessions(),
    });
    server = await DaemonServer.start(core);
  } catch (error) {
    const formatted = formatCliError(error, services.debug);
    services.io.errLine(formatted);
    return 1;
  }
  services.io.outLine(
    `OrdoDev daemon ${services.version} listening (pid ${process.pid}, socket ${paths.socketPath}).`,
  );
  if (core.recoveredInterruptedSessions.length > 0) {
    printInterrupted(services, core.recoveredInterruptedSessions);
  }

  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    void server.close();
  };
  const onSigint = () => stop();
  const onSigterm = () => stop();
  const onSighup = () => {
    // Detached daemon ignores SIGHUP so closing the terminal keeps sessions alive.
  };
  const onUncaught = (error: unknown) => {
    services.io.errLine(
      `OrdoDev daemon recovered from an unexpected error: ${
        error instanceof Error ? error.stack ?? error.message : String(error)
      }`,
    );
  };
  process.on('SIGINT', onSigint);
  process.on('SIGTERM', onSigterm);
  process.on('SIGHUP', onSighup);
  process.on('uncaughtException', onUncaught);
  process.on('unhandledRejection', onUncaught);
  try {
    await server.waitForClose();
  } finally {
    process.off('SIGINT', onSigint);
    process.off('SIGTERM', onSigterm);
    process.off('SIGHUP', onSighup);
    process.off('uncaughtException', onUncaught);
    process.off('unhandledRejection', onUncaught);
  }
  return 0;
}

export async function daemonCommand(
  services: CliServices,
  action: string | undefined,
  options: DaemonCommandOptions = {},
): Promise<number> {
  const verb = (action ?? 'start').toLowerCase();
  const paths = daemonPathsFor(services);
  if (verb === 'run') {
    return runDaemonForeground(services);
  }
  if (verb === 'start') {
    return startDaemon(services, paths);
  }
  if (verb === 'status') {
    return printDaemonStatus(services, paths);
  }
  if (verb === 'stop') {
    const stopped = await stopDaemonProcess(paths.socketPath);
    if (!stopped) {
      services.io.outLine('OrdoDev daemon is not running.');
      return 0;
    }
    services.io.outLine('Stopped OrdoDev daemon.');
    printInterrupted(services, stopped.interrupted);
    return 0;
  }
  if (verb === 'restart') {
    const stopped = await stopDaemonProcess(paths.socketPath);
    if (stopped) {
      services.io.outLine('Stopped OrdoDev daemon.');
      printInterrupted(services, stopped.interrupted);
    }
    return startDaemon(services, paths, { reportRecovered: stopped === null });
  }
  services.io.errLine(`Unknown daemon action: ${action}. Use status | stop | restart.`);
  return 1;
}

async function startDaemon(
  services: CliServices,
  paths: DaemonPaths,
  options: { reportRecovered?: boolean } = {},
): Promise<number> {
  try {
    const client = await ensureDaemon({
      socketPath: paths.socketPath,
      lockFile: paths.lockFile,
      clientVersion: services.version,
      spawnDaemon: spawnFor(services),
      timeoutMs: startTimeoutMs(),
      pidFile: paths.pidFile,
      logFile: paths.logFile,
    });
    const hello = await client.request<{ pid: number; version: string; recoveredInterrupted: LiveSessionSummary[] }>(
      'hello',
      { version: services.version },
    );
    client.close();
    services.io.outLine(`OrdoDev daemon running (pid ${hello.pid}, version ${hello.version}).`);
    if (options.reportRecovered !== false) {
      printInterrupted(services, hello.recoveredInterrupted ?? []);
    }
    return 0;
  } catch (error) {
    services.io.errLine(formatCliError(error, services.debug));
    return 1;
  }
}

async function printDaemonStatus(services: CliServices, paths: DaemonPaths): Promise<number> {
  const status = await getDaemonStatus(paths.socketPath);
  if (!status) {
    services.io.outLine('OrdoDev daemon is not running.');
    services.io.outLine(`  socket: ${paths.socketPath}`);
    return 0;
  }
  services.io.outLine('OrdoDev daemon running');
  services.io.outLine(`  pid: ${status.pid}`);
  services.io.outLine(`  version: ${status.version}`);
  services.io.outLine(`  socket: ${paths.socketPath}`);
  services.io.outLine(`  started: ${status.startedAt}`);
  services.io.outLine(
    `  sessions: ${status.liveSessions} live / ${status.sessionCount} total · ${status.activeSessions} active (cap ${status.maxSessions})`,
  );
  if (status.recoveredInterrupted.length > 0) {
    services.io.outLine('  interrupted on last restart:');
    for (const session of status.recoveredInterrupted) {
      services.io.outLine(`    ${session.id}  ${session.title}`);
    }
  }
  return 0;
}

function printInterrupted(services: CliServices, interrupted: readonly LiveSessionSummary[]): void {
  if (interrupted.length === 0) return;
  services.io.outLine(`Interrupted ${interrupted.length} running session${interrupted.length === 1 ? '' : 's'}:`);
  for (const session of interrupted) {
    services.io.outLine(`  ${session.id}  ${session.title}`);
  }
}

export function stateLabel(state: DaemonSessionState | undefined): string {
  if (state === 'waiting_approval') return 'needs approval';
  if (state === 'running') return 'running';
  if (state === 'error') return 'error';
  if (state === 'idle') return 'idle';
  return '-';
}

export function daemonSessionTable(sessions: readonly SessionSummary[]): string[] {
  if (sessions.length === 0) return ['No saved sessions.'];
  const out = ['ID  STATE  TITLE  UPDATED  MESSAGES  TOKENS  COST  BALANCE'];
  for (const session of sessions) {
    const state = stateLabel(session.state);
    const tokens = `${session.promptTokens ?? 0}/${session.completionTokens ?? 0}`;
    const cost =
      typeof session.costCredits === 'number' ? formatCostCredits(session.costCredits) : '—';
    const balance =
      typeof session.balanceCredits === 'number'
        ? formatBalanceCredits(session.balanceCredits)
        : '—';
    const count = session.messageCount;
    out.push(
      `${session.id}  ${state}  ${session.title}  ${session.updatedAt}  ${count} message${count === 1 ? '' : 's'}  ${tokens}  ${cost}  ${balance}`,
    );
  }
  return out;
}

export async function listDaemonSessions(
  services: CliServices,
): Promise<{ ok: boolean; out: string[]; err: string[]; summaries: SessionSummary[] }> {
  const paths = daemonPathsFor(services);
  try {
    const client = await ensureDaemon({
      socketPath: paths.socketPath,
      lockFile: paths.lockFile,
      clientVersion: services.version,
      spawnDaemon: spawnFor(services),
      timeoutMs: startTimeoutMs(),
      pidFile: paths.pidFile,
      logFile: paths.logFile,
    });
    try {
      const result = await client.request<{ sessions: LiveSessionSummary[] }>('list');
      return {
        ok: true,
        out: daemonSessionTable(result.sessions),
        err: [],
        summaries: result.sessions,
      };
    } finally {
      client.close();
    }
  } catch (error) {
    return {
      ok: false,
      out: [],
      err: [
        `${formatCliError(error, services.debug)} Run \`ordo daemon status\` or retry.`,
      ],
      summaries: [],
    };
  }
}

export interface StartDaemonInteractiveOptions {
  sessionId?: string;
  resumeLatest?: boolean;
  cwd: string;
  yolo?: boolean;
  approve?: string;
  showBanner?: boolean;
  token?: string;
  timeoutMs?: number;
}

async function runLocalFallback(
  services: CliServices,
  options: StartDaemonInteractiveOptions,
  token: string,
  autoApprove: ReturnType<typeof parseApproveList>,
): Promise<number> {
  let record = null;
  let cwd = options.cwd;
  if (options.sessionId || options.resumeLatest) {
    const { loadResumeRecord } = await import('./commands/handlers.js');
    const loaded = await loadResumeRecord(services, options.sessionId);
    if (!loaded.ok || !loaded.record) {
      for (const line of loaded.err) services.io.errLine(line);
      return 1;
    }
    record = loaded.record;
    cwd = loaded.record.cwd;
  }
  const controller = services.makeController({
    token,
    record,
    cwd,
    approvalMode: 'interactive',
    yolo: options.yolo === true,
    autoApprove,
  });
  await runInteractive(services, controller, {
    yolo: options.yolo === true,
    token,
    autoApprove,
    cwd,
    showBanner: options.showBanner,
  });
  return 0;
}

export async function startDaemonInteractive(
  services: CliServices,
  options: StartDaemonInteractiveOptions,
): Promise<number> {
  const token = options.token ?? (await requireToken(services));
  if (!token) return 1;
  const autoApprove = parseApproveList(options.approve);
  if (options.yolo) {
    services.io.errLine('Warning: --yolo auto-approves all write/exec tool actions.');
  }
  const paths = daemonPathsFor(services);
  const timeoutMs = options.timeoutMs ?? startTimeoutMs();
  let progressStarted = false;
  let lastProgressSecond = -1;
  const onProgress = (progress: { phase: string; elapsedMs: number; message: string }): void => {
    if (progress.phase === 'starting') {
      if (!progressStarted) {
        progressStarted = true;
        services.io.errLine(DAEMON_START_MESSAGE);
      }
      return;
    }
    if (progress.phase === 'waiting') {
      const seconds = Math.floor(progress.elapsedMs / 1000);
      if (seconds > 0 && seconds !== lastProgressSecond) {
        lastProgressSecond = seconds;
        services.io.errLine(`${DAEMON_START_MESSAGE} (${seconds}s)`);
      }
      return;
    }
    if (progress.phase === 'retrying') {
      services.io.errLine(progress.message);
    }
  };
  let client;
  try {
    client = await ensureDaemon({
      socketPath: paths.socketPath,
      lockFile: paths.lockFile,
      clientVersion: services.version,
      spawnDaemon: spawnFor(services),
      timeoutMs,
      pidFile: paths.pidFile,
      logFile: paths.logFile,
      onProgress,
    });
  } catch (error) {
    const daemonError = formatCliError(error, services.debug);
    services.io.errLine('OrdoDev daemon unavailable — continuing in local mode.');
    try {
      return await runLocalFallback(services, options, token, autoApprove);
    } catch (localError) {
      services.io.errLine(daemonError);
      if (readDaemonLogTail(paths.logFile)) {
        // daemonError already carries the log tail; nothing else to add.
      }
      services.io.errLine(formatCliError(localError, services.debug));
      return 1;
    }
  }
  let controller: DaemonSessionController | undefined;
  try {
    const controllerOptions = {
      cwd: options.cwd,
      yolo: options.yolo === true,
      autoApprove,
    };
    if (options.sessionId) {
      controller = await DaemonSessionController.attach(client, options.sessionId, controllerOptions);
    } else if (options.resumeLatest) {
      const listed = await client.request<{ sessions: LiveSessionSummary[] }>('list');
      const latest = listed.sessions[0];
      if (!latest) {
        services.io.errLine('No saved sessions. Run `ordo` to start a new one.');
        return 1;
      }
      controller = await DaemonSessionController.attach(client, latest.id, controllerOptions);
    } else {
      controller = await DaemonSessionController.createAndAttach(client, {
        cwd: options.cwd,
        yolo: options.yolo === true,
        autoApprove,
      });
    }
    const dispatcher = new CliCommandDispatcher({
      services,
      listSessions: () => controller!.listSessions(),
      getState: () => controller!.getState(),
      daemonAttach: true,
    });
    await runInteractive(services, controller, {
      yolo: options.yolo === true,
      token,
      autoApprove,
      cwd: options.cwd,
      dispatcher,
      showBanner: options.showBanner,
    });
    return 0;
  } catch (error) {
    const setupError = formatCliError(error, services.debug);
    await controller?.shutdown?.().catch(() => undefined);
    controller?.dispose();
    controller = undefined;
    client.close();
    services.io.errLine('OrdoDev daemon session failed — continuing in local mode.');
    try {
      return await runLocalFallback(services, options, token, autoApprove);
    } catch (localError) {
      services.io.errLine(setupError);
      services.io.errLine(formatCliError(localError, services.debug));
      return 1;
    }
  } finally {
    await controller?.shutdown?.().catch(() => undefined);
    controller?.dispose();
    client.close();
  }
}
