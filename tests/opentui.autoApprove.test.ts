import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { TranscriptEntry } from '../src/core/types.js';
import { dedupeTranscriptEntries, isAutoApproveTraceEntry, TranscriptProjection } from '../src/core/transcript.js';
import { renderEntryLines, styledLinesText } from '../src/ui/entryLines.js';
import { resolveTheme } from '../src/ui/theme.js';
import { buildTranscriptLines } from '../src/ui/viewport.js';
import { createInitialState, demoReducer } from '../opentui/src/model.js';

const theme = resolveTheme({ NO_COLOR: '1' }, false);
const root = join(import.meta.dirname, '..');
const user: TranscriptEntry = { id: 'u1', kind: 'user', text: 'run hello.py' };
const tool: TranscriptEntry = {
  id: 't1',
  kind: 'tool',
  text: '',
  tool: {
    name: 'run_command',
    arguments: { command: 'python hello.py' },
    status: 'done',
    result: 'ok: hello',
  },
};

describe('silent auto-approve', () => {
  it.each([
    'Auto-approved · Run python hello.py',
    'Auto-approved ┬╖ Run python hello.py',
    'Auto-approved - Run python hello.py',
    'Auto-approved',
  ])('drops legacy trace entry %s from every render path', (text) => {
    const legacy: TranscriptEntry = { id: 'auto-approved-x', kind: 'system', text };
    expect(isAutoApproveTraceEntry(legacy)).toBe(true);
    expect(renderEntryLines(legacy, 80, theme)).toEqual([]);
    expect(buildTranscriptLines([user, legacy, tool], 80, theme)).toEqual(
      buildTranscriptLines([user, tool], 80, theme),
    );
    expect(styledLinesText(renderEntryLines(legacy, 80, theme))).not.toContain('Auto-approved');
  });

  it('filters legacy trace entries from dedupe and incremental projections', () => {
    const legacy: TranscriptEntry = {
      id: 'legacy-auto',
      kind: 'system',
      text: 'Auto-approved · Run python hello.py',
    };
    expect(dedupeTranscriptEntries([user, legacy, tool]).map((entry) => entry.id)).toEqual(['u1', 't1']);
    const projection = new TranscriptProjection();
    expect(projection.sync([user, legacy, tool]).map((entry) => entry.id)).toEqual(['u1', 't1']);
    const appended = projection.sync([user, legacy, tool, { ...legacy, id: 'legacy-auto-2' }]);
    expect(appended.map((entry) => entry.id)).toEqual(['u1', 't1']);
  });

  it('ignores legacy trace entries in the OpenTUI demo model', () => {
    const state = createInitialState();
    const next = demoReducer(state, {
      type: 'append-entry',
      entry: { id: 'auto-approved-demo', kind: 'system', text: 'Auto-approved · Run hello.py' },
    });
    expect(next.agent.transcript).toEqual([]);
  });

  it('keeps source files free of double-encoded separator mojibake', () => {
    const sources = [
      join(root, 'src/ui/entryLines.ts'),
      join(root, 'src/ui/viewport.ts'),
      join(root, 'src/core/transcript.ts'),
      join(root, 'opentui/src/RealApp.tsx'),
      join(root, 'opentui/src/model.ts'),
      join(root, 'opentui/src/components/Footer.tsx'),
      join(root, 'opentui/src/components/LaunchView.tsx'),
      join(root, 'opentui/src/components/SessionPicker.tsx'),
    ];
    for (const file of sources) {
      const bytes = readFileSync(file);
      expect(bytes.includes(Buffer.from([0xc3, 0xe2, 0xc2, 0xa0])), file).toBe(false);
      expect(bytes.includes(Buffer.from('┬╖', 'utf8')), file).toBe(false);
      expect(bytes.includes(Buffer.from('╖', 'utf8')), file).toBe(false);
    }
  });
});
