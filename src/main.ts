/**
 * Composition root: the only file that wires concrete implementations together.
 * Everything else depends on interfaces or is created by a factory passed here.
 */

import { ConsoleLogger } from './system/logger.js';
import { NodeFileSystem } from './system/nodeFs.js';
import { NodeProcessRunner } from './system/nodeProcessRunner.js';
import { SystemClock } from './system/systemClock.js';
import { Keychain } from './credentials/keychain.js';
import { FileCredentialStore } from './credentials/fileCredentialStore.js';
import { ResolvingCredentialStore } from './credentials/resolvingCredentialStore.js';
import { KeychainSessionKeyProvider } from './credentials/sessionKeyProvider.js';
import { EncryptedFileSessionStore } from './session/encryptedFileSessionStore.js';
import { DefaultToolExecutor } from './tools/toolExecutor.js';
import { OrdoAgentController } from './engine/agentController.js';
import { HttpApiClient } from './server/httpApiClient.js';
import { readEnv } from './config/env.js';
import { resolvePaths } from './config/paths.js';
import {
  getConfigValue,
  loadStoredConfig,
  resolveConfig,
  setConfigValue,
} from './config/config.js';
import { runCli } from './cli/program.js';
import { createFileHistoryStore } from './cli/history.js';
import type { CliIO, CliServices } from './cli/context.js';
import { VERSION } from './version.js';

async function main(): Promise<void> {
  const env = readEnv();
  const paths = resolvePaths(env);
  const fs = new NodeFileSystem();
  await fs.mkdir(paths.home, { recursive: true, mode: 0o700 });
  try {
    await fs.chmod(paths.home, 0o700);
  } catch {
    // Some filesystems do not support chmod; continue with best effort.
  }

  const config = await resolveConfig(env, paths);
  const clock = new SystemClock();
  const processes = new NodeProcessRunner();
  const keychain = await Keychain.open();
  const logger = new ConsoleLogger(config.debug);

  const fileCredentialStore = new FileCredentialStore(paths.credentialsFile, fs);
  const credentials = new ResolvingCredentialStore({
    envToken: config.tokenOverride,
    keychain,
    fileStore: fileCredentialStore,
  });
  const keyProvider = new KeychainSessionKeyProvider({
    keychain,
    keyFilePath: paths.deviceKeyFile,
    fs,
  });
  const sessions = new EncryptedFileSessionStore({
    sessionsDir: paths.sessionsDir,
    fs,
    keyProvider,
  });
  const tools = new DefaultToolExecutor({ fs, processes });

  const io: CliIO = {
    outLine: (text) => process.stdout.write(`${text}\n`),
    errLine: (text) => process.stderr.write(`${text}\n`),
    writeOut: (text) => process.stdout.write(text),
    writeErr: (text) => process.stderr.write(text),
  };

  const apiFactory = (token: string | null) =>
    new HttpApiClient({ baseUrl: config.apiBase, token });

  const services: CliServices = {
    version: VERSION,
    paths,
    cwd: process.cwd(),
    debug: config.debug,
    config,
    io,
    credentials,
    api: apiFactory,
    sessions,
    clock,
    logger,
    makeController: (options) =>
      new OrdoAgentController({
        api: apiFactory(options.token),
        tools,
        sessions,
        clock,
        cwd: options.cwd,
        approvalMode: options.approvalMode,
        yolo: options.yolo,
        autoApprove: options.autoApprove,
        record: options.record ?? null,
        maxToolRounds: config.maxToolRounds ?? 0,
      }),
    getConfig: async (key) => {
      const fresh = await resolveConfig(readEnv(), paths);
      return getConfigValue(fresh, key);
    },
    setConfig: async (key, value) => {
      await setConfigValue(paths, key, value);
    },
    history: createFileHistoryStore({ file: paths.historyFile, fs }),
    useDaemon: !env.noDaemon,
    listConfig: async () => {
      const fresh = await resolveConfig(readEnv(), paths);
      const raw = await loadStoredConfig(paths);
      const result: Record<string, string> = { apiBase: fresh.apiBase };
      for (const [key, value] of Object.entries(raw)) {
        if (key === 'apiBase') continue;
        result[key] = typeof value === 'string' ? value : JSON.stringify(value);
      }
      return result;
    },
  };

  const exitCode = await runCli(process.argv.slice(2), services);
  process.exitCode = exitCode;
}

main().catch((error: unknown) => {
  const debug = readEnv().debug;
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${debug && error instanceof Error && error.stack ? error.stack : message}\n`);
  process.exitCode = 1;
});
