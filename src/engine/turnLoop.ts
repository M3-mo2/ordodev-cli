/** Turn loop: POST /chat, stream events, execute tool calls, repeat until done. */

import {
  AbortedError,
  AuthError,
  InsufficientBalanceError,
  InvalidRequestError,
  OrdoError,
  RateLimitError,
} from '../core/errors.js';
import type { ApiClient, Approver, ToolExecutor } from '../core/interfaces.js';
import type {
  FinishReason,
  JsonValue,
  Message,
  ServerEvent,
  ToolCall,
  ToolResult,
  Usage,
} from '../core/types.js';

export interface RunTurnOptions {
  api: ApiClient;
  tools: ToolExecutor;
  approver: Approver;
  /** Mutable history array; the loop appends assistant/tool messages as it runs. */
  messages: Message[];
  sessionId: string;
  cwd: string;
  signal?: AbortSignal;
  maxToolRounds?: number;
}

export type ToolUpdateStatus = 'running' | 'awaiting_approval' | 'done' | 'denied' | 'error';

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
}

const DEFAULT_MAX_TOOL_ROUNDS = 25;

export async function runTurn(options: RunTurnOptions, callbacks: RunTurnCallbacks = {}): Promise<void> {
  const maxRounds = options.maxToolRounds ?? DEFAULT_MAX_TOOL_ROUNDS;
  let round = 0;

  for (;;) {
    if (options.signal?.aborted) throw new AbortedError();
    round += 1;
    if (round > maxRounds) {
      throw new OrdoError(`Stopped after ${maxRounds} tool rounds to avoid an infinite loop.`, { code: 'too_many_rounds' });
    }

    let assistantText = '';
    let finishReason: FinishReason | undefined;
    const rawCalls: Array<{ id?: string; name: string; arguments?: JsonValue }> = [];

    await options.api.chat(
      {
        session_id: options.sessionId,
        cwd: options.cwd,
        messages: options.messages.map((message) => ({ ...message })),
        tools: options.tools.definitions(),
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
            case 'usage':
              callbacks.onUsage?.({
                prompt_tokens: event.prompt_tokens,
                completion_tokens: event.completion_tokens,
                reasoning_tokens: event.reasoning_tokens,
                cost_cents: event.cost_cents,
                balance_cents: event.balance_cents,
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
      options.signal,
    );

    if (options.signal?.aborted) throw new AbortedError();
    const reason: FinishReason = finishReason ?? (rawCalls.length > 0 ? 'tool_calls' : 'stop');

    if (reason === 'tool_calls') {
      const calls = rawCalls.map((raw, index) => normalizeCall(raw, round, index));
      const assistantMessage: Message = {
        role: 'assistant',
        content: assistantText,
        ...(calls.length > 0 ? { tool_calls: calls } : {}),
      };
      options.messages.push(assistantMessage);
      callbacks.onAssistantMessage?.(assistantMessage);

      for (const call of calls) {
        if (options.signal?.aborted) throw new AbortedError();
        const permission = options.tools.permissionOf(call.name);
        let denied = false;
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
            denied = true;
            const result: ToolResult = {
              ok: false,
              content: `error: permission denied by user for tool "${call.name}"`,
            };
            callbacks.onToolUpdate?.({ id: call.id, call, status: 'denied', result: result.content });
            appendToolResult(options.messages, call, result.content);
          }
        }
        if (denied) continue;

        callbacks.onToolUpdate?.({ id: call.id, call, status: 'running' });
        const result = await options.tools.execute(call, { cwd: options.cwd, signal: options.signal });
        callbacks.onToolUpdate?.({
          id: call.id,
          call,
          status: result.ok ? 'done' : 'error',
          result: result.content,
        });
        appendToolResult(options.messages, call, result.content);
        if (options.signal?.aborted) throw new AbortedError();
      }
      continue;
    }

    const assistantMessage: Message = { role: 'assistant', content: assistantText };
    options.messages.push(assistantMessage);
    callbacks.onAssistantMessage?.(assistantMessage);

    if (reason === 'error') {
      throw new OrdoError('The model returned an error.', { code: 'provider_error' });
    }
    return;
  }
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

export function errorFromEvent(event: Extract<ServerEvent, { type: 'error' }>): OrdoError {
  switch (event.code) {
    case 'unauthorized':
      return new AuthError();
    case 'insufficient_balance':
      return new InsufficientBalanceError(event.balance_cents, event.message);
    case 'rate_limited':
      return new RateLimitError(event.message || undefined);
    case 'invalid_request':
      return new InvalidRequestError(event.message || undefined);
    default:
      return new OrdoError(event.message || 'The Ordo server reported an error.', {
        code: event.code || 'provider_error',
        balanceCents: event.balance_cents,
      });
  }
}

