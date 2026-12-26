/**
 * Single tool registry.
 * To add a tool: create src/tools/impl/<name>.ts exporting a Tool, import it
 * here and append it to ALL_TOOLS. No engine or UI change is needed.
 */

import type { Tool } from '../core/types.js';
import { editFileTool } from './impl/edit_file.js';
import { grepTool } from './impl/grep.js';
import { listFilesTool } from './impl/list_files.js';
import { readFileTool } from './impl/read_file.js';
import { runCommandTool } from './impl/run_command.js';
import { todoReadTool, todoWriteTool } from './impl/todo.js';
import { writeFileTool } from './impl/write_file.js';

export const ALL_TOOLS: Tool[] = [
  readFileTool,
  listFilesTool,
  grepTool,
  writeFileTool,
  editFileTool,
  runCommandTool,
  todoWriteTool,
  todoReadTool,
];
