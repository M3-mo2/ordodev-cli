import { TextAttributes } from '@opentui/core';
import type { StyledLine, StyledSegment } from '../../src/ui/entryLines.js';
import type { Theme } from '../../src/ui/theme.js';

function segmentAttributes(seg: StyledSegment): number {
  let attrs = 0;
  if (seg.bold) attrs |= TextAttributes.BOLD;
  if (seg.dim) attrs |= TextAttributes.DIM;
  if (seg.italic) attrs |= TextAttributes.ITALIC;
  if (seg.inverse) attrs |= TextAttributes.INVERSE;
  if (seg.strike) attrs |= TextAttributes.STRIKETHROUGH;
  return attrs;
}

function renderSegment(seg: StyledSegment, index: number, theme: Theme) {
  const fg = theme.color ? seg.color : undefined;
  const bg = theme.color ? seg.bg : undefined;
  const attributes = segmentAttributes(seg);
  if (seg.href) {
    return (
      <a key={index} href={seg.href} fg={fg} bg={bg} attributes={attributes}>
        {seg.text}
      </a>
    );
  }
  return (
    <span key={index} fg={fg} bg={bg} attributes={attributes}>
      {seg.text}
    </span>
  );
}

export function StyledLines({
  lines,
  theme,
  selectable = true,
  textAlign = 'left',
  width = '100%',
  onInteractiveLineClick,
}: {
  lines: readonly StyledLine[];
  theme: Theme;
  selectable?: boolean;
  textAlign?: 'left' | 'center' | 'right';
  width?: number | `${number}%` | '100%';
  onInteractiveLineClick?: (line: StyledLine) => void;
}) {
  return (
    <box flexDirection="column" width={width}>
      {lines.map((line, lineIndex) => {
        const empty =
          line.segments.length === 0 ||
          line.segments.every((segment) => segment.text === '');
        const interactive = line.interactive === true && onInteractiveLineClick !== undefined;
        return (
          <text
            key={lineIndex}
            height={1}
            wrapMode="none"
            textAlign={textAlign}
            selectable={selectable && !interactive}
            onMouseDown={
              interactive
                ? (event) => {
                    event.stopPropagation();
                    event.preventDefault();
                    onInteractiveLineClick(line);
                  }
                : undefined
            }
          >
            {empty
              ? ' '
              : line.segments.map((segment, segIndex) =>
                  renderSegment(segment, segIndex, theme),
                )}
          </text>
        );
      })}
    </box>
  );
}
