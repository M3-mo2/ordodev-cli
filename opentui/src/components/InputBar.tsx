import { TextAttributes } from '@opentui/core';
import { useEffect, useState, type ReactNode } from 'react';
import type { Theme } from '../../../src/ui/theme.js';
import type { InputState } from '../../../src/ui/inputModel.js';
import { layoutComposer, type ComposerCell, type ComposerRow } from '../../../src/ui/composer.js';
import { MAX_INPUT_ROWS } from '../../../src/ui/layout.js';
import { displayWidth, truncateDisplay } from '../../../src/ui/width.js';
import { role } from '../theme.js';
import {
  CARET_RESERVE,
  caretGlyphFor,
  inputBarInnerWidth,
  promptPrefixFor,
} from '../layoutMetrics.js';

export { OPEN_PROMPT_GLYPH, ASCII_PROMPT_GLYPH, CARET_RESERVE } from '../layoutMetrics.js';

export interface InputBarProps {
  width: number;
  theme: Theme;
  draft?: string;
  input?: InputState;
  placeholder?: string;
  home?: boolean;
  expandedPastes?: boolean;
  focused?: boolean;
}

function cellStyle(cell: ComposerCell, theme: Theme): { fg?: string; attributes: number } {
  if (cell.kind === 'mention') {
    return { fg: role(theme, 'accent'), attributes: TextAttributes.BOLD };
  }
  if (cell.kind === 'paste') {
    return { fg: role(theme, 'accentAlt'), attributes: TextAttributes.BOLD };
  }
  return { fg: role(theme, 'inputText'), attributes: 0 };
}

export function InputBar({
  width,
  theme,
  draft,
  input,
  placeholder = 'What can I do for you?',
  expandedPastes = false,
  focused = true,
}: InputBarProps) {
  const promptText = promptPrefixFor(theme);
  const accent = role(theme, 'accent');
  const rule = role(theme, 'composerBorder');
  const placeholderColor = role(theme, 'placeholder');
  const muted = role(theme, 'muted');
  const warning = role(theme, 'warning');
  const bordered = width >= 40;
  const promptWidth = displayWidth(promptText);
  const continuation = ' '.repeat(promptWidth);
  const innerWidth = Math.max(4, width - (bordered ? 2 : 0) - promptWidth);
  const layoutWidth = Math.max(1, innerWidth - CARET_RESERVE);
  const state: InputState = input ?? {
    text: draft ?? '',
    cursor: (draft ?? '').length,
  };
  const [blinkOn, setBlinkOn] = useState(true);

  useEffect(() => {
    if (!focused) {
      setBlinkOn(true);
      return;
    }
    setBlinkOn(true);
    const timer = setInterval(() => setBlinkOn((value) => !value), 530);
    if (typeof timer.unref === 'function') timer.unref();
    return () => clearInterval(timer);
  }, [focused, state.text, state.cursor]);

  const layout = layoutComposer(state, layoutWidth, { maxRows: MAX_INPUT_ROWS });
  const visibleRows = layout.rows.slice(layout.visibleStart, layout.visibleEnd);
  const hiddenTotal = layout.hiddenAbove + layout.hiddenBelow;
  const overflowText = `${theme.glyphs.ellipsis} +${hiddenTotal} lines`;
  const caretGlyph = caretGlyphFor(theme);

  const caretSpan = (key: string) => (
    <span
      key={key}
      fg={focused ? accent : undefined}
      attributes={focused ? (blinkOn ? TextAttributes.BOLD : TextAttributes.DIM) : 0}
    >
      {focused ? caretGlyph : ' '}
    </span>
  );

  const renderRow = (row: ComposerRow, globalRow: number) => {
    const hasCaret = globalRow === layout.cursorRow;
    const caretCell = row.caretCell ?? 0;
    const caretAtEnd = hasCaret && caretCell >= row.cells.length;
    const renderedWidth = row.width + (hasCaret ? CARET_RESERVE : 0);
    const padLeft = row.direction === 'rtl' ? Math.max(0, innerWidth - renderedWidth) : 0;
    const prefix = globalRow === 0 ? promptText : continuation;
    const cells = row.cells.map((cell, index) => {
      const style = cellStyle(cell, theme);
      const nodes: ReactNode[] = [];
      if (hasCaret && caretCell === index) nodes.push(caretSpan(`caret-${globalRow}`));
      nodes.push(
        <span
          key={`${index}-${cell.logicalStart}`}
          fg={style.fg}
          attributes={style.attributes}
        >
          {cell.text}
        </span>,
      );
      return nodes;
    });
    if (caretAtEnd) cells.push([caretSpan(`caret-${globalRow}`)]);
    return (
      <box key={globalRow} flexDirection="row" width={innerWidth + promptWidth} height={1}>
        <text selectable={false} fg={globalRow === 0 ? accent : muted} attributes={globalRow === 0 ? TextAttributes.BOLD : 0} height={1} wrapMode="none">
          {prefix}
        </text>
        <text selectable={false} height={1} wrapMode="none">
          {padLeft > 0 ? ' '.repeat(padLeft) : ''}
          {cells}
        </text>
      </box>
    );
  };

  const rows =
    state.text === '' ? (
      <box flexDirection="row" width={innerWidth + promptWidth} height={1}>
        <text selectable={false} fg={accent} attributes={TextAttributes.BOLD} height={1} wrapMode="none">
          {promptText}
        </text>
        <text selectable={false} height={1} wrapMode="none">
          {caretSpan('caret-empty')}
          <span fg={placeholderColor}>
            {truncateDisplay(placeholder, Math.max(1, innerWidth - CARET_RESERVE), theme.glyphs.ellipsis)}
          </span>
        </text>
      </box>
    ) : (
      <>
        {state.notice ? (
          <box flexDirection="row" width={innerWidth + promptWidth} height={1}>
            <text selectable={false} fg={warning} height={1} wrapMode="none">
              {continuation}
            </text>
            <text selectable={false} fg={warning} height={1} wrapMode="none">
              {truncateDisplay(state.notice, innerWidth, theme.glyphs.ellipsis)}
            </text>
          </box>
        ) : null}
        {layout.hiddenAbove > 0 && layout.hiddenBelow === 0 ? (
          <box flexDirection="row" width={innerWidth + promptWidth} height={1}>
            <text selectable={false} fg={muted} height={1} wrapMode="none">
              {continuation}
            </text>
            <text selectable={false} fg={muted} attributes={TextAttributes.DIM} height={1} wrapMode="none">
              {overflowText}
            </text>
          </box>
        ) : null}
        {visibleRows.map((row, offset) => renderRow(row, layout.visibleStart + offset))}
        {layout.hiddenBelow > 0 || (layout.hiddenAbove > 0 && layout.hiddenBelow > 0) ? (
          <box flexDirection="row" width={innerWidth + promptWidth} height={1}>
            <text selectable={false} fg={muted} height={1} wrapMode="none">
              {continuation}
            </text>
            <text selectable={false} fg={muted} attributes={TextAttributes.DIM} height={1} wrapMode="none">
              {overflowText}
            </text>
          </box>
        ) : null}
        {expandedPastes && (state.pastes?.length ?? 0) > 0 ? (
          <box flexDirection="row" width={innerWidth + promptWidth} height={1}>
            <text selectable={false} fg={role(theme, 'accentAlt')} height={1} wrapMode="none">
              {continuation}
            </text>
            <text selectable={false} fg={role(theme, 'accentAlt')} attributes={TextAttributes.DIM | TextAttributes.ITALIC} height={1} wrapMode="none">
              {truncateDisplay(
                `${state.pastes![0]!.text.split('\n').slice(0, 3).join(' ⏎ ')}${state.pastes![0]!.lines > 3 ? ' …' : ''}`,
                innerWidth,
                theme.glyphs.ellipsis,
              )}
            </text>
          </box>
        ) : null}
      </>
    );

  if (!bordered) {
    return (
      <box flexDirection="column" width={width}>
        {rows}
      </box>
    );
  }

  return (
    <box width={width} flexDirection="column">
      <box
        width={width}
        flexDirection="column"
        border={['top', 'bottom']}
        borderStyle="single"
        borderColor={rule}
        paddingX={1}
      >
        {rows}
      </box>
    </box>
  );
}
