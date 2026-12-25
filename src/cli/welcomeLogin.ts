/** Interactive first-run sign-in screen orchestration shared with `ordo login`. */

import { resolveTheme } from '../ui/theme.js';
import { logoRevealFrames } from '../ui/logo.js';
import type { StyledLine } from '../ui/entryLines.js';
import {
  buildWelcomeScreen,
  formatWelcomeText,
  welcomeLineText,
  WELCOME_CANCELLED,
  type WelcomeFlowView,
  type WelcomeReason,
  type WelcomeViewInput,
} from '../ui/welcomeView.js';
import { WelcomeScreen } from '../ui/welcomeScreen.js';
import type { CliServices, CliTerminal } from './context.js';
import {
  createDeviceLoginFlow,
  formatSignedInLine,
  isDeviceLoginFailure,
  isDeviceLoginSuccess,
  requestDeviceCodeOnce,
  type DeviceLoginFailure,
  type DeviceLoginState,
  type DeviceLoginSuccess,
} from './deviceLogin.js';

export interface WelcomeLoginOptions {
  reason?: WelcomeReason;
  terminal?: CliTerminal;
  /** Test seam; production resolves from process.stdin/stdout.isTTY. */
  interactive?: boolean;
}

export type WelcomeLoginOutcome =
  | { status: 'approved'; result: DeviceLoginSuccess; successLine: string }
  | { status: 'cancelled' }
  | { status: 'failed'; failure?: DeviceLoginFailure; message?: string };

function resolveTerminal(terminal: CliTerminal | undefined): {
  stdin: NodeJS.ReadStream;
  stdout: NodeJS.WriteStream;
  env: NodeJS.ProcessEnv;
  interactive: boolean;
} {
  const stdin = terminal?.stdin ?? process.stdin;
  const stdout = terminal?.stdout ?? process.stdout;
  const env = terminal?.env ?? process.env;
  const interactive =
    terminal?.isTTY ?? (Boolean((stdin as unknown as { isTTY?: boolean }).isTTY) && Boolean(stdout.isTTY));
  return { stdin, stdout, env, interactive };
}

export function isInteractiveTerminal(terminal?: CliTerminal): boolean {
  return resolveTerminal(terminal).interactive;
}

function viewFromState(state: DeviceLoginState, previous: WelcomeFlowView): WelcomeFlowView {
  switch (state.phase) {
    case 'requesting':
      return {
        phase: 'requesting',
        renewals: state.renewals,
        ...(state.message ? { message: state.message } : {}),
        ...(previous.verificationUrl ? { verificationUrl: previous.verificationUrl } : {}),
        ...(previous.deviceCode ? { deviceCode: previous.deviceCode } : {}),
      };
    case 'waiting':
      return {
        phase: 'waiting',
        verificationUrl: state.code.verificationUrl,
        deviceCode: state.code.deviceCode,
        renewals: state.renewals,
      };
    case 'retrying':
      return {
        phase: 'retrying',
        renewals: state.renewals,
        message: state.message,
        ...(state.code
          ? { verificationUrl: state.code.verificationUrl, deviceCode: state.code.deviceCode }
          : previous.verificationUrl
            ? { verificationUrl: previous.verificationUrl, deviceCode: previous.deviceCode }
            : {}),
      };
    default:
      return previous;
  }
}

export async function printNonInteractiveSignIn(
  services: CliServices,
): Promise<WelcomeLoginOutcome> {
  const code = await requestDeviceCodeOnce(services);
  services.io.outLine('Open this link in Telegram and press Start:');
  services.io.outLine(`  ${code.verificationUrl}`);
  services.io.errLine(
    'Sign-in needs an interactive terminal. Run `ordo login` to finish signing in.',
  );
  return { status: 'failed', message: 'non-interactive terminal' };
}

export async function runWelcomeLogin(
  services: CliServices,
  options: WelcomeLoginOptions = {},
): Promise<WelcomeLoginOutcome> {
  const reason = options.reason ?? 'first-run';
  const terminal = resolveTerminal(options.terminal ?? services.terminal);
  const interactive = options.interactive ?? terminal.interactive;
  const theme = resolveTheme(terminal.env, interactive, { theme: services.config.theme });
  const ascii = theme.ascii;

  if (!interactive) {
    return printNonInteractiveSignIn(services);
  }

  const flow = createDeviceLoginFlow(services, {
    renewOnExpiry: true,
    fetchBalance: true,
  });
  const animate =
    interactive &&
    theme.color &&
    !theme.ascii &&
    terminal.env.ORDODEV_NO_ANIMATION !== '1';
  const framesCache = new Map<number, readonly StyledLine[][]>();
  const framesFor = (width: number): readonly StyledLine[][] => {
    const cached = framesCache.get(width);
    if (cached) return cached;
    const frames = logoRevealFrames(width, theme);
    framesCache.set(width, frames);
    return frames;
  };

  let currentView: WelcomeFlowView = { phase: 'requesting' };
  let screen: WelcomeScreen | null = null;
  let settled = false;

  return new Promise<WelcomeLoginOutcome>((resolve) => {
    const finish = (outcome: WelcomeLoginOutcome, afterStop?: () => void): void => {
      if (settled) return;
      settled = true;
      unsubscribe();
      screen?.stop({ clear: outcome.status === 'approved' });
      afterStop?.();
      resolve(outcome);
    };

    const unsubscribe = flow.subscribe((state) => {
      currentView = viewFromState(state, currentView);
      if (state.phase === 'approved') {
        const successLine = formatSignedInLine(state.result, ascii);
        finish(
          { status: 'approved', result: state.result, successLine },
          () => services.io.outLine(successLine),
        );
        return;
      }
      if (state.phase === 'cancelled') {
        finish({ status: 'cancelled' }, () => services.io.outLine(WELCOME_CANCELLED));
        return;
      }
      if (state.phase === 'failed') {
        finish(
          { status: 'failed', failure: state.failure, message: state.failure.message },
          () => services.io.errLine(state.failure.message),
        );
        return;
      }
      screen?.requestPaint();
    });

    screen = new WelcomeScreen({
      write: (data) => services.io.writeOut(data),
      stdin: terminal.stdin,
      stdout: terminal.stdout,
      env: terminal.env,
      theme,
      onCancel: () => flow.cancel(),
      render: (info) => {
        const input: WelcomeViewInput = {
          width: info.width,
          height: info.height,
          theme,
          flow: currentView,
          reason,
          elapsedMs: info.elapsedMs,
          spinnerTick: Math.floor(info.elapsedMs / 100),
          mascotTick: animate ? Math.floor(info.elapsedMs / 333) : 0,
          ...(animate
            ? {
                logoLines:
                  framesFor(info.width)[
                    Math.min(info.frameIndex, Math.max(0, framesFor(info.width).length - 1))
                  ],
              }
            : {}),
        };
        return buildWelcomeScreen(input);
      },
    });
    screen.start();
    void flow
      .run()
      .then((outcome) => {
        if (settled) return;
        if (outcome === 'cancelled') {
          finish({ status: 'cancelled' }, () => services.io.outLine(WELCOME_CANCELLED));
          return;
        }
        if (isDeviceLoginFailure(outcome)) {
          finish(
            { status: 'failed', failure: outcome, message: outcome.message },
            () => services.io.errLine(outcome.message),
          );
          return;
        }
        if (isDeviceLoginSuccess(outcome)) {
          const successLine = formatSignedInLine(outcome, ascii);
          finish(
            { status: 'approved', result: outcome, successLine },
            () => services.io.outLine(successLine),
          );
          return;
        }
        finish({ status: 'failed', message: 'Sign-in did not complete.' });
      })
      .catch((error: unknown) => {
        if (settled) return;
        const message = error instanceof Error ? error.message : String(error);
        finish({ status: 'failed', message }, () => services.io.errLine(message));
      });
  });
}

export { formatWelcomeText, welcomeLineText };
