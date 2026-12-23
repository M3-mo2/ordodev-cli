/** Terminal dimensions that update on stdout resize (falls back to 80x24). */

import { useEffect, useState } from 'react';
import { useStdout } from 'ink';

export interface TerminalSize {
  columns: number;
  rows: number;
}

export function useTerminalSize(overrides?: Partial<TerminalSize>): TerminalSize {
  const { stdout } = useStdout();
  const read = (): TerminalSize => ({
    columns: overrides?.columns ?? (stdout.columns || 80),
    rows: overrides?.rows ?? (stdout.rows || 24),
  });
  const [size, setSize] = useState<TerminalSize>(read);

  useEffect(() => {
    if (overrides?.columns !== undefined && overrides?.rows !== undefined) {
      setSize({ columns: overrides.columns, rows: overrides.rows });
      return;
    }
    const onResize = () => setSize(read());
    onResize();
    stdout.on('resize', onResize);
    return () => {
      stdout.off('resize', onResize);
    };
  }, [stdout, overrides?.columns, overrides?.rows]);

  return size;
}
