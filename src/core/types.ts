/** Core data types shared by every layer. Imports nothing outside core. */

export type Role = 'user' | 'assistant' | 'tool' | 'system';

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export interface ToolCall {
  id: string;
  name: string;
  arguments: JsonValue;
}

export interface Message {
  role: Role;
  content: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  tool_name?: string;
}

export type Permission = 'read' | 'write' | 'exec';

export type TodoStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled';
export type TodoPriority = 'high' | 'medium' | 'low';

export interface TodoItem {
  content: string;
  status: TodoStatus;
  /** Optional legacy OpenCode-compatible fields (accepted but not required by the current schema). */
  priority?: TodoPriority;
  id?: string;
}

/** Session-scoped read/write view injected into tools that need the current todo list. */
export interface TodoAccess {
  read(): TodoItem[];
  write(todos: TodoItem[]): void;
}

export interface ToolResult {
  content: string;
  ok: boolean;
}

export interface Tool {
  name: string;
  permission: Permission;
  /** Optional machine-readable description/schema metadata (kept out of the bundled CLI). */
  description?: string;
  inputSchema?: JsonValue;
  execute(args: Record<string, unknown>, ctx: ToolContext): Promise<string>;
}

export interface ToolContext {
  cwd: string;
  signal?: AbortSignal;
  runtime: ToolRuntime;
  sessionId?: string;
  todos?: TodoAccess;
}

export interface DirEntry {
  name: string;
  isDirectory: boolean;
  isFile: boolean;
  isSymbolicLink: boolean;
}

export interface FileStat {
  isFile: boolean;
  isDirectory: boolean;
  isSymbolicLink: boolean;
  size: number;
}

/** Minimal filesystem side used by tools and session storage. */
export interface FileSystem {
  readFile(path: string): Promise<Buffer>;
  writeFile(path: string, data: Buffer | string, options?: { mode?: number }): Promise<void>;
  appendFile(path: string, data: string): Promise<void>;
  mkdir(path: string, options?: { recursive?: boolean; mode?: number }): Promise<void>;
  readDir(path: string): Promise<DirEntry[]>;
  stat(path: string): Promise<FileStat>;
  lstat(path: string): Promise<FileStat>;
  realpath(path: string): Promise<string>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
  access(path: string): Promise<boolean>;
  chmod(path: string, mode: number): Promise<void>;
}

export interface ProcessOptions {
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal;
  maxOutputBytes?: number;
  onOutput?: (stream: 'stdout' | 'stderr', chunk: string) => void;
}

export interface ProcessResult {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  aborted: boolean;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

/** Minimal process execution side used by the run_command tool. */
export interface ProcessRunner {
  run(command: string, options: ProcessOptions): Promise<ProcessResult>;
}

/** All external dependencies a tool may touch, injected through ToolContext. */
export interface ToolRuntime {
  fs: FileSystem;
  processes: ProcessRunner;
}

export interface ToolExecutionContext {
  cwd: string;
  signal?: AbortSignal;
  sessionId?: string;
  todos?: TodoAccess;
}

export interface ApprovalRequest {
  id: string;
  tool: string;
  permission: Permission;
  target: string;
  arguments: JsonValue;
}

export type ApprovalDecision = 'once' | 'always' | 'deny';

export interface ChatRequest {
  session_id: string;
  cwd: string;
  messages: Message[];
}

export interface Usage {
  prompt_tokens: number;
  completion_tokens: number;
  reasoning_tokens?: number;
  /** Deprecated legacy cents fields; prefer *_credits. */
  cost_cents?: number;
  balance_cents?: number;
  cost_credits?: number;
  balance_credits?: number;
}

export interface SessionUsageTotals {
  promptTokens: number;
  completionTokens: number;
  costCredits: number;
}

export interface ContextBreakdown {
  window: number;
  systemPrompt: number;
  tools: number;
  messages: number;
  total: number;
}

export interface ContextCategory {
  key: 'system' | 'tools' | 'messages' | 'free';
  label: string;
  tokens: number;
  percent: number;
}

export interface ContextReport {
  window: number;
  total: number;
  usedPercent: number;
  categories: ContextCategory[];
  estimated: boolean;
}

export interface SessionRecord {
  id: string;
  cwd: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: Message[];
  usage: SessionUsageTotals;
  lastPromptTokens?: number;
  lastCompletionTokens?: number;
  contextWindow?: number | null;
  context?: ContextBreakdown | null;
  balanceCredits?: number | null;
  notices?: string[];
  noticeAnchors?: number[];
  todos?: TodoItem[];
}

export interface SessionSummary {
  id: string;
  title: string;
  updatedAt: string;
  messageCount: number;
  cwd?: string;
  state?: 'idle' | 'running' | 'waiting_approval' | 'error';
  pendingApproval?: ApprovalRequest | null;
  createdAt?: string;
  lastActivity?: string;
  promptTokens?: number;
  completionTokens?: number;
  lastPromptTokens?: number;
  lastCompletionTokens?: number;
  contextWindow?: number | null;
  balanceCredits?: number | null;
  costCredits?: number;
}

export interface DeviceStartRequest {
  client_version: string;
  platform: string;
  hostname: string;
}

export interface DeviceStartResponse {
  device_code: string;
  verification_url: string;
  expires_in: number;
}

export interface OrdoUser {
  telegram_id: number;
  username?: string;
  first_name?: string;
}

export interface DeviceCredentials {
  deviceId: string;
  deviceSecret: string;
}

export interface StoredCredentials {
  token: string;
  deviceId?: string;
  deviceSecret?: string;
}

export type TokenPollResult =
  | {
      status: 'ok';
      token: string;
      user: OrdoUser;
      deviceId?: string;
      deviceSecret?: string;
    }
  | { status: 'pending' }
  | { status: 'expired' }
  | { status: 'unknown_code' };

export interface MeResponse {
  user: OrdoUser;
  balance_credits?: number;
  /** Deprecated legacy cents field; prefer balance_credits. */
  balance_cents?: number;
  currency: 'USD' | string;
}

export type FinishReason = 'stop' | 'tool_calls' | 'length' | 'error';

export type ServerEvent =
  | { type: 'started'; session_id: string; model: string; context_window?: number | null }
  | { type: 'context'; window?: number; system_prompt?: number; tools?: number; messages?: number; total?: number }
  | { type: 'delta'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'tool_calls'; calls: Array<{ id?: string; name: string; arguments?: JsonValue }> }
  | {
      type: 'usage';
      prompt_tokens: number;
      completion_tokens: number;
      reasoning_tokens?: number;
      cost_cents?: number;
      balance_cents?: number;
      cost_credits?: number;
      balance_credits?: number;
    }
  | { type: 'done'; finish_reason: FinishReason }
  | {
      type: 'error';
      code: string;
      message: string;
      balance_cents?: number;
      balance_credits?: number;
    };

export interface ChatStreamHandlers {
  onEvent(event: ServerEvent): void;
}

/** The only surface the UI is allowed to depend on. */
export type AgentStatus = 'idle' | 'streaming' | 'awaiting_approval' | 'error' | 'exited';

export interface TranscriptEntry {
  id: string;
  kind: 'user' | 'assistant' | 'reasoning' | 'tool' | 'error' | 'system' | 'help' | 'context';
  text: string;
  contextReport?: ContextReport;
  contextAll?: boolean;
  /** Stable per-send id shared by optimistic and canonical user echoes. */
  clientMessageId?: string;
  /** Stable key for system/error notices; duplicates collapse to one entry. */
  noticeKey?: string;
  tool?: {
    name: string;
    arguments: JsonValue;
    status: 'running' | 'awaiting_approval' | 'done' | 'denied' | 'error' | 'cancelled';
    result?: string;
  };
}

export interface AgentState {
  status: AgentStatus;
  sessionId: string;
  cwd: string;
  model: string;
  balanceCredits: number | null;
  costCredits: number;
  promptTokens: number;
  completionTokens: number;
  lastPromptTokens: number;
  lastCompletionTokens: number;
  contextWindow: number | null;
  context?: ContextBreakdown | null;
  transcript: TranscriptEntry[];
  pendingApproval: ApprovalRequest | null;
  error: string | null;
  /** Session-scoped working plan shown by the live todo panel and persisted in the record. */
  todos?: TodoItem[];
  /** Transient connection/retry activity shown in the live area or status bar. */
  activity?: string | null;
  /** True while a session switch/replay is still loading. */
  loading?: boolean;
}

export interface SubmitOptions {
  /** Stable id so optimistic and daemon/replayed echoes dedupe to one entry. */
  clientMessageId?: string;
}

export interface QuitOptions {
  /** Override the persisted interruption notice; null skips it. */
  notice?: string | null;
}

export interface AgentController {
  getState(): AgentState;
  subscribe(listener: (state: AgentState) => void): () => void;
  /** Start a turn when idle, or deliver a user message mid-turn (steering) when active. */
  submit(text: string, options?: SubmitOptions): Promise<void>;
  /** Inject a user message into the running turn right now; returns false when idle. */
  steer?(text: string, options?: SubmitOptions): boolean;
  approve(id: string, decision: ApprovalDecision): void;
  interrupt(): void;
  newSession(): Promise<void>;
  quit(options?: QuitOptions): void;
  /** Flush exit-time cancellation/persistence (daemon leave, local interrupted save). */
  shutdown?(): Promise<void>;
}
