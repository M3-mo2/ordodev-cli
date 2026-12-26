/** Pure OpenTUI key routing + editor/selection/undo model shared by the TUI and tests. */

import { matchCommands, parseSlash, type SlashCommandSpec } from '../cli/slashCommands.js';
import type { ApprovalDecision } from '../core/types.js';
import {
  backspace,
  deleteForward,
  expandInputText,
  expandPasteText,
  findTokenSpans,
  insertNewline,
  insertPaste,
  insertText,
  moveEnd,
  moveHome,
  moveLeft,
  moveRight,
  moveVertical,
  normalizePaste,
  replaceRange,
  type InputState,
} from './inputModel.js';
import { findMentionQuery, type MentionCandidate } from './mentions.js';
import { displayWidth, splitGraphemes } from './width.js';

export interface KeyLike {
  name?: string;
  sequence?: string;
  raw?: string;
  ctrl?: boolean;
  shift?: boolean;
  meta?: boolean;
  option?: boolean;
  super?: boolean;
  baseCode?: number;
  code?: string | number;
}

export type KeyAction =
  | { type: 'text'; text: string }
  | { type: 'paste'; text: string }
  | { type: 'enter' }
  | { type: 'newline' }
  | { type: 'tab' }
  | { type: 'shift-tab' }
  | { type: 'escape' }
  | { type: 'backspace' }
  | { type: 'delete' }
  | { type: 'left' }
  | { type: 'right' }
  | { type: 'up' }
  | { type: 'down' }
  | { type: 'word-left' }
  | { type: 'word-right' }
  | { type: 'home' }
  | { type: 'end' }
  | { type: 'pageup' }
  | { type: 'pagedown' }
  | { type: 'select-left' }
  | { type: 'select-right' }
  | { type: 'select-up' }
  | { type: 'select-down' }
  | { type: 'select-home' }
  | { type: 'select-end' }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'kill-line' }
  | { type: 'kill-word-backward' }
  | { type: 'kill-to-start' }
  | { type: 'edit-queued' }
  | { type: 'palette-toggle' }
  | { type: 'transcript-toggle' }
  | { type: 'expand-toggle' }
  | { type: 'quit' }
  | { type: 'ctrl-c' }
  | { type: 'ctrl-u' }
  | { type: 'ctrl-d' }
  | { type: 'ctrl-o' }
  | { type: 'ctrl-r' };

function isPrintable(sequence: string | undefined): sequence is string {
  return (
    typeof sequence === 'string' &&
    sequence.length > 0 &&
    !/[\x00-\x1f\x7f]/.test(sequence)
  );
}

const ARABIC_CTRL_C_NAMES = new Set(['ؤ', 'ء']);

/** Map an OpenTUI KeyEvent-ish object to a deterministic editor/UI action. */
export function mapKey(key: KeyLike): KeyAction | null {
  const name = (key.name ?? '').toLowerCase();
  const sequence = key.sequence ?? '';
  const rawSequence = key.raw ?? '';
  const ctrl = key.ctrl === true;
  const shift = key.shift === true;
  const meta = key.meta === true || key.option === true;

  const controlByte =
    sequence === '\x03' ||
    rawSequence === '\x03' ||
    name === '\x03' ||
    (typeof key.code === 'number' ? key.code === 3 : key.code === '\x03');
  if (
    controlByte ||
    (ctrl &&
      (name === 'c' ||
        sequence === 'c' ||
        sequence === 'C' ||
        key.baseCode === 99 ||
        ARABIC_CTRL_C_NAMES.has(name)))
  ) {
    // Ctrl+Shift+C is terminal copy on Windows Terminal/iTerm; never arm quit.
    if (shift) return null;
    return { type: 'ctrl-c' };
  }

  if (ctrl) {
    switch (name) {
      case 'c':
        return null;
      case 'q':
        return { type: 'quit' };
      case 'p':
        return { type: 'palette-toggle' };
      case 't':
        return { type: 'transcript-toggle' };
      case 'o':
        return { type: 'ctrl-o' };
      case 'r':
        return { type: 'ctrl-r' };
      case 'j':
        return { type: 'newline' };
      case 'z':
        return shift ? { type: 'redo' } : { type: 'undo' };
      case 'y':
        return { type: 'redo' };
      case 'a':
        return { type: 'home' };
      case 'e':
        return { type: 'end' };
      case 'k':
        return { type: 'kill-line' };
      case 'w':
        return { type: 'kill-word-backward' };
      case 'u':
        return { type: 'ctrl-u' };
      case 'd':
        return { type: 'ctrl-d' };
      default:
        return null;
    }
  }

  if (name === 'escape' || name === 'esc') return { type: 'escape' };
  if (name === 'return' || name === 'enter') {
    if (shift || meta) return { type: 'newline' };
    return { type: 'enter' };
  }
  if (name === 'linefeed' || name === 'lf') return { type: 'newline' };
  if (name === 'backspace') return { type: 'backspace' };
  if (name === 'delete' || name === 'del') return { type: 'delete' };
  if (name === 'tab') return shift ? { type: 'shift-tab' } : { type: 'tab' };
  if (name === 'up') return shift ? { type: 'select-up' } : { type: 'up' };
  if (name === 'down') return shift ? { type: 'select-down' } : { type: 'down' };
  if (name === 'left') {
    if (meta) return shift ? { type: 'select-left' } : { type: 'word-left' };
    return shift ? { type: 'select-left' } : { type: 'left' };
  }
  if (name === 'right') {
    if (meta) return shift ? { type: 'select-right' } : { type: 'word-right' };
    return shift ? { type: 'select-right' } : { type: 'right' };
  }
  if (name === 'home') return shift ? { type: 'select-home' } : { type: 'home' };
  if (name === 'end') return shift ? { type: 'select-end' } : { type: 'end' };
  if (name === 'pageup') return { type: 'pageup' };
  if (name === 'pagedown') return { type: 'pagedown' };
  if (name === 'wheelup') return { type: 'pageup' };
  if (name === 'wheeldown') return { type: 'pagedown' };
  if (name === 'space') return { type: 'text', text: ' ' };

  if (meta && (name === 'up' || name === 'left')) return { type: 'edit-queued' };

  if (!meta && isPrintable(key.sequence)) {
    return { type: 'text', text: key.sequence };
  }
  return null;
}

export interface EditorState {
  input: InputState;
  anchor: number | null;
  undoStack: InputState[];
  redoStack: InputState[];
}

const MAX_UNDO = 100;

export function createEditor(initial: string | InputState = ''): EditorState {
  const input = typeof initial === 'string' ? { text: normalizePaste(initial), cursor: normalizePaste(initial).length } : initial;
  return { input, anchor: null, undoStack: [], redoStack: [] };
}

export function selectionRange(editor: EditorState): { start: number; end: number } | null {
  if (editor.anchor === null || editor.anchor === editor.input.cursor) return null;
  return {
    start: Math.min(editor.anchor, editor.input.cursor),
    end: Math.max(editor.anchor, editor.input.cursor),
  };
}

export function selectedText(editor: EditorState): string {
  const range = selectionRange(editor);
  if (!range) return '';
  return editor.input.text.slice(range.start, range.end);
}

export function hasSelection(editor: EditorState): boolean {
  return selectionRange(editor) !== null;
}

function withoutAnchor(input: InputState): InputState {
  return input;
}

function commitEdit(editor: EditorState, next: InputState): EditorState {
  if (
    next.text === editor.input.text &&
    next.cursor === editor.input.cursor &&
    next.pastes === editor.input.pastes &&
    next.mentions === editor.input.mentions
  ) {
    return { ...editor, input: next, anchor: null };
  }
  const undoStack = [...editor.undoStack, editor.input].slice(-MAX_UNDO);
  return { input: next, anchor: null, undoStack, redoStack: [] };
}

function deleteSelection(editor: EditorState): InputState {
  const range = selectionRange(editor);
  if (!range) return editor.input;
  return replaceRange(editor.input, range.start, range.end, '');
}

function applyText(editor: EditorState, text: string): EditorState {
  const range = selectionRange(editor);
  const base = range ? replaceRange(editor.input, range.start, range.end, text) : insertText(editor.input, text);
  return commitEdit(editor, base);
}

function moveCursor(
  editor: EditorState,
  direction: 'left' | 'right' | 'up' | 'down' | 'home' | 'end' | 'word-left' | 'word-right',
  extend: boolean,
): EditorState {
  const startCursor = editor.input.cursor;
  const range = selectionRange(editor);
  if (!extend && range) {
    if (direction === 'left' || direction === 'up' || direction === 'home' || direction === 'word-left') {
      return { ...editor, input: { ...editor.input, cursor: range.start }, anchor: null };
    }
    return { ...editor, input: { ...editor.input, cursor: range.end }, anchor: null };
  }
  let input = editor.input;
  if (direction === 'left') input = moveLeft(input);
  else if (direction === 'right') input = moveRight(input);
  else if (direction === 'up') input = moveVertical(input, 'up');
  else if (direction === 'down') input = moveVertical(input, 'down');
  else if (direction === 'home') input = moveHome(input);
  else if (direction === 'end') input = moveEnd(input);
  else if (direction === 'word-left') input = { ...input, cursor: previousWordBoundary(input.text, input.cursor) };
  else if (direction === 'word-right') input = { ...input, cursor: nextWordBoundary(input.text, input.cursor) };
  const anchor = extend ? (editor.anchor === null ? startCursor : editor.anchor) : null;
  return { ...editor, input, anchor };
}

function previousWordBoundary(text: string, cursor: number): number {
  let index = Math.max(0, Math.min(text.length, cursor));
  while (index > 0 && /\s/.test(text[index - 1]!)) index -= 1;
  while (index > 0 && !/\s/.test(text[index - 1]!)) index -= 1;
  return index;
}

function nextWordBoundary(text: string, cursor: number): number {
  let index = Math.max(0, Math.min(text.length, cursor));
  while (index < text.length && /\s/.test(text[index]!)) index += 1;
  while (index < text.length && !/\s/.test(text[index]!)) index += 1;
  return index;
}

function lineBounds(text: string, cursor: number): { start: number; end: number } {
  const clamped = Math.max(0, Math.min(text.length, cursor));
  const start = text.lastIndexOf('\n', Math.max(0, clamped - 1)) + 1;
  const nextBreak = text.indexOf('\n', clamped);
  const end = nextBreak === -1 ? text.length : nextBreak;
  return { start, end };
}

function replaceSelectionOrRange(editor: EditorState, start: number, end: number): EditorState {
  const next = replaceRange(editor.input, start, end, '');
  return commitEdit(editor, next);
}

export function applyEditorAction(editor: EditorState, action: KeyAction): EditorState {
  switch (action.type) {
    case 'text':
      return applyText(editor, action.text);
    case 'paste': {
      const base = hasSelection(editor) ? deleteSelection(editor) : editor.input;
      return commitEdit(editor, insertPaste(base, action.text));
    }
    case 'newline': {
      const base = hasSelection(editor) ? deleteSelection(editor) : editor.input;
      return commitEdit(editor, insertNewline(base));
    }
    case 'backspace': {
      if (hasSelection(editor)) return commitEdit(editor, deleteSelection(editor));
      return commitEdit(editor, backspace(editor.input));
    }
    case 'delete': {
      if (hasSelection(editor)) return commitEdit(editor, deleteSelection(editor));
      return commitEdit(editor, deleteForward(editor.input));
    }
    case 'left':
      return moveCursor(editor, 'left', false);
    case 'right':
      return moveCursor(editor, 'right', false);
    case 'up':
      return moveCursor(editor, 'up', false);
    case 'down':
      return moveCursor(editor, 'down', false);
    case 'word-left':
      return moveCursor(editor, 'word-left', false);
    case 'word-right':
      return moveCursor(editor, 'word-right', false);
    case 'home':
      return moveCursor(editor, 'home', false);
    case 'end':
      return moveCursor(editor, 'end', false);
    case 'select-left':
      return moveCursor(editor, 'left', true);
    case 'select-right':
      return moveCursor(editor, 'right', true);
    case 'select-up':
      return moveCursor(editor, 'up', true);
    case 'select-down':
      return moveCursor(editor, 'down', true);
    case 'select-home':
      return moveCursor(editor, 'home', true);
    case 'select-end':
      return moveCursor(editor, 'end', true);
    case 'undo': {
      const previous = editor.undoStack[editor.undoStack.length - 1];
      if (!previous) return editor;
      return {
        input: previous,
        anchor: null,
        undoStack: editor.undoStack.slice(0, -1),
        redoStack: [...editor.redoStack, editor.input],
      };
    }
    case 'redo': {
      const next = editor.redoStack[editor.redoStack.length - 1];
      if (!next) return editor;
      return {
        input: next,
        anchor: null,
        undoStack: [...editor.undoStack, editor.input].slice(-MAX_UNDO),
        redoStack: editor.redoStack.slice(0, -1),
      };
    }
    case 'kill-line': {
      if (hasSelection(editor)) return commitEdit(editor, deleteSelection(editor));
      const { end } = lineBounds(editor.input.text, editor.input.cursor);
      const targetEnd = end === editor.input.cursor && end < editor.input.text.length ? end + 1 : end;
      if (targetEnd === editor.input.cursor) return editor;
      return replaceSelectionOrRange(editor, editor.input.cursor, targetEnd);
    }
    case 'kill-word-backward': {
      if (hasSelection(editor)) return commitEdit(editor, deleteSelection(editor));
      const start = previousWordBoundary(editor.input.text, editor.input.cursor);
      if (start === editor.input.cursor) return editor;
      return replaceSelectionOrRange(editor, start, editor.input.cursor);
    }
    case 'kill-to-start': {
      if (hasSelection(editor)) return commitEdit(editor, deleteSelection(editor));
      const { start } = lineBounds(editor.input.text, editor.input.cursor);
      if (start === editor.input.cursor) return editor;
      return replaceSelectionOrRange(editor, start, editor.input.cursor);
    }
    default:
      return editor;
  }
}

export interface PreparedInput {
  outgoing: string;
  visibleText: string;
}

export function prepareInputText(state: InputState): PreparedInput {
  return {
    outgoing: expandPasteText(state.text, state.pastes),
    visibleText: expandInputText(state),
  };
}

export function paletteMatches(query: string): SlashCommandSpec[] {
  const trimmed = query.trim();
  const base = trimmed === '' ? '/' : trimmed;
  if (!base.startsWith('/')) return [];
  return matchCommands(base);
}

export function paletteSelectedSpec(query: string, index: number): SlashCommandSpec | undefined {
  const matches = paletteMatches(query);
  if (matches.length === 0) return undefined;
  const safe = ((index % matches.length) + matches.length) % matches.length;
  return matches[safe];
}

export function mentionQueryFor(editor: EditorState): ReturnType<typeof findMentionQuery> {
  return findMentionQuery(editor.input.text, editor.input.cursor);
}

export function mentionLabel(candidate: MentionCandidate): string {
  return `@${candidate.path}${candidate.isDirectory && !candidate.path.endsWith('/') ? '/' : ''}`;
}

export const APPROVAL_SHORTCUTS: Record<string, ApprovalDecision> = {
  y: 'once',
  a: 'always',
  n: 'deny',
  d: 'deny',
};

/**
 * Approval shortcut rule shared with Ink: only a single-character text action
 * is considered, and only when the draft is completely empty. Multi-character
 * chunks / paste never trigger an approval decision.
 */
export function approvalShortcutDecision(action: KeyAction | null, draftEmpty: boolean): ApprovalDecision | null {
  if (!action || action.type !== 'text' || !draftEmpty) return null;
  if (action.text.length !== 1) return null;
  return APPROVAL_SHORTCUTS[action.text.toLowerCase()] ?? null;
}

export type SubmitRoute = 'queue' | 'steer' | 'submit';

/** Enter submits/steers; Tab holds in the queue while active. */
export function routeSubmit(active: boolean, hold: boolean): SubmitRoute {
  if (active) return hold ? 'queue' : 'steer';
  return 'submit';
}

export function inputCaretPosition(state: InputState): { line: number; column: number } {
  const before = state.text.slice(0, state.cursor);
  const line = before.split('\n').length - 1;
  const lastBreak = before.lastIndexOf('\n');
  const column = displayWidth(before.slice(lastBreak + 1));
  return { line, column };
}

export function inputVisibleText(state: InputState): string {
  return expandInputText(state);
}

export function editorTokenCount(state: InputState): number {
  return findTokenSpans(state).length;
}

export function parseInputSlash(text: string): ReturnType<typeof parseSlash> {
  return parseSlash(text);
}

export function graphemeCount(text: string): number {
  return splitGraphemes(text).length;
}

export { withoutAnchor };


export const APPROVAL_OPTIONS: readonly ApprovalDecision[] = ['once', 'always', 'deny'];

export function decisionForChar(ch: string): ApprovalDecision | null {
  const lower = ch.toLowerCase();
  if (lower === 'y') return 'once';
  if (lower === 'a') return 'always';
  if (lower === 'n' || lower === 'd') return 'deny';
  return null;
}

export function nextApprovalSelection(current: number, delta: number): number {
  return Math.max(0, Math.min(APPROVAL_OPTIONS.length - 1, current + delta));
}

export function moveSelection(index: number, delta: number, count: number): number {
  if (count <= 0) return 0;
  const wrapped = ((index + delta) % count + count) % count;
  return Math.max(0, Math.min(count - 1, wrapped));
}
