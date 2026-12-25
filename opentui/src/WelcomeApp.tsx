import { TextAttributes } from '@opentui/core';
import { useKeyboard, useRenderer, useTerminalDimensions } from '@opentui/react';
import { useEffect, useRef, useState } from 'react';
import type { DeviceLoginFlow, DeviceLoginState } from '../../src/cli/deviceLogin.js';
import type { WelcomeReason } from '../../src/ui/welcomeView.js';
import { buildWelcomeScreen, type WelcomeFlowView } from '../../src/ui/welcomeView.js';
import { resolveTheme } from '../../src/ui/theme.js';
import { shouldAnimateMascot } from '../../src/ui/mascot.js';
import { StyledLines } from './Segments.js';

export interface WelcomeAppProps {
  flow: DeviceLoginFlow;
  reason: WelcomeReason;
  env?: NodeJS.ProcessEnv;
  onCancel: () => void;
  onReady: () => void;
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

export function WelcomeApp({ flow, reason, env, onCancel }: WelcomeAppProps) {
  const renderer = useRenderer();
  const { width, height } = useTerminalDimensions();
  const environment = env ?? process.env;
  const theme = resolveTheme(environment, true);
  const animateMascot = shouldAnimateMascot(theme, environment);
  const [view, setView] = useState<WelcomeFlowView>(() => viewFromState(flow.getState(), { phase: 'requesting' }));
  const [elapsedMs, setElapsedMs] = useState(0);
  const startRef = useRef(Date.now());

  useEffect(() => {
    setView(viewFromState(flow.getState(), view));
    return flow.subscribe((state) => {
      setView((previous) => viewFromState(state, previous));
    });
  }, [flow]);

  useEffect(() => {
    const timer = setInterval(() => setElapsedMs(Date.now() - startRef.current), 100);
    if (typeof timer.unref === 'function') timer.unref();
    return () => clearInterval(timer);
  }, []);

  useKeyboard((key) => {
    if ((key.ctrl && key.name === 'c') || key.name === 'escape' || key.name === 'esc') {
      onCancel();
    }
  });

  useEffect(() => {
    if (renderer.isDestroyed) return;
    renderer.setTerminalTitle('OrdoDev · Sign in');
  }, [renderer]);

  const lines = buildWelcomeScreen({
    width,
    height,
    theme,
    flow: view,
    reason,
    elapsedMs,
    spinnerTick: Math.floor(elapsedMs / 100),
    mascotTick: animateMascot ? Math.floor(elapsedMs / 333) : 0,
  }).map((item) => ({
    segments: item.segments.map((segment) => ({ ...segment })),
  }));

  return (
    <box flexDirection="column" width="100%" height="100%" alignItems="center" justifyContent="center">
      <StyledLines lines={lines} theme={theme} textAlign="left" selectable={false} />
    </box>
  );
}

export { TextAttributes };
