import { useState } from 'react';
import type { TodoItem } from '../../../src/core/types.js';
import { renderTodoPanelLines } from '../../../src/ui/entryLines.js';
import type { Theme } from '../../../src/ui/theme.js';
import { StyledLines } from '../Segments.js';

export function TodoPanel({
  todos,
  width,
  theme,
  maxItems = 5,
}: {
  todos: readonly TodoItem[];
  width: number;
  theme: Theme;
  maxItems?: number;
}) {
  const [open, setOpen] = useState(true);
  if (todos.length === 0) return null;
  const lines = renderTodoPanelLines(todos, Math.max(8, width - 2), theme, { open, maxItems });
  const collapsible = todos.length > 2;
  return (
    <box
      width="100%"
      paddingX={1}
      flexDirection="column"
      flexShrink={0}
      onMouseDown={
        collapsible
          ? (event) => {
              event.stopPropagation();
              setOpen((value) => !value);
            }
          : undefined
      }
    >
      <StyledLines lines={lines} theme={theme} selectable={!collapsible} />
    </box>
  );
}
