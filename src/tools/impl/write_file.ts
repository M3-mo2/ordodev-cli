/** write_file tool: creates parent directories and writes a UTF-8 file. */

import { ToolError } from '../../core/errors.js';
import type { Tool, ToolContext } from '../../core/types.js';
import { dirnameOf, resolveSafePath } from '../pathHelpers.js';

export const writeFileTool: Tool = {
  name: 'write_file',
  description: 'Write full content to a file, creating parent directories as needed.',
  permission: 'write',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File path relative to the session working directory.' },
      content: { type: 'string', description: 'Complete UTF-8 file content.' },
    },
    required: ['path', 'content'],
    additionalProperties: false,
  },
  async execute(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    if (typeof args.path !== 'string' || args.path.trim() === '') throw new ToolError('path must be a non-empty string');
    if (typeof args.content !== 'string') throw new ToolError('content must be a string');
    const safePath = await resolveSafePath(ctx.runtime.fs, ctx.cwd, args.path);
    const parent = dirnameOf(safePath);
    if (parent) {
      try {
        await ctx.runtime.fs.mkdir(parent, { recursive: true });
      } catch (error) {
        throw new ToolError(`cannot create parent directory: ${errorText(error)}`, { cause: error });
      }
    }
    try {
      await ctx.runtime.fs.writeFile(safePath, args.content);
    } catch (error) {
      throw new ToolError(`cannot write ${args.path}: ${errorText(error)}`, { cause: error });
    }
    return `Wrote ${Buffer.byteLength(args.content, 'utf8')} bytes to ${args.path}`;
  },
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
