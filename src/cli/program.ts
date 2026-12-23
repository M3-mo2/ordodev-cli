/** Commander program: subcommands, flags and command implementations. */

import { hostname, platform } from 'node:os';
import { Command, CommanderError } from 'commander';
import { formatMoney } from '../core/errors.js';
import type { AgentController, SessionRecord } from '../core/types.js';
import { parseApproveList } from '../engine/approval.js';
import { requireToken } from './authToken.js';
import type { CliServices } from './context.js';
import { formatCliError } from './errorFormat.js';
import { runInteractive } from './interactive.js';
import { runOneShot } from './oneShot.js';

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

async function startInteractive(
  services: CliServices,
  input: { record: SessionRecord | null; cwd: string; options: AuthOptions },
): Promise<number> {
  const token = await requireToken(services);
  if (!token) return 1;
  const controller = services.makeController({
    token,
    record: input.record,
    cwd: input.cwd,
    approvalMode: 'interactive',
    yolo: input.options.yolo === true,
    autoApprove: parseApproveList(input.options.approve),
  });
  await runInteractive(services, controller, { yolo: input.options.yolo === true });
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
  const token = await services.credentials.getToken();
  if (!token) {
    services.io.outLine('Not logged in.');
    return 0;
  }
  try {
    await services.api(token).logout();
  } catch (error) {
    services.io.errLine(`Warning: could not revoke token on the server: ${formatCliError(error, services.debug)}`);
  }
  await services.credentials.deleteToken();
  services.io.outLine('Logged out.');
  return 0;
}

async function whoami(services: CliServices): Promise<number> {
  const token = await requireToken(services);
  if (!token) return 1;
  const me = await services.api(token).me();
  const username = me.user.username ? `@${me.user.username}` : me.user.first_name ?? 'user';
  const display = me.user.first_name && me.user.username ? `${username} (${me.user.first_name})` : username;
  services.io.outLine(
    `${display} · telegram_id ${me.user.telegram_id} · balance ${formatMoney(me.balance_cents)} ${me.currency}`,
  );
  return 0;
}

async function listSessions(services: CliServices): Promise<number> {
  const summaries = await services.sessions.list();
  if (summaries.length === 0) {
    services.io.outLine('No saved sessions.');
    return 0;
  }
  services.io.outLine('ID  TITLE  UPDATED  MESSAGES');
  for (const summary of summaries) {
    const count = summary.messageCount;
    services.io.outLine(
      `${summary.id}  ${summary.title}  ${summary.updatedAt}  ${count} message${count === 1 ? '' : 's'}`,
    );
  }
  return 0;
}

async function resumeSession(
  services: CliServices,
  id: string | undefined,
  options: AuthOptions,
): Promise<number> {
  let record: SessionRecord | null;
  if (id) {
    record = await services.sessions.load(id);
    if (!record) {
      services.io.errLine(`Session not found: ${id}`);
      return 1;
    }
  } else {
    const summaries = await services.sessions.list();
    const latest = summaries[0];
    if (!latest) {
      services.io.errLine('No saved sessions. Run `ordo` to start a new one.');
      return 1;
    }
    record = await services.sessions.load(latest.id);
    if (!record) {
      services.io.errLine(`Could not load session: ${latest.id}`);
      return 1;
    }
  }
  const code = await startInteractive(services, { record, cwd: record.cwd, options });
  return code;
}

async function configCommand(
  services: CliServices,
  action: string | undefined,
  key: string | undefined,
  value: string | undefined,
): Promise<number> {
  const verb = action ?? 'list';
  if (verb === 'list') {
    const all = await services.listConfig();
    const keys = Object.keys(all).sort();
    if (keys.length === 0) {
      services.io.outLine('(empty config)');
      return 0;
    }
    for (const name of keys) services.io.outLine(`${name} = ${all[name]}`);
    return 0;
  }
  if (verb === 'get') {
    if (!key) {
      services.io.errLine('Usage: ordo config get <key>');
      return 1;
    }
    const found = await services.getConfig(key);
    if (found === undefined) {
      services.io.errLine(`${key} is not set.`);
      return 1;
    }
    services.io.outLine(found);
    return 0;
  }
  if (verb === 'set') {
    if (!key || value === undefined) {
      services.io.errLine('Usage: ordo config set <key> <value>');
      return 1;
    }
    await services.setConfig(key, value);
    services.io.outLine(`Set ${key} = ${value}`);
    return 0;
  }
  services.io.errLine('Usage: ordo config [get <key> | set <key> <value>]');
  return 1;
}

export type { AgentController };
