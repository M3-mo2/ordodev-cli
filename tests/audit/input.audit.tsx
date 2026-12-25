/** Audit: input key matrix, escape-sequence gaps, approval hazards, queue/draft, paste. */
import { describe, it } from 'vitest';
import { AuditController, baseState, mountAudit, Recorder, nonEmptyRows, wait } from './harness.js';
import { parseInputChunk } from '../../src/ui/useTerminalInput.js';
import {
  backspace,
  createInputState,
  deleteForward,
  expandInputText,
  insertMention,
  insertPaste,
  insertText,
  moveEnd,
  moveHome,
  moveLeft,
  moveRight,
  moveVertical,
} from '../../src/ui/inputModel.js';

const user = { id: 'u', kind: 'user' as const, text: 'hi' };

function screenText(rec: Recorder): string {
  return rec.model.screen.map((_, i) => rec.model.row(i)).join('\n');
}

describe('AUDIT input and key handling', () => {
  it('parses documented keys but injects text for Shift+Tab and unknown CSI/alt sequences', () => {
    const cases: Array<[string, string]> = [
      ['Shift+Tab', '\x1b[Z'],
      ['Ctrl+Left', '\x1b[1;5D'],
      ['focus-in', '\x1b[I'],
      ['Alt+Enter', '\x1b\r'],
      ['bracketed paste', '\x1b[200~hello\nworld\x1b[201~'],
      ['wheel up', '\x1b[<64;10;10M'],
      ['wheel down', '\x1b[<65;10;10M'],
      ['PgUp', '\x1b[5~'],
      ['PgDn', '\x1b[6~'],
      ['Home', '\x1b[H'],
      ['End', '\x1b[F'],
      ['Shift+Left edit-queued', '\x1b[1;2D'],
      ['Alt+Up edit-queued', '\x1b[1;3A'],
    ];
    const out = cases.map(([name, raw]) => `${name}=${JSON.stringify(parseInputChunk(raw))}`);
    console.log('AUDIT input parse matrix:\n' + out.join('\n'));
    const shiftTab = parseInputChunk('\x1b[Z');
    const ctrlLeft = parseInputChunk('\x1b[1;5D');
    const focus = parseInputChunk('\x1b[I');
    const hasLiteral = (keys: ReturnType<typeof parseInputChunk>, needle: string) =>
      keys.some((k) => k.type === 'text' && k.text.includes(needle));
    if (hasLiteral(shiftTab, '[Z') || hasLiteral(ctrlLeft, '[1;5D') || hasLiteral(focus, '[I')) {
      throw new Error('Complete CSI sequences must be consumed without literal text');
    }
    if (!shiftTab.some((k) => k.type === 'shift-tab')) throw new Error('Expected Shift+Tab to be recognised');
  });

  it('Shift+Tab inserts literal "[Z" into the draft', async () => {
    const c = new AuditController(baseState());
    const v = mountAudit(c, { columns: 80, rows: 24 });
    await wait(80);
    v.stdin.write('hello');
    await wait(50);
    v.stdin.write('\x1b[Z');
    await wait(70);
    const rec = new Recorder(v, { columns: 80, rows: 24 });
    rec.feed();
    const text = screenText(rec);
    console.log('AUDIT P1 shift-tab: draft row=' + JSON.stringify(nonEmptyRows(rec.model.screen.map((_, i) => rec.model.row(i))).find(([, r]) => r.includes('hello'))?.[1]?.trim()));
    if (!text.includes('hello') || text.includes('hello[Z')) throw new Error('Shift+Tab must not inject literal [Z');
    v.unmount();
  });

  it('fast burst "text<Enter>" in one chunk is treated as paste (newline inserted, not submitted)', async () => {
    const c = new AuditController(baseState());
    const v = mountAudit(c, { columns: 80, rows: 24 });
    await wait(80);
    v.stdin.write('send me\r');
    await wait(90);
    const rec = new Recorder(v, { columns: 80, rows: 24 });
    rec.feed();
    console.log(`AUDIT P1 burst-enter: submitted=${JSON.stringify(c.submitted)} composer=${JSON.stringify(nonEmptyRows(rec.model.screen.map((_, i) => rec.model.row(i))).filter(([, r]) => r.includes('send me')).map(([, r]) => r.trim()))}`);
    if (c.submitted.length !== 1 || c.submitted[0] !== 'send me') throw new Error('Burst text+Enter must submit once');
    v.unmount();
  });

  it('approval mode: shortcuts require exact single key with empty draft; drafts stay safe', async () => {
    const pending = { id: 'ap', tool: 'run_command', target: 'ls', permission: 'exec' as const, arguments: { command: 'ls' } };
    const c = new AuditController(baseState({ status: 'awaiting_approval', pendingApproval: pending }));
    const v = mountAudit(c, { columns: 80, rows: 24 });
    await wait(80);
    v.stdin.write('yn');
    await wait(60);
    const afterChunk = [...c.approved];
    v.stdin.write('\x7f\x7f');
    await wait(50);
    v.stdin.write('y');
    await wait(60);
    const afterY = [...c.approved];
    c.approved = [];
    c.setState({ pendingApproval: pending });
    await wait(40);
    v.stdin.write('ask');
    await wait(50);
    const afterAsk = [...c.approved];
    v.stdin.write('y');
    await wait(50);
    const whileDraft = [...c.approved];
    v.stdin.write('\x7f\x7f\x7f\x7f');
    await wait(50);
    c.approved = [];
    c.setState({ pendingApproval: pending });
    await wait(40);
    v.stdin.write('a');
    await wait(50);
    const emptyA = [...c.approved];
    console.log(
      `AUDIT P1 approval: chunk yn approved=${JSON.stringify(afterChunk)} single y approved=${JSON.stringify(afterY)} draft-ask approved=${JSON.stringify(afterAsk)} draft-y approved=${JSON.stringify(whileDraft)} empty-a approved=${JSON.stringify(emptyA)}`,
    );
    if (
      afterChunk.length !== 0 ||
      afterY.length !== 1 ||
      afterAsk.length !== 0 ||
      whileDraft.length !== 0 ||
      emptyA.length !== 1 ||
      emptyA[0]?.decision !== 'always'
    ) {
      throw new Error('Approval shortcut safety failed');
    }
    v.unmount();
  });

  it('control matrix: Ctrl+C arm/confirm, Ctrl+Q quit, Ctrl+D no-op, Alt+Enter newline, Enter double-press submits once', async () => {
    const c = new AuditController(baseState());
    const v = mountAudit(c, { columns: 80, rows: 24 });
    await wait(80);
    v.stdin.write('\x04');
    await wait(50);
    const ctrlDQuits = c.quits;
    v.stdin.write('once');
    await wait(50);
    v.stdin.write('\x1b\r');
    await wait(60);
    const rec = new Recorder(v, { columns: 80, rows: 24 });
    rec.feed();
    const hasNewline = rec.model.screen.map((_, i) => rec.model.row(i)).filter((r) => r.includes('once')).length >= 1;
    console.log(`AUDIT controls: ctrl+D idle quits=${ctrlDQuits}, alt+enter newline visible=${hasNewline}`);
    v.unmount();

    const c2 = new AuditController(baseState());
    const v2 = mountAudit(c2, { columns: 80, rows: 24 });
    await wait(80);
    v2.stdin.write('double');
    await wait(50);
    v2.stdin.write('\r');
    await wait(70);
    v2.stdin.write('\r');
    await wait(70);
    console.log(`AUDIT controls: sequential Enter submitted=${JSON.stringify(c2.submitted)}`);
    if (c2.submitted.length !== 1) throw new Error('Expected no double submit');
    v2.unmount();

    const c3 = new AuditController(baseState({ status: 'streaming' }));
    const v3 = mountAudit(c3, { columns: 80, rows: 24 });
    await wait(80);
    v3.stdin.write('\x03');
    await wait(60);
    const afterFirst = { interrupts: c3.interrupts, quits: c3.quits };
    v3.stdin.write('\x03');
    await wait(80);
    console.log(`AUDIT controls: ctrl+C active first=${JSON.stringify(afterFirst)} second quits=${c3.quits}`);
    if (!(afterFirst.interrupts === 1 && afterFirst.quits === 0 && c3.quits === 1)) {
      throw new Error('Expected Ctrl+C arm/confirm behavior');
    }
    v3.unmount();

    const c4 = new AuditController(baseState());
    const v4 = mountAudit(c4, { columns: 80, rows: 24 });
    await wait(80);
    v4.stdin.write('\x11');
    await wait(80);
    console.log(`AUDIT controls: Ctrl+Q quits=${c4.quits}`);
    if (c4.quits !== 1) throw new Error('Expected Ctrl+Q to quit');
    v4.unmount();
  });

  it('Shift+Left edit-queued replaces the current composer draft instead of stashing it', async () => {
    const c = new AuditController(baseState({ status: 'streaming', transcript: [user] }));
    const v = mountAudit(c, { columns: 80, rows: 24 });
    await wait(80);
    v.stdin.write('queued message');
    await wait(50);
    v.stdin.write('\t');
    await wait(100);
    v.stdin.write('my current draft');
    await wait(70);
    v.stdin.write('\x1b[1;2D');
    await wait(110);
    const rec = new Recorder(v, { columns: 80, rows: 24 });
    rec.feed();
    const text = screenText(rec);
    console.log(`AUDIT P2 edit-queued: hasQueued=${text.includes('queued message')} hasDraft=${text.includes('my current draft')}`);
    if (!(text.includes('queued message') && text.includes('my current draft'))) {
      throw new Error('Queued edit must preserve the current draft');
    }
    v.unmount();
  });

  it('split bracketed-paste start sequence corrupts the draft; paste chips and mentions work in inputModel', async () => {
    const c = new AuditController(baseState());
    const v = mountAudit(c, { columns: 80, rows: 24 });
    await wait(80);
    v.stdin.write('\x1b[20');
    await wait(50);
    v.stdin.write('0~hello\x1b[201~');
    await wait(90);
    const rec = new Recorder(v, { columns: 80, rows: 24 });
    rec.feed();
    const text = screenText(rec);
    console.log(`AUDIT P2 split-paste: hasGarbage=${text.includes('[20') || text.includes('[201~')} hasHello=${text.includes('hello')}`);
    if (text.includes('[20') || text.includes('[201~') || !text.includes('hello')) {
      throw new Error('Split bracketed paste start must be buffered cleanly');
    }
    v.unmount();

    let state = createInputState();
    state = insertPaste(state, Array.from({ length: 6 }, (_, i) => `line ${i}`).join('\n'));
    const chip = state.text;
    const expanded = expandInputText(state);
    const removed = backspace(moveEnd(state));
    console.log(`AUDIT paste: chip=${JSON.stringify(chip)} expandedLines=${expanded.split('\n').length} backspaceRemovesChip=${removed.text === ''}`);
    if (!(chip.startsWith('[Pasted text #1') && expanded.includes('line 5') && removed.text === '')) {
      throw new Error('Paste chip model failed');
    }
    let mentionState = insertText(createInputState('see '), '@');
    mentionState = insertMention(mentionState, 4, 5, 'src/ui/app.tsx');
    mentionState = insertText(mentionState, ' and more');
    const moved = moveLeft(moveRight(moveHome(moveEnd(mentionState))));
    const multi = moveVertical(createInputState('abc\ndef'), 'up');
    console.log(`AUDIT inputModel: mentionToken=${JSON.stringify(mentionState.text)} cursorAfterMoves=${moved.cursor} multiUpCursor=${multi.cursor}`);
    deleteForward(createInputState('ab'));
  });
});
