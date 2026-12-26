/** CLI implementation of CommandDispatcher: maps slash commands to shared handlers. */

import { sanitizeModelText } from '../../core/modelLabel.js';
import { parseAutoApproveFlag } from '../../config/config.js';
import type { AgentState } from '../../core/types.js';
import type { CliServices } from '../context.js';
import { findCommand } from '../slashCommands.js';
import { recordAction } from '../../system/actionLog.js';
import {
  helpHandler,
  logoutHandler,
  sessionsHandler,
  usageHandler,
  whoamiHandler,
} from './handlers.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from './types.js';

export interface CliCommandDispatcherOptions {
  services: CliServices;
  listSessions?: () => Promise<import('../../core/types.js').SessionSummary[]>;
  getState?: () => Pick<
    AgentState,
    | 'costCredits'
    | 'promptTokens'
    | 'completionTokens'
    | 'lastPromptTokens'
    | 'contextWindow'
    | 'context'
    | 'transcript'
  >;
  daemonAttach?: boolean;
}

export class CliCommandDispatcher implements CommandDispatcher {
  private readonly services: CliServices;
  private readonly listSessions: (() => Promise<import('../../core/types.js').SessionSummary[]>) | undefined;
  private readonly getState:
    | (() => Pick<
        AgentState,
        | 'costCredits'
        | 'promptTokens'
        | 'completionTokens'
        | 'lastPromptTokens'
        | 'contextWindow'
        | 'context'
        | 'transcript'
      >)
    | undefined;
  private readonly daemonAttach: boolean;

  constructor(options: CliCommandDispatcherOptions) {
    this.services = options.services;
    this.listSessions = options.listSessions;
    this.getState = options.getState;
    this.daemonAttach = options.daemonAttach === true;
  }

  async dispatch(invocation: SlashInvocation): Promise<CommandResult> {
    const result = await this.dispatchUnsafe(invocation);
    if (result.lines.length === 0) return result;
    return { ...result, lines: result.lines.map((line) => sanitizeModelText(line)) };
  }

  private async dispatchUnsafe(invocation: SlashInvocation): Promise<CommandResult> {
    recordAction(`slash /${invocation.name.slice(0, 40)}`);
    const spec = findCommand(invocation.name);
    if (!spec) {
      return {
        lines: [`Unknown command: /${invocation.name} — type /help`],
        error: true,
      };
    }
    const args = invocation.args;
    switch (spec.name) {
      case 'help': {
        const result = helpHandler();
        return { lines: result.out };
      }
      case 'sessions': {
        if (this.listSessions) {
          const sessions = await this.listSessions();
          if (sessions.length === 0) return { lines: ['No saved sessions.'] };
          return { lines: [], effect: { type: 'show-sessions', sessions } };
        }
        const result = await sessionsHandler(this.services);
        const sessions = result.summaries ?? [];
        if (sessions.length === 0) return { lines: result.out };
        return {
          lines: [],
          effect: { type: 'show-sessions', sessions },
        };
      }
      case 'new':
        return { lines: [], effect: { type: 'new' } };
      case 'clear':
        return { lines: ['Transcript cleared (session continues).'], effect: { type: 'clear' } };
      case 'auto': {
        const arg = (args[0] ?? '').trim().toLowerCase();
        let enabled: boolean;
        if (arg === '') {
          const current = await this.services.getConfig('autoApprove');
          enabled = parseAutoApproveFlag(current) !== true;
        } else {
          const parsed = parseAutoApproveFlag(arg);
          if (parsed === undefined) {
            return { lines: ['Usage: /auto [on|off]'], error: true };
          }
          enabled = parsed;
        }
        await this.services.setConfig('autoApprove', enabled ? 'on' : 'off');
        return { lines: [`Auto-approve ${enabled ? 'on' : 'off'}`], effect: { type: 'auto-approve', enabled } };
      }
      case 'whoami': {
        const result = await whoamiHandler(this.services);
        return {
          lines: [...result.out, ...result.err],
          error: !result.ok,
        };
      }
      case 'usage': {
        const result = await usageHandler(this.services, this.getState?.());
        return {
          lines: [...result.out, ...result.err],
          error: !result.ok,
        };
      }
      case 'logout': {
        if (args[0] !== '--yes') {
          return { lines: [], effect: { type: 'confirm-logout' } };
        }
        const result = await logoutHandler(this.services);
        return {
          lines: [...result.out, ...result.err],
          error: !result.ok,
        };
      }
      case 'resume': {
        const id = args[0];
        if (!id) {
          const listed = this.listSessions ? await this.listSessions() : await this.services.sessions.list();
          if (listed.length === 0) {
            return { lines: ['No saved sessions. Run `ordo` to start a new one.'], error: true };
          }
          return { lines: [], effect: { type: 'show-sessions', sessions: listed } };
        }
        if (this.daemonAttach) {
          const listed = this.listSessions ? await this.listSessions() : [];
          if (!listed.some((session) => session.id === id)) {
            return { lines: [`Session not found: ${id}`], error: true };
          }
          return { lines: [], effect: { type: 'attach', sessionId: id } };
        }
        const record = await this.services.sessions.load(id);
        if (!record) {
          return { lines: [`Session not found: ${id}`], error: true };
        }
        return { lines: [], effect: { type: 'resume', record } };
      }
      case 'quit':
        return { lines: [], effect: { type: 'quit' } };
      default:
        return {
          lines: [`Unknown command: /${invocation.name} — type /help`],
          error: true,
        };
    }
  }
}
