/** Local-socket IPC server that exposes a DaemonCore over newline-delimited JSON. */

import net from 'node:net';
import { promises as fsp } from 'node:fs';
import { dirname } from 'node:path';
import {
  DaemonRpcError,
  JsonLineDecoder,
  encodeMessage,
  isDaemonRequest,
  type DaemonPush,
  type DaemonRequest,
  type DaemonResponse,
} from './protocol.js';
import type { DaemonCore } from './core.js';

export interface DaemonServerOptions {
  platform?: NodeJS.Platform;
}

export class DaemonServer {
  private readonly core: DaemonCore;
  private readonly platform: NodeJS.Platform;
  private server: net.Server | undefined;
  private readonly sockets = new Set<net.Socket>();
  private closing: Promise<void> | undefined;
  private closeResolve: (() => void) | undefined;
  private readonly closedPromise: Promise<void>;

  private constructor(core: DaemonCore, options: DaemonServerOptions = {}) {
    this.core = core;
    this.platform = options.platform ?? process.platform;
    this.closedPromise = new Promise<void>((resolve) => {
      this.closeResolve = resolve;
    });
  }

  waitForClose(): Promise<void> {
    return this.closedPromise;
  }

  static async start(core: DaemonCore, options: DaemonServerOptions = {}): Promise<DaemonServer> {
    const server = new DaemonServer(core, options);
    await server.listen();
    core.setShutdownHook(() => {
      setTimeout(() => {
        void server.close();
      }, 20);
    });
    return server;
  }

  private async listen(): Promise<void> {
    const socketPath = this.core.paths.socketPath;
    if (this.platform !== 'win32') {
      await fsp.mkdir(dirname(socketPath), { recursive: true, mode: 0o700 });
      const alive = await isSocketAlive(socketPath);
      if (alive) {
        throw new DaemonRpcError('already_running', `A daemon is already listening on ${socketPath}.`);
      }
      try {
        await fsp.unlink(socketPath);
      } catch (error) {
        if (!isNotFound(error)) {
          // Continue; listen() will report a clear error if the path is still occupied.
        }
      }
    }
    // Write runtime files before accepting clients so cleanup/status never races an in-flight write.
    await this.writeRuntimeFiles();
    const server = net.createServer((socket) => this.handleConnection(socket));
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        server.off('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(socketPath);
    });
    if (this.platform !== 'win32') {
      try {
        await fsp.chmod(socketPath, 0o600);
      } catch {
        // Best effort on filesystems without chmod support.
      }
    }
  }

  private async writeRuntimeFiles(): Promise<void> {
    const { pidFile, versionFile, daemonFile } = this.core.paths;
    const now = this.core.clockNow();
    await writeAtomic(pidFile, `${this.core.pid}\n`);
    await writeAtomic(versionFile, `${this.core.version}\n`);
    await writeAtomic(
      daemonFile,
      `${JSON.stringify(
        {
          pid: this.core.pid,
          version: this.core.version,
          instanceId: this.core.instanceId,
          socket: this.core.paths.socketPath,
          startedAt: now,
        },
        null,
        2,
      )}\n`,
    );
  }

  private handleConnection(socket: net.Socket): void {
    this.sockets.add(socket);
    const decoder = new JsonLineDecoder<unknown>();
    const send = (push: DaemonPush): void => {
      if (socket.destroyed || !socket.writable) return;
      try {
        socket.write(encodeMessage(push));
      } catch {
        // Socket closed mid-write; close handler cleans up.
      }
    };
    socket.on('data', (chunk: Buffer | string) => {
      let messages: unknown[];
      try {
        messages = decoder.feed(chunk);
      } catch {
        socket.destroy();
        return;
      }
      for (const message of messages) {
        void this.handleMessage(socket, send, message);
      }
    });
    const cleanup = () => {
      this.sockets.delete(socket);
      this.core.detachClient(send);
    };
    socket.on('close', cleanup);
    socket.on('error', cleanup);
  }

  private async handleMessage(
    socket: net.Socket,
    send: (push: DaemonPush) => void,
    message: unknown,
  ): Promise<void> {
    if (!isDaemonRequest(message)) {
      this.writeResponse(socket, {
        id: (message as { id?: string } | null)?.id ?? 'unknown',
        ok: false,
        error: { code: 'invalid_request', message: 'Malformed RPC request.' },
      });
      return;
    }
    const request: DaemonRequest = message;
    try {
      const result = await this.core.handle(request, send);
      this.writeResponse(socket, { id: request.id, ok: true, result }, () => {
        if (request.method === 'shutdown') {
          void this.close();
        }
      });
    } catch (error) {
      const shape =
        error instanceof DaemonRpcError
          ? { code: error.code, message: error.message }
          : {
              code: 'internal_error',
              message: error instanceof Error ? error.message : String(error),
            };
      this.writeResponse(socket, { id: request.id, ok: false, error: shape });
    }
  }

  private writeResponse(socket: net.Socket, response: DaemonResponse, after?: () => void): void {
    if (socket.destroyed || !socket.writable) {
      after?.();
      return;
    }
    const payload = encodeMessage(response);
    if (after) {
      socket.write(payload, () => after());
    } else {
      try {
        socket.write(payload);
      } catch {
        // ignore
      }
    }
  }

  async close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closing = this.doClose();
    return this.closing;
  }

  private async doClose(): Promise<void> {
    try {
      await this.core.shutdown();
    } catch {
      // ignore shutdown errors
    }
    for (const socket of this.sockets) {
      try {
        socket.destroy();
      } catch {
        // ignore
      }
    }
    this.sockets.clear();
    const server = this.server;
    this.server = undefined;
    if (server) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        setTimeout(resolve, 200).unref?.();
      });
    }
    await this.removeRuntimeFiles();
    this.closeResolve?.();
  }

  private async removeRuntimeFiles(): Promise<void> {
    const { pidFile, versionFile, daemonFile, socketPath } = this.core.paths;
    try {
      const raw = await fsp.readFile(pidFile, 'utf8');
      if (raw.trim() === String(this.core.pid)) await fsp.unlink(pidFile).catch(() => undefined);
    } catch {
      // missing
    }
    try {
      await fsp.unlink(versionFile).catch(() => undefined);
      const raw = await fsp.readFile(daemonFile, 'utf8');
      const parsed = JSON.parse(raw) as { pid?: unknown };
      if (parsed.pid === this.core.pid) await fsp.unlink(daemonFile).catch(() => undefined);
    } catch {
      // missing
    }
    if (this.platform !== 'win32') {
      await fsp.unlink(socketPath).catch(() => undefined);
    }
  }
}

export function isSocketAlive(socketPath: string, timeoutMs = 250): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    };
    const socket = net.createConnection(socketPath);
    const timer = setTimeout(() => done(false), timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.once('close', () => done(false));
  });
}

async function writeAtomic(path: string, content: string): Promise<void> {
  await fsp.mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    await fsp.writeFile(temp, content, { mode: 0o600 });
    await fsp.rename(temp, path);
  } catch (error) {
    await fsp.unlink(temp).catch(() => undefined);
    throw error;
  }
}

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: string }).code === 'ENOENT';
}
