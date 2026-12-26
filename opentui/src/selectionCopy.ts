import { clipboardCommandsFor, runClipboardCommand } from '../../src/ui/clipboard.js';

export type SelectionToastKind = 'success' | 'error';

export interface SelectionLike {
  getSelectedText?: () => string;
}

export interface SelectionCopyDeps {
  copyToClipboardOSC52: (text: string) => boolean;
  showToast: (message: string, kind: SelectionToastKind) => void;
  copyTextToSystemClipboardImpl?: typeof copyTextToSystemClipboard;
}

export interface SelectionCopyHandle {
  handleSelection: (selection: SelectionLike) => void;
  dispose: () => void;
}

export interface SystemClipboardOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  signal?: AbortSignal;
  timeoutMs?: number;
  isAvailable?: (name: string) => boolean;
  runCommand?: (command: ReturnType<typeof clipboardCommandsFor>[number], text: string) => Promise<boolean>;
}

const CLIPBOARD_FALLBACK_REMOTE_ENV = 'ORDODEV_CLIPBOARD_FALLBACK_REMOTE';

function isRemoteSession(env: NodeJS.ProcessEnv): boolean {
  const remote = env.SSH_CONNECTION?.trim() || env.SSH_CLIENT?.trim() || env.SSH_TTY?.trim();
  if (!remote) return false;
  return env[CLIPBOARD_FALLBACK_REMOTE_ENV]?.trim() !== '1';
}

export async function copyTextToSystemClipboard(
  text: string,
  options: SystemClipboardOptions = {},
): Promise<boolean> {
  if (!text) return false;
  if (options.signal?.aborted) return false;
  const env = options.env ?? process.env;
  if (isRemoteSession(env)) return false;
  const platform = options.platform ?? process.platform;
  const commands = clipboardCommandsFor(platform, env, options.isAvailable);
  const run =
    options.runCommand ??
    ((command, value) =>
      runClipboardCommand(command, value, { timeoutMs: options.timeoutMs ?? 1500 }));
  for (const command of commands) {
    if (options.signal?.aborted) return false;
    let ok = false;
    try {
      ok = await run(command, text);
    } catch {
      ok = false;
    }
    if (ok) return true;
    if (options.signal?.aborted) return false;
  }
  return false;
}

export function createSelectionCopyHandler(deps: SelectionCopyDeps): SelectionCopyHandle {
  const copyImpl = deps.copyTextToSystemClipboardImpl ?? copyTextToSystemClipboard;
  let mounted = true;
  let inFlight: AbortController | undefined;
  let generation = 0;

  const handleSelection = (selection: SelectionLike) => {
    let text = '';
    try {
      text = selection?.getSelectedText?.() ?? '';
    } catch {
      return;
    }
    if (!text) return;

    inFlight?.abort();
    inFlight = undefined;

    const ticket = ++generation;
    let copiedWithOsc52 = false;
    try {
      copiedWithOsc52 = deps.copyToClipboardOSC52(text) === true;
    } catch {
      copiedWithOsc52 = false;
    }

    const controller = new AbortController();
    inFlight = controller;

    const finish = (copiedWithSystemClipboard: boolean) => {
      if (!mounted || ticket !== generation) return;
      if (inFlight === controller) inFlight = undefined;
      if (controller.signal.aborted) return;
      const copied = copiedWithSystemClipboard || copiedWithOsc52;
      deps.showToast(
        copied ? 'Copied to clipboard' : 'Unable to copy selection',
        copied ? 'success' : 'error',
      );
    };

    let result: Promise<boolean>;
    try {
      result = Promise.resolve(copyImpl(text, { signal: controller.signal }));
    } catch {
      result = Promise.resolve(false);
    }
    void result.then(finish).catch(() => finish(false));
  };

  const dispose = () => {
    mounted = false;
    inFlight?.abort();
    inFlight = undefined;
  };

  return { handleSelection, dispose };
}
