/** CLI implementation of CommandDispatcher: maps slash commands to shared handlers. */

import { sanitizeModelText } from '../../core/modelLabel.js';
import type { CliServices } from '../context.js';
import { findCommand } from '../slashCommands.js';
import {
  configSlashHandler,
  helpHandler,
  logoutHandler,
  sessionsHandler,
  whoamiHandler,
} from './handlers.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from './types.js';

export interface CliCommandDispatcherOptions {
  services: CliServices;
}

export class CliCommandDispatcher implements CommandDispatcher {
  private readonly services: CliServices;

  constructor(options: CliCommandDispatcherOptions) {
    this.services = options.services;
  }

  async dispatch(invocation: SlashInvocation): Promise<CommandResult> {
    const result = await this.dispatchUnsafe(invocation);
    if (result.lines.length === 0) return result;
    return { ...result, lines: result.lines.map((line) => sanitizeModelText(line)) };
  }

  private async dispatchUnsafe(invocation: SlashInvocation): Promise<CommandResult> {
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
      case 'logo':
        return { lines: [], effect: { type: 'show-banner' } };
      case 'whoami': {
        const result = await whoamiHandler(this.services);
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
      case 'config': {
        const result = await configSlashHandler(this.services, args);
        return {
          lines: result.ok ? result.out : result.err,
          error: !result.ok,
        };
      }
      case 'resume': {
        const id = args[0];
        if (!id) {
          const listed = await this.services.sessions.list();
          if (listed.length === 0) {
            return { lines: ['No saved sessions. Run `ordo` to start a new one.'], error: true };
          }
          return { lines: [], effect: { type: 'show-sessions', sessions: listed } };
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
