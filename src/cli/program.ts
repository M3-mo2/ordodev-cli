/** Commander program: subcommands, flags and command implementations. */

import { hostname, platform } from 'node:os';
import { Command, CommanderError } from 'commander';
import { sanitizeModelText } from '../core/modelLabel.js';
import type { AgentController, SessionRecord } from '../core/types.js';
import { parseApproveList } from '../engine/approval.js';
import { requireToken } from './authToken.js';
import { configHandler, loadResumeRecord, logoutHandler, sessionsHandler, whoamiHandler } from './commands/handlers.js';
import type { CliServices } from './context.js';
import { formatCliError } from './errorFormat.js';
import { runInteractive } from './interactive.js';
import { runOneShot } from './oneShot.js';
import { readEnv } from '../config/env.js';
import {
  daemonCommand,
  listDaemonSessions,
  startDaemonInteractive,
} from './daemonCommands.js';

interface ExitSetter {
  set(code: number): void;
}

interface AuthOptions {
  yolo?: boolean;
  approve?: string;
}

export async function runCli(argv: string[], services: CliServices): Promise<number> {
  let exitCode = 0;
  const exit: ExitSetter = {
    set(code: number) {
      exitCode = code;
    },
  };
  const program = buildProgram(services, exit);
  program.exitOverride();
  program.configureOutput({
    writeOut: (text) => services.io.writeOut(text),
    writeErr: (text) => services.io.writeErr(text),
    outputError: (text, write) => write(text),
  });
  try {
    await program.parseAsync(['node', 'ordo', ...argv]);
    return exitCode;
  } catch (error) {
    if (error instanceof CommanderError) {
      if (
        error.code === 'commander.helpDisplayed' ||
        error.code === 'commander.version' ||
        error.code === 'commander.help'
      ) {
        return 0;
      }
      return error.exitCode || 1;
    }
    services.io.errLine(formatCliError(error, services.debug));
    return 1;
  }
}

function emit(services: CliServices, result: { out: string[]; err: string[] }): void {
  for (const line of result.out) services.io.outLine(sanitizeModelText(line));
  for (const line of result.err) services.io.errLine(sanitizeModelText(line));
}

export function buildProgram(services: CliServices, exit: ExitSetter): Command {
  const program = new Command();
  program
    .name('ordo')
    .description('OrdoDev — interactive terminal agent for Ordo')
    .version(services.version, '-V, --version', 'output the version number')
    .option('-p, --print <prompt>', 'non-interactive one-shot prompt')
    .option('--yolo', 'auto-approve all write/exec tool actions')
    .option('--approve <permissions>', 'comma-separated permissions to auto-approve, e.g. read,write')
    .helpOption('-h, --help', 'display help for command')
    .allowExcessArguments(false);

  program.action(async (options: AuthOptions & { print?: string }) => {
    await guard(services, exit, async () => {
      if (options.print !== undefined) {
        const code = await runOneShot(services, {
          prompt: options.print,
          yolo: options.yolo,
          approve: options.approve,
        });
        exit.set(code);
        return;
      }
      await startInteractive(services, { record: null, cwd: services.cwd, options }).then((code) => {
        if (code !== 0) exit.set(code);
      });
    });
  });

  program
    .command('login')
    .description('sign in with Telegram device flow')
    .action(async () => {
      await guard(services, exit, async () => {
        exit.set(await login(services));
      });
    });

  program
    .command('logout')
    .description('revoke the current token and delete it locally')
    .action(async () => {
      await guard(services, exit, async () => {
        exit.set(await logout(services));
      });
    });

  program
    .command('whoami')
    .description('show the signed-in user and balance')
    .action(async () => {
      await guard(services, exit, async () => {
        exit.set(await whoami(services));
      });
    });

  program
    .command('sessions')
    .description('list locally stored sessions')
    .action(async () => {
      await guard(services, exit, async () => {
        exit.set(await listSessions(services));
      });
    });

  program
    .command('attach')
    .argument('[id]', 'session id (defaults to most recent)')
    .description('attach to a daemon session (sessions keep running in the background)')
    .option('--yolo', 'auto-approve all write/exec tool actions')
    .option('--approve <permissions>', 'comma-separated permissions to auto-approve')
    .action(async (id: string | undefined, options: AuthOptions) => {
      await guard(services, exit, async () => {
        const code = await attachSession(services, id, options);
        if (code !== 0) exit.set(code);
      });
    });

  program
    .command('daemon')
    .argument('[action]', 'start | status | stop | restart | run')
    .description('manage the background session daemon')
    .option('--foreground', 'run the daemon in the foreground (internal)')
    .action(async (action: string | undefined, options: { foreground?: boolean }) => {
      await guard(services, exit, async () => {
        exit.set(await daemonCommand(services, action, options));
      });
    });

  program
    .command('resume')
    .argument('[id]', 'session id (defaults to most recent)')
    .description('resume a stored session interactively')
    .option('--yolo', 'auto-approve all write/exec tool actions')
    .option('--approve <permissions>', 'comma-separated permissions to auto-approve')
    .action(async (id: string | undefined, options: AuthOptions) => {
      await guard(services, exit, async () => {
        const code = await resumeSession(services, id, options);
        if (code !== 0) exit.set(code);
      });
    });

  program
    .command('new')
    .description('start a fresh interactive session')
    .option('--yolo', 'auto-approve all write/exec tool actions')
    .option('--approve <permissions>', 'comma-separated permissions to auto-approve')
    .action(async (options: AuthOptions) => {
      await guard(services, exit, async () => {
        const code = await startInteractive(services, { record: null, cwd: services.cwd, options });
        if (code !== 0) exit.set(code);
      });
    });

  program
    .command('config')
    .argument('[action]', 'get | set')
    .argument('[key]', 'config key')
    .argument('[value]', 'config value')
    .description('read or write config (config get key / config set key value)')
    .action(async (action: string | undefined, key: string | undefined, value: string | undefined) => {
      await guard(services, exit, async () => {
        exit.set(await configCommand(services, action, key, value));
      });
    });

  return program;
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

async function startInteractive(
  services: CliServices,
  input: { record: SessionRecord | null; cwd: string; options: AuthOptions },
): Promise<number> {
  if (daemonEnabled(services) && input.record === null) {
    return startDaemonInteractive(services, {
      cwd: input.cwd,
      yolo: input.options.yolo === true,
      approve: input.options.approve,
    });
  }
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
      await services.credentials.setToken(result.token);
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
      services.io.errLine('The server did not recognize this login code. Run `ordo login` again.');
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

async function logout(services: CliServices): Promise<number> {
  const result = await logoutHandler(services);
  emit(services, result);
  return result.ok ? 0 : 1;
}

async function whoami(services: CliServices): Promise<number> {
  const result = await whoamiHandler(services);
  emit(services, result);
  return result.ok ? 0 : 1;
}

async function listSessions(services: CliServices): Promise<number> {
  if (daemonEnabled(services)) {
    const result = await listDaemonSessions(services);
    emit(services, result);
    return result.ok ? 0 : 1;
  }
  const result = await sessionsHandler(services);
  emit(services, result);
  return result.ok ? 0 : 1;
}

async function attachSession(
  services: CliServices,
  id: string | undefined,
  options: AuthOptions,
): Promise<number> {
  if (daemonEnabled(services)) {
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
    return startDaemonInteractive(services, {
      sessionId: id,
      resumeLatest: id === undefined,
      cwd: services.cwd,
      yolo: options.yolo === true,
      approve: options.approve,
    });
  }
  const result = await loadResumeRecord(services, id);
  if (!result.ok || !result.record) {
    emit(services, result);
    return 1;
  }
  return startInteractive(services, { record: result.record, cwd: result.record.cwd, options });
}

async function configCommand(
  services: CliServices,
  action: string | undefined,
  key: string | undefined,
  value: string | undefined,
): Promise<number> {
  const result = await configHandler(services, action, key, value);
  emit(services, result);
  return result.ok ? 0 : 1;
}

export type { AgentController };
