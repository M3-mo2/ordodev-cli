/** Ports (interfaces) that the engine core depends on. */

import type {
  ApprovalDecision,
  ApprovalRequest,
  ChatRequest,
  ChatStreamHandlers,
  DeviceStartRequest,
  DeviceStartResponse,
  MeResponse,
  Message,
  SessionRecord,
  SessionSummary,
  ToolCall,
  TokenPollResult,
  ToolResult,
  Permission,
  ToolExecutionContext,
  JsonValue,
  DeviceCredentials,
  StoredCredentials,
} from './types.js';

export interface ApiClient {
  startDeviceAuth(request: DeviceStartRequest): Promise<DeviceStartResponse>;
  pollDeviceToken(deviceCode: string): Promise<TokenPollResult>;
  me(): Promise<MeResponse>;
  logout(): Promise<void>;
  chat(request: ChatRequest, handlers: ChatStreamHandlers, signal?: AbortSignal): Promise<void>;
}

export interface Approver {
  requestApproval(request: ApprovalRequest): Promise<ApprovalDecision>;
}

export interface ToolExecutor {
  permissionOf(name: string): Permission | undefined;
  execute(call: ToolCall, ctx: ToolExecutionContext): Promise<ToolResult>;
  /** Best-effort canonical path used by the scheduler for per-file locking. */
  canonicalPath?(cwd: string, rawPath: string): Promise<string>;
  /** Best-effort cleanup of temp files created for oversized tool output. */
  cleanupOutputs?(): Promise<void>;
}

export interface CredentialStore {
  getToken(): Promise<string | null>;
  setToken(token: string): Promise<void>;
  deleteToken(): Promise<void>;
  /** Signed-request device credentials (device_id + device_secret) stored encrypted. */
  getDeviceCredentials?(): Promise<DeviceCredentials | null>;
  setDeviceCredentials?(credentials: DeviceCredentials): Promise<void>;
  /** Store token and device credentials atomically (used by the device login flow). */
  setCredentials?(credentials: StoredCredentials): Promise<void>;
}

export interface SessionKeyProvider {
  getOrCreateDataKey(): Promise<Buffer>;
}

export interface SessionStore {
  list(): Promise<SessionSummary[]>;
  listRecords?(): Promise<SessionRecord[]>;
  load(id: string): Promise<SessionRecord | null>;
  save(record: SessionRecord): Promise<void>;
  delete?(id: string): Promise<void>;
}

export interface Clock {
  now(): Date;
  sleep(ms: number): Promise<void>;
}

export interface Logger {
  debug(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
}

export type { ApprovalRequest, JsonValue, Message };
