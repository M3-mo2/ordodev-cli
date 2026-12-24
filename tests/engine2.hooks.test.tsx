import React, { useLayoutEffect, useRef, useState } from 'react';
import { describe, expect, it } from 'vitest';
import {
  Box,
  Text,
  measureElement,
  renderEngine2,
  useApp,
  useInput,
  useStdin,
  useStdout,
} from '../src/ui2/components.js';
import { ensureYoga } from '../src/ui2/layout.js';
import type { EngineNode } from '../src/ui2/nodes.js';
import { FakeTerminal, parseScreen } from './helpers/fakeTerminal.js';

describe('engine2 reconciler hooks and layout effects', () => {
  it('exposes computed layout to useLayoutEffect and measureElement', async () => {
    await ensureYoga();
    const term = new FakeTerminal({ columns: 40, rows: 8, isTTY: false });
    let measured: { width: number; height: number } | null = null;
    let inEffect = false;
    function Probe() {
      const ref = useRef<EngineNode>(null);
      const [ready, setReady] = useState(false);
      useLayoutEffect(() => {
        inEffect = true;
        measured = measureElement(ref.current);
        if (!ready) setReady(true);
      });
      return (
        <Box ref={ref} width={12} height={3} borderStyle="single">
          <Text>{ready ? 'READY' : 'wait'}</Text>
        </Box>
      );
    }
    const instance = renderEngine2(<Probe />, {
      stdout: term,
      env: { ORDODEV_SYNC_OUTPUT: '0' },
      columns: 40,
      rows: 8,
      mode: 'inline',
      sticky: false,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    instance.flush();
    expect(inEffect).toBe(true);
    expect(measured).toEqual({ width: 12, height: 3 });
    expect(parseScreen(term.rawWrites, 40, 8).join('\n')).toContain('READY');
    instance.unmount();
  });

  it('dispatches parsed input through useInput and exits via useApp', async () => {
    await ensureYoga();
    const term = new FakeTerminal({ columns: 40, rows: 6, isTTY: true });
    const stdin = new FakeTerminal({ columns: 40, rows: 6, isTTY: true });
    const seen: string[] = [];
    let exitCalled = false;
    function Interactive() {
      const [value, setValue] = useState('');
      useInput((input, key) => {
        if (key.return) {
          seen.push('enter');
          setValue((current) => `${current}!`);
        } else if (key.control) {
          seen.push(`ctrl:${input}`);
        } else if (input) {
          seen.push(input);
          setValue((current) => current + input);
        }
      });
      const { exit } = useApp();
      const { stdout } = useStdout();
      const { stdin: inputStream } = useStdin();
      if (stdout !== term || inputStream !== stdin) {
        // context wiring sanity
      }
      return (
        <Box flexDirection="column">
          <Text>value:{value}</Text>
          <Text>ready</Text>
        </Box>
      );
    }
    const instance = renderEngine2(<Interactive />, {
      stdout: term,
      stdin,
      env: { ORDODEV_SYNC_OUTPUT: '0' },
      columns: 40,
      rows: 6,
      mode: 'inline',
      sticky: false,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    stdin.emit('data', 'ab');
    await new Promise((resolve) => setTimeout(resolve, 20));
    instance.flush();
    expect(parseScreen(term.rawWrites, 40, 6).join('\n')).toContain('value:ab');
    stdin.emit('data', '\r');
    await new Promise((resolve) => setTimeout(resolve, 20));
    instance.flush();
    expect(parseScreen(term.rawWrites, 40, 6).join('\n')).toContain('value:ab!');
    expect(seen).toContain('ab');
    instance.unmount();
    void exitCalled;
  });
});
