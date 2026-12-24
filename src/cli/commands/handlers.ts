/** Shared command implementations used by both subcommands and REPL slash commands. */

import {
  formatApproxUsd,
  formatCredits,
  formatDualBalance,
  resolveCredits,
} from '../../core/credits.js';
import { displayModel } from '../../core/modelLabel.js';
import type { AgentState, ContextReport, SessionRecord, SessionSummary } from '../../core/types.js';
import type { CliServices } from '../context.js';
import { formatCliError } from '../errorFormat.js';
import { commandUsage, SLASH_COMMANDS } from '../slashCommands.js';
import { formatContextLines, resolveContextReport } from '../../ui/contextView.js';

export interface HandlerResult {
  ok: boolean;
  out: string[];
  err: string[];
  summaries?: SessionSummary[];
  record?: SessionRecord;
  context?: ContextReport;
  contextAll?: boolean;
}

export const KEYBINDINGS_HELP: readonly string[] = [
  'Enter send (steers mid-turn while running) · Tab hold in queue / send when idle · \\ + Enter / Ctrl+J / Alt+Enter newline',
  '↑/↓ history (or move lines) · ←/→/Home/End cursor · Backspace/Delete edit',
  'Ctrl+T transcript overlay · PgUp/PgDn/Ctrl+U/D/wheel scroll · Home top · End/Esc/q return · Ctrl+O/R expand',
  'Shift+Left / Alt+Up edit last queued message',
  'Esc interrupts the current turn · Ctrl+C cancels the turn (second Ctrl+C within 1.5s, or Ctrl+C while idle, exits) · Ctrl+Q quits (stops running sessions)',
  'Approval: y allow once · a always this session · n or d deny · arrows + Enter; Enter with text steers, Tab holds in queue',
  'Daemon: /new starts another session without stopping the running one · /sessions shows live state and attaches',
];

export function helpHandler(): HandlerResult {
  const out: string[] = ['Commands:'];
  for (const spec of SLASH_COMMANDS) {
    const usage = commandUsage(spec).padEnd(18);
    out.push(`  ${usage} ${spec.description}`);
  }
  out.push('', 'Keys:');
  for (const line of KEYBINDINGS_HELP) out.push(`  ${line}`);
  out.push('', 'Daemon / environment:');
  out.push('  Sessions run in a background daemon: Ctrl+Q, /quit and /exit stop running turns of this client and shut the daemon down when no client remains attached; /new keeps the old session running until you exit.');
  out.push('  ORDODEV_KEEP_SESSIONS=1 restores the old detach-only behaviour (sessions keep running after you exit).');
  out.push('  ORDODEV_DAEMON_SOCKET=<path> · ORDODEV_MAX_SESSIONS=8 · ORDODEV_NO_DAEMON=1 (direct legacy TUI)');
  out.push('  ORDODEV_FULLSCREEN=1 (opt-in full-screen alt buffer) · ORDODEV_STICKY=0 (fall back to plain inline composer)');
  out.push('', 'Billing:');
  out.push('  Balances and usage costs are shown in credits (1 credit = $0.03; displayed as “cr”).');
  return { ok: true, out, err: [] };
}

export async function sessionsHandler(services: CliServices): Promise<HandlerResult> {
  const summaries = await services.sessions.list();
  if (summaries.length === 0) {
    return { ok: true, out: ['No saved sessions.'], err: [], summaries };
  }
  const out = ['ID  TITLE  UPDATED  MESSAGES  BALANCE'];
  for (const summary of summaries) {
    const count = summary.messageCount;
    const balance =
      summary.balanceCredits === undefined ? '—' : formatCredits(summary.balanceCredits, { decimals: 2 });
    out.push(
      `${summary.id}  ${summary.title}  ${summary.updatedAt}  ${count} message${count === 1 ? '' : 's'}  ${balance}`,
    );
  }
  return { ok: true, out, err: [], summaries };
}

export async function whoamiHandler(services: CliServices): Promise<HandlerResult> {
  const token = await services.credentials.getToken();
  if (!token) {
    return {
      ok: false,
      out: [],
      err: ['You are not logged in. Run `ordo login` to sign in.'],
    };
  }
  const me = await services.api(token).me();
  const username = me.user.username ? `@${me.user.username}` : me.user.first_name ?? 'user';
  const display = me.user.first_name && me.user.username ? `${username} (${me.user.first_name})` : username;
  const balance = resolveCredits(me.balance_credits, me.balance_cents);
  const amount = formatCredits(balance, { decimals: 2, suffix: false });
  return {
    ok: true,
    out: [`${display} · telegram_id ${me.user.telegram_id} · balance ${amount} credits`],
    err: [],
  };
}

export async function usageHandler(
  services: CliServices,
  state?: Pick<AgentState, 'costCredits' | 'promptTokens' | 'completionTokens'>,
): Promise<HandlerResult> {
  const out: string[] = [];
  let ok = true;
  const token = await services.credentials.getToken();
  if (!token) {
    out.push('Balance unavailable — not signed in. Run `ordo login` to sign in.');
    ok = false;
  } else {
    try {
      const me = await services.api(token).me();
      const credits = resolveCredits(me.balance_credits, me.balance_cents);
      out.push(`Balance   ${formatDualBalance(credits)}`);
    } catch {
      out.push('Balance unavailable — could not reach the Ordo server.');
      ok = false;
    }
  }
  if (state) {
    const promptTokens = Math.max(0, Math.floor(state.promptTokens ?? 0));
    const completionTokens = Math.max(0, Math.floor(state.completionTokens ?? 0));
    const costCredits = Number.isFinite(state.costCredits) ? Math.max(0, state.costCredits) : 0;
    out.push(
      `Session   ${promptTokens} in / ${completionTokens} out tokens · ${formatCredits(costCredits)} · ${formatApproxUsd(costCredits)}`,
    );
  }
  return { ok, out, err: [] };
}

export function contextHandler(
  state:
    | Pick<AgentState, 'lastPromptTokens' | 'contextWindow' | 'context' | 'transcript'>
    | undefined,
  args: string[],
  options: { width?: number; ascii?: boolean } = {},
): HandlerResult {
  const all = (args[0] ?? '').toLowerCase() === 'all';
  const report = resolveContextReport(state);
  if (!report) {
    return {
      ok: true,
      out: ['No context data yet — send a message to see usage.'],
      err: [],
    };
  }
  const out = formatContextLines(report, {
    width: options.width ?? 80,
    all,
    ascii: options.ascii === true,
  });
  return { ok: true, out, err: [], context: report, contextAll: all };
}

export async function logoutHandler(services: CliServices): Promise<HandlerResult> {
  const token = await services.credentials.getToken();
  if (!token) {
    return { ok: true, out: ['Not logged in.'], err: [] };
  }
  const err: string[] = [];
  try {
    await services.api(token).logout();
  } catch (error) {
    err.push(`Warning: could not revoke token on the server: ${formatCliError(error, services.debug)}`);
  }
  await services.credentials.deleteToken();
  return {
    ok: true,
    out: ['Logged out. Run `ordo login` to sign in again.'],
    err,
  };
}

export async function loadResumeRecord(
  services: CliServices,
  id: string | undefined,
): Promise<HandlerResult> {
  if (id) {
    const record = await services.sessions.load(id);
    if (!record) {
      return { ok: false, out: [], err: [`Session not found: ${id}`] };
    }
    return { ok: true, out: [], err: [], record };
  }
  const summaries = await services.sessions.list();
  const latest = summaries[0];
  if (!latest) {
    return {
      ok: false,
      out: [],
      err: ['No saved sessions. Run `ordo` to start a new one.'],
      summaries,
    };
  }
  const record = await services.sessions.load(latest.id);
  if (!record) {
    return { ok: false, out: [], err: [`Could not load session: ${latest.id}`], summaries };
  }
  return { ok: true, out: [], err: [], record, summaries };
}

function isHiddenConfigKey(key: string): boolean {
  return key.trim().toLowerCase() === 'apibase';
}

export async function configHandler(
  services: CliServices,
  action: string | undefined,
  key: string | undefined,
  value: string | undefined,
): Promise<HandlerResult> {
  const verb = action ?? 'list';
  if (verb === 'list') {
    const all = await services.listConfig();
    const keys = Object.keys(all)
      .filter((name) => !isHiddenConfigKey(name))
      .sort();
    if (keys.length === 0) {
      return { ok: true, out: ['(empty config)'], err: [] };
    }
    return { ok: true, out: keys.map((name) => `${name} = ${all[name]}`), err: [] };
  }
  if (verb === 'get') {
    if (!key) {
      return { ok: false, out: [], err: ['Usage: ordo config get <key>'] };
    }
    if (isHiddenConfigKey(key)) {
      return { ok: false, out: [], err: ['That setting is not available from config commands.'] };
    }
    const found = await services.getConfig(key);
    if (found === undefined) {
      return { ok: false, out: [], err: [`${key} is not set.`] };
    }
    return { ok: true, out: [key.trim().toLowerCase() === 'model' ? displayModel(found) : found], err: [] };
  }
  if (verb === 'set') {
    if (!key || value === undefined) {
      return { ok: false, out: [], err: ['Usage: ordo config set <key> <value>'] };
    }
    if (isHiddenConfigKey(key)) {
      return { ok: false, out: [], err: ['That setting cannot be set with config commands.'] };
    }
    await services.setConfig(key, value);
    return { ok: true, out: [`Set ${key} = ${value}`], err: [] };
  }
  return {
    ok: false,
    out: [],
    err: ['Usage: ordo config [get <key> | set <key> <value>]'],
  };
}

export function formatAge(updatedAt: string, now: Date): string {
  const then = Date.parse(updatedAt);
  if (!Number.isFinite(then)) return updatedAt;
  const seconds = Math.max(0, Math.floor((now.getTime() - then) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}
