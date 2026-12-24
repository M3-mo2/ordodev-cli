import React, { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { Box, Static, Text, renderEngine2 } from '../src/ui2/components.js';
import { ensureYoga } from '../src/ui2/layout.js';
import { FakeTerminal, parseScreen } from './helpers/fakeTerminal.js';

function wait(ms = 20): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('engine2 inline Static commits and sticky scroll region', () => {
  it('commits Static items once above the dynamic area and never repaints them', async () => {
    await ensureYoga();
    const term = new FakeTerminal({ columns: 40, rows: 10, isTTY: true });
    let addItem: (text: string) => void = () => undefined;
    function Demo() {
      const [items, setItems] = useState<{ key: string }[]>([{ key: 'one' }]);
      addItem = (key) => setItems((current) => [...current, { key }]);
      return (
        <Box flexDirection="column" width={40}>
          <Static items={items}>
            {(item) => (
              <Box key={item.key} paddingX={1}>
                <Text>STATIC_{item.key.toUpperCase()}</Text>
              </Box>
            )}
          </Static>
          <Box paddingX={1}><Text>DYNAMIC</Text></Box>
        </Box>
      );
    }
    const instance = renderEngine2(<Demo />, {
      stdout: term,
      env: { TERM: 'xterm-256color', ORDODEV_SYNC_OUTPUT: '0' },
      columns: 40,
      rows: 10,
      mode: 'inline',
      sticky: false,
    });
    let screen = parseScreen(term.rawWrites, 40, 10).join('\n');
    expect(screen).toContain('STATIC_ONE');
    expect(screen).toContain('DYNAMIC');
    expect(screen.indexOf('STATIC_ONE')).toBeGreaterThanOrEqual(0);
    const writesBefore = term.rawWrites.length;
    addItem('two');
    await wait(15);
    instance.flush();
    const after = term.rawWrites.slice(writesBefore).join('');
    expect(after).toContain('STATIC_TWO');
    expect(after).not.toContain('STATIC_ONE');
    screen = parseScreen(term.rawWrites, 40, 10).join('\n');
    expect(screen.match(/STATIC_ONE/g)?.length ?? 0).toBe(1);
    expect(screen.match(/STATIC_TWO/g)?.length ?? 0).toBe(1);
    // Re-render with no new static items writes nothing for the static block.
    addItem('three');
    await wait(15);
    instance.flush();
    const afterAll = parseScreen(term.rawWrites, 40, 10).join('\n');
    expect(afterAll.match(/STATIC_ONE/g)?.length ?? 0).toBe(1);
    expect(afterAll.match(/STATIC_TWO/g)?.length ?? 0).toBe(1);
    expect(afterAll.match(/STATIC_THREE/g)?.length ?? 0).toBe(1);
    instance.unmount();
  });

  it('enters DECSTBM sticky footer region, commits static scrollback, and restores on unmount', async () => {
    await ensureYoga();
    const term = new FakeTerminal({ columns: 50, rows: 12, isTTY: true });
    let addStatic: (text: string) => void = () => undefined;
    function Demo() {
      const [lines, setLines] = useState<string[]>(['first']);
      addStatic = (line) => setLines((current) => [...current, line]);
      return (
        <Box flexDirection="column" width={50}>
          <Static items={lines}>
            {(line, index) => (
              <Box key={index} paddingX={1}><Text>SCROLL_{line}</Text></Box>
            )}
          </Static>
          <Box paddingX={1} height={4} borderStyle="single"><Text>FOOTER</Text></Box>
        </Box>
      );
    }
    const instance = renderEngine2(<Demo />, {
      stdout: term,
      env: { TERM: 'xterm-256color', ORDODEV_STICKY: '1', ORDODEV_SYNC_OUTPUT: '0' },
      columns: 50,
      rows: 12,
      mode: 'inline',
      sticky: true,
    });
    const raw = term.raw;
    expect(raw).toMatch(/\x1b\[1;8r/);
    expect(raw).toContain('\x1b[?25l');
    expect(raw).toContain('\x1b[?7l');
    expect(term.allText()).toContain('SCROLL_first');
    expect(term.text()).toContain('FOOTER');
    addStatic('second');
    await wait(15);
    instance.flush();
    expect(term.allText()).toContain('SCROLL_second');
    expect(term.allText().split('SCROLL_first').length - 1).toBe(1);
    instance.unmount();
    const tail = term.rawWrites.slice(-4).join('');
    expect(tail).toContain('\x1b[r');
    expect(tail).toContain('\x1b[?25h');
    expect(tail).toContain('\x1b[?7h');
  });

  it('falls back to compact inline output when sticky is disabled or TERM is dumb', async () => {
    await ensureYoga();
    for (const env of [
      { TERM: 'dumb', ORDODEV_SYNC_OUTPUT: '0' },
      { TERM: 'xterm-256color', ORDODEV_STICKY: '0', ORDODEV_SYNC_OUTPUT: '0' },
    ]) {
      const term = new FakeTerminal({ columns: 30, rows: 6, isTTY: true });
      const instance = renderEngine2(
        <Box width={30}><Text>compact</Text></Box>,
        { stdout: term, env, columns: 30, rows: 6, mode: 'inline', sticky: undefined },
      );
      expect(term.raw).not.toMatch(/\x1b\[1;\d+r/);
      expect(parseScreen(term.rawWrites, 30, 6).join('\n')).toContain('compact');
      instance.unmount();
    }
  });
});

describe('engine2 alt-screen fullscreen mode', () => {
  it('enters and leaves the alternate screen cleanly, hiding/restoring the cursor', async () => {
    await ensureYoga();
    const term = new FakeTerminal({ columns: 40, rows: 8, isTTY: true });
    const instance = renderEngine2(
      <Box flexDirection="column" width={40} height={8}>
        <Box><Text>FULL_TOP</Text></Box>
        <Box flexGrow={1}><Text>FULL_BODY</Text></Box>
        <Box><Text>FULL_STATUS</Text></Box>
      </Box>,
      {
        stdout: term,
        env: { TERM: 'xterm-256color', ORDODEV_FULLSCREEN: '1', ORDODEV_SYNC_OUTPUT: '0' },
        columns: 40,
        rows: 8,
        mode: 'fullscreen',
      },
    );
    expect(term.emu.altScreen).toBe(true);
    expect(term.emu.cursorVisible).toBe(false);
    expect(term.raw).toContain('\x1b[?1049h');
    const screen = parseScreen(term.rawWrites, 40, 8).join('\n');
    expect(screen).toContain('FULL_TOP');
    expect(screen).toContain('FULL_BODY');
    expect(screen).toContain('FULL_STATUS');
    instance.unmount();
    expect(term.emu.altScreen).toBe(false);
    expect(term.emu.cursorVisible).toBe(true);
    expect(term.emu.autowrap).toBe(true);
    expect(term.raw).toContain('\x1b[?1049l');
  });
});

describe('engine2 resize storm invariants', () => {
  it('re-layouts across 120x40 -> 40x20 -> 30x12 -> 20x4 and rotation without duplicates or invalid cursor', async () => {
    await ensureYoga();
    const term = new FakeTerminal({ columns: 120, rows: 40, isTTY: true });
    const instance = renderEngine2(
      <Box flexDirection="column" width="100%">
        <Box borderStyle="round" paddingX={1}><Text>RESIZE_HEADER</Text></Box>
        <Box flexDirection="column">
          {Array.from({ length: 6 }, (_, index) => (
            <Text key={index}>LINE_{index}</Text>
          ))}
        </Box>
        <Box><Text>RESIZE_FOOTER</Text></Box>
      </Box>,
      {
        stdout: term,
        env: { TERM: 'xterm-256color', ORDODEV_STICKY: '1', ORDODEV_SYNC_OUTPUT: '0' },
        columns: 120,
        rows: 40,
        mode: 'inline',
        sticky: true,
      },
    );
    const sizes: Array<[number, number]> = [
      [40, 20],
      [30, 12],
      [20, 4],
      [40, 20],
      [120, 40],
    ];
    for (const [cols, rows] of sizes) {
      term.resize(cols, rows);
      await wait(20);
      instance.flush();
      const screen = parseScreen(term.rawWrites, term.columns, term.rows).join('\n');
      expect(screen).toContain('RESIZE_FOOTER');
      if (rows >= 12) expect(screen).toContain('RESIZE_HEADER');
      // no duplicated identical rows in the current viewport
      const lines = parseScreen(term.rawWrites, term.columns, term.rows).filter((line) => line.trim() !== '');
      const footerCount = lines.filter((line) => line.includes('RESIZE_FOOTER')).length;
      expect(footerCount).toBeLessThanOrEqual(1);
      expect(term.emu.cursorRow).toBeGreaterThanOrEqual(0);
      expect(term.emu.cursorRow).toBeLessThan(term.rows);
      expect(term.emu.cursorCol).toBeGreaterThanOrEqual(0);
      expect(term.emu.cursorCol).toBeLessThan(term.columns);
    }
    instance.unmount();
  });
});
