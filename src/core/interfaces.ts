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
  ToolDescriptor,
  ToolResult,
  Permission,
  ToolExecutionContext,
  JsonValue,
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
  definitions(): ToolDescriptor[];
  permissionOf(name: string): Permission | undefined;
  execute(call: ToolCall, ctx: ToolExecutionContext): Promise<ToolResult>;
}

export interface CredentialStore {
  getToken(): Promise<string | null>;
  setToken(token: string): Promise<void>;
  deleteToken(): Promise<void>;
}

export interface SessionKeyProvider {
  getOrCreateDataKey(): Promise<Buffer>;
}

export interface SessionStore {
  list(): Promise<SessionSummary[]>;
  load(id: string): Promise<SessionRecord | null>;
  save(record: SessionRecord): Promise<void>;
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
