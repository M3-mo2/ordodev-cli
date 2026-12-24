import React, { useState } from 'react';
import { describe, expect, it } from 'vitest';
import {
  createDiffState,
  createScreenPools,
  ScreenBuffer,
  type DiffState,
} from '../src/ui2/screen.js';
import { Box, Text, renderEngine2 } from '../src/ui2/components.js';
import { ensureYoga } from '../src/ui2/layout.js';
import { resolveSyncOutput } from '../src/ui2/renderer.js';
import { FakeTerminal, parseScreen } from './helpers/fakeTerminal.js';

describe('engine2 packed screen buffer and diff', () => {
  it('stores wide chars with continuation cells and combines marks', () => {
    const pools = createScreenPools();
    const buffer = new ScreenBuffer(10, 2, pools);
    buffer.setCell(0, 0, '漢', 2, 0, 0);
    buffer.setCell(2, 0, 'e\u0301', 1, 0, 0);
    expect(buffer.getCell(0, 0).width).toBe(2);
    expect(buffer.getCell(1, 0).width).toBe(0);
    expect(buffer.getCell(2, 0).text).toBe('e\u0301');
    expect(buffer.rowText(0)).toBe('漢e\u0301');
  });

  it('emits only changed cells, uses erase sequences and caches style transitions', () => {
    const pools = createScreenPools();
    const prev = new ScreenBuffer(20, 3, pools);
    const next = new ScreenBuffer(20, 3, pools);
    const state: DiffState = createDiffState();
    for (let col = 0; col < 20; col += 1) {
      prev.setCell(col, 0, 'a', 1, 0, 0);
      next.setCell(col, 0, 'a', 1, 0, 0);
    }
    next.setCell(5, 0, 'X', 1, 0, 0);
    next.front.set(prev.back);
    const diff = next.diff({ state, depth: '16' });
    expect(diff.changedRows).toBe(1);
    expect(diff.changedCells).toBe(1);
    expect(diff.output).toContain('X');
    expect(diff.output).not.toContain('aaaa');
    expect(diff.output.length).toBeLessThan(40);

    // Erasing a blank suffix uses EL instead of spaces.
    const eraseNext = new ScreenBuffer(20, 3, pools);
    for (let col = 0; col < 20; col += 1) eraseNext.setCell(col, 0, 'b', 1, 0, 0);
    for (let col = 0; col < 20; col += 1) eraseNext.setCell(col, 0, 'b', 1, 0, 0);
    const erasePrev = new ScreenBuffer(20, 3, pools);
    for (let col = 0; col < 20; col += 1) erasePrev.setCell(col, 0, 'b', 1, 0, 0);
    const erased = new ScreenBuffer(20, 3, pools);
    erased.setCell(0, 0, 'b', 1, 0, 0);
    erased.front.set(erasePrev.back);
    const eraseDiff = erased.diff({ state: createDiffState(), depth: '16', rowOffset: 0 });
    expect(eraseDiff.output).toMatch(/\x1b\[K|\x1b\[2K|\x1b\[\d+X/);
    void eraseNext;
    void erasePrev;

    // Style transitions are only emitted when the style changes.
    const stylePools = createScreenPools();
    const styled = new ScreenBuffer(6, 1, stylePools);
    const red = stylePools.styles.intern({ color: 'red' });
    const blue = stylePools.styles.intern({ color: 'blue' });
    styled.setCell(0, 0, 'a', 1, red, 0);
    styled.setCell(1, 0, 'b', 1, red, 0);
    styled.setCell(2, 0, 'c', 1, red, 0);
    styled.setCell(3, 0, 'd', 1, blue, 0);
    styled.setCell(4, 0, 'e', 1, blue, 0);
    const styledDiff = styled.diff({ state: createDiffState(), depth: '16', forceFull: true, fullClear: false });
    expect(styledDiff.output.match(/\[0;[0-9;]*m/g)?.length).toBe(2);
  });
});

describe('engine2 renderer diff, sync output and fps', () => {
  it('writes a small diff for a one-line change (<200 bytes) and sync-wraps frames when supported', async () => {
    await ensureYoga();
    const term = new FakeTerminal({ columns: 60, rows: 10, isTTY: true });
    let setText: (value: string) => void = () => undefined;
    function Demo() {
      const [value, set] = useState('hello world');
      setText = set;
      return (
        <Box flexDirection="column">
          <Text color="cyan">{value}</Text>
          <Text>static line</Text>
        </Box>
      );
    }
    const instance = renderEngine2(<Demo />, {
      stdout: term,
      env: { TERM: 'xterm-256color', ORDODEV_SYNC_OUTPUT: '1' },
      columns: 60,
      rows: 10,
      mode: 'inline',
      sticky: false,
    });
    expect(term.raw).toContain('\x1b[?2026h');
    expect(term.raw).toContain('\x1b[?2026l');
    const before = term.chunks.length;
    setText('hello THERE');
    await new Promise((resolve) => setTimeout(resolve, 5));
    instance.flush();
    const delta = term.bytesSince(before);
    const deltaWrites = term.rowsSince(before).join('');
    expect(delta).toBeLessThan(200);
    expect(deltaWrites).toContain('THERE');
    expect(deltaWrites).not.toContain('static line');
    expect(parseScreen(term.rawWrites, 60, 10)[0]).toContain('hello THERE');
    instance.unmount();

    expect(resolveSyncOutput({ env: { TERM: 'dumb' } })).toBe(false);
    expect(resolveSyncOutput({ env: { ORDODEV_SYNC_OUTPUT: '1', TERM: 'dumb' } })).toBe(true);
    expect(resolveSyncOutput({ env: { ORDODEV_SYNC_OUTPUT: '0', TERM: 'xterm-256color' } })).toBe(false);
    expect(resolveSyncOutput({ env: { TERM: 'xterm-256color' } })).toBe(true);
    expect(resolveSyncOutput({ env: { TERM: 'dumb', COLORTERM: 'truecolor' } })).toBe(false);

    const plain = new FakeTerminal({ columns: 30, rows: 5, isTTY: true });
    const plainInstance = renderEngine2(<Box><Text>no sync</Text></Box>, {
      stdout: plain,
      env: { TERM: 'dumb', ORDODEV_SYNC_OUTPUT: '0' },
      columns: 30,
      rows: 5,
      mode: 'inline',
      sticky: false,
    });
    expect(plain.raw).not.toContain('\x1b[?2026h');
    plainInstance.unmount();
  });

  it('coalesces rapid updates at ~60fps', async () => {
    await ensureYoga();
    const term = new FakeTerminal({ columns: 40, rows: 6, isTTY: false });
    let setValue: (value: number) => void = () => undefined;
    function Counter() {
      const [value, set] = useState(0);
      setValue = set;
      return <Box><Text>value {value}</Text></Box>;
    }
    const instance = renderEngine2(<Counter />, {
      stdout: term,
      env: { ORDODEV_SYNC_OUTPUT: '0' },
      columns: 40,
      rows: 6,
      mode: 'inline',
      sticky: false,
    });
    const startFrames = instance.engine.getStats().frames;
    for (let i = 1; i <= 40; i += 1) {
      setValue(i);
      await Promise.resolve();
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
    const painted = instance.engine.getStats().frames - startFrames;
    // 40 synchronous updates must not produce 40 frames.
    expect(painted).toBeLessThan(10);
    expect(parseScreen(term.rawWrites, 40, 6).join('\n')).toContain('value 40');
    instance.unmount();
  });
});
