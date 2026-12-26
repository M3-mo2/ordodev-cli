/**
 * CLI entry point. Keeps --version/--help on a tiny module graph and lazily
 * loads the composition root so startup stays fast on Termux/weak devices.
 */

import type { CliServices } from './cli/context.js';
import { readEnv } from './config/env.js';
import { redactString } from './core/redact.js';
import { VERSION } from './version.js';
import { installWarningFilter } from './system/warningFilter.js';

installWarningFilter();

const rawArgs = process.argv.slice(2);

async function runHelpFastPath(): Promise<number> {
  const { runCli } = await import('./cli/program.js');
  const io = {
    outLine: (text: string) => process.stdout.write(`${text}\n`),
    errLine: (text: string) => process.stderr.write(`${text}\n`),
    writeOut: (text: string) => process.stdout.write(text),
    writeErr: (text: string) => process.stderr.write(text),
  };
  const services = { version: VERSION, io } as unknown as CliServices;
  return runCli(rawArgs, services);
}

if (rawArgs.length === 1 && (rawArgs[0] === '--version' || rawArgs[0] === '-V')) {
  process.stdout.write(`${VERSION}\n`);
} else if (rawArgs.length === 1 && (rawArgs[0] === '--help' || rawArgs[0] === '-h')) {
  runHelpFastPath()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`${redactString(message)}\n`);
      process.exitCode = 1;
    });
} else {
  void (async () => {
    const { recordAction } = await import('./system/actionLog.js');
    recordAction(`cli ${rawArgs[0] ?? 'interactive'}`);
    const { installFatalHandlers, handleFatalError, resolveOrdodevHome } = await import(
      './system/errorLog.js'
    );
    const env = readEnv();
    const fatal = {
      version: VERSION,
      home: resolveOrdodevHome(process.env),
      apiBase: env.apiBase,
      secrets: env.token ? [env.token] : [],
    };
    const daemonRun = rawArgs[0] === 'daemon' && rawArgs[1] === 'run';
    if (!daemonRun) installFatalHandlers(fatal);
    try {
      const { runMain } = await import('./app.js');
      await runMain(rawArgs);
    } catch (error: unknown) {
      handleFatalError(error, fatal);
    }
  })();
}
