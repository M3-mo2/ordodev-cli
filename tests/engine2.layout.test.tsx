import React from 'react';
import { describe, expect, it } from 'vitest';
import { Box, Text, renderEngine2 } from '../src/ui2/components.js';
import { ensureYoga, getYogaLoadError } from '../src/ui2/layout.js';
import { FakeTerminal, parseScreen } from './helpers/fakeTerminal.js';

describe('engine2 layout', () => {
  it('lays out flex rows/columns/grow/percent/gap/borders/padding', async () => {
    await ensureYoga();
    expect(getYogaLoadError()).toBeNull();
    const term = new FakeTerminal({ columns: 40, rows: 8, isTTY: false });
    const instance = renderEngine2(
      <Box flexDirection="column" width={40}>
        <Box flexDirection="row" gap={1} paddingX={1} borderStyle="round">
          <Text color="red">left</Text>
          <Text color="green">right</Text>
        </Box>
        <Box flexDirection="row" width="100%" justifyContent="space-between" paddingX={1}>
          <Text>A</Text>
          <Text>B</Text>
        </Box>
        <Box flexDirection="row" width={20}><Box flexGrow={1}><Text>grow</Text></Box><Box width={4}><Text>tail</Text></Box></Box>
      </Box>,
      { stdout: term, env: { ORDODEV_SYNC_OUTPUT: '0' }, columns: 40, rows: 8, mode: 'inline', sticky: false, colorDepth: '16' },
    );
    const rows = parseScreen(term.rawWrites, 40, 8);
    expect(rows[0]).toContain('╭───────');
    expect(rows[0]).toContain('╮');
    expect(rows[1]).toContain('│ left right');
    expect(rows[1]).toContain('│');
    expect(rows[2]).toContain('╰');
    expect(rows[3]).toContain('A');
    expect(rows[3]).toContain('B');
    expect((rows[3] ?? '').indexOf('B')).toBeGreaterThan(30);
    expect(rows[4]).toContain('grow');
    expect(rows[4]).toContain('tail');
    instance.unmount();
  });

  it('supports hide/display none, absolute positioning and overflow hidden', async () => {
    await ensureYoga();
    const term = new FakeTerminal({ columns: 30, rows: 6, isTTY: false });
    const instance = renderEngine2(
      <Box width={30} height={6} flexDirection="column">
        <Box display="none"><Text>hidden</Text></Box>
        <Box height={2}><Text>visible</Text></Box>
        <Box position="absolute" left={5} top={3}><Text>abs</Text></Box>
        <Box width={3} overflow="hidden"><Text>clipme</Text></Box>
      </Box>,
      { stdout: term, env: { ORDODEV_SYNC_OUTPUT: '0' }, columns: 30, rows: 6, mode: 'inline', sticky: false, colorDepth: 'none' },
    );
    const text = parseScreen(term.rawWrites, 30, 6).join('\n');
    expect(text).toContain('visible');
    expect(text).not.toContain('hidden');
    expect(text).toContain('abs');
    expect(text).toContain('cli');
    expect(text).not.toContain('clipme');
    instance.unmount();
  });
});
