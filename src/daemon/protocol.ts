/** Newline-delimited JSON IPC protocol shared by the daemon server and clients. */
import { traceEnd, traceStart } from '../system/perfTrace.js';

import type {
  AgentState,
  ApprovalDecision,
  ApprovalRequest,
  SessionSummary,
  TranscriptEntry,
} from '../core/types.js';

export const DEFAULT_MAX_SESSIONS = 8;
export const PROTOCOL_VERSION = 1;

export type DaemonSessionState = 'idle' | 'running' | 'waiting_approval' | 'error';

export interface LiveSessionSummary extends SessionSummary {
  cwd: string;
  state: DaemonSessionState;
  pendingApproval?: ApprovalRequest | null;
  createdAt: string;
  lastActivity: string;
  promptTokens: number;
  completionTokens: number;
  lastPromptTokens: number;
  lastCompletionTokens: number;
  contextWindow: number | null;
  balanceCredits: number | null;
  costCredits?: number;
  live?: boolean;
}

export type DaemonSessionEvent =
  | {
      type: 'snapshot';
      seq: number;
      state: AgentState;
      daemonState: DaemonSessionState;
      updatedAt: string;
    }
  | { type: 'transcript'; seq: number; entries: TranscriptEntry[] }
  | { type: 'entry'; seq: number; entry: TranscriptEntry }
  | { type: 'entry-update'; seq: number; entry: TranscriptEntry }
  | { type: 'delta'; seq: number; id: string; text: string }
  | {
      type: 'status';
      seq: number;
      patch: Partial<AgentState>;
      daemonState: DaemonSessionState;
      updatedAt: string;
    };

export interface DaemonErrorShape {
  code: string;
  message: string;
}

export interface DaemonRequest {
  id: string;
  method: string;
  params?: Record<string, unknown>;
}

export type DaemonResponse =
  | { id: string; ok: true; result: unknown }
  | { id: string; ok: false; error: DaemonErrorShape };

export type DaemonPush =
  | {
      type: 'event';
      subscriptionId: string;
      sessionId: string;
      event: DaemonSessionEvent;
    }
  | { type: 'sessions'; sessions: LiveSessionSummary[] }
  | { type: 'daemon-notice'; message: string };

export interface CreateSessionParams {
  cwd: string;
  yolo?: boolean;
  approve?: string[];
}

export interface SendParams {
  sessionId: string;
  text: string;
  attachments?: string[];
  /** True = hold in the session queue until the current turn ends (Tab). */
  hold?: boolean;
}

export interface ApproveParams {
  sessionId: string;
  callId: string;
  decision: ApprovalDecision;
}

export interface SubscribeParams {
  sessionId: string;
  sinceSeq?: number;
}

export interface SubscribeResult {
  subscriptionId: string;
  events: DaemonSessionEvent[];
  latestSeq: number;
}

export interface HelloResult {
  version: string;
  pid: number;
  instanceId: string;
  protocol: number;
  activeSessions: number;
  maxSessions: number;
  recoveredInterrupted: LiveSessionSummary[];
}

export class DaemonRpcError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'DaemonRpcError';
    this.code = code;
  }
}

export function encodeMessage(message: unknown): string {
  return `${JSON.stringify(message)}\n`;
}

/** Incremental newline-delimited JSON decoder that tolerates split chunks. */
export class JsonLineDecoder<T = unknown> {
  private buffer = '';

  feed(chunk: string | Buffer): T[] {
    const trace = traceStart();
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    const combined = this.buffer.length === 0 ? text : this.buffer + text;
    const out: T[] = [];
    let cursor = 0;
    let newline = combined.indexOf('\n', cursor);
    while (newline !== -1) {
      const line = combined.slice(cursor, newline).replace(/\r$/u, '');
      cursor = newline + 1;
      if (line.trim() !== '') out.push(JSON.parse(line) as T);
      newline = combined.indexOf('\n', cursor);
    }
    this.buffer = cursor === 0 ? combined : combined.slice(cursor);
    traceEnd(trace, 'ipc.decode', {
      chunkChars: typeof chunk === 'string' ? chunk.length : chunk.length,
      messages: out.length,
      buffered: this.buffer.length,
    });
    return out;
  }

  get pending(): string {
    return this.buffer;
  }
}

export function isDaemonResponse(value: unknown): value is DaemonResponse {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return typeof record.id === 'string' && typeof record.ok === 'boolean';
}

export function isDaemonPush(value: unknown): value is DaemonPush {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return typeof record.type === 'string';
}

export function isDaemonRequest(value: unknown): value is DaemonRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return typeof record.id === 'string' && typeof record.method === 'string';
}
