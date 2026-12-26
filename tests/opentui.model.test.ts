import { describe, expect, it } from 'vitest';
import {
  applyEditorAction,
  approvalShortcutDecision,
  createEditor,
  hasSelection,
  mapKey,
  paletteMatches,
  paletteSelectedSpec,
  prepareInputText,
  routeSubmit,
  selectedText,
} from '../src/ui/opentuiModel.js';
import { insertMention, insertPaste } from '../src/ui/inputModel.js';

describe('OpenTUI key routing and editor model', () => {
  it('routes Enter/newline/Tab/Esc/arrows and control keys', () => {
    expect(mapKey({ name: 'return' })).toEqual({ type: 'enter' });
    expect(mapKey({ name: 'return', shift: true })).toEqual({ type: 'newline' });
    expect(mapKey({ name: 'linefeed' })).toEqual({ type: 'newline' });
    expect(mapKey({ name: 'tab' })).toEqual({ type: 'tab' });
    expect(mapKey({ name: 'tab', shift: true })).toEqual({ type: 'shift-tab' });
    expect(mapKey({ name: 'escape' })).toEqual({ type: 'escape' });
    expect(mapKey({ name: 'left' })).toEqual({ type: 'left' });
    expect(mapKey({ name: 'left', shift: true })).toEqual({ type: 'select-left' });
    expect(mapKey({ name: 'left', meta: true })).toEqual({ type: 'word-left' });
    expect(mapKey({ name: 'c', ctrl: true })).toEqual({ type: 'ctrl-c' });
    expect(mapKey({ name: 'q', ctrl: true })).toEqual({ type: 'quit' });
    expect(mapKey({ name: 'j', ctrl: true })).toEqual({ type: 'newline' });
    expect(mapKey({ name: 'z', ctrl: true })).toEqual({ type: 'undo' });
    expect(mapKey({ name: 'z', ctrl: true, shift: true })).toEqual({ type: 'redo' });
    expect(mapKey({ name: 'k', ctrl: true })).toEqual({ type: 'kill-line' });
    expect(mapKey({ sequence: 'مرحبا' })).toEqual({ type: 'text', text: 'مرحبا' });
    expect(mapKey({ sequence: '\x1b' })).toBeNull();
  });

  it('recognises Ctrl+C across raw bytes and Arabic keyboard layouts without breaking Arabic paste', () => {
    expect(mapKey({ name: 'c', ctrl: true })).toEqual({ type: 'ctrl-c' });
    expect(mapKey({ name: 'C', ctrl: true })).toEqual({ type: 'ctrl-c' });
    expect(mapKey({ sequence: '\x03' })).toEqual({ type: 'ctrl-c' });
    expect(mapKey({ sequence: '\x03', raw: '\x03', ctrl: true })).toEqual({ type: 'ctrl-c' });
    expect(mapKey({ name: 'ؤ', ctrl: true })).toEqual({ type: 'ctrl-c' });
    expect(mapKey({ name: 'ء', ctrl: true })).toEqual({ type: 'ctrl-c' });
    expect(mapKey({ name: 'ج', ctrl: true, baseCode: 99 })).toEqual({ type: 'ctrl-c' });
    expect(mapKey({ name: 'c', ctrl: true, sequence: 'c' })).toEqual({ type: 'ctrl-c' });
    expect(mapKey({ name: 'c', ctrl: true, shift: true })).toBeNull();
    expect(mapKey({ sequence: '\x03', shift: true })).toBeNull();
    expect(mapKey({ sequence: 'مرحبا كيف الحال' })).toEqual({
      type: 'text',
      text: 'مرحبا كيف الحال',
    });
    expect(mapKey({ type: 'paste', text: 'مرحبا' } as never)).toBeNull();
    let arabic = createEditor();
    arabic = applyEditorAction(arabic, { type: 'text', text: 'مرحبا' });
    arabic = applyEditorAction(arabic, { type: 'paste', text: ' كيف الحال' });
    expect(arabic.input.text).toBe('مرحبا كيف الحال');
  });

  it('supports multi-line editing, word ops, kill line, selection and undo/redo', () => {
    let ed = createEditor('hello world\nsecond line');
    ed = applyEditorAction(ed, { type: 'end' });
    expect(ed.input.cursor).toBe(ed.input.text.length);
    ed = applyEditorAction(ed, { type: 'home' });
    expect(ed.input.cursor).toBe(0);
    ed = applyEditorAction(ed, { type: 'word-right' });
    expect(ed.input.cursor).toBe(5);
    ed = applyEditorAction(ed, { type: 'word-right' });
    expect(ed.input.cursor).toBe(11);
    ed = applyEditorAction(ed, { type: 'kill-line' });
    expect(ed.input.text).toBe('hello worldsecond line');
    ed = applyEditorAction(ed, { type: 'undo' });
    expect(ed.input.text).toBe('hello world\nsecond line');
    ed = applyEditorAction(ed, { type: 'end' });
    ed = applyEditorAction(ed, { type: 'kill-word-backward' });
    expect(ed.input.text).toBe('hello world\nsecond ');
    ed = applyEditorAction(ed, { type: 'undo' });
    expect(ed.input.text).toBe('hello world\nsecond line');
    ed = applyEditorAction(ed, { type: 'redo' });
    expect(ed.input.text).toBe('hello world\nsecond ');
    ed = applyEditorAction(ed, { type: 'home' });
    ed = applyEditorAction(ed, { type: 'select-right' });
    ed = applyEditorAction(ed, { type: 'select-right' });
    expect(hasSelection(ed)).toBe(true);
    expect(selectedText(ed)).toBe('he');
    ed = applyEditorAction(ed, { type: 'text', text: 'HE' });
    expect(ed.input.text).toBe('HEllo world\nsecond ');
    expect(hasSelection(ed)).toBe(false);
    ed = applyEditorAction(ed, { type: 'newline' });
    expect(ed.input.text).toContain('HE\nllo');
    ed = applyEditorAction(ed, { type: 'backspace' });
    expect(ed.input.text).toBe('HEllo world\nsecond ');
    ed = applyEditorAction(ed, { type: 'delete' });
    expect(ed.input.text).toBe('HElo world\nsecond ');
  });

  it('creates paste chips and expands them for outgoing text', () => {
    const long = Array.from({ length: 5 }, (_, i) => `line ${i}`).join('\n');
    const input = insertPaste({ text: '', cursor: 0 }, long);
    expect(input.text).toContain('[Pasted text #1 +4 lines]');
    const prepared = prepareInputText(input);
    expect(prepared.outgoing).toBe(long);
    expect(prepared.visibleText).toBe(long);
  });

  it('tracks mentions and real slash palette matches', () => {
    const input = insertMention({ text: 'see @sr', cursor: 7 }, 4, 7, 'src/app.ts');
    expect(input.text).toBe('see @src/app.ts');
    const matches = paletteMatches('/sess');
    expect(matches[0]?.name).toBe('sessions');
    expect(paletteSelectedSpec('/', 0)?.name).toBe('help');
    expect(paletteMatches('/context').some((m) => m.name === 'context')).toBe(false);
    expect(paletteMatches('hello')).toEqual([]);
  });

  it('enforces approval shortcut safety (empty draft + single-char only)', () => {
    expect(approvalShortcutDecision({ type: 'text', text: 'y' }, true)).toBe('once');
    expect(approvalShortcutDecision({ type: 'text', text: 'A' }, true)).toBe('always');
    expect(approvalShortcutDecision({ type: 'text', text: 'n' }, true)).toBe('deny');
    expect(approvalShortcutDecision({ type: 'text', text: 'd' }, true)).toBe('deny');
    expect(approvalShortcutDecision({ type: 'text', text: 'yes' }, true)).toBeNull();
    expect(approvalShortcutDecision({ type: 'text', text: 'y' }, false)).toBeNull();
    expect(approvalShortcutDecision({ type: 'paste', text: 'y' }, true)).toBeNull();
    expect(approvalShortcutDecision({ type: 'enter' }, true)).toBeNull();
  });

  it('routes enter/tab to submit, steer or queue', () => {
    expect(routeSubmit(false, false)).toBe('submit');
    expect(routeSubmit(false, true)).toBe('submit');
    expect(routeSubmit(true, false)).toBe('steer');
    expect(routeSubmit(true, true)).toBe('queue');
  });
});
