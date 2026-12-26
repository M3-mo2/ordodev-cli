/** Turn loop: POST /chat, stream events, execute tool calls with the safe scheduler, repeat until done. */

import {
  AbortedError,
  AuthError,
  InsufficientBalanceError,
  InvalidRequestError,
  NetworkError,
  OrdoError,
  RateLimitError,
} from '../core/errors.js';
import { readEnv } from '../config/env.js';
import { resolveCredits } from '../core/credits.js';
import type { ApiClient, Approver, ToolExecutor } from '../core/interfaces.js';
import {
  hasUnfinishedTodos,
  todoReminderText,
} from '../core/todo.js';
import type {
  FinishReason,
  JsonValue,
  Message,
  ServerEvent,
  TodoAccess,
  ToolCall,
  ToolResult,
  Usage,
} from '../core/types.js';
import {
  PATH_LOCK_TOOLS,
  PathLock,
  callPathArgument,
  normalizeSchedulerPath,
  partitionToolGroups,
  raceWithAbort,
  type ScheduledToolCall,
} from './toolScheduler.js';

export interface RunTurnOptions {
  api: ApiClient;
  tools: ToolExecutor;
  approver: Approver;
  /** Mutable history array; the loop appends assistant/tool messages as it runs. */
  messages: Message[];
  sessionId: string;
  cwd: string;
  signal?: AbortSignal;
  /** 0 (default) means unlimited tool rounds. */
  maxToolRounds?: number;
  /** Mid-turn steering: drain queued user messages and cancel the in-flight model stream. */
  steering?: SteeringHooks;
  /** Session-scoped todo access passed through to tool execution. */
  todos?: TodoAccess;
  /** Inject a bounded reminder when a turn ends with unfinished todos and no update. */
  remindUnfinishedTodos?: boolean;
  /** Maximum reminder injections per turn (default 1, 0 disables). */
  todoReminderLimit?: number;
}

export interface SteeringHooks {
  /** Remove and return pending steer texts in send order. */
  take(): string[];
  /** Register a callback that aborts only the current model stream (not the turn). */
  registerModelAbort(abort: (() => void) | null): void;
}

export type ToolUpdateStatus =
  | 'running'
  | 'awaiting_approval'
  | 'done'
  | 'denied'
  | 'error'
  | 'cancelled';

export interface ToolUpdate {
  id: string;
  call: ToolCall;
  status: ToolUpdateStatus;
  result?: string;
}

export interface RunTurnCallbacks {
  onEvent?(event: ServerEvent): void;
  onAssistantMessage?(message: Message): void;
  onToolUpdate?(update: ToolUpdate): void;
  onUsage?(usage: Usage): void;
  /** Called at a model-round boundary so live streaming state starts a fresh transcript entry. */
  onRoundRestart?(): void;
}

export async function runTurn(options: RunTurnOptions, callbacks: RunTurnCallbacks = {}): Promise<void> {
  const maxRounds = options.maxToolRounds ?? readEnv().maxToolRounds ?? 0;
  const reminderLimit =
    options.todoReminderLimit ?? (options.remindUnfinishedTodos === false ? 0 : options.todos ? 1 : 0);
  let remindersUsed = 0;
  let todosUpdatedThisTurn = false;
  let round = 0;

  const drainSteers = (): string[] => {
    const steered = options.steering?.take() ?? [];
    for (const text of steered) {
      options.messages.push({ role: 'user', content: text });
    }
    return steered;
  };

  const preservePartialAssistant = (text: string): void => {
    if (text === '') return;
    const partial: Message = { role: 'assistant', content: text };
    options.messages.push(partial);
    callbacks.onAssistantMessage?.(partial);
  };

  for (;;) {
    if (options.signal?.aborted) throw new AbortedError();
    drainSteers();
    round += 1;
    if (maxRounds > 0 && round > maxRounds) {
      throw new OrdoError(`Stopped after ${maxRounds} tool rounds to avoid an infinite loop.`, {
        code: 'too_many_rounds',
      });
    }

    let assistantText = '';
    let finishReason: FinishReason | undefined;
    const rawCalls: Array<{ id?: string; name: string; arguments?: JsonValue }> = [];
    const streamAbort = new AbortController();
    let steerAborted = false;
    const onTurnAbort = () => streamAbort.abort();
    if (options.signal) {
      if (options.signal.aborted) streamAbort.abort();
      else options.signal.addEventListener('abort', onTurnAbort, { once: true });
    }
    options.steering?.registerModelAbort(() => {
      steerAborted = true;
      streamAbort.abort();
    });

    let streamError: unknown;
    try {
      await options.api.chat(
        {
          session_id: options.sessionId,
          cwd: options.cwd,
          messages: options.messages.map((message) => ({ ...message })),
        },
        {
          onEvent: (event) => {
            callbacks.onEvent?.(event);
            switch (event.type) {
              case 'delta':
                assistantText += event.text;
                break;
              case 'tool_calls':
                rawCalls.push(...event.calls);
                break;
              case 'context':
                break;
              case 'usage':
                callbacks.onUsage?.({
                  prompt_tokens: event.prompt_tokens,
                  completion_tokens: event.completion_tokens,
                  reasoning_tokens: event.reasoning_tokens,
                  cost_cents: event.cost_cents,
                  balance_cents: event.balance_cents,
                  cost_credits: event.cost_credits,
                  balance_credits: event.balance_credits,
                });
                break;
              case 'done':
                finishReason = event.finish_reason;
                break;
              case 'error':
                throw errorFromEvent(event);
              default:
                break;
            }
          },
        },
        streamAbort.signal,
      );
    } catch (error) {
      streamError = error;
    } finally {
      options.steering?.registerModelAbort(null);
      options.signal?.removeEventListener('abort', onTurnAbort);
    }

    if (options.signal?.aborted) throw new AbortedError();

    const streamCompleted = streamError === undefined && finishReason !== undefined;
    if (!streamCompleted && steerAborted) {
      // A steer arrived mid-stream: keep the partial answer visible in history, wait for
      // any in-flight tool work to settle (not applicable here), then call the model again
      // with the new user message appended.
      preservePartialAssistant(assistantText);
      callbacks.onRoundRestart?.();
      drainSteers();
      continue;
    }
    if (streamError !== undefined) throw streamError;
    if (finishReason === undefined) {
      throw new NetworkError(
        assistantText || rawCalls.length > 0
          ? 'The reply stream ended before the server marked it complete.'
          : 'The connection closed before the Ordo server responded.',
      );
    }
    const reason: FinishReason = rawCalls.length > 0 && finishReason === undefined ? 'tool_calls' : finishReason;

    if (reason === 'tool_calls') {
      const calls = rawCalls.map((raw, index) => normalizeCall(raw, round, index));
      const assistantMessage: Message = {
        role: 'assistant',
        content: assistantText,
        ...(calls.length > 0 ? { tool_calls: calls } : {}),
      };
      options.messages.push(assistantMessage);
      callbacks.onAssistantMessage?.(assistantMessage);

      if (calls.length > 0) {
        await executeToolBatch(options, calls, callbacks);
        if (calls.some((call) => call.name === 'todowrite')) todosUpdatedThisTurn = true;
      }
      callbacks.onRoundRestart?.();
      continue;
    }

    const assistantMessage: Message = { role: 'assistant', content: assistantText };
    options.messages.push(assistantMessage);
    callbacks.onAssistantMessage?.(assistantMessage);

    if (reason === 'error') {
      throw new OrdoError('The model returned an error.', { code: 'provider_error' });
    }
    if (drainSteers().length > 0) {
      callbacks.onRoundRestart?.();
      continue;
    }
    if (
      options.todos &&
      !todosUpdatedThisTurn &&
      remindersUsed < reminderLimit
    ) {
      const currentTodos = options.todos.read();
      if (hasUnfinishedTodos(currentTodos)) {
        remindersUsed += 1;
        options.messages.push({ role: 'user', content: todoReminderText(currentTodos) });
        callbacks.onRoundRestart?.();
        continue;
      }
    }
    return;
  }
}

async function executeToolBatch(
  options: RunTurnOptions,
  calls: readonly ToolCall[],
  callbacks: RunTurnCallbacks,
): Promise<void> {
  const denied = new Map<number, ToolResult>();
  let abortedDuringBatch = false;

  // 1. Approvals are requested sequentially in original call order.
  for (let index = 0; index < calls.length; index += 1) {
    if (options.signal?.aborted) throw new AbortedError();
    const call = calls[index]!;
    const permission = options.tools.permissionOf(call.name);
    if (permission === 'write' || permission === 'exec') {
      callbacks.onToolUpdate?.({ id: call.id, call, status: 'awaiting_approval' });
      const decision = await options.approver.requestApproval({
        id: call.id,
        tool: call.name,
        permission,
        target: describeTarget(call),
        arguments: call.arguments,
      });
      if (options.signal?.aborted) throw new AbortedError();
      if (decision === 'deny') {
        denied.set(index, {
          ok: false,
          content: `error: permission denied by user for tool "${call.name}"`,
        });
      }
    }
  }

  // 2. Resolve canonical path locks and partition deterministically into groups.
  const pending = calls
    .map((call, index) => ({ index, call, permission: options.tools.permissionOf(call.name) }))
    .filter((item) => !denied.has(item.index));
  const pathKeys = await Promise.all(
    pending.map((item) => resolvePathKey(options.tools, options.cwd, item.call)),
  );
  const scheduled: ScheduledToolCall[] = pending.map((item, idx) => ({
    ...item,
    pathKey: pathKeys[idx] ?? null,
  }));
  const groups = partitionToolGroups(scheduled);
  const locks = new PathLock();
  const results = new Map<number, ToolResult>();
  const cancelled = new Set<number>();

  // 3. Execute groups in order; run_command is an exclusive singleton barrier.
  for (const group of groups) {
    if (options.signal?.aborted) {
      abortedDuringBatch = true;
      for (const item of group.calls) cancelled.add(item.index);
      continue;
    }
    if (group.exclusive) {
      for (const item of group.calls) {
        if (options.signal?.aborted) {
          abortedDuringBatch = true;
          cancelled.add(item.index);
          continue;
        }
        callbacks.onToolUpdate?.({ id: item.call.id, call: item.call, status: 'running' });
        const outcome = await raceWithAbort(
          executeApproved(options.tools, item.call, options),
          options.signal,
        );
        if (outcome.status === 'aborted') {
          abortedDuringBatch = true;
          cancelled.add(item.index);
        } else if (outcome.status === 'error') {
          results.set(item.index, { ok: false, content: `error: ${errorMessage(outcome.error)}` });
        } else {
          results.set(item.index, outcome.value);
        }
      }
      continue;
    }

    for (const item of group.calls) {
      callbacks.onToolUpdate?.({ id: item.call.id, call: item.call, status: 'running' });
    }
    const tasks = group.calls.map(async (item) => {
      if (options.signal?.aborted) {
        return { index: item.index, outcome: { status: 'aborted' as const } };
      }
      const outcome = await raceWithAbort(
        locks.run(item.pathKey, async () => {
          if (options.signal?.aborted) return { ok: false, content: 'error: cancelled', cancelled: true };
          return executeApproved(options.tools, item.call, options);
        }),
        options.signal,
      );
      return { index: item.index, outcome };
    });
    const settled = await Promise.all(tasks);
    for (const { index, outcome } of settled) {
      if (outcome.status === 'aborted') {
        abortedDuringBatch = true;
        cancelled.add(index);
      } else if (outcome.status === 'error') {
        results.set(index, { ok: false, content: `error: ${errorMessage(outcome.error)}` });
      } else if ('cancelled' in outcome.value && outcome.value.cancelled) {
        abortedDuringBatch = true;
        cancelled.add(index);
      } else {
        results.set(index, outcome.value);
      }
    }
  }

  // Any approved call that never ran because of an abort is reported cancelled.
  if (abortedDuringBatch || options.signal?.aborted) {
    for (const item of scheduled) {
      if (!results.has(item.index)) cancelled.add(item.index);
    }
  }

  // 4. Report tool messages and UI updates in original call order.
  for (let index = 0; index < calls.length; index += 1) {
    const call = calls[index]!;
    const deniedResult = denied.get(index);
    if (deniedResult) {
      callbacks.onToolUpdate?.({ id: call.id, call, status: 'denied', result: deniedResult.content });
      appendToolResult(options.messages, call, deniedResult.content);
      continue;
    }
    if (cancelled.has(index)) {
      const content = 'error: cancelled';
      callbacks.onToolUpdate?.({ id: call.id, call, status: 'cancelled', result: content });
      appendToolResult(options.messages, call, content);
      continue;
    }
    const result = results.get(index) ?? { ok: false, content: 'error: tool did not run' };
    callbacks.onToolUpdate?.({
      id: call.id,
      call,
      status: result.ok ? 'done' : 'error',
      result: result.content,
    });
    appendToolResult(options.messages, call, result.content);
  }

  if (options.signal?.aborted) throw new AbortedError();
}

async function executeApproved(
  tools: ToolExecutor,
  call: ToolCall,
  options: RunTurnOptions,
): Promise<ToolResult> {
  return tools.execute(call, {
    cwd: options.cwd,
    signal: options.signal,
    sessionId: options.sessionId,
    ...(options.todos ? { todos: options.todos } : {}),
  });
}

async function resolvePathKey(
  tools: ToolExecutor,
  cwd: string,
  call: ToolCall,
): Promise<string | null> {
  if (!PATH_LOCK_TOOLS.has(call.name)) return null;
  const rawPath = callPathArgument(call);
  if (!rawPath) return null;
  if (tools.canonicalPath) {
    try {
      return await tools.canonicalPath(cwd, rawPath);
    } catch {
      // Fall through to lexical normalisation.
    }
  }
  return normalizeSchedulerPath(cwd, rawPath);
}

function normalizeCall(
  raw: { id?: string; name: string; arguments?: JsonValue },
  round: number,
  index: number,
): ToolCall {
  const id =
    typeof raw.id === 'string' && raw.id.length > 0
      ? raw.id
      : `call_${round}_${index}_${globalThis.crypto.randomUUID().slice(0, 8)}`;
  return {
    id,
    name: raw.name,
    arguments: raw.arguments === undefined ? {} : raw.arguments,
  };
}

function appendToolResult(messages: Message[], call: ToolCall, content: string): void {
  messages.push({
    role: 'tool',
    tool_call_id: call.id,
    tool_name: call.name,
    content,
  });
}

function describeTarget(call: ToolCall): string {
  let args: unknown = call.arguments;
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args);
    } catch {
      args = null;
    }
  }
  if (args && typeof args === 'object' && !Array.isArray(args)) {
    const record = args as Record<string, unknown>;
    if (typeof record.path === 'string') return record.path;
    if (typeof record.command === 'string') return record.command;
    if (typeof record.pattern === 'string') return `/${record.pattern}/`;
  }
  if (typeof call.arguments === 'string') return call.arguments;
  return JSON.stringify(call.arguments);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function errorFromEvent(event: Extract<ServerEvent, { type: 'error' }>): OrdoError {
  switch (event.code) {
    case 'unauthorized':
      return new AuthError();
    case 'insufficient_balance':
      return new InsufficientBalanceError(
        resolveCredits(event.balance_credits, event.balance_cents),
        event.message,
      );
    case 'rate_limited':
      return new RateLimitError(event.message || undefined);
    case 'invalid_request':
      return new InvalidRequestError(event.message || undefined);
    default:
      return new OrdoError(event.message || 'The Ordo server reported an error.', {
        code: event.code || 'provider_error',
        balanceCredits: resolveCredits(event.balance_credits, event.balance_cents),
      });
  }
}
