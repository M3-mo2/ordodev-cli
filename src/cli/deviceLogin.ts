/** Shared Telegram device-flow sign-in state machine used by `ordo login` and the welcome screen. */

import { spawn } from 'node:child_process';
import { hostname, platform } from 'node:os';
import { formatBalanceCredits, resolveCredits } from '../core/credits.js';
import { AuthError, NetworkError, OrdoError, ServerError, isTransientNetworkError } from '../core/errors.js';
import type { DeviceStartResponse, OrdoUser, TokenPollResult } from '../core/types.js';
import type { CliServices } from './context.js';

export type DeviceLoginPhase = 'idle' | 'requesting' | 'waiting' | 'retrying' | 'approved' | 'cancelled' | 'failed';

export interface DeviceLoginCode {
  verificationUrl: string;
  deviceCode: string;
  expiresInSeconds: number;
  expiresAtMs: number;
}

export interface DeviceLoginSuccess {
  token: string;
  user: OrdoUser;
  deviceId?: string;
  deviceSecret?: string;
  balanceCredits?: number;
}

export interface DeviceLoginFailure {
  code: 'expired' | 'unknown_code' | 'error' | 'network';
  message: string;
}

export type DeviceLoginState =
  | { phase: 'idle' }
  | { phase: 'requesting'; renewals: number; message?: string }
  | { phase: 'waiting'; code: DeviceLoginCode; renewals: number }
  | { phase: 'retrying'; code: DeviceLoginCode | null; renewals: number; attempt: number; message: string }
  | { phase: 'approved'; result: DeviceLoginSuccess }
  | { phase: 'cancelled' }
  | { phase: 'failed'; failure: DeviceLoginFailure };

export interface DeviceLoginOptions {
  /** Request a fresh device code when the current one expires (welcome flow); false keeps `ordo login` behaviour. */
  renewOnExpiry?: boolean;
  /** Best-effort fetch of the account balance after sign-in (welcome success line). */
  fetchBalance?: boolean;
  pollIntervalMs?: number;
  networkRetryBaseMs?: number;
  networkRetryMaxMs?: number;
  /** Attempt to open the verification URL on Termux (default true). */
  openUrl?: boolean;
  onCode?: (code: DeviceLoginCode, renewals: number) => void;
}

export const NETWORK_RETRY_MESSAGE = 'Connection problem — retrying…';
export const NETWORK_RETRY_MESSAGE_ASCII = 'Connection problem - retrying...';

export type DeviceLoginRunOutcome = DeviceLoginSuccess | 'cancelled' | DeviceLoginFailure;

export function isDeviceLoginFailure(value: unknown): value is DeviceLoginFailure {
  return typeof value === 'object' && value !== null && 'code' in value && 'message' in value;
}

export function isDeviceLoginSuccess(value: unknown): value is DeviceLoginSuccess {
  return typeof value === 'object' && value !== null && 'token' in value && 'user' in value;
}

export function formatAccountName(user: OrdoUser): string {
  return user.username ? `@${user.username}` : user.first_name ?? `user ${user.telegram_id}`;
}

export function formatSignedInLine(result: DeviceLoginSuccess, ascii = false): string {
  const name = formatAccountName(result.user);
  const sep = ascii ? ' | ' : ' · ';
  const balance =
    typeof result.balanceCredits === 'number' && Number.isFinite(result.balanceCredits)
      ? `${sep}${formatBalanceCredits(result.balanceCredits, ascii)}`
      : '';
  return `Signed in as ${name}${balance}`;
}

export function maybeOpenTermuxUrl(url: string): void {
  const termux = Boolean(process.env.TERMUX_VERSION) || /com\.termux/i.test(process.env.PREFIX ?? '');
  if (!termux) return;
  try {
    const child = spawn('termux-open-url', [url], { stdio: 'ignore', detached: true });
    child.on('error', () => undefined);
    child.unref();
  } catch {
    // Printing the link is enough when termux-open-url is unavailable.
  }
}

export interface DeviceLoginFlow {
  readonly state: DeviceLoginState;
  getState(): DeviceLoginState;
  subscribe(listener: (state: DeviceLoginState) => void): () => void;
  run(): Promise<DeviceLoginRunOutcome | null>;
  cancel(): void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRetryable(error: unknown): boolean {
  if (error instanceof AuthError) return false;
  if (error instanceof NetworkError || error instanceof ServerError) return true;
  if (error instanceof OrdoError) {
    if (typeof error.status === 'number' && error.status >= 500) return true;
    return error.code === 'network_error';
  }
  return isTransientNetworkError(error) || error instanceof TypeError;
}

export function createDeviceLoginFlow(
  services: CliServices,
  options: DeviceLoginOptions = {},
): DeviceLoginFlow {
  const renewOnExpiry = options.renewOnExpiry === true;
  const fetchBalance = options.fetchBalance === true;
  const pollIntervalMs = Math.max(1, options.pollIntervalMs ?? 2000);
  const retryBaseMs = Math.max(1, options.networkRetryBaseMs ?? 1000);
  const retryMaxMs = Math.max(retryBaseMs, options.networkRetryMaxMs ?? 5000);
  const client = services.api(null);

  let state: DeviceLoginState = { phase: 'idle' };
  let cancelled = false;
  let cancelResolve: ((value: 'cancelled') => void) | null = null;
  const cancelPromise = new Promise<'cancelled'>((resolve) => {
    cancelResolve = resolve;
  });
  const listeners = new Set<(state: DeviceLoginState) => void>();
  let started = false;

  const setState = (next: DeviceLoginState): void => {
    state = next;
    for (const listener of listeners) {
      try {
        listener(state);
      } catch {
        // A UI listener failure must never abort the login state machine.
      }
    }
  };

  const untilCancel = <T>(promise: Promise<T>): Promise<T | 'cancelled'> => {
    if (cancelled) return Promise.resolve('cancelled');
    return Promise.race([promise, cancelPromise]);
  };

  const sleep = async (ms: number): Promise<boolean> => {
    if (cancelled) return false;
    const result = await untilCancel(services.clock.sleep(Math.max(0, ms)).then(() => 'slept' as const));
    return result === 'slept';
  };

  const makeCode = (startedCode: DeviceStartResponse): DeviceLoginCode => {
    const expiresInSeconds =
      Number.isFinite(startedCode.expires_in) && startedCode.expires_in > 0 ? startedCode.expires_in : 600;
    return {
      verificationUrl: startedCode.verification_url,
      deviceCode: startedCode.device_code,
      expiresInSeconds,
      expiresAtMs: services.clock.now().getTime() + expiresInSeconds * 1000,
    };
  };

  const backoff = (attempt: number): number =>
    Math.min(retryMaxMs, retryBaseMs * 2 ** Math.min(Math.max(0, attempt - 1), 5));

  const requestCode = async (renewals: number): Promise<DeviceLoginCode | null> => {
    let attempt = 0;
    for (;;) {
      if (cancelled) return null;
      setState({
        phase: renewals > 0 ? 'requesting' : 'requesting',
        renewals,
        ...(renewals > 0
          ? { message: 'Refreshing sign-in link…' }
          : undefined),
      });
      try {
        const startedCode = await untilCancel(
          client.startDeviceAuth({
            client_version: services.version,
            platform: platform(),
            hostname: hostname(),
          }),
        );
        if (startedCode === 'cancelled' || cancelled) return null;
        const code = makeCode(startedCode);
        if (options.openUrl !== false) maybeOpenTermuxUrl(code.verificationUrl);
        options.onCode?.(code, renewals);
        setState({ phase: 'waiting', code, renewals });
        return code;
      } catch (error) {
        if (cancelled) return null;
        if (!isRetryable(error)) {
          setState({
            phase: 'failed',
            failure: { code: 'error', message: errorMessage(error) },
          });
          return null;
        }
        attempt += 1;
        setState({
          phase: 'retrying',
          code: null,
          renewals,
          attempt,
          message: NETWORK_RETRY_MESSAGE,
        });
        if (!(await sleep(backoff(attempt)))) return null;
      }
    }
  };

  const storeCredentials = async (result: Extract<TokenPollResult, { status: 'ok' }>): Promise<void> => {
    if (result.deviceId && result.deviceSecret && services.credentials.setCredentials) {
      await services.credentials.setCredentials({
        token: result.token,
        deviceId: result.deviceId,
        deviceSecret: result.deviceSecret,
      });
      return;
    }
    await services.credentials.setToken(result.token);
    if (result.deviceId && result.deviceSecret && services.credentials.setDeviceCredentials) {
      await services.credentials.setDeviceCredentials({
        deviceId: result.deviceId,
        deviceSecret: result.deviceSecret,
      });
    }
  };

  const safeBalance = async (token: string): Promise<number | undefined> => {
    if (!fetchBalance) return undefined;
    try {
      const me = await services.api(token).me();
      return resolveCredits(me.balance_credits, me.balance_cents);
    } catch {
      return undefined;
    }
  };

  const run = async (): Promise<DeviceLoginRunOutcome | null> => {
    if (started) return 'cancelled';
    started = true;
    if (cancelled) return 'cancelled';

    let renewals = 0;
    let code = await requestCode(renewals);
    if (!code) {
      if (cancelled) return 'cancelled';
      return state.phase === 'failed' ? state.failure : null;
    }

    for (;;) {
      if (cancelled) return 'cancelled';
      if (services.clock.now().getTime() >= code.expiresAtMs) {
        if (!renewOnExpiry) {
          const failure: DeviceLoginFailure = {
            code: 'expired',
            message: 'Login expired. Run `ordo login` to try again.',
          };
          setState({ phase: 'failed', failure });
          return failure;
        }
        renewals += 1;
        const fresh = await requestCode(renewals);
        if (!fresh) {
          if (cancelled) return 'cancelled';
          return state.phase === 'failed' ? state.failure : null;
        }
        code = fresh;
        continue;
      }

      let result: TokenPollResult | 'cancelled';
      try {
        result = await untilCancel(client.pollDeviceToken(code.deviceCode));
      } catch (error) {
        if (cancelled) return 'cancelled';
        if (!isRetryable(error)) {
          const failure: DeviceLoginFailure = { code: 'error', message: errorMessage(error) };
          setState({ phase: 'failed', failure });
          return failure;
        }
        const attempt = 1 + (state.phase === 'retrying' ? state.attempt : 0);
        setState({
          phase: 'retrying',
          code,
          renewals,
          attempt,
          message: NETWORK_RETRY_MESSAGE,
        });
        if (!(await sleep(backoff(attempt)))) return 'cancelled';
        continue;
      }

      if (result === 'cancelled' || cancelled) return 'cancelled';

      if (state.phase === 'retrying') {
        setState({ phase: 'waiting', code, renewals });
      }

      if (result.status === 'ok') {
        if (cancelled) return 'cancelled';
        await storeCredentials(result);
        if (cancelled) return 'cancelled';
        const balanceCredits = await safeBalance(result.token);
        if (cancelled) return 'cancelled';
        const success: DeviceLoginSuccess = {
          token: result.token,
          user: result.user,
          ...(result.deviceId ? { deviceId: result.deviceId } : {}),
          ...(result.deviceSecret ? { deviceSecret: result.deviceSecret } : {}),
          ...(balanceCredits !== undefined ? { balanceCredits } : {}),
        };
        setState({ phase: 'approved', result: success });
        return success;
      }

      if (result.status === 'expired' || result.status === 'unknown_code') {
        if (renewOnExpiry) {
          renewals += 1;
          const fresh = await requestCode(renewals);
          if (!fresh) {
            if (cancelled) return 'cancelled';
            return state.phase === 'failed' ? state.failure : null;
          }
          code = fresh;
          continue;
        }
        const failure: DeviceLoginFailure =
          result.status === 'expired'
            ? { code: 'expired', message: 'Login expired. Run `ordo login` to try again.' }
            : {
                code: 'unknown_code',
                message: 'The server did not recognize this login code. Run `ordo login` again.',
              };
        setState({ phase: 'failed', failure });
        return failure;
      }

      const remaining = code.expiresAtMs - services.clock.now().getTime();
      if (remaining <= 0) continue;
      if (!(await sleep(Math.min(pollIntervalMs, remaining)))) return 'cancelled';
    }
  };

  return {
    get state() {
      return state;
    },
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    run,
    cancel() {
      if (cancelled) return;
      cancelled = true;
      cancelResolve?.('cancelled');
      if (state.phase !== 'approved' && state.phase !== 'failed') {
        setState({ phase: 'cancelled' });
      }
    },
  };
}

/** One-shot device-code request for scripted/non-TTY first-run output (no polling). */
export async function requestDeviceCodeOnce(
  services: CliServices,
): Promise<DeviceLoginCode> {
  const client = services.api(null);
  const startedCode = await client.startDeviceAuth({
    client_version: services.version,
    platform: platform(),
    hostname: hostname(),
  });
  const expiresInSeconds =
    Number.isFinite(startedCode.expires_in) && startedCode.expires_in > 0 ? startedCode.expires_in : 600;
  return {
    verificationUrl: startedCode.verification_url,
    deviceCode: startedCode.device_code,
    expiresInSeconds,
    expiresAtMs: services.clock.now().getTime() + expiresInSeconds * 1000,
  };
}

