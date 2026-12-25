import type {
  AgentState,
  ApprovalDecision,
  ApprovalRequest,
  JsonValue,
  TranscriptEntry,
} from '../../src/core/types.js';
import {
  commandUsage,
  matchCommands,
  parseSlash,
  type SlashCommandSpec,
} from '../../src/cli/slashCommands.js';
import { splitGraphemes } from '../../src/ui/width.js';
import {
  DEMO_APPROVAL_REQUEST,
  DEMO_SESSIONS,
  acceptMention,
  mentionCandidates,
  mentionQuery,
} from './script.js';

let idSeq = 0;
export function newId(prefix = 'e'): string {
  idSeq += 1;
  return `${prefix}-${idSeq}`;
}

const DEMO_SPECS: SlashCommandSpec[] = [
  { name: 'approval', description: 'Show the approval panel (demo stub)' },
  { name: 'errors', description: 'Append notice and error examples (demo)' },
];

export function paletteMatches(query: string): SlashCommandSpec[] {
  const trimmed = query.trim();
  const baseQuery = trimmed === '' ? '/' : trimmed;
  const base = matchCommands(baseQuery);
  const token = baseQuery.startsWith('/')
    ? (baseQuery.slice(1).split(/\s/, 1)[0] ?? '').toLowerCase()
    : '';
  const extras =
    baseQuery.startsWith('/')
      ? DEMO_SPECS.filter((spec) => spec.name.startsWith(token))
      : DEMO_SPECS;
  return [...base, ...extras.filter((extra) => !base.some((spec) => spec.name === extra.name))];
}

export function paletteSelectedSpec(query: string, index: number): SlashCommandSpec | undefined {
  const matches = paletteMatches(query);
  if (matches.length === 0) return undefined;
  const safe = ((index % matches.length) + matches.length) % matches.length;
  return matches[safe];
}

export interface ApprovalState {
  request: ApprovalRequest;
  selected: number;
  manual?: boolean;
}

export interface ScrollCommand {
  seq: number;
  direction: 'up' | 'down' | 'pageup' | 'pagedown' | 'home' | 'end';
}

export interface DemoState {
  agent: AgentState;
  draft: string;
  paletteOpen: boolean;
  paletteFromSlash: boolean;
  paletteIndex: number;
  mentionDismissed: boolean;
  mentionIndex: number;
  approval: ApprovalState | null;
  approvalDecision: { seq: number; decision: ApprovalDecision; manual: boolean } | null;
  sessionsOpen: boolean;
  sessionsIndex: number;
  pendingReply: { id: string; prompt: string } | null;
  liveEntryId: string | null;
  liveStartedAt: number | null;
  startedAt: number | null;
  tick: number;
  quitSeq: number;
  scrollCommand: ScrollCommand | null;
}

export type DemoAction =
  | { type: 'char'; char: string }
  | { type: 'backspace' }
  | { type: 'newline' }
  | { type: 'enter' }
  | { type: 'tab' }
  | { type: 'escape' }
  | { type: 'quit' }
  | { type: 'up' }
  | { type: 'down' }
  | { type: 'pageup' }
  | { type: 'pagedown' }
  | { type: 'home' }
  | { type: 'end' }
  | { type: 'palette-toggle' }
  | { type: 'approval-decide'; decision: ApprovalDecision }
  | { type: 'open-approval'; request: ApprovalRequest; manual?: boolean }
  | { type: 'tick' }
  | { type: 'append-entry'; entry: TranscriptEntry }
  | { type: 'update-entry'; id: string; patch: Partial<TranscriptEntry> }
  | { type: 'update-tool'; id: string; status: NonNullable<TranscriptEntry['tool']>['status']; result?: string }
  | {
      type: 'set-status';
      status: AgentState['status'];
      liveEntryId?: string | null;
      liveStartedAt?: number | null;
      startedAt?: number | null;
    }
  | { type: 'clear-pending-reply' }
  | { type: 'append-notice'; text: string }
  | {
      type: 'usage';
      patch: Partial<
        Pick<
          AgentState,
          | 'promptTokens'
          | 'completionTokens'
          | 'lastPromptTokens'
          | 'lastCompletionTokens'
          | 'balanceCredits'
        >
      >;
    };

export const APPROVAL_ORDER: readonly ApprovalDecision[] = ['once', 'always', 'deny'];

export function initialAgentState(): AgentState {
  return {
    status: 'idle',
    sessionId: 'cli-1a2b3c4d',
    cwd: process.env.ORDODEV_DEMO_CWD ?? process.cwd(),
    model: 'ordo',
    balanceCredits: 18.5,
    costCredits: 0,
    promptTokens: 0,
    completionTokens: 0,
    lastPromptTokens: 0,
    lastCompletionTokens: 0,
    contextWindow: 128000,
    transcript: [],
    pendingApproval: null,
    error: null,
  };
}

export function createInitialState(): DemoState {
  return {
    agent: initialAgentState(),
    draft: '',
    paletteOpen: false,
    paletteFromSlash: false,
    paletteIndex: 0,
    mentionDismissed: false,
    mentionIndex: 0,
    approval: null,
    approvalDecision: null,
    sessionsOpen: false,
    sessionsIndex: 0,
    pendingReply: null,
    liveEntryId: null,
    liveStartedAt: null,
    startedAt: null,
    tick: 0,
    quitSeq: 0,
    scrollCommand: null,
  };
}

function appendEntry(state: DemoState, entry: TranscriptEntry): DemoState {
  return {
    ...state,
    agent: { ...state.agent, transcript: [...state.agent.transcript, entry] },
  };
}

function updateEntry(
  state: DemoState,
  id: string,
  patch: Partial<TranscriptEntry>,
): DemoState {
  return {
    ...state,
    agent: {
      ...state.agent,
      transcript: state.agent.transcript.map((entry) =>
        entry.id === id ? { ...entry, ...patch } : entry,
      ),
    },
  };
}

function appendNotice(state: DemoState, text: string): DemoState {
  return appendEntry(state, { id: newId('sys'), kind: 'system', text });
}

function setDraft(state: DemoState, draft: string): DemoState {
  return {
    ...state,
    draft,
    mentionDismissed: false,
    mentionIndex: 0,
    paletteIndex: state.paletteFromSlash ? 0 : state.paletteIndex,
  };
}

function decideApproval(state: DemoState, decision: ApprovalDecision): DemoState {
  if (!state.approval) return state;
  return {
    ...state,
    approval: null,
    approvalDecision: {
      seq: (state.approvalDecision?.seq ?? 0) + 1,
      decision,
      manual: state.approval.manual === true,
    },
  };
}

function runSlash(state: DemoState, text: string): DemoState {
  const parsed = parseSlash(text);
  if (!parsed) {
    return appendNotice(state, 'Type a command after / — try /help');
  }
  const name = parsed.name.toLowerCase();
  switch (name) {
    case 'help':
      return appendNotice(
        state,
        'Commands: /help · /sessions · /new · /clear · /context · /usage · /quit · /approval · /errors',
      );
    case 'clear':
      return {
        ...state,
        agent: { ...state.agent, transcript: [], status: 'idle' },
        liveEntryId: null,
      };
    case 'sessions':
    case 'resume':
      return { ...state, sessionsOpen: true, sessionsIndex: 0 };
    case 'approval':
      return {
        ...state,
        approval: { request: DEMO_APPROVAL_REQUEST, selected: 0, manual: true },
      };
    case 'errors':
      return appendEntry(
        appendNotice(state, 'Notice: connection retried successfully (demo notice).'),
        {
          id: newId('err'),
          kind: 'error',
          text: 'تعذر تنفيذ الأمر مؤقتاً — تمت إعادة المحاولة تلقائياً (demo error).',
        },
      );
    case 'quit':
    case 'exit':
      return { ...state, quitSeq: state.quitSeq + 1 };
    case 'new':
      return appendNotice(state, 'Started a fresh demo session (previous transcript kept until clear).');
    case 'context':
      return appendNotice(
        state,
        'Context: 1200 / 128000 tokens · 1% used · system 320 · tools 440 · messages 440',
      );
    case 'usage':
    case 'whoami':
      return appendNotice(state, 'Ordo demo session · balance 18.50 cr · usage 1200 tokens');
    case 'logout':
      return appendNotice(state, 'Logged out (demo only — no credentials touched).');
    default:
      return appendNotice(state, `Unknown command: /${parsed.name} — try /help`);
  }
}

function handleSubmit(state: DemoState): DemoState {
  const text = state.draft.trim();
  if (text === '') return state;
  const cleared: DemoState = {
    ...state,
    draft: '',
    paletteOpen: false,
    paletteFromSlash: false,
    paletteIndex: 0,
    mentionDismissed: false,
    mentionIndex: 0,
    liveEntryId: null,
    liveStartedAt: null,
    startedAt: Date.now(),
  };
  if (text.startsWith('/')) return runSlash(cleared, text);
  const userEntry: TranscriptEntry = {
    id: newId('u'),
    kind: 'user',
    text,
  };
  return {
    ...appendEntry(cleared, userEntry),
    agent: { ...cleared.agent, status: 'streaming' },
    pendingReply: { id: newId('reply'), prompt: text },
  };
}

export function demoReducer(state: DemoState, action: DemoAction): DemoState {
  switch (action.type) {
    case 'tick':
      return { ...state, tick: state.tick + 1 };
    case 'quit':
      return { ...state, quitSeq: state.quitSeq + 1 };
    case 'approval-decide':
      return decideApproval(state, action.decision);
    case 'open-approval':
      return {
        ...state,
        approval: {
          request: action.request,
          selected: 0,
          manual: action.manual === true,
        },
      };
    case 'append-entry':
      return appendEntry(state, action.entry);
    case 'update-entry':
      return updateEntry(state, action.id, action.patch);
    case 'update-tool': {
      const entry = state.agent.transcript.find((item) => item.id === action.id);
      if (!entry?.tool) return state;
      return updateEntry(state, action.id, {
        tool: {
          ...entry.tool,
          status: action.status,
          ...(action.result !== undefined ? { result: action.result } : {}),
        },
      });
    }
    case 'set-status':
      return {
        ...state,
        agent: { ...state.agent, status: action.status },
        liveEntryId:
          action.liveEntryId !== undefined ? action.liveEntryId : state.liveEntryId,
        liveStartedAt:
          action.liveStartedAt !== undefined
            ? action.liveStartedAt
            : state.liveStartedAt,
        startedAt: action.startedAt !== undefined ? action.startedAt : state.startedAt,
      };
    case 'clear-pending-reply':
      return { ...state, pendingReply: null };
    case 'append-notice':
      return appendNotice(state, action.text);
    case 'usage':
      return { ...state, agent: { ...state.agent, ...action.patch } };
    default:
      break;
  }

  if (state.approval) {
    if (action.type === 'up') {
      return {
        ...state,
        approval: {
          ...state.approval,
          selected: Math.max(0, state.approval.selected - 1),
        },
      };
    }
    if (action.type === 'down') {
      return {
        ...state,
        approval: {
          ...state.approval,
          selected: Math.min(
            APPROVAL_ORDER.length - 1,
            state.approval.selected + 1,
          ),
        },
      };
    }
    if (action.type === 'enter') {
      const decision = APPROVAL_ORDER[state.approval.selected] ?? 'deny';
      return decideApproval(state, decision);
    }
    if (action.type === 'escape') {
      return decideApproval(state, 'deny');
    }
    if (action.type === 'char') {
      const ch = action.char.toLowerCase();
      if (ch === 'y') return decideApproval(state, 'once');
      if (ch === 'a') return decideApproval(state, 'always');
      if (ch === 'n' || ch === 'd') return decideApproval(state, 'deny');
    }
    return state;
  }

  if (state.sessionsOpen) {
    if (action.type === 'up') {
      return { ...state, sessionsIndex: Math.max(0, state.sessionsIndex - 1) };
    }
    if (action.type === 'down') {
      return {
        ...state,
        sessionsIndex: Math.min(DEMO_SESSIONS.length - 1, state.sessionsIndex + 1),
      };
    }
    if (action.type === 'escape') {
      return { ...state, sessionsOpen: false };
    }
    if (action.type === 'enter') {
      const session = DEMO_SESSIONS[state.sessionsIndex] ?? DEMO_SESSIONS[0];
      if (!session) return { ...state, sessionsOpen: false };
      const next = {
        ...state,
        sessionsOpen: false,
        agent: { ...state.agent, sessionId: session.id },
      };
      return appendNotice(next, `Resumed session ${session.id} · ${session.title} (demo)`);
    }
    return state;
  }

  if (state.paletteOpen) {
    if (action.type === 'palette-toggle') {
      return { ...state, paletteOpen: false, paletteFromSlash: false };
    }
    if (action.type === 'escape') {
      return { ...state, paletteOpen: false, paletteFromSlash: false };
    }
    if (action.type === 'up' || action.type === 'down') {
      const matches = paletteMatches(
        state.draft.startsWith('/') ? state.draft : '',
      );
      const count = Math.max(1, matches.length);
      const delta = action.type === 'up' ? -1 : 1;
      const next = ((state.paletteIndex + delta) % count + count) % count;
      return { ...state, paletteIndex: next };
    }
    if (action.type === 'tab') return state;
    if (action.type === 'enter') {
      const query = state.draft.startsWith('/') ? state.draft : '';
      const spec = paletteSelectedSpec(query, state.paletteIndex);
      if (!spec) return { ...state, paletteOpen: false, paletteFromSlash: false };
      return {
        ...state,
        draft: `/${spec.name} `,
        paletteOpen: false,
        paletteFromSlash: false,
        paletteIndex: 0,
        mentionDismissed: false,
        mentionIndex: 0,
      };
    }
    if (action.type === 'backspace') {
      const chars = splitGraphemes(state.draft);
      chars.pop();
      const draft = chars.join('');
      const close = state.paletteFromSlash && !draft.startsWith('/');
      return setDraft(
        { ...state, paletteOpen: close ? false : state.paletteOpen, paletteFromSlash: close ? false : state.paletteFromSlash },
        draft,
      );
    }
    if (action.type === 'char') {
      return setDraft(state, state.draft + action.char);
    }
    return state;
  }

  if (action.type === 'palette-toggle') {
    if (state.paletteOpen) {
      return { ...state, paletteOpen: false, paletteFromSlash: false };
    }
    return {
      ...state,
      paletteOpen: true,
      paletteFromSlash: false,
      paletteIndex: 0,
      draft: '',
      mentionDismissed: false,
      mentionIndex: 0,
    };
  }

  const query = mentionQuery(state.draft);
  const candidates = query !== null ? mentionCandidates(query) : [];
  const mentionActive = query !== null && !state.mentionDismissed && candidates.length > 0;
  if (mentionActive) {
    if (action.type === 'up' || action.type === 'down') {
      const delta = action.type === 'up' ? -1 : 1;
      const next =
        ((state.mentionIndex + delta) % candidates.length + candidates.length) %
        candidates.length;
      return { ...state, mentionIndex: next };
    }
    if (action.type === 'escape') {
      return { ...state, mentionDismissed: true };
    }
    if (action.type === 'tab' || action.type === 'enter') {
      const chosen = candidates[state.mentionIndex] ?? candidates[0]!;
      return setDraft(state, acceptMention(state.draft, chosen));
    }
  }

  switch (action.type) {
    case 'escape':
      return { ...state, quitSeq: state.quitSeq + 1 };
    case 'char': {
      const nextDraft = state.draft + action.char;
      const openSlash =
        action.char === '/' && state.draft === ''
          ? { paletteOpen: true, paletteFromSlash: true, paletteIndex: 0 }
          : {};
      return setDraft(
        {
          ...state,
          ...openSlash,
        },
        nextDraft,
      );
    }
    case 'backspace': {
      const chars = splitGraphemes(state.draft);
      chars.pop();
      return setDraft(state, chars.join(''));
    }
    case 'newline':
      return setDraft(state, `${state.draft}\n`);
    case 'enter':
      return handleSubmit(state);
    case 'up':
    case 'down':
    case 'pageup':
    case 'pagedown':
    case 'home':
    case 'end': {
      const direction = action.type;
      return {
        ...state,
        scrollCommand: {
          seq: (state.scrollCommand?.seq ?? 0) + 1,
          direction,
        },
      };
    }
    case 'tab':
      return state;
    default:
      return state;
  }
}

export { commandUsage };
