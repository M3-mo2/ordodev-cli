/** Command implementations loaded lazily after Commander has selected a command. */

import { sanitizeModelText } from '../core/modelLabel.js';
import { AuthError } from '../core/errors.js';
import type { SessionRecord } from '../core/types.js';
import { readEnv } from '../config/env.js';
import type { CliServices } from './context.js';
import { formatCliError } from './errorFormat.js';
import { maybeRunOpenTuiWelcome } from '../ui/tuiRuntime.js';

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

export async function runDoctorCommand(
  services: CliServices,
  exit: ExitSetter,
  options: { report?: boolean } = {},
): Promise<void> {
  await guard(services, exit, async () => {
    const { doctorHandler } = await import('./doctor.js');
    const result = await doctorHandler(services, { report: options.report === true });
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

type StartupAuth =
  | { kind: 'ready'; token: string }
  | { kind: 'welcome'; reason: 'first-run' | 'refresh' };

async function resolveStartupAuth(services: CliServices): Promise<StartupAuth> {
  const token = await services.credentials.getToken();
  if (!token) return { kind: 'welcome', reason: 'first-run' };
  const device = services.credentials.getDeviceCredentials
    ? await services.credentials.getDeviceCredentials()
    : null;
  if (!device && !process.env.ORDODEV_TOKEN?.trim()) {
    return { kind: 'welcome', reason: 'refresh' };
  }
  try {
    await services.api(token).me();
    return { kind: 'ready', token };
  } catch (error) {
    if (error instanceof AuthError) return { kind: 'welcome', reason: 'refresh' };
    // Network or transient server problems should not block the TUI; the app surfaces them.
    return { kind: 'ready', token };
  }
}

async function startInteractive(
  services: CliServices,
  input: { record: SessionRecord | null; cwd: string; options: AuthOptions },
): Promise<number> {
  const auth = await resolveStartupAuth(services);
  let token: string | null = auth.kind === 'ready' ? auth.token : null;
  let showBanner = true;
  if (auth.kind === 'welcome') {
    const openTuiWelcome = await maybeRunOpenTuiWelcome(services, {
      reason: auth.reason,
      terminal: services.terminal,
    });
    let outcome;
    if (openTuiWelcome) {
      outcome = openTuiWelcome;
    } else {
      const { runWelcomeLogin } = await import('./welcomeLogin.js');
      outcome = await runWelcomeLogin(services, {
        reason: auth.reason,
        terminal: services.terminal,
      });
    }
    if (outcome.status === 'cancelled') return 0;
    if (outcome.status !== 'approved') return 1;
    token = outcome.result.token;
  }
  if (daemonEnabled(services) && input.record === null) {
    const { startDaemonInteractive } = await import('./daemonCommands.js');
    return startDaemonInteractive(services, {
      cwd: input.cwd,
      yolo: input.options.yolo === true,
      approve: input.options.approve,
      showBanner,
      ...(token ? { token } : {}),
    });
  }
  const { parseApproveList } = await import('../engine/approval.js');
  const { runInteractive } = await import('./interactive.js');
  if (!token) {
    token = await services.credentials.getToken();
    if (!token) return 1;
  }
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
    autoApproveEnabled: services.config.autoApprove,
    cwd: input.cwd,
    showBanner,
  });
  return 0;
}

async function login(services: CliServices): Promise<number> {
  const { createDeviceLoginFlow, formatAccountName } = await import('./deviceLogin.js');
  const flow = createDeviceLoginFlow(services, {
    renewOnExpiry: false,
    fetchBalance: false,
  });
  let announced = false;
  let retryNoticeShown = false;
  flow.subscribe((state) => {
    if (state.phase === 'waiting' && !announced) {
      announced = true;
      services.io.outLine('Open the link in Telegram and press Start:');
      services.io.outLine(`  ${state.code.verificationUrl}`);
      services.io.outLine(`Device code: ${state.code.deviceCode}`);
      services.io.outLine('Waiting for authorization...');
    } else if (state.phase === 'retrying' && !retryNoticeShown) {
      retryNoticeShown = true;
      services.io.errLine('Connection problem — retrying...');
    } else if (state.phase === 'waiting') {
      retryNoticeShown = false;
    }
  });
  const outcome = await flow.run();
  if (outcome === 'cancelled' || outcome === null) {
    if (outcome === 'cancelled') services.io.errLine('Login cancelled.');
    return outcome === 'cancelled' ? 0 : 1;
  }
  if (typeof outcome === 'object' && 'token' in outcome) {
    services.io.outLine(`Logged in as ${formatAccountName(outcome.user)}.`);
    return 0;
  }
  services.io.errLine(typeof outcome === 'object' && 'message' in outcome ? outcome.message : 'Login failed.');
  return 1;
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
