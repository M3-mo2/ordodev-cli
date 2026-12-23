/** Shared test fakes and temp-dir helpers. */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  ApiClient,
  Clock,
  CredentialStore,
  SessionKeyProvider,
  ToolExecutor,
} from '../../src/core/interfaces.js';
import type {
  ChatRequest,
  ChatStreamHandlers,
  DeviceCredentials,
  DeviceStartRequest,
  DeviceStartResponse,
  MeResponse,
  ServerEvent,
  TokenPollResult,
  ToolRuntime,
} from '../../src/core/types.js';
import { NodeFileSystem } from '../../src/system/nodeFs.js';
import { NodeProcessRunner } from '../../src/system/nodeProcessRunner.js';

export async function makeTempDir(prefix = 'ordodev-test-'): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  return {
    dir,
    cleanup: async () => {
      await rm(dir, { recursive: true, force: true });
    },
  };
}

export function nodeRuntime(): ToolRuntime {
  return { fs: new NodeFileSystem(), processes: new NodeProcessRunner() };
}

export class FakeClock implements Clock {
  private current: Date;

  constructor(start = new Date('2026-01-01T00:00:00.000Z')) {
    this.current = start;
  }

  now(): Date {
    return new Date(this.current);
  }

  async sleep(ms: number): Promise<void> {
    this.current = new Date(this.current.getTime() + ms);
  }

  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}

export class MemoryCredentialStore implements CredentialStore {
  token: string | null;
  deviceId: string | null;
  deviceSecret: string | null;
  constructor(token: string | null = null, device: DeviceCredentials | null = null) {
    this.token = token;
    if (device) {
      this.deviceId = device.deviceId;
      this.deviceSecret = device.deviceSecret;
    } else if (token) {
      this.deviceId = 'test-device';
      this.deviceSecret = 'test-device-secret';
    } else {
      this.deviceId = null;
      this.deviceSecret = null;
    }
  }
  async getToken(): Promise<string | null> {
    return this.token;
  }
  async setToken(token: string): Promise<void> {
    this.token = token;
  }
  async getDeviceCredentials(): Promise<DeviceCredentials | null> {
    if (!this.deviceId || !this.deviceSecret) return null;
    return { deviceId: this.deviceId, deviceSecret: this.deviceSecret };
  }
  async setDeviceCredentials(credentials: DeviceCredentials): Promise<void> {
    this.deviceId = credentials.deviceId;
    this.deviceSecret = credentials.deviceSecret;
  }
  async setCredentials(credentials: { token: string; deviceId?: string; deviceSecret?: string }): Promise<void> {
    this.token = credentials.token;
    if (credentials.deviceId && credentials.deviceSecret) {
      this.deviceId = credentials.deviceId;
      this.deviceSecret = credentials.deviceSecret;
    }
  }
  async deleteToken(): Promise<void> {
    this.token = null;
    this.deviceId = null;
    this.deviceSecret = null;
  }
}

export class FixedKeyProvider implements SessionKeyProvider {
  constructor(private readonly key = Buffer.alloc(32, 7)) {}
  async getOrCreateDataKey(): Promise<Buffer> {
    return this.key;
  }
}

export interface ChatScript {
  events?: ServerEvent[];
  error?: Error;
}

export class ScriptedApiClient implements ApiClient {
  readonly chatRequests: ChatRequest[] = [];
  readonly scripts: ChatScript[] = [];
  meResponse: MeResponse = {
    user: { telegram_id: 1, username: 'tester', first_name: 'Test' },
    balance_cents: 500,
    currency: 'USD',
  };
  deviceStartResponse: DeviceStartResponse = {
    device_code: 'dev-1',
    verification_url: 'https://t.me/test?start=1',
    expires_in: 60,
  };
  tokenResults: TokenPollResult[] = [];
  logoutCalled = false;

  enqueueChat(script: ChatScript): void {
    this.scripts.push(script);
  }

  async startDeviceAuth(_request: DeviceStartRequest): Promise<DeviceStartResponse> {
    return this.deviceStartResponse;
  }

  async pollDeviceToken(_deviceCode: string): Promise<TokenPollResult> {
    return this.tokenResults.shift() ?? { status: 'pending' };
  }

  async me(): Promise<MeResponse> {
    return this.meResponse;
  }

  async logout(): Promise<void> {
    this.logoutCalled = true;
  }

  async chat(request: ChatRequest, handlers: ChatStreamHandlers, signal?: AbortSignal): Promise<void> {
    this.chatRequests.push(request);
    const script = this.scripts.shift();
    if (!script) throw new Error('ScriptedApiClient: no chat script queued');
    if (signal?.aborted) {
      throw new Error('aborted');
    }
    if (script.error) throw script.error;
    for (const event of script.events ?? []) {
      handlers.onEvent(event);
      if (signal?.aborted) {
        const error = new Error('Aborted');
        error.name = 'AbortError';
        throw error;
      }
    }
  }
}

export function fakeToolExecutor(options: {
  permission?: 'read' | 'write' | 'exec';
  execute?: ToolExecutor['execute'];
  permissionOf?: ToolExecutor['permissionOf'];
  canonicalPath?: ToolExecutor['canonicalPath'];
  cleanupOutputs?: ToolExecutor['cleanupOutputs'];
} = {}): ToolExecutor & { calls: Array<{ args: unknown; cwd: string }> } {
  const calls: Array<{ args: unknown; cwd: string }> = [];
  const permission = options.permission ?? 'read';
  return {
    calls,
    ...(options.canonicalPath ? { canonicalPath: options.canonicalPath } : {}),
    ...(options.cleanupOutputs ? { cleanupOutputs: options.cleanupOutputs } : {}),
    permissionOf: options.permissionOf ?? (() => permission),
    execute:
      options.execute ??
      (async (call, ctx) => {
        calls.push({ args: call.arguments, cwd: ctx.cwd });
        return { ok: true, content: `ok: result for ${call.name}` };
      }),
  };
}
