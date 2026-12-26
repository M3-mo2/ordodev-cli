/** Suppress only Node's noisy FFI ExperimentalWarning while preserving others. */

export interface WarnableError extends Error {
  detail?: string;
}

type WarningProcess = Pick<NodeJS.Process, 'pid' | 'removeAllListeners' | 'on'>;

export function isFfiExperimentalWarning(warning: Partial<WarnableError>): boolean {
  return (
    warning.name === 'ExperimentalWarning' &&
    typeof warning.message === 'string' &&
    /\bFFI\b/i.test(warning.message)
  );
}

export function formatWarning(warning: Partial<WarnableError>, pid: number): string {
  const name = warning.name ?? 'Warning';
  const message = warning.message ?? String(warning);
  let text = `(node:${pid}) ${name}: ${message}\n`;
  if (warning.detail) text += `${warning.detail}\n`;
  text += '(Use `node --trace-warnings ...` to show where the warning was created)\n';
  return text;
}

export function installWarningFilter(
  proc: WarningProcess = process,
  write: (text: string) => void = (text) => process.stderr.write(text),
): () => void {
  proc.removeAllListeners('warning');
  const handler = (warning: WarnableError) => {
    if (isFfiExperimentalWarning(warning)) return;
    write(formatWarning(warning, proc.pid ?? process.pid));
  };
  proc.on('warning', handler);
  return () => {
    proc.removeAllListeners('warning');
  };
}
