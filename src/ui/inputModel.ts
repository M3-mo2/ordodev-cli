/** Pure text-editing and input-history state helpers (grapheme-aware cursor, paste, history). */

import { displayWidth, nextGraphemeBoundary, previousGraphemeBoundary, splitGraphemes } from './width.js';

export interface PasteEntry {
  id: number;
  token: string;
  text: string;
  lines: number;
}

export interface MentionEntry {
  token: string;
  path: string;
  isDirectory?: boolean;
}

export interface InputState {
  text: string;
  cursor: number;
  pastes?: PasteEntry[];
  mentions?: MentionEntry[];
  notice?: string;
}

export const MAX_PASTE_BYTES = 200 * 1024;
export const PASTE_COLLAPSE_CHARS = 200;
export const PASTE_COLLAPSE_LINES = 3;

function withoutNotice(state: InputState): InputState {
  const { notice: _notice, ...rest } = state;
  return rest;
}

function syncTokens(state: InputState): InputState {
  const next = { ...state };
  if (next.pastes) {
    const pastes = next.pastes.filter((entry) => next.text.includes(entry.token));
    if (pastes.length > 0) next.pastes = pastes;
    else delete next.pastes;
  }
  if (next.mentions) {
    const mentions = next.mentions.filter((entry) => next.text.includes(entry.token));
    if (mentions.length > 0) next.mentions = mentions;
    else delete next.mentions;
  }
  return next;
}

export interface TokenSpan {
  kind: 'paste' | 'mention';
  token: string;
  start: number;
  end: number;
}

export function findTokenSpans(state: InputState): TokenSpan[] {
  return [...tokenSpans(state)].sort((a, b) => a.start - b.start || b.end - a.end);
}

function tokenSpans(state: InputState, kinds: Array<'paste' | 'mention'> = ['paste', 'mention']): TokenSpan[] {
  const spans: TokenSpan[] = [];
  if (kinds.includes('paste')) {
    for (const entry of state.pastes ?? []) {
      let from = 0;
      for (;;) {
        const index = state.text.indexOf(entry.token, from);
        if (index === -1) break;
        spans.push({ kind: 'paste', token: entry.token, start: index, end: index + entry.token.length });
        from = index + entry.token.length;
      }
    }
  }
  if (kinds.includes('mention')) {
    for (const entry of state.mentions ?? []) {
      let from = 0;
      for (;;) {
        const index = state.text.indexOf(entry.token, from);
        if (index === -1) break;
        spans.push({ kind: 'mention', token: entry.token, start: index, end: index + entry.token.length });
        from = index + entry.token.length;
      }
    }
  }
  return spans.sort((a, b) => b.token.length - a.token.length || a.start - b.start);
}

function tokenEndingAt(state: InputState, cursor: number): TokenSpan | undefined {
  return tokenSpans(state).find((span) => span.end === cursor);
}

function tokenStartingAt(state: InputState, cursor: number): TokenSpan | undefined {
  return tokenSpans(state).find((span) => span.start === cursor);
}

function pasteTokenAt(state: InputState, cursor: number, direction: -1 | 1): TokenSpan | undefined {
  const spans = tokenSpans(state, ['paste']);
  return direction === -1
    ? spans.find((span) => span.end === cursor)
    : spans.find((span) => span.start === cursor);
}

export interface HistoryNav {
  index: number;
  draft: string;
}

export function normalizePaste(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

export function createInputState(text = ''): InputState {
  const normalized = normalizePaste(text);
  return { text: normalized, cursor: normalized.length };
}

export function insertPaste(state: InputState, raw: string): InputState {
  const normalized = normalizePaste(raw);
  if (normalized === '') return state;
  let text = normalized;
  let clipped = false;
  if (text.length > MAX_PASTE_BYTES) {
    text = text.slice(0, MAX_PASTE_BYTES);
    clipped = true;
  }
  const lineCount = text.split('\n').length;
  const collapse = text.length > PASTE_COLLAPSE_CHARS || lineCount > PASTE_COLLAPSE_LINES;
  const notice = clipped ? `Paste truncated to ${MAX_PASTE_BYTES / 1024} KB.` : undefined;
  if (!collapse) {
    const next = insertText(state, text);
    return notice ? { ...next, notice } : next;
  }
  let id = 1;
  const existing = state.pastes ?? [];
  for (const entry of existing) id = Math.max(id, entry.id + 1);
  let token = `[Pasted text #${id} +${Math.max(1, lineCount - 1)} lines]`;
  while (state.text.includes(token)) {
    id += 1;
    token = `[Pasted text #${id} +${Math.max(1, lineCount - 1)} lines]`;
  }
  const entry: PasteEntry = {
    id,
    token,
    text,
    lines: Math.max(1, lineCount - 1),
  };
  const inserted = insertText(state, token);
  const next: InputState = {
    ...inserted,
    pastes: [...(state.pastes ?? []), entry],
  };
  return notice ? { ...next, notice } : next;
}

export function expandPasteText(text: string, pastes: readonly PasteEntry[] | undefined): string {
  if (!pastes || pastes.length === 0) return text;
  let result = text;
  for (const entry of pastes) {
    if (entry.token && result.includes(entry.token)) {
      result = result.split(entry.token).join(entry.text);
    }
  }
  return result;
}

export function expandInputText(state: InputState): string {
  return expandPasteText(state.text, state.pastes);
}

export function replaceRange(
  state: InputState,
  start: number,
  end: number,
  replacement: string,
): InputState {
  const base = withoutNotice(state);
  const from = Math.max(0, Math.min(base.text.length, start));
  const to = Math.max(from, Math.min(base.text.length, end));
  const text = base.text.slice(0, from) + replacement + base.text.slice(to);
  return syncTokens({ ...base, text, cursor: from + replacement.length });
}

export function insertMention(
  state: InputState,
  start: number,
  end: number,
  path: string,
  isDirectory = false,
): InputState {
  const cleanPath = path.replace(/^@+/, '');
  const token = `@${cleanPath}`;
  const next = replaceRange(state, start, end, token);
  const mentions = (next.mentions ?? []).filter((entry) => entry.token !== token);
  mentions.push({ token, path: cleanPath, isDirectory });
  return { ...next, mentions };
}

export function mentionTokens(state: InputState): string[] {
  return (state.mentions ?? []).map((entry) => entry.token);
}

export function insertText(state: InputState, text: string): InputState {
  const clean = normalizePaste(text);
  if (clean === '') return state;
  const base = withoutNotice(state);
  const before = base.text.slice(0, base.cursor);
  const after = base.text.slice(base.cursor);
  const next = before + clean + after;
  return syncTokens({ ...base, text: next, cursor: base.cursor + clean.length });
}

export function insertNewline(state: InputState): InputState {
  return insertText(state, '\n');
}

export function backspace(state: InputState): InputState {
  if (state.cursor <= 0) return state;
  const base = withoutNotice(state);
  const token = tokenEndingAt(base, base.cursor);
  if (token) return removeToken(base, token);
  const start = previousGraphemeBoundary(base.text, base.cursor);
  const before = base.text.slice(0, start);
  const after = base.text.slice(base.cursor);
  return syncTokens({ ...base, text: before + after, cursor: start });
}

export function deleteForward(state: InputState): InputState {
  if (state.cursor >= state.text.length) return state;
  const base = withoutNotice(state);
  const token = tokenStartingAt(base, base.cursor);
  if (token) return removeToken(base, token);
  const end = nextGraphemeBoundary(base.text, state.cursor);
  const before = base.text.slice(0, base.cursor);
  const after = base.text.slice(end);
  return syncTokens({ ...base, text: before + after, cursor: base.cursor });
}

function removeToken(state: InputState, token: TokenSpan): InputState {
  const text = state.text.slice(0, token.start) + state.text.slice(token.end);
  return syncTokens({ ...state, text, cursor: token.start });
}

export function moveLeft(state: InputState): InputState {
  if (state.cursor <= 0) return state;
  const token = pasteTokenAt(state, state.cursor, -1);
  if (token) return { ...state, cursor: token.start };
  return { ...state, cursor: previousGraphemeBoundary(state.text, state.cursor) };
}

export function moveRight(state: InputState): InputState {
  if (state.cursor >= state.text.length) return state;
  const token = pasteTokenAt(state, state.cursor, 1);
  if (token) return { ...state, cursor: token.end };
  return { ...state, cursor: nextGraphemeBoundary(state.text, state.cursor) };
}

export function moveHome(state: InputState): InputState {
  return { ...state, cursor: 0 };
}

export function moveEnd(state: InputState): InputState {
  return { ...state, cursor: state.text.length };
}

function cursorAtColumn(line: string, targetWidth: number): number {
  const graphemes = splitGraphemes(line);
  let width = 0;
  let offset = 0;
  for (const grapheme of graphemes) {
    const nextWidth = width + Math.max(1, displayWidth(grapheme));
    if (nextWidth > targetWidth) break;
    width = nextWidth;
    offset += grapheme.length;
  }
  return offset;
}

export function moveVertical(state: InputState, direction: 'up' | 'down'): InputState {
  if (!state.text.includes('\n')) return state;
  const lineStart = state.text.lastIndexOf('\n', Math.max(0, state.cursor - 1)) + 1;
  const lineEndIndex = state.text.indexOf('\n', state.cursor);
  const lineEnd = lineEndIndex === -1 ? state.text.length : lineEndIndex;
  const columnWidth = displayWidth(state.text.slice(lineStart, state.cursor));
  if (direction === 'up') {
    if (lineStart <= 0) return { ...state, cursor: 0 };
    const prevEnd = lineStart - 1;
    const prevStart = state.text.lastIndexOf('\n', prevEnd - 1) + 1;
    const prevLine = state.text.slice(prevStart, prevEnd);
    return { ...state, cursor: prevStart + cursorAtColumn(prevLine, columnWidth) };
  }
  if (lineEnd >= state.text.length) return { ...state, cursor: state.text.length };
  const nextStart = lineEnd + 1;
  const nextEndIndex = state.text.indexOf('\n', nextStart);
  const nextEnd = nextEndIndex === -1 ? state.text.length : nextEndIndex;
  const nextLine = state.text.slice(nextStart, nextEnd);
  return { ...state, cursor: nextStart + cursorAtColumn(nextLine, columnWidth) };
}

export function isContinuation(text: string): boolean {
  if (!text.endsWith('\\')) return false;
  let count = 0;
  for (let index = text.length - 1; index >= 0 && text[index] === '\\'; index -= 1) count += 1;
  return count % 2 === 1;
}

export function createHistoryNav(): HistoryNav {
  return { index: -1, draft: '' };
}

export interface HistoryRecall {
  nav: HistoryNav;
  text: string | null;
}

export function navigateHistory(
  history: readonly string[],
  nav: HistoryNav,
  direction: 'up' | 'down',
  currentText: string,
): HistoryRecall {
  if (direction === 'up') {
    if (history.length === 0) return { nav, text: null };
    if (nav.index === -1) {
      return { nav: { index: history.length - 1, draft: currentText }, text: history[history.length - 1]! };
    }
    if (nav.index <= 0) return { nav, text: history[0]! };
    return { nav: { ...nav, index: nav.index - 1 }, text: history[nav.index - 1]! };
  }
  if (nav.index === -1) return { nav, text: null };
  if (nav.index >= history.length - 1) {
    return { nav: { index: -1, draft: '' }, text: nav.draft };
  }
  const nextIndex = nav.index + 1;
  return { nav: { ...nav, index: nextIndex }, text: history[nextIndex]! };
}

export interface InputLineSlice {
  before: string;
  at: string;
  after: string;
  line: number;
  column: number;
}

export function inputCursorSlice(state: InputState): InputLineSlice {
  const beforeCursor = state.text.slice(0, state.cursor);
  const at = state.text.slice(state.cursor, state.cursor + 1);
  const after = state.text.slice(state.cursor + 1);
  const line = beforeCursor.split('\n').length - 1;
  const lastBreak = beforeCursor.lastIndexOf('\n');
  const column = state.cursor - (lastBreak + 1);
  return { before: beforeCursor, at, after, line, column };
}

export function splitInputLines(state: InputState): string[] {
  return state.text.split('\n');
}
