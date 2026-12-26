import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from 'ink-testing-library';
import type { JsonValue, TodoItem, TranscriptEntry } from '../src/core/types.js';
import {
  renderEntryLines,
  renderTodoPanelLines,
  styledLinesText,
} from '../src/ui/entryLines.js';
import { resolveTheme } from '../src/ui/theme.js';
import { TodoPanel } from '../src/ui/components/TodoPanel.js';
import { EntryView } from '../src/ui/components/EntryView.js';
import { humanizeToolNames, toolDisplayLabel } from '../src/ui/toolFormat.js';
import { displayWidth } from '../src/ui/width.js';

const plain = resolveTheme({ NO_COLOR: '1' }, false);
const vivid = resolveTheme({ COLORTERM: 'truecolor' }, false);
const ascii = resolveTheme({ ORDODEV_ASCII: '1' }, false);

const TODOS: TodoItem[] = [
  { content: 'Read the code', status: 'completed' },
  { content: 'Write tests', status: 'in_progress' },
  { content: 'Ship it', status: 'pending' },
  { content: 'راجع الخطة العربية', status: 'cancelled' },
];

afterEach(() => cleanup());

describe('todo panel rendering (shared Ink/OpenTUI renderer)', () => {
  it('renders status glyphs, counts, RTL content, strike style and respects width', () => {
    const lines = renderTodoPanelLines(TODOS, 80, vivid);
    const text = styledLinesText(lines);
    expect(text).toContain('Tasks');
    expect(text).toContain('1/4 completed');
    expect(text).toContain('1 in progress');
    expect(text).toContain('[✓] Read the code');
    expect(text).toContain('[•] Write tests');
    expect(text).toContain('[ ] Ship it');
    expect(text).toContain('[-]');
    expect(text).toContain('عجار'); // RTL visual reorder is applied by the shared bidi pipeline
    expect(text).not.toContain('todowrite');
    expect(text).not.toContain('todoread');
    const cancelledSegments = lines
      .flatMap((line) => line.segments)
      .filter((seg) => seg.strike === true);
    expect(cancelledSegments.length).toBeGreaterThan(0);
    expect(cancelledSegments.every((seg) => seg.dim === true)).toBe(true);
    expect(cancelledSegments.some((seg) => /[\u0600-\u06FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(seg.text))).toBe(true);
    const rtlLine = lines.find((line) => line.segments.some((seg) => seg.strike === true))!;
    expect(styledLinesText([rtlLine]).trimEnd().endsWith('[-]')).toBe(true);
    const activeSegments = lines.flatMap((line) => line.segments).filter((seg) => seg.text.includes('Write tests'));
    expect(activeSegments.every((seg) => seg.color === vivid.roles.warning)).toBe(true);

    for (const width of [80, 40, 24]) {
      const narrow = renderTodoPanelLines(TODOS, width, plain);
      for (const line of narrow) {
        expect(line.segments.map((seg) => seg.text).join('').length).toBeLessThanOrEqual(width * 2);
      }
      expect(styledLinesText(narrow)).toContain('Tasks');
    }
  });

  it('collapses to remaining count and truncates overflow with a model-readable hint', () => {
    const collapsed = styledLinesText(renderTodoPanelLines(TODOS, 80, plain, { open: false }));
    expect(collapsed).toContain('Tasks');
    expect(collapsed).toContain('(2 remaining)');
    expect(collapsed).not.toContain('Write tests');

    const many = Array.from({ length: 7 }, (_, index) => ({
      content: `Task ${index + 1}`,
      status: 'pending' as const,
    }));
    const truncated = styledLinesText(renderTodoPanelLines(many, 80, plain, { maxItems: 4 }));
    expect(truncated).toContain('Task 4');
    expect(truncated).not.toContain('Task 5');
    expect(truncated).toContain('+3 more');
  });

  it('uses ASCII markers and renders nothing for an empty/cleared list', () => {
    const text = styledLinesText(renderTodoPanelLines(TODOS, 80, ascii));
    expect(text).toContain('[x] Read the code');
    expect(text).toContain('[>] Write tests');
    expect(text).toContain('[-]');
    expect(renderTodoPanelLines([], 80, plain)).toEqual([]);
  });
});

describe('todo transcript tool row (friendly label, never internal id)', () => {
  it('renders a compact Tasks row with statuses and expand/collapse affordance', () => {
    const entry: TranscriptEntry = {
      id: 'todo-row',
      kind: 'tool',
      text: 'todowrite',
      tool: {
        name: 'todowrite',
        arguments: { todos: TODOS as unknown as JsonValue },
        status: 'done',
        result: 'ok: Todos updated: 1/4 completed, 1 in progress, 1 pending, 1 cancelled. In progress: "Write tests"',
      },
    };
    const collapsed = styledLinesText(renderEntryLines(entry, 80, plain));
    expect(collapsed).toContain('Tasks');
    expect(collapsed).toContain('1/4 completed');
    expect(collapsed).toContain('[✓] Read the code');
    expect(collapsed).toContain('[•] Write tests');
    expect(collapsed).not.toContain('todowrite');
    expect(collapsed).not.toContain('todoread');

    const many: TodoItem[] = Array.from({ length: 6 }, (_, index) => ({
      content: `Task ${index + 1}`,
      status: 'pending',
    }));
    const longEntry: TranscriptEntry = {
      id: 'todo-long',
      kind: 'tool',
      text: 'todowrite',
      tool: { name: 'todowrite', arguments: { todos: many as unknown as JsonValue }, status: 'done', result: 'ok: Todos updated' },
    };
    const short = styledLinesText(renderEntryLines(longEntry, 80, plain));
    expect(short).toContain('Task 4');
    expect(short).not.toContain('Task 5');
    expect(short).toContain('▸ 2 more tasks');
    const expanded = renderEntryLines(longEntry, 80, plain, { expanded: true });
    const expandedText = styledLinesText(expanded);
    expect(expandedText).toContain('Task 6');
    expect(expandedText).toContain('▾ hide');
    expect(expanded.some((line) => line.interactive === true)).toBe(true);
  });

  it('maps internal ids to Tasks and renders via Ink EntryView and TodoPanel', () => {
    expect(toolDisplayLabel('todowrite')).toBe('Tasks');
    expect(toolDisplayLabel('todoread')).toBe('Tasks');
    expect(humanizeToolNames('todowrite updated; todoread read')).toBe('Tasks updated; Tasks read');

    const entry: TranscriptEntry = {
      id: 'ink-todo',
      kind: 'tool',
      text: 'todowrite',
      tool: { name: 'todowrite', arguments: { todos: TODOS as unknown as JsonValue }, status: 'done', result: 'ok: Todos updated' },
    };
    const row = render(<EntryView entry={entry} width={80} theme={plain} />);
    const rowFrame = row.lastFrame() ?? '';
    expect(rowFrame).toContain('Tasks');
    expect(rowFrame).toContain('Write tests');
    expect(rowFrame).not.toContain('todowrite');
    row.unmount();

    const panel = render(<TodoPanel todos={TODOS} width={78} theme={plain} />);
    const panelFrame = panel.lastFrame() ?? '';
    expect(panelFrame).toContain('Tasks');
    expect(panelFrame).toContain('[✓] Read the code');
    expect(panelFrame).toContain('[-]');
    expect(panelFrame).not.toContain('todowrite');
    expect(panelFrame).not.toContain('todoread');
    panel.unmount();
  });
});
