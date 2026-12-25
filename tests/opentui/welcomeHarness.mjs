/** Deterministic OpenTUI welcome/login screen harness for PTY e2e. */
import { runOpenTuiWelcome } from '../../dist/opentui/app.mjs';

let cancelled = false;
const services = {
  version: '0.19.0',
  io: {
    outLine: (text) => console.log(text),
    errLine: (text) => console.error(text),
    writeOut: (text) => process.stdout.write(text),
    writeErr: (text) => process.stderr.write(text),
  },
  api: () => ({
    startDeviceAuth: async () => ({
      device_code: 'dev-e2e-1',
      verification_url: 'https://t.me/OrdoLabsBot?start=dev_dev-e2e-1',
      expires_in: 600,
    }),
    pollDeviceToken: async () => ({ status: 'pending' }),
    me: async () => ({ user: { telegram_id: 1, username: 'e2e' }, balance_credits: 12.5 }),
  }),
  clock: {
    now: () => new Date(),
    sleep: (ms) =>
      new Promise((resolve) => {
        const timer = setTimeout(resolve, Math.min(ms, 100));
        if (typeof timer.unref === 'function') timer.unref();
      }),
  },
  credentials: {
    setCredentials: async () => undefined,
  },
  logger: { debug: () => undefined, warn: () => undefined },
};
const outcome = await runOpenTuiWelcome({ services, reason: 'first-run' });
process.stdout.write(`WELCOME_OUTCOME ${outcome.status}\n`);
void cancelled;
