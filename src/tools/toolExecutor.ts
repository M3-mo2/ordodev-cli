/** Default ToolExecutor: minimal handler registry, argument parsing, output budget and cleanup. */

import { dirname, isAbsolute, normalize, relative, resolve, win32 as win32Path } from 'node:path';
import { ToolError } from '../core/errors.js';
import type { ToolExecutor } from '../core/interfaces.js';
import type {
  FileSystem,
  JsonValue,
  Permission,
  TodoAccess,
  TodoItem,
  Tool,
  ToolCall,
  ToolContext,
  ToolExecutionContext,
  ToolResult,
  ToolRuntime,
} from '../core/types.js';
import { ALL_TOOLS } from './index.js';
import { truncateToolOutput } from './toolOutput.js';

export class DefaultToolExecutor implements ToolExecutor {
  private readonly tools = new Map<string, Tool>();
  private readonly outputFiles = new Set<string>();
  private readonly fallbackTodos = new Map<string, TodoItem[]>();

  constructor(
    private readonly runtime: ToolRuntime,
    tools: Tool[] = ALL_TOOLS,
  ) {
    for (const tool of tools) this.tools.set(tool.name, tool);
  }

  permissionOf(name: string): Permission | undefined {
    return this.tools.get(name)?.permission;
  }

  async canonicalPath(cwd: string, rawPath: string): Promise<string> {
    const lexical = isAbsolute(rawPath) ? resolve(rawPath) : resolve(cwd, rawPath);
    let canonical = lexical;
    try {
      canonical = await realpathBestEffort(this.runtime.fs, lexical);
    } catch {
      canonical = lexical;
    }
    return normalizeForPlatform(canonical);
  }

  async cleanupOutputs(): Promise<void> {
    const files = [...this.outputFiles];
    this.outputFiles.clear();
    await Promise.all(
      files.map(async (file) => {
        try {
          await this.runtime.fs.unlink(file);
        } catch {
          // Best-effort cleanup; never fail the session because of a temp file.
        }
      }),
    );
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
    const todoKey = ctx.sessionId ?? '__default__';
    const todoAccess: TodoAccess =
      ctx.todos ?? {
        read: () => (this.fallbackTodos.get(todoKey) ?? []).map((todo) => ({ ...todo })),
        write: (todos) => {
          this.fallbackTodos.set(todoKey, todos.map((todo) => ({ ...todo })));
        },
      };
    const toolCtx: ToolContext = {
      cwd: ctx.cwd,
      signal: ctx.signal,
      runtime: this.runtime,
      ...(ctx.sessionId !== undefined ? { sessionId: ctx.sessionId } : {}),
      todos: todoAccess,
    };
    try {
      const output = await tool.execute(args, toolCtx);
      return await this.budgetResult(call.id, `ok: ${output}`, true);
    } catch (error) {
      const message = error instanceof ToolError ? error.message : errorMessage(error);
      return await this.budgetResult(call.id, `error: ${message}`, false);
    }
  }

  private async budgetResult(callId: string, content: string, ok: boolean): Promise<ToolResult> {
    try {
      const result = await truncateToolOutput(content, {
        callId,
        writeFile: async (path, data) => {
          await this.runtime.fs.writeFile(path, data, { mode: 0o600 });
          try {
            await this.runtime.fs.chmod(path, 0o600);
          } catch {
            // Best effort on filesystems without POSIX modes.
          }
        },
      });
      if (result.savedPath) this.outputFiles.add(result.savedPath);
      return { ok, content: result.content };
    } catch {
      return { ok, content };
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

async function realpathBestEffort(fs: FileSystem, target: string): Promise<string> {
  let probe = target;
  for (;;) {
    try {
      const real = await fs.realpath(probe);
      const suffix = relative(probe, target);
      return suffix ? resolve(real, suffix) : real;
    } catch {
      const parent = dirname(probe);
      if (parent === probe) return target;
      probe = parent;
    }
  }
}

function normalizeForPlatform(value: string): string {
  const normalized = normalize(value);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export function normalizeLockPath(
  cwd: string,
  rawPath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === 'win32') {
    const candidate =
      /^[A-Za-z]:[\\/]/.test(rawPath) || rawPath.startsWith('\\\\')
        ? rawPath
        : win32Path.resolve(cwd, rawPath);
    return win32Path.normalize(candidate).toLowerCase();
  }
  return normalize(rawPath.startsWith('/') ? rawPath : `${cwd.replace(/\/+$/, '')}/${rawPath}`);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
