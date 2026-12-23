/** Pure text-editing and input-history state helpers (cursor, paste, history). */

export interface InputState {
  text: string;
  cursor: number;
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

export function insertText(state: InputState, text: string): InputState {
  const clean = normalizePaste(text);
  if (clean === '') return state;
  const before = state.text.slice(0, state.cursor);
  const after = state.text.slice(state.cursor);
  const next = before + clean + after;
  return { text: next, cursor: state.cursor + clean.length };
}

export function insertNewline(state: InputState): InputState {
  return insertText(state, '\n');
}

export function backspace(state: InputState): InputState {
  if (state.cursor <= 0) return state;
  const before = state.text.slice(0, state.cursor - 1);
  const after = state.text.slice(state.cursor);
  return { text: before + after, cursor: state.cursor - 1 };
}

export function deleteForward(state: InputState): InputState {
  if (state.cursor >= state.text.length) return state;
  const before = state.text.slice(0, state.cursor);
  const after = state.text.slice(state.cursor + 1);
  return { text: before + after, cursor: state.cursor };
}

export function moveLeft(state: InputState): InputState {
  return state.cursor <= 0 ? state : { ...state, cursor: state.cursor - 1 };
}

export function moveRight(state: InputState): InputState {
  return state.cursor >= state.text.length ? state : { ...state, cursor: state.cursor + 1 };
}

export function moveHome(state: InputState): InputState {
  return { ...state, cursor: 0 };
}

export function moveEnd(state: InputState): InputState {
  return { ...state, cursor: state.text.length };
}

export function moveVertical(state: InputState, direction: 'up' | 'down'): InputState {
  if (!state.text.includes('\n')) return state;
  const lineStart = state.text.lastIndexOf('\n', Math.max(0, state.cursor - 1)) + 1;
  const lineEndIndex = state.text.indexOf('\n', state.cursor);
  const lineEnd = lineEndIndex === -1 ? state.text.length : lineEndIndex;
  const column = state.cursor - lineStart;
  if (direction === 'up') {
    if (lineStart <= 0) return { ...state, cursor: 0 };
    const prevEnd = lineStart - 1;
    const prevStart = state.text.lastIndexOf('\n', prevEnd - 1) + 1;
    const prevLength = prevEnd - prevStart;
    return { ...state, cursor: prevStart + Math.min(column, prevLength) };
  }
  if (lineEnd >= state.text.length) return { ...state, cursor: state.text.length };
  const nextStart = lineEnd + 1;
  const nextEndIndex = state.text.indexOf('\n', nextStart);
  const nextEnd = nextEndIndex === -1 ? state.text.length : nextEndIndex;
  const nextLength = nextEnd - nextStart;
  return { ...state, cursor: nextStart + Math.min(column, nextLength) };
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
