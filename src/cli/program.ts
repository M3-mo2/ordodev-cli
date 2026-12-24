/** Commander program: lightweight command definitions; implementations load lazily. */

import { Command, CommanderError } from 'commander';
import type { AgentController } from '../core/types.js';
import type { CliServices } from './context.js';
import type { AuthOptions, ExitSetter } from './runner.js';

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
    const { formatCliError } = await import('./errorFormat.js');
    services.io.errLine(formatCliError(error, services.debug));
    return 1;
  }
}

const loadRunner = () => import('./runner.js');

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
    const { runDefaultCommand } = await loadRunner();
    await runDefaultCommand(services, exit, options);
  });

  program
    .command('login')
    .description('sign in with Telegram device flow')
    .action(async () => {
      const { runLoginCommand } = await loadRunner();
      await runLoginCommand(services, exit);
    });

  program
    .command('logout')
    .description('revoke the current token and delete it locally')
    .action(async () => {
      const { runLogoutCommand } = await loadRunner();
      await runLogoutCommand(services, exit);
    });

  program
    .command('whoami')
    .description('show the signed-in user and balance')
    .action(async () => {
      const { runWhoamiCommand } = await loadRunner();
      await runWhoamiCommand(services, exit);
    });

  program
    .command('sessions')
    .description('list locally stored sessions')
    .action(async () => {
      const { runSessionsCommand } = await loadRunner();
      await runSessionsCommand(services, exit);
    });

  program
    .command('attach')
    .argument('[id]', 'session id (defaults to most recent)')
    .description('attach to a daemon session')
    .option('--yolo', 'auto-approve all write/exec tool actions')
    .option('--approve <permissions>', 'comma-separated permissions to auto-approve')
    .action(async (id: string | undefined, options: AuthOptions) => {
      const { runAttachCommand } = await loadRunner();
      await runAttachCommand(services, exit, id, options);
    });

  program
    .command('daemon')
    .argument('[action]', 'start | status | stop | restart | run')
    .description('manage the background session daemon')
    .option('--foreground', 'run the daemon in the foreground (internal)')
    .action(async (action: string | undefined, options: { foreground?: boolean }) => {
      const { runDaemonCommand } = await loadRunner();
      await runDaemonCommand(services, exit, action, options);
    });

  program
    .command('resume')
    .argument('[id]', 'session id (defaults to most recent)')
    .description('resume a stored session interactively')
    .option('--yolo', 'auto-approve all write/exec tool actions')
    .option('--approve <permissions>', 'comma-separated permissions to auto-approve')
    .action(async (id: string | undefined, options: AuthOptions) => {
      const { runResumeCommand } = await loadRunner();
      await runResumeCommand(services, exit, id, options);
    });

  program
    .command('new')
    .description('start a fresh interactive session')
    .option('--yolo', 'auto-approve all write/exec tool actions')
    .option('--approve <permissions>', 'comma-separated permissions to auto-approve')
    .action(async (options: AuthOptions) => {
      const { runNewCommand } = await loadRunner();
      await runNewCommand(services, exit, options);
    });

  program
    .command('doctor')
    .description('run environment, credential, daemon, terminal and network diagnostics')
    .option('--report', 'print a detailed support report (never includes secrets or URLs)')
    .action(async (options: { report?: boolean }) => {
      const { runDoctorCommand } = await loadRunner();
      await runDoctorCommand(services, exit, options);
    });

  program
    .command('config')
    .argument('[action]', 'get | set')
    .argument('[key]', 'config key')
    .argument('[value]', 'config value')
    .description('read or write config (config get key / config set key value)')
    .action(async (action: string | undefined, key: string | undefined, value: string | undefined) => {
      const { runConfigCommand } = await loadRunner();
      await runConfigCommand(services, exit, action, key, value);
    });

  return program;
}

export type { AgentController };
