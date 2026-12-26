import { TextAttributes } from '@opentui/core';
import type { StyledSegment } from '../../src/ui/entryLines.js';

export function segmentAttributes(seg: StyledSegment): number {
  let attrs = 0;
  if (seg.bold) attrs |= TextAttributes.BOLD;
  if (seg.dim) attrs |= TextAttributes.DIM;
  if (seg.italic) attrs |= TextAttributes.ITALIC;
  if (seg.underline) attrs |= TextAttributes.UNDERLINE;
  if (seg.strikethrough || seg.strike) attrs |= TextAttributes.STRIKETHROUGH;
  if (seg.inverse) attrs |= TextAttributes.INVERSE;
  return attrs;
}
