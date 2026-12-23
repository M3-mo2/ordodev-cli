/** Command implementations loaded lazily after Commander has selected a command. */

import { spawn } from 'node:child_process';
import { hostname, platform } from 'node:os';
import { sanitizeModelText } from '../core/modelLabel.js';
import type { SessionRecord } from '../core/types.js';
import { readEnv } from '../config/env.js';
import type { CliServices } from './context.js';
import { formatCliError } from './errorFormat.js';

export interface ExitSetter {
  set(code: number): void;
}

export interface AuthOptions {
  yolo?: boolean;
  approve?: string;
}

function emit(services: CliServices, result: { out: string[]; err: string[] }): void {
  for (const line of result.out) services.io.outLine(sanitizeModelText(line));
  for (const line of result.err) services.io.errLine(sanitizeModelText(line));
}

async function guard(services: CliServices, exit: ExitSetter, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (error) {
    services.io.errLine(formatCliError(error, services.debug));
    exit.set(1);
  }
}

function daemonEnabled(services: CliServices): boolean {
  return services.useDaemon === true && !readEnv().noDaemon;
}

export async function runDefaultCommand(
  services: CliServices,
  exit: ExitSetter,
  options: AuthOptions & { print?: string },
): Promise<void> {
  await guard(services, exit, async () => {
    if (options.print !== undefined) {
      const { runOneShot } = await import('./oneShot.js');
      const code = await runOneShot(services, {
        prompt: options.print,
        yolo: options.yolo,
        approve: options.approve,
      });
      exit.set(code);
      return;
    }
    const code = await startInteractive(services, { record: null, cwd: services.cwd, options });
    if (code !== 0) exit.set(code);
  });
}

export async function runLoginCommand(services: CliServices, exit: ExitSetter): Promise<void> {
  await guard(services, exit, async () => {
    exit.set(await login(services));
  });
}

export async function runLogoutCommand(services: CliServices, exit: ExitSetter): Promise<void> {
  await guard(services, exit, async () => {
    const { logoutHandler } = await import('./commands/handlers.js');
    const result = await logoutHandler(services);
    emit(services, result);
    exit.set(result.ok ? 0 : 1);
  });
}

export async function runWhoamiCommand(services: CliServices, exit: ExitSetter): Promise<void> {
  await guard(services, exit, async () => {
    const { whoamiHandler } = await import('./commands/handlers.js');
    const result = await whoamiHandler(services);
    emit(services, result);
    exit.set(result.ok ? 0 : 1);
  });
}

export async function runSessionsCommand(services: CliServices, exit: ExitSetter): Promise<void> {
  await guard(services, exit, async () => {
    if (daemonEnabled(services)) {
      const { listDaemonSessions } = await import('./daemonCommands.js');
      const result = await listDaemonSessions(services);
      emit(services, result);
      exit.set(result.ok ? 0 : 1);
      return;
    }
    const { sessionsHandler } = await import('./commands/handlers.js');
    const result = await sessionsHandler(services);
    emit(services, result);
    exit.set(result.ok ? 0 : 1);
  });
}

export async function runAttachCommand(
  services: CliServices,
  exit: ExitSetter,
  id: string | undefined,
  options: AuthOptions,
): Promise<void> {
  await guard(services, exit, async () => {
    const code = await attachSession(services, id, options);
    if (code !== 0) exit.set(code);
  });
}

export async function runDaemonCommand(
  services: CliServices,
  exit: ExitSetter,
  action: string | undefined,
  options: { foreground?: boolean },
): Promise<void> {
  await guard(services, exit, async () => {
    const { daemonCommand } = await import('./daemonCommands.js');
    exit.set(await daemonCommand(services, action, options));
  });
}

export async function runResumeCommand(
  services: CliServices,
  exit: ExitSetter,
  id: string | undefined,
  options: AuthOptions,
): Promise<void> {
  await guard(services, exit, async () => {
    const code = await resumeSession(services, id, options);
    if (code !== 0) exit.set(code);
  });
}

export async function runNewCommand(
  services: CliServices,
  exit: ExitSetter,
  options: AuthOptions,
): Promise<void> {
  await guard(services, exit, async () => {
    const code = await startInteractive(services, { record: null, cwd: services.cwd, options });
    if (code !== 0) exit.set(code);
  });
}

export async function runDoctorCommand(services: CliServices, exit: ExitSetter): Promise<void> {
  await guard(services, exit, async () => {
    const { doctorHandler } = await import('./doctor.js');
    const result = await doctorHandler(services);
    emit(services, result);
    if (!result.ok) exit.set(1);
  });
}

export async function runConfigCommand(
  services: CliServices,
  exit: ExitSetter,
  action: string | undefined,
  key: string | undefined,
  value: string | undefined,
): Promise<void> {
  await guard(services, exit, async () => {
    const { configHandler } = await import('./commands/handlers.js');
    const result = await configHandler(services, action, key, value);
    emit(services, result);
    exit.set(result.ok ? 0 : 1);
  });
}

async function startInteractive(
  services: CliServices,
  input: { record: SessionRecord | null; cwd: string; options: AuthOptions },
): Promise<number> {
  if (daemonEnabled(services) && input.record === null) {
    const { startDaemonInteractive } = await import('./daemonCommands.js');
    return startDaemonInteractive(services, {
      cwd: input.cwd,
      yolo: input.options.yolo === true,
      approve: input.options.approve,
    });
  }
  const { requireToken } = await import('./authToken.js');
  const { parseApproveList } = await import('../engine/approval.js');
  const { runInteractive } = await import('./interactive.js');
  const token = await requireToken(services);
  if (!token) return 1;
  const autoApprove = parseApproveList(input.options.approve);
  const controller = services.makeController({
    token,
    record: input.record,
    cwd: input.cwd,
    approvalMode: 'interactive',
    yolo: input.options.yolo === true,
    autoApprove,
  });
  await runInteractive(services, controller, {
    yolo: input.options.yolo === true,
    token,
    autoApprove,
    cwd: input.cwd,
  });
  return 0;
}

async function login(services: CliServices): Promise<number> {
  const client = services.api(null);
  const started = await client.startDeviceAuth({
    client_version: services.version,
    platform: platform(),
    hostname: hostname(),
  });
  services.io.outLine('Open the link in Telegram and press Start:');
  services.io.outLine(`  ${started.verification_url}`);
  services.io.outLine(`Device code: ${started.device_code}`);
  maybeOpenTermuxUrl(started.verification_url);
  services.io.outLine('Waiting for authorization...');

  const expiresInSeconds =
    Number.isFinite(started.expires_in) && started.expires_in > 0 ? started.expires_in : 600;
  const deadline = services.clock.now().getTime() + expiresInSeconds * 1000;

  for (;;) {
    if (services.clock.now().getTime() > deadline) {
      services.io.errLine('Login expired. Run `ordo login` to try again.');
      return 1;
    }
    const result = await client.pollDeviceToken(started.device_code);
    if (result.status === 'ok') {
      if (result.deviceId && result.deviceSecret && services.credentials.setCredentials) {
        await services.credentials.setCredentials({
          token: result.token,
          deviceId: result.deviceId,
          deviceSecret: result.deviceSecret,
        });
      } else {
        await services.credentials.setToken(result.token);
        if (result.deviceId && result.deviceSecret && services.credentials.setDeviceCredentials) {
          await services.credentials.setDeviceCredentials({
            deviceId: result.deviceId,
            deviceSecret: result.deviceSecret,
          });
        }
      }
      const name = result.user.username
        ? `@${result.user.username}`
        : result.user.first_name ?? `user ${result.user.telegram_id}`;
      services.io.outLine(`Logged in as ${name}.`);
      return 0;
    }
    if (result.status === 'expired') {
      services.io.errLine('Login expired. Run `ordo login` to try again.');
      return 1;
    }
    if (result.status === 'unknown_code') {
      const message = 'The server did not recognize this login code. Run `ordo login` again.';
      services.io.errLine(message);
      return 1;
    }
    const remaining = deadline - services.clock.now().getTime();
    if (remaining <= 0) {
      services.io.errLine('Login expired. Run `ordo login` to try again.');
      return 1;
    }
    await services.clock.sleep(Math.min(2000, remaining));
  }
}

function maybeOpenTermuxUrl(url: string): void {
  const termux =
    Boolean(process.env.TERMUX_VERSION) || /com\.termux/i.test(process.env.PREFIX ?? '');
  if (!termux) return;
  try {
    const child = spawn('termux-open-url', [url], { stdio: 'ignore', detached: true });
    child.on('error', () => undefined);
    child.unref();
  } catch {
    // Printing the link is enough when termux-open-url is unavailable.
  }
}

async function attachSession(
  services: CliServices,
  id: string | undefined,
  options: AuthOptions,
): Promise<number> {
  if (daemonEnabled(services)) {
    const { startDaemonInteractive } = await import('./daemonCommands.js');
    return startDaemonInteractive(services, {
      sessionId: id,
      resumeLatest: id === undefined,
      cwd: services.cwd,
      yolo: options.yolo === true,
      approve: options.approve,
    });
  }
  return resumeSession(services, id, options);
}

async function resumeSession(
  services: CliServices,
  id: string | undefined,
  options: AuthOptions,
): Promise<number> {
  if (daemonEnabled(services)) {
    const { startDaemonInteractive } = await import('./daemonCommands.js');
    return startDaemonInteractive(services, {
      sessionId: id,
      resumeLatest: id === undefined,
      cwd: services.cwd,
      yolo: options.yolo === true,
      approve: options.approve,
    });
  }
  const { loadResumeRecord } = await import('./commands/handlers.js');
  const result = await loadResumeRecord(services, id);
  if (!result.ok || !result.record) {
    emit(services, result);
    return 1;
  }
  return startInteractive(services, { record: result.record, cwd: result.record.cwd, options });
}
