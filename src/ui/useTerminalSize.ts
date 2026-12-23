/** Terminal dimensions that update on stdout/SIGWINCH resize (debounced, falls back to 80x24). */

import { useEffect, useState } from 'react';
import { useStdout } from 'ink';

export const RESIZE_DEBOUNCE_MS = 50;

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
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        setSize(read());
      }, RESIZE_DEBOUNCE_MS);
    };
    const onResize = () => schedule();
    setSize(read());
    stdout.on('resize', onResize);
    process.on('SIGWINCH', onResize);
    return () => {
      if (timer !== null) clearTimeout(timer);
      stdout.off('resize', onResize);
      process.off('SIGWINCH', onResize);
    };
  }, [stdout, overrides?.columns, overrides?.rows]);

  return size;
}
