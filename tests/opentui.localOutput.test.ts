import { describe, expect, it } from 'vitest';
import type { TranscriptEntry } from '../src/core/types.js';
import { reduceLocalOutput } from '../src/ui/localOutput.js';

const usage: TranscriptEntry = {
  id: 'local-1',
  kind: 'system',
  text: 'Balance   18.50 cr\nSession   1200 in / 86 out tokens',
};
const help: TranscriptEntry = {
  id: 'local-2',
  kind: 'help',
  text: 'Commands:\n  /help  Show commands and keybindings',
};

describe('transient local command output slot', () => {
  it('replaces the previous local command output instead of stacking', () => {
    const first = reduceLocalOutput(null, { type: 'command', entry: usage });
    expect(first).toBe(usage);
    const second = reduceLocalOutput(first, { type: 'command', entry: help });
    expect(second).toBe(help);
    expect(second).not.toBe(usage);
  });

  it.each(['submit', 'stream-start', 'reset'] as const)(
    'clears local command output on %s',
    (type) => {
      const current = reduceLocalOutput(null, { type: 'command', entry: usage });
      expect(current).toBe(usage);
      expect(reduceLocalOutput(current, { type })).toBeNull();
    },
  );
});
