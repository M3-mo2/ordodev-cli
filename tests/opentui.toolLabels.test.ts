import { describe, expect, it } from 'vitest';
import type { TranscriptEntry } from '../src/core/types.js';
import { renderEntryLines, styledLinesText } from '../src/ui/entryLines.js';
import { resolveTheme } from '../src/ui/theme.js';
import { humanizeToolNames, toolDisplayLabel } from '../src/ui/toolFormat.js';

const theme = resolveTheme({ NO_COLOR: '1' }, false);
const INTERNAL = /run_command|read_file|write_file|edit_file|list_files|grep|todowrite|todoread/;

describe('friendly tool labels (single mapping for Ink + OpenTUI)', () => {
  it('maps every internal tool id to a short friendly label', () => {
    expect(toolDisplayLabel('run_command')).toBe('Run');
    expect(toolDisplayLabel('read_file')).toBe('Read');
    expect(toolDisplayLabel('write_file')).toBe('Write');
    expect(toolDisplayLabel('edit_file')).toBe('Edit');
    expect(toolDisplayLabel('list_files')).toBe('List');
    expect(toolDisplayLabel('grep')).toBe('Search');
    expect(toolDisplayLabel('todowrite')).toBe('Tasks');
    expect(toolDisplayLabel('todoread')).toBe('Tasks');
    expect(toolDisplayLabel('web_fetch')).toBe('Web Fetch');
    expect(toolDisplayLabel('')).toBe('Tool');
  });

  it('renders compact tool rows with friendly labels and details, never internal ids', () => {
    const cases: Array<[string, Record<string, string>, string, string]> = [
      ['run_command', { command: 'python hello.py' }, 'Run', 'python hello.py'],
      ['read_file', { path: 'src/app.ts' }, 'Read', 'src/app.ts'],
      ['write_file', { path: 'hello.py', content: 'print(1)\n' }, 'Write', 'hello.py'],
      ['edit_file', { path: 'src/app.ts', old_string: 'a', new_string: 'b' }, 'Edit', 'src/app.ts'],
      ['list_files', { path: 'src' }, 'List', 'src'],
      ['grep', { pattern: 'needle', path: 'src' }, 'Search', 'needle'],
    ];
    for (const [id, args, label, detail] of cases) {
      const entry: TranscriptEntry = {
        id: `t-${id}`,
        kind: 'tool',
        text: id,
        tool: { name: id, arguments: args, status: 'done', result: 'ok: done' },
      };
      const lines = renderEntryLines(entry, 80, theme);
      const text = styledLinesText(lines);
      expect(text, id).toContain(label);
      expect(text, id).toContain(detail);
      expect(text, id).not.toMatch(INTERNAL);
    }
  });

  it('never leaks internal ids in running/error rows, notices or humanized text', () => {
    for (const status of ['running', 'awaiting_approval', 'error', 'denied'] as const) {
      const entry: TranscriptEntry = {
        id: `t-${status}`,
        kind: 'tool',
        text: 'run_command',
        tool: {
          name: 'run_command',
          arguments: { command: 'npm test' },
          status,
          result: status === 'error' ? 'error: grep failed in read_file output' : undefined,
        },
      };
      const text = styledLinesText(renderEntryLines(entry, 80, theme, { live: true, tick: 0 }));
      expect(text, status).toContain('Run');
      expect(text, status).not.toMatch(INTERNAL);
    }
    const notice = styledLinesText(
      renderEntryLines(
        {
          id: 's1',
          kind: 'system',
          text: 'Notice: grep timed out; read_file asked to read chunks with read_file',
        },
        80,
        theme,
      ),
    );
    expect(notice).not.toMatch(INTERNAL);
    expect(notice).toContain('Search');
    const error = styledLinesText(
      renderEntryLines({ id: 'e1', kind: 'error', text: 'write_file failed while grep ran' }, 80, theme),
    );
    expect(error).not.toMatch(INTERNAL);
    expect(humanizeToolNames('run_command + read_file + list_files + edit_file + grep')).toBe(
      'Run + Read + List + Edit + Search',
    );
  });

  it('marks hidden rows interactive and expands hidden tool output with a hide affordance', () => {
    const entry: TranscriptEntry = {
      id: 't-hidden',
      kind: 'tool',
      text: 'run_command',
      tool: {
        name: 'run_command',
        arguments: { command: 'printf x' },
        status: 'done',
        result: 'ok: one\ntwo\nthree\nfour\nfive',
      },
    };
    const collapsed = renderEntryLines(entry, 80, theme);
    const collapsedText = styledLinesText(collapsed);
    expect(collapsedText).toContain('▸ 2 lines hidden');
    expect(collapsed.some((line) => line.interactive === true && styledLinesText([line]).includes('lines hidden'))).toBe(true);
    expect(collapsedText).not.toContain('one');

    const expanded = renderEntryLines(entry, 80, theme, { expanded: true });
    const expandedText = styledLinesText(expanded);
    expect(expandedText).toContain('one');
    expect(expandedText).toContain('five');
    expect(expandedText).toContain('▾ hide');
    expect(expanded.some((line) => line.interactive === true && styledLinesText([line]).includes('hide'))).toBe(true);
    expect(expandedText).not.toContain('lines hidden');
  });

  it('expands long edit diffs with a hide affordance instead of leaking hidden lines', () => {
    const content = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join('\n');
    const entry: TranscriptEntry = {
      id: 't-diff',
      kind: 'tool',
      text: 'write_file',
      tool: {
        name: 'write_file',
        arguments: { path: 'big.ts', content },
        status: 'done',
      },
    };
    const collapsedText = styledLinesText(renderEntryLines(entry, 80, theme));
    expect(collapsedText).toContain('Write big.ts');
    expect(collapsedText).toContain('▸ 4 lines hidden');
    const expandedText = styledLinesText(renderEntryLines(entry, 80, theme, { expanded: true }));
    expect(expandedText).toContain('line 12');
    expect(expandedText).toContain('▾ hide');
    expect(expandedText).not.toContain('lines hidden');
  });
});
