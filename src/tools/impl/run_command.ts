/** run_command tool: executes a shell command in the session cwd with timeout and output caps. */

import { ToolError } from '../../core/errors.js';
import type { Tool, ToolContext } from '../../core/types.js';

const DEFAULT_TIMEOUT_S = 120;
const MAX_OUTPUT_BYTES = 200_000;

export const runCommandTool: Tool = {
  name: 'run_command',
  description: 'Run a shell command in the session directory (sh -c). Returns exit code, stdout and stderr. Times out after timeout_s (default 120).',
  permission: 'exec',
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string', description: 'Shell command to execute.' },
      timeout_s: { type: 'number', description: 'Timeout in seconds (default 120).' },
    },
    required: ['command'],
    additionalProperties: false,
  },
  async execute(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    if (typeof args.command !== 'string' || args.command.trim() === '') {
      throw new ToolError('command must be a non-empty string');
    }
    const timeoutS = parseTimeout(args.timeout_s);
    const timeoutMs = Math.max(1, Math.round(timeoutS * 1000));

    let result;
    try {
      result = await ctx.runtime.processes.run(args.command, {
        cwd: ctx.cwd,
        timeoutMs,
        signal: ctx.signal,
        maxOutputBytes: MAX_OUTPUT_BYTES,
      });
    } catch (error) {
      throw new ToolError(`failed to run command: ${errorText(error)}`, { cause: error });
    }

    const sections: string[] = [];
    sections.push(`exit code: ${result.exitCode === null ? (result.signal ?? 'null') : result.exitCode}`);
    if (result.stdout.length > 0) sections.push(`stdout:\n${result.stdout}`);
    if (result.stderr.length > 0) sections.push(`stderr:\n${result.stderr}`);
    if (result.truncated) sections.push(`[... output clipped at ${MAX_OUTPUT_BYTES} bytes]`);

    if (result.timedOut) {
      throw new ToolError(
        `command timed out after ${timeoutS}s and was killed\n${sections.join('\n')}`,
      );
    }
    if (result.aborted) {
      throw new ToolError(`command was interrupted\n${sections.join('\n')}`);
    }
    return sections.join('\n');
  },
};

function parseTimeout(value: unknown): number {
  if (value === undefined || value === null) return DEFAULT_TIMEOUT_S;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new ToolError('timeout_s must be a positive number');
  }
  return value;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
