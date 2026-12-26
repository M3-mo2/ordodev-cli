import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import {
  formatWarning,
  installWarningFilter,
  isFfiExperimentalWarning,
} from '../src/system/warningFilter.js';

class FakeProcess extends EventEmitter {
  pid = 4242;
}

function warning(name: string, message: string, detail?: string): Error & { detail?: string } {
  const value = new Error(message) as Error & { detail?: string };
  value.name = name;
  if (detail !== undefined) value.detail = detail;
  return value;
}

describe('Node warning filter', () => {
  it('detects only the FFI ExperimentalWarning', () => {
    expect(
      isFfiExperimentalWarning(
        warning('ExperimentalWarning', 'FFI is an experimental feature and might change at any time'),
      ),
    ).toBe(true);
    expect(isFfiExperimentalWarning(warning('ExperimentalWarning', 'SQLite is an experimental feature'))).toBe(false);
    expect(isFfiExperimentalWarning(warning('DeprecationWarning', 'FFI is deprecated'))).toBe(false);
  });

  it('swallows the FFI ExperimentalWarning and re-logs other warnings in normal format', () => {
    const proc = new FakeProcess();
    const written: string[] = [];
    const defaultListener = () => written.push('DEFAULT');
    proc.on('warning', defaultListener);
    installWarningFilter(proc as unknown as NodeJS.Process, (text) => written.push(text));

    proc.emit('warning', warning('ExperimentalWarning', 'FFI is an experimental feature and might change at any time'));
    expect(written).toEqual([]);

    proc.emit('warning', warning('DeprecationWarning', 'something changed'));
    expect(written.length).toBe(1);
    expect(written[0]).toBe(
      '(node:4242) DeprecationWarning: something changed\n' +
        '(Use `node --trace-warnings ...` to show where the warning was created)\n',
    );
  });

  it('includes warning details in the formatted output', () => {
    expect(formatWarning(warning('DeprecationWarning', 'old', 'extra detail'), 7)).toBe(
      '(node:7) DeprecationWarning: old\nextra detail\n' +
        '(Use `node --trace-warnings ...` to show where the warning was created)\n',
    );
  });
});
