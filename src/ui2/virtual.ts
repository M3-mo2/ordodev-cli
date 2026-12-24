/** Transcript virtualization helpers for engine2 (paint only visible lines). */

export interface VisibleSlice {
  start: number;
  end: number;
  lines: string[];
}

export function visibleLineRange(total: number, height: number, scrollTop: number): { start: number; end: number } {
  const safeTotal = Math.max(0, Math.floor(total));
  const safeHeight = Math.max(1, Math.floor(height));
  const maxScroll = Math.max(0, safeTotal - safeHeight);
  const top = Math.max(0, Math.min(maxScroll, Math.floor(scrollTop)));
  return { start: top, end: Math.min(safeTotal, top + safeHeight) };
}

export function virtualizeLines(
  lines: readonly string[],
  height: number,
  scrollTop = 0,
  overscan = 2,
): VisibleSlice {
  const safeOverscan = Math.max(0, Math.floor(overscan));
  const range = visibleLineRange(lines.length, height, Math.max(0, scrollTop - safeOverscan));
  const start = Math.max(0, range.start);
  const end = Math.min(lines.length, range.end + safeOverscan);
  return { start, end, lines: lines.slice(start, end) };
}

export function sliceVisibleLines(
  lines: readonly string[],
  height: number,
  scrollTop = 0,
): string[] {
  const range = visibleLineRange(lines.length, height, scrollTop);
  return lines.slice(range.start, range.end);
}
