import { describe, expect, it } from 'vitest';
import {
  buildHeaderParts,
  computeLayout,
  formatFooterHint,
  formatHeaderLine,
  sliceViewport,
  truncateEnd,
  truncateMiddle,
} from '../src/ui/layout.js';
import {
  backspace,
  createInputState,
  createHistoryNav,
  deleteForward,
  insertNewline,
  insertText,
  isContinuation,
  moveEnd,
  moveHome,
  moveLeft,
  moveRight,
  moveVertical,
  navigateHistory,
  normalizePaste,
} from '../src/ui/inputModel.js';

describe('layout helpers', () => {
  it('truncates by width at end and middle', () => {
    expect(truncateEnd('hello world', 8)).toBe('hello w…');
    expect(truncateEnd('short', 10)).toBe('short');
    expect(truncateEnd('hello', 3, '...')).toBe('...');
    expect(truncateMiddle('/very/long/path/to/project', 15)).toBe('/very/l…project');
    expect(truncateMiddle('abc', 0)).toBe('');
  });

  it('fits header parts and degrades on narrow terminals', () => {
    const parts = buildHeaderParts({
      version: '0.2.0',
      model: 'model-x',
      cwd: '/home/user/projects/ordodev',
      sessionId: 'abcdef1234567890',
      balance: '$10.00',
      width: 80,
    });
    expect(parts.left).toContain('Ordo');
    expect(parts.left).not.toContain('model-x');
    expect(parts.left).toContain('abcdef12');
    expect(parts.left).toContain('ordodev');
    expect(parts.right).toBe('$10.00');
    expect(formatHeaderLine({
      version: '0.2.0',
      model: 'm',
      cwd: '/x',
      sessionId: '123456789',
      balance: '$1.00',
      width: 60,
    }).length).toBeLessThanOrEqual(60);

    const narrow = buildHeaderParts({
      version: '0.2.0',
      model: 'm',
      cwd: '/home/user/projects/ordodev',
      sessionId: 'abcdef1234567890',
      balance: '$10.00',
      width: 45,
    });
    expect(narrow.left).not.toContain('/home');
    expect(narrow.left.length + narrow.right.length).toBeLessThanOrEqual(45);
    expect(formatFooterHint(50)).toContain('/ cmds');
    expect(formatFooterHint(100)).toContain('/ commands');
    expect(formatFooterHint(100, { active: true, hasDraft: false })).toContain('esc to interrupt');
    expect(formatFooterHint(100, { active: true, hasDraft: true })).toBe(
      'enter steer · tab hold in queue · esc to interrupt',
    );
    expect(formatFooterHint(100, { ctrlCArmed: true })).toBe('Ctrl+C cancels turn');
    expect(formatFooterHint(100, { transcript: true })).toContain('q close');
    expect(formatFooterHint(100, { transcript: true, ascii: true })).toContain('q close');
  });

  it('slices viewport for follow and scrolled modes and reacts to resize', () => {
    const entries = Array.from({ length: 10 }, (_, i) => ({ id: `e${i}`, height: 3 }));
    const follow = sliceViewport(entries, { height: 7, follow: true });
    expect(follow.start).toBeGreaterThan(0);
    expect(follow.end).toBe(10);
    expect(follow.hiddenBelow).toBe(0);
    expect(follow.scrollTop).toBe(follow.maxScrollTop);

    const scrolled = sliceViewport(entries, { height: 7, follow: false, scrollTop: 10 });
    expect(scrolled.scrollTop).toBe(9);
    expect(scrolled.scrollTop).toBeLessThan(10);
    expect(scrolled.start).toBeGreaterThan(0);
    expect(scrolled.hiddenAbove).toBe(scrolled.start);
    expect(scrolled.hiddenBelow).toBeGreaterThan(0);

    const tall = sliceViewport([{ id: 'big', height: 20 }], { height: 6, follow: false, scrollTop: 0 });
    expect(tall.start).toBe(0);
    expect(tall.end).toBe(1);

    const empty = sliceViewport([], { height: 5 });
    expect(empty).toMatchObject({ start: 0, end: 0, totalLines: 0 });
  });

  it('recomputes layout on input growth and resize without moving input', () => {
    const before = computeLayout({ columns: 100, rows: 30, inputLines: 1, overlayRows: 0 });
    const overlay = computeLayout({ columns: 100, rows: 30, inputLines: 1, overlayRows: 5 });
    expect(overlay.viewportHeight).toBe(before.viewportHeight - 5);
    expect(overlay.inputRows).toBe(before.inputRows);
    expect(overlay.height).toBe(before.height);

    const resized = computeLayout({ columns: 80, rows: 20, inputLines: 1, overlayRows: 0 });
    expect(resized.viewportHeight).toBe(20 - 1 - 1 - 2);
    const grownInput = computeLayout({ columns: 80, rows: 20, inputLines: 8, overlayRows: 0 });
    expect(grownInput.inputRows).toBe(5);
    expect(grownInput.viewportHeight).toBeLessThan(resized.viewportHeight);
  });
});

describe('input model', () => {
  it('edits text with cursor, backspace, delete, multiline and paste normalization', () => {
    let state = createInputState();
    state = insertText(state, 'hello');
    state = moveLeft(state);
    state = moveLeft(state);
    state = insertText(state, 'X');
    expect(state).toEqual({ text: 'helXlo', cursor: 4 });
    state = backspace(state);
    expect(state.text).toBe('hello');
    state = deleteForward(state);
    expect(state.text).toBe('helo');
    state = moveHome(state);
    state = insertText(state, '>');
    expect(state.text).toBe('>helo');
    state = moveRight(state);
    expect(state.cursor).toBe(2);
    state = moveEnd(state);
    state = insertNewline(state);
    state = insertText(state, 'next');
    expect(state.text).toBe('>helo\nnext');
    state = moveVertical(state, 'up');
    expect(state.cursor).toBe(4);
    state = moveVertical(state, 'down');
    expect(state.cursor).toBe(10);
    expect(normalizePaste('a\r\nb\rc\nd')).toBe('a\nb\nc\nd');
    expect(isContinuation('abc\\')).toBe(true);
    expect(isContinuation('abc\\\\')).toBe(false);
  });

  it('recalls history up/down and restores the draft', () => {
    const history = ['first', 'second'];
    let nav = createHistoryNav();
    const up1 = navigateHistory(history, nav, 'up', 'draft');
    expect(up1.text).toBe('second');
    nav = up1.nav;
    const up2 = navigateHistory(history, nav, 'up', 'second');
    expect(up2.text).toBe('first');
    nav = up2.nav;
    const up3 = navigateHistory(history, nav, 'up', 'first');
    expect(up3.text).toBe('first');
    nav = up3.nav;
    const down1 = navigateHistory(history, nav, 'down', 'first');
    expect(down1.text).toBe('second');
    nav = down1.nav;
    const down2 = navigateHistory(history, nav, 'down', 'second');
    expect(down2.text).toBe('draft');
    expect(down2.nav.index).toBe(-1);
    expect(navigateHistory([], createHistoryNav(), 'up', 'x').text).toBeNull();
  });
});
