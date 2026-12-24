import React from 'react';
import { describe, expect, it } from 'vitest';
import { Box, Link, Text, Transform, renderEngine2 } from '../src/ui2/components.js';
import { ensureYoga } from '../src/ui2/layout.js';
import { FakeTerminal, parseScreen } from './helpers/fakeTerminal.js';
import { displayWidth } from '../src/ui/width.js';
import { layoutStyledRuns } from '../src/ui/textLayout.js';

function renderOnce(element: React.ReactElement, options: { cols?: number; rows?: number; env?: NodeJS.ProcessEnv } = {}) {
  const cols = options.cols ?? 40;
  const rows = options.rows ?? 8;
  const term = new FakeTerminal({ columns: cols, rows, isTTY: true });
  const instance = renderEngine2(element, {
    stdout: term,
    env: { ORDODEV_SYNC_OUTPUT: '0', ...options.env },
    columns: cols,
    rows,
    mode: 'inline',
    sticky: false,
  });
  return { term, instance, rows: parseScreen(term.rawWrites, cols, rows) };
}

describe('engine2 text styles and shaping', () => {
  it('renders 16/256/truecolor colours with SGR transitions and NO_COLOR stripping', async () => {
    await ensureYoga();
    const truecolor = renderOnce(
      <Box flexDirection="column">
        <Text color="#ff0000" backgroundColor="#0000ff" bold>red</Text>
        <Text color="256:123" dim>idx</Text>
        <Text color="green" underline strikethrough>green</Text>
      </Box>,
      { env: { COLORTERM: 'truecolor' } },
    );
    const raw = truecolor.term.raw;
    expect(raw).toContain('38;2;255;0;0');
    expect(raw).toContain('48;2;0;0;255');
    expect(raw).toContain('38;5;123');
    expect(raw).toContain('32');
    expect(raw).toContain('4');
    expect(raw).toContain('9');
    expect(parseScreen(truecolor.term.rawWrites, 40, 8).join('\n')).toContain('red');
    truecolor.instance.unmount();

    const downgraded = renderOnce(
      <Box><Text color="#ff0000">red</Text></Box>,
      { env: { COLORTERM: 'truecolor', ORDODEV_COLOR_DEPTH: '16' } },
    );
    expect(downgraded.term.raw).toMatch(/\[0;(31|91)m/);
    expect(downgraded.term.raw).not.toContain('38;2');
    downgraded.instance.unmount();

    const noColor = renderOnce(
      <Box><Text color="#ff0000" bold backgroundColor="blue">plain</Text></Box>,
      { env: { NO_COLOR: '1' } },
    );
    expect(noColor.term.raw).not.toContain('38;');
    expect(noColor.term.raw).not.toContain('48;');
    expect(noColor.term.raw).not.toContain('[0;1m');
    expect(parseScreen(noColor.term.rawWrites, 40, 8).join('\n')).toContain('plain');
    noColor.instance.unmount();
  });

  it('merges nested Text styles (bold + dim + fg + bg) and applies Transform', async () => {
    await ensureYoga();
    const { term, instance, rows } = renderOnce(
      <Box flexDirection="column">
        <Text color="red" bold>
          outer <Text color="blue" backgroundColor="yellow" italic>inner</Text>
        </Text>
        <Transform transform={(text: string) => text.toUpperCase()}>
          <Text>shout</Text>
        </Transform>
      </Box>,
    );
    const text = rows.join('\n');
    expect(text).toContain('outer inner');
    expect(text).toContain('SHOUT');
    const raw = term.raw;
    expect(raw).toContain('[0;1;');
    expect(raw).toContain(';34;43m');
    expect(raw).toContain('3');
    instance.unmount();
  });

  it('supports wrap and all truncate modes', async () => {
    await ensureYoga();
    const long = 'alpha beta gamma delta';
    const wrap = renderOnce(<Box width={10}><Text>{long}</Text></Box>, { cols: 10, rows: 6 });
    const wrapped = parseScreen(wrap.term.rawWrites, 10, 6).join('\n');
    expect(wrapped).toContain('alpha');
    expect(wrapped).toContain('gamma');
    wrap.instance.unmount();

    for (const mode of ['truncate', 'truncate-end', 'truncate-start', 'truncate-middle'] as const) {
      const out = renderOnce(<Box width={12}><Text wrap={mode}>{long}</Text></Box>, { cols: 12, rows: 4 });
      const line = parseScreen(out.term.rawWrites, 12, 4)[0] ?? '';
      expect(displayWidth(line)).toBeLessThanOrEqual(12);
      expect(line).toContain('…');
      if (mode === 'truncate-start') expect(line.startsWith('…')).toBe(true);
      if (mode === 'truncate-middle') {
        expect(line.includes('…')).toBe(true);
        expect(line.indexOf('…')).toBeGreaterThan(0);
      }
      out.instance.unmount();
    }
  });

  it('handles wide chars and Arabic RTL with mixed LTR numbers like v1 shaping', async () => {
    await ensureYoga();
    const arabic = 'مرحبا 123 بالعالم';
    const { term, instance, rows } = renderOnce(
      <Box flexDirection="column" width={24}>
        <Text>漢字</Text>
        <Text>{arabic}</Text>
      </Box>,
      { cols: 24, rows: 6, env: { ORDODEV_BIDI: 'on', ORDODEV_SHAPING: 'on' } },
    );
    const screenText = rows.join('\n');
    expect(screenText).toContain('漢字');
    expect(screenText).toContain('123');
    // v1 visual order reference through the same shaping pipeline.
    const reference = layoutStyledRuns(
      [{ text: arabic, style: {} }],
      24,
      { align: 'none', direction: 'auto', shaping: false, softwareBidi: true },
    );
    const expectedVisual = reference.lines.map((line) => line.map((g) => g.text).join('')).join('');
    expect(screenText.replace(/\s+/g, '')).toContain(expectedVisual.replace(/\s+/g, ''));
    expect(term.raw.length).toBeGreaterThan(0);
    instance.unmount();
  });

  it('emits OSC-8 hyperlinks for Link nodes', async () => {
    await ensureYoga();
    const { term, instance, rows } = renderOnce(
      <Box><Link href="https://example.test/docs"><Text color="cyan">docs</Text></Link></Box>,
    );
    expect(term.raw).toContain('\x1b]8;;https://example.test/docs\x07');
    expect(term.raw).toContain('\x1b]8;;\x07');
    expect(rows.join('\n')).toContain('docs');
    instance.unmount();
  });
});
