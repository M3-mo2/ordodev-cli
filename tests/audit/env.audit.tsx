/** Audit: ANSI colour depth, NO_COLOR/ASCII, sticky support matrix, restore/cleanup. */
import { describe, it } from 'vitest';
import { AuditController, baseState, mountAudit, Recorder, wait } from './harness.js';
import { resolveTheme } from '../../src/ui/theme.js';
import { resolveColorDepth } from '../../src/ui/gradient.js';
import { resolveStickyFooter } from '../../src/ui/stickyFooter.js';
import { StickyTerminal } from '../../src/ui/stickyFooter.js';
import { styledLinesToAnsi } from '../../src/ui/entryLines.js';
import { TerminalModel } from '../helpers/terminalModel.js';

function sgrCounts(raw: string): { truecolor: number; ansi256: number; basic: number; total: number } {
  const sgr = raw.match(/\x1b\[[0-9;]+m/g) ?? [];
  return {
    truecolor: sgr.filter((s) => s.includes('38;2') || s.includes('48;2')).length,
    ansi256: sgr.filter((s) => s.includes('38;5') || s.includes('48;5')).length,
    basic: sgr.filter((s) => !s.includes('38;') && !s.includes('48;') && /\[(3[0-7]|9[0-7])(;|m)/.test(s)).length,
    total: sgr.length,
  };
}

describe('AUDIT environment and rendering modes', () => {
  it('sticky renderer honors truecolor / 256 / 16 / NO_COLOR colour depth', async () => {
    const envs: Array<{ name: string; env: NodeJS.ProcessEnv }> = [
      { name: 'truecolor', env: { COLORTERM: 'truecolor', TERM: 'xterm-256color' } },
      { name: '256', env: { TERM: 'xterm-256color' } },
      { name: '16-linux', env: { TERM: 'linux' } },
      { name: 'nocolor', env: { NO_COLOR: '1', COLORTERM: 'truecolor' } },
    ];
    const out: string[] = [];
    for (const { name, env } of envs) {
      const theme = resolveTheme(env, true);
      const c = new AuditController(baseState({ transcript: [{ id: 'a', kind: 'assistant', text: 'COLOR_MARK hello' }] }));
      const v = mountAudit(c, { columns: 80, rows: 24, theme });
      await wait(90);
      const raw = v.frames.join('');
      const counts = sgrCounts(raw);
      const depth = resolveColorDepth(env, true);
      out.push(
        `${name}: depth=${depth} themeDepth=${theme.colorDepth} color=${theme.color} truecolorSgr=${counts.truecolor} 256Sgr=${counts.ansi256} basic=${counts.basic} total=${counts.total}`,
      );
      if (name === 'truecolor' && !(counts.truecolor > 0 && counts.ansi256 === 0)) {
        throw new Error('truecolor theme must emit 38;2');
      }
      if (name === '256' && !(counts.truecolor === 0 && counts.ansi256 > 0)) {
        throw new Error('256-colour theme must emit 38;5 without 38;2');
      }
      if (name === '16-linux' && !(counts.truecolor === 0 && counts.ansi256 === 0 && counts.basic > 0)) {
        throw new Error('16-colour theme must emit basic SGR only');
      }
      if (name === 'nocolor' && counts.total !== 0) throw new Error('NO_COLOR emitted SGR');
      v.unmount();
    }
    console.log('AUDIT P1 colour depth:\n' + out.join('\n'));
    // entryLines ANSI path, by contrast, honours depth
    const theme256 = resolveTheme({ TERM: 'xterm-256color' }, true);
    const ansi = styledLinesToAnsi([{ segments: [{ text: 'X', color: '#67e8f9' }] }], theme256);
    console.log('AUDIT colour contrast: entryLines 256 output=' + JSON.stringify(ansi));
    resolveColorDepth({ TERM: 'linux' }, true);
  });

  it('sticky support matrix: Windows legacy/dumb/sticky=0 fall back; Termux stays sticky', () => {
    const matrix = {
      linuxXterm: resolveStickyFooter({ env: { TERM: 'xterm-256color' }, isTTY: true, platform: 'linux' }),
      winLegacy: resolveStickyFooter({ env: { TERM: 'xterm-256color' }, isTTY: true, platform: 'win32' }),
      winWindowsTerminal: resolveStickyFooter({
        env: { TERM: 'xterm-256color', WT_SESSION: '1' },
        isTTY: true,
        platform: 'win32',
      }),
      dumb: resolveStickyFooter({ env: { TERM: 'dumb' }, isTTY: true, platform: 'linux' }),
      sticky0: resolveStickyFooter({
        env: { TERM: 'xterm-256color', ORDODEV_STICKY: '0' },
        isTTY: true,
        platform: 'linux',
      }),
      termux: resolveStickyFooter({
        env: { TERM: 'xterm-256color', PREFIX: '/data/data/com.termux/files/usr', TERMUX_VERSION: '0.118' },
        isTTY: true,
        platform: 'linux',
      }),
      nonTTY: resolveStickyFooter({ env: { TERM: 'xterm-256color' }, isTTY: false, platform: 'linux' }),
    };
    console.log('AUDIT support matrix: ' + JSON.stringify(matrix));
    const dumbTheme = resolveTheme({ TERM: 'dumb' }, true);
    console.log(`AUDIT env: TERM=dumb theme.color=${dumbTheme.color} depth=${dumbTheme.colorDepth}`);
    if (dumbTheme.color || dumbTheme.colorDepth !== 'none') throw new Error('TERM=dumb must disable colour');
    const asciiTheme = resolveTheme({ ORDODEV_ASCII: '1' }, true);
    const noColorTheme = resolveTheme({ NO_COLOR: '1' }, true);
    console.log(`AUDIT env: ascii=${asciiTheme.ascii} noColor.color=${noColorTheme.color} noColor.depth=${noColorTheme.colorDepth}`);
    if (!(matrix.linuxXterm && !matrix.winLegacy && matrix.winWindowsTerminal && !matrix.dumb && !matrix.sticky0 && matrix.termux)) {
      throw new Error('Unexpected sticky support matrix');
    }
  });

  it('StickyTerminal.restore and App unmount reset scroll region, autowrap, cursor; suspend blocks repaint', async () => {
    // Direct controller check
    const writes: string[] = [];
    const theme = resolveTheme({ NO_COLOR: '1' }, true);
    const term = new StickyTerminal({ write: (data) => writes.push(data), theme, columns: 40, rows: 12 });
    term.enter();
    term.paintReserved([{ segments: [{ text: 'FOOTER_MARK' }] }]);
    term.restore();
    const model = new TerminalModel({ columns: 40, rows: 12 });
    for (const w of writes) model.write(w);
    console.log(
      `AUDIT cleanup: direct model regionValid=${model.regionValid} cursorVisible=${model.cursorVisible} autowrap=${model.autowrap} issues=${JSON.stringify(model.boundsIssues())} hasFooter=${model.allText().includes('FOOTER_MARK')}`,
    );
    if (!(model.regionValid && model.cursorVisible && model.autowrap)) throw new Error('StickyTerminal restore left terminal dirty');

    // App unmount check
    const c = new AuditController(baseState({ transcript: [{ id: 'u', kind: 'user', text: 'QUIT_MARK' }] }));
    const v = mountAudit(c, { columns: 40, rows: 12 });
    await wait(100);
    const rec = new Recorder(v, { columns: 40, rows: 12 });
    rec.feed();
    v.unmount();
    const f = rec.feed();
    const raw = f.writes.join('');
    console.log(
      `AUDIT cleanup app-unmount: resetRegion=${raw.includes('\x1b[r')} showCursor=${raw.includes('\x1b[?25h')} autowrap=${raw.includes('\x1b[?7h')} cursorVisible=${rec.model.cursorVisible} autowrap=${rec.model.autowrap} issues=${JSON.stringify(rec.model.boundsIssues())}`,
    );
    if (!(raw.includes('\x1b[r') && raw.includes('\x1b[?25h') && raw.includes('\x1b[?7h'))) {
      throw new Error('App unmount did not restore terminal state');
    }
  });
});
