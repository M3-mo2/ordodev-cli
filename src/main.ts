/**
 * CLI entry point. Keeps --version/--help on a tiny module graph and lazily
 * loads the composition root so startup stays fast on Termux/weak devices.
 */

import type { CliServices } from './cli/context.js';
import { readEnv } from './config/env.js';
import { redactString } from './core/redact.js';
import { VERSION } from './version.js';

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
  import('./app.js')
    .then(({ runMain }) => runMain(rawArgs))
    .catch((error: unknown) => {
      const debug = readEnv().debug;
      const message = error instanceof Error ? error.message : String(error);
      const raw = debug && error instanceof Error && error.stack ? error.stack : message;
      process.stderr.write(`${redactString(raw)}\n`);
      process.exitCode = 1;
    });
}
