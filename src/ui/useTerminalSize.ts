/** Instant stdout/SIGWINCH terminal dimensions (leading-edge, no debounce; frame coalescing lives in the renderer). */

import { useEffect, useState } from 'react';
import { useStdout } from './ink.js';

/** Kept for backwards compatibility; resize handling is no longer debounced. */
export const RESIZE_DEBOUNCE_MS = 0;

export interface TerminalSize {
  columns: number;
  rows: number;
}

export function useTerminalSize(overrides?: Partial<TerminalSize>): TerminalSize {
  const { stdout } = useStdout();
  const read = (): TerminalSize => ({
    columns: Math.max(1, Math.floor(overrides?.columns ?? (stdout.columns || 80))),
    rows: Math.max(1, Math.floor(overrides?.rows ?? (stdout.rows || 24))),
  });
  const [size, setSize] = useState<TerminalSize>(read);

  useEffect(() => {
    if (overrides?.columns !== undefined && overrides?.rows !== undefined) {
      setSize({ columns: Math.max(1, overrides.columns), rows: Math.max(1, overrides.rows) });
      return;
    }
    const update = () => {
      const next = {
        columns: Math.max(1, Math.floor(overrides?.columns ?? (stdout.columns || 80))),
        rows: Math.max(1, Math.floor(overrides?.rows ?? (stdout.rows || 24))),
      };
      setSize((previous) =>
        previous.columns === next.columns && previous.rows === next.rows ? previous : next,
      );
    };
    update();
    stdout.on('resize', update);
    process.on('SIGWINCH', update);
    return () => {
      stdout.off('resize', update);
      process.off('SIGWINCH', update);
    };
  }, [stdout, overrides?.columns, overrides?.rows]);

  return size;
}
