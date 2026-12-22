/** Node filesystem implementation of the core FileSystem port. */

import { promises as fs } from 'node:fs';
import type { DirEntry, FileStat, FileSystem } from '../core/types.js';

export class NodeFileSystem implements FileSystem {
  async readFile(path: string): Promise<Buffer> {
    return fs.readFile(path);
  }

  async writeFile(path: string, data: Buffer | string, options?: { mode?: number }): Promise<void> {
    await fs.writeFile(path, data, options?.mode === undefined ? undefined : { mode: options.mode });
  }

  async appendFile(path: string, data: string): Promise<void> {
    await fs.appendFile(path, data, 'utf8');
  }

  async mkdir(path: string, options?: { recursive?: boolean; mode?: number }): Promise<void> {
    await fs.mkdir(path, options);
  }

  async readDir(path: string): Promise<DirEntry[]> {
    const entries = await fs.readdir(path, { withFileTypes: true });
    return entries.map((entry) => ({
      name: entry.name,
      isDirectory: entry.isDirectory(),
      isFile: entry.isFile(),
      isSymbolicLink: entry.isSymbolicLink(),
    }));
  }

  async stat(path: string): Promise<FileStat> {
    const stat = await fs.stat(path);
    return {
      isFile: stat.isFile(),
      isDirectory: stat.isDirectory(),
      isSymbolicLink: stat.isSymbolicLink(),
      size: stat.size,
    };
  }

  async lstat(path: string): Promise<FileStat> {
    const stat = await fs.lstat(path);
    return {
      isFile: stat.isFile(),
      isDirectory: stat.isDirectory(),
      isSymbolicLink: stat.isSymbolicLink(),
      size: stat.size,
    };
  }

  async realpath(path: string): Promise<string> {
    return fs.realpath(path);
  }

  async rename(from: string, to: string): Promise<void> {
    await fs.rename(from, to);
  }

  async unlink(path: string): Promise<void> {
    await fs.unlink(path);
  }

  async access(path: string): Promise<boolean> {
    try {
      await fs.access(path);
      return true;
    } catch {
      return false;
    }
  }

  async chmod(path: string, mode: number): Promise<void> {
    await fs.chmod(path, mode);
  }
}
