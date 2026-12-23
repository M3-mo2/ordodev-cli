/** edit_file tool: exact string replacement with clear ambiguity errors. */

import { ToolError } from '../../core/errors.js';
import type { Tool, ToolContext } from '../../core/types.js';
import { resolveSafePath } from '../pathSafety.js';

export const editFileTool: Tool = {
  name: 'edit_file',
  description: 'Replace an exact old_string with new_string in an existing file. Fails if old_string matches zero or multiple times unless replace_all is true.',
  permission: 'write',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File path relative to the session working directory.' },
      old_string: { type: 'string', description: 'Exact text to find.' },
      new_string: { type: 'string', description: 'Replacement text.' },
      replace_all: { type: 'boolean', description: 'Replace every occurrence (default false).' },
    },
    required: ['path', 'old_string', 'new_string'],
    additionalProperties: false,
  },
  async execute(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    if (typeof args.path !== 'string' || args.path.trim() === '') throw new ToolError('path must be a non-empty string');
    if (typeof args.old_string !== 'string' || args.old_string === '') throw new ToolError('old_string must be a non-empty string');
    if (typeof args.new_string !== 'string') throw new ToolError('new_string must be a string');
    const path = args.path;
    const oldString = args.old_string;
    const newString = args.new_string;
    const replaceAll = args.replace_all === true;
    const safePath = await resolveSafePath(ctx.runtime.fs, ctx.cwd, path);

    let content: string;
    try {
      content = (await ctx.runtime.fs.readFile(safePath)).toString('utf8');
    } catch (error) {
      throw new ToolError(`cannot read ${path}: ${errorText(error)}`, { cause: error });
    }

    const occurrences = countOccurrences(content, oldString);
    if (occurrences === 0) {
      throw new ToolError(`old_string was not found in ${path}`);
    }
    if (occurrences > 1 && !replaceAll) {
      throw new ToolError(
        `old_string matched ${occurrences} times in ${path}; provide more context or set replace_all=true`,
      );
    }

    const updated = replaceAll
      ? content.split(oldString).join(newString)
      : content.replace(oldString, () => newString);
    await ctx.runtime.fs.writeFile(safePath, updated);
    return `Edited ${path} (${replaceAll ? occurrences : 1} replacement${(replaceAll ? occurrences : 1) === 1 ? '' : 's'})`;
  },
};

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let index = 0;
  for (;;) {
    const found = haystack.indexOf(needle, index);
    if (found === -1) break;
    count += 1;
    index = found + needle.length;
  }
  return count;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
