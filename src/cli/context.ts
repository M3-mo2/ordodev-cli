/** Services injected into the CLI layer by the composition root (main.ts). */

import type { ApiClient, Clock, CredentialStore, Logger, SessionStore } from '../core/interfaces.js';
import type {
  AgentController,
  ApprovalDecision,
  Permission,
  SessionRecord,
} from '../core/types.js';
import type { ResolvedConfig } from '../config/config.js';
import type { AppPaths } from '../config/paths.js';
import type { ApprovalMode } from '../engine/approval.js';
import type { HistoryStore } from './history.js';

export interface CliTerminal {
  stdin?: NodeJS.ReadStream;
  stdout?: NodeJS.WriteStream;
  env?: NodeJS.ProcessEnv;
  /** Explicit TTY override for tests and embedded usage. */
  isTTY?: boolean;
}

export interface CliIO {
  outLine(text: string): void;
  errLine(text: string): void;
  writeOut(text: string): void;
  writeErr(text: string): void;
}

export interface MakeControllerOptions {
  token: string;
  record?: SessionRecord | null;
  cwd: string;
  approvalMode: ApprovalMode;
  yolo?: boolean;
  autoApprove?: Permission[];
}

export interface CliServices {
  version: string;
  paths: AppPaths;
  cwd: string;
  debug: boolean;
  config: ResolvedConfig;
  io: CliIO;
  credentials: CredentialStore;
  api(token: string | null): ApiClient;
  sessions: SessionStore;
  clock: Clock;
  logger?: Logger;
  makeController(options: MakeControllerOptions): AgentController;
  getConfig(key: string): Promise<string | undefined>;
  setConfig(key: string, value: string): Promise<void>;
  listConfig(): Promise<Record<string, string>>;
  history?: HistoryStore;
  terminal?: CliTerminal;
  useDaemon?: boolean;
  spawnDaemon?: () => void | import('node:child_process').ChildProcess;
}

export type { ApprovalDecision };
