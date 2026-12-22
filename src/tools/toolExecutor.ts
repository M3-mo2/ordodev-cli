/** Default ToolExecutor: looks up tools, parses args, prefixes ok/error results. */

import { ToolError } from '../core/errors.js';
import type { ToolExecutor } from '../core/interfaces.js';
import type {
  JsonValue,
  Permission,
  Tool,
  ToolCall,
  ToolContext,
  ToolDescriptor,
  ToolExecutionContext,
  ToolResult,
  ToolRuntime,
} from '../core/types.js';
import { ALL_TOOLS } from './index.js';

export class DefaultToolExecutor implements ToolExecutor {
  private readonly tools = new Map<string, Tool>();

  constructor(
    private readonly runtime: ToolRuntime,
    tools: Tool[] = ALL_TOOLS,
  ) {
    for (const tool of tools) this.tools.set(tool.name, tool);
  }

  definitions(): ToolDescriptor[] {
    return [...this.tools.values()].map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    }));
  }

  permissionOf(name: string): Permission | undefined {
    return this.tools.get(name)?.permission;
  }

  async execute(call: ToolCall, ctx: ToolExecutionContext): Promise<ToolResult> {
    const tool = this.tools.get(call.name);
    if (!tool) {
      return { ok: false, content: `error: unknown tool "${call.name}"` };
    }
    let args: Record<string, unknown>;
    try {
      args = parseArguments(call.arguments);
    } catch (error) {
      return { ok: false, content: `error: ${errorMessage(error)}` };
    }
    const toolCtx: ToolContext = {
      cwd: ctx.cwd,
      signal: ctx.signal,
      runtime: this.runtime,
    };
    try {
      const output = await tool.execute(args, toolCtx);
      return { ok: true, content: `ok: ${output}` };
    } catch (error) {
      const message = error instanceof ToolError ? error.message : errorMessage(error);
      return { ok: false, content: `error: ${message}` };
    }
  }
}

function parseArguments(value: JsonValue): Record<string, unknown> {
  if (value === null || value === undefined) return {};
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new ToolError('tool arguments are not valid JSON');
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ToolError('tool arguments must be a JSON object');
    }
    return parsed as Record<string, unknown>;
  }
  if (typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  throw new ToolError('tool arguments must be a JSON object');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
