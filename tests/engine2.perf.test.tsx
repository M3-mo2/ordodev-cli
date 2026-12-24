import React from 'react';
import { describe, expect, it } from 'vitest';
import { Box, Text, VirtualList, renderEngine2 } from '../src/ui2/components.js';
import { ensureYoga } from '../src/ui2/layout.js';
import { visibleLineRange, virtualizeLines } from '../src/ui2/virtual.js';
import { FakeTerminal, parseScreen } from './helpers/fakeTerminal.js';

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

describe('engine2 performance and memory sanity', () => {
  it('virtualizes a 500-entry transcript and keeps streaming frames under 16ms median', async () => {
    await ensureYoga();
    const lines = Array.from({ length: 500 }, (_, index) => `entry-${index}`);
    expect(virtualizeLines(lines, 20, 480).lines.length).toBeLessThanOrEqual(24);
    expect(visibleLineRange(500, 20, 480)).toEqual({ start: 480, end: 500 });
    expect(virtualizeLines(lines, 20, 0).lines[0]).toBe('entry-0');

    const term = new FakeTerminal({ columns: 80, rows: 24, isTTY: false });
    let entries = lines;
    let streaming = '';
    function Transcript() {
      return (
        <Box flexDirection="column" width={80} height={24}>
          <VirtualList
            items={entries}
            height={20}
            scrollTop={480}
            renderItem={(item) => <Text>{item}</Text>}
          />
          <Text>{streaming}</Text>
        </Box>
      );
    }
    const instance = renderEngine2(<Transcript />, {
      stdout: term,
      env: { ORDODEV_SYNC_OUTPUT: '0' },
      columns: 80,
      rows: 24,
      mode: 'inline',
      sticky: false,
      fps: 1,
    });
    expect(term.text()).toContain('entry-499');
    expect(term.text()).not.toContain('entry-0\n');
    const frameTimes: number[] = [];
    const commitTimes: number[] = [];
    for (let frame = 0; frame < 30; frame += 1) {
      streaming = `stream-${frame}`;
      entries = lines;
      const before = term.chunks.length;
      instance.rerender(
        <Box flexDirection="column" width={80} height={24}>
          <VirtualList
            items={entries}
            height={20}
            scrollTop={480}
            renderItem={(item) => <Text>{item}</Text>}
          />
          <Text>{streaming}</Text>
        </Box>,
      );
      instance.flush();
      const stats = instance.engine.getStats();
      frameTimes.push(stats.lastFrameMs);
      commitTimes.push(stats.lastCommitMs);
      expect(term.chunks.length).toBeGreaterThanOrEqual(before);
      const deltaBytes = term.bytesSince(before);
      expect(deltaBytes).toBeLessThan(400);
    }
    expect(median(frameTimes)).toBeLessThan(16);
    expect(median(commitTimes)).toBeLessThan(16);
    expect(term.text()).toContain('stream-29');
    expect(term.text()).toContain('entry-499');
    instance.unmount();
  });

  it('reuses pools and buffers across repeated frames (no unbounded per-frame growth)', async () => {
    await ensureYoga();
    const term = new FakeTerminal({ columns: 40, rows: 8, isTTY: false });
    const element = (
      <Box flexDirection="column" width={40}>
        <Text color="cyan" bold>stable line one</Text>
        <Text color="green">stable line two</Text>
        <Text>{'x'.repeat(20)}</Text>
      </Box>
    );
    const instance = renderEngine2(element, {
      stdout: term,
      env: { ORDODEV_SYNC_OUTPUT: '0' },
      columns: 40,
      rows: 8,
      mode: 'inline',
      sticky: false,
      fps: 1,
    });
    const initial = instance.engine.getPoolSizes();
    for (let i = 0; i < 100; i += 1) {
      instance.rerender(element);
      instance.flush();
    }
    const after = instance.engine.getPoolSizes();
    expect(after.styles).toBe(initial.styles);
    expect(after.strings).toBe(initial.strings);
    expect(after.links).toBe(initial.links);
    // Repeated identical frames should produce no new writes.
    const chunksBefore = term.chunks.length;
    instance.rerender(element);
    instance.flush();
    expect(term.chunks.length).toBe(chunksBefore);
    expect(term.raw).toContain('stable line one');
    instance.unmount();
  });
});
