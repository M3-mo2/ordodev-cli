/** Cross-platform clipboard copy with command picker + OSC 52 fallback (never throws). */

import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';

export type ClipboardEncoding = 'utf8' | 'utf16le';

export interface ClipboardCommand {
  command: string;
  args: string[];
  /** Encoding of the bytes written to stdin. Defaults to UTF-8. */
  encoding?: ClipboardEncoding;
  /** Prefix UTF-16LE input with a BOM (Windows clip.exe). */
  bom?: boolean;
}

/**
 * Reads raw UTF-8 bytes from stdin (Node always writes UTF-8), decodes them
 * explicitly as UTF-8 and hands the Unicode string to Set-Clipboard. This
 * avoids Windows' console codepage (CP437/CP1256) mangling Arabic text.
 */
export const WINDOWS_SET_CLIPBOARD_SCRIPT =
  "$s=[Console]::OpenStandardInput();$m=New-Object System.IO.MemoryStream;$s.CopyTo($m);Set-Clipboard -Value ([System.Text.Encoding]::UTF8.GetString($m.ToArray()))";

export type ClipboardMethod = 'command' | 'osc52' | 'unavailable';

export interface ClipboardResult {
  ok: boolean;
  method: ClipboardMethod;
  chars: number;
}

export interface ClipboardRendererLike {
  copyToClipboardOSC52?(text: string, target?: number): boolean;
  isOsc52Supported?(): boolean;
}

function defaultIsAvailable(name: string, env: NodeJS.ProcessEnv): boolean {
  const pathValue = env.PATH ?? env.Path ?? '';
  const dirs = pathValue.split(delimiter).filter((dir) => dir.length > 0);
  const extensions =
    process.platform === 'win32'
      ? (env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').filter((ext) => ext.length > 0)
      : [''];
  for (const dir of dirs) {
    for (const extension of extensions) {
      try {
        accessSync(join(dir, `${name}${extension}`), constants.X_OK);
        return true;
      } catch {
        // Try next candidate.
      }
    }
  }
  return false;
}

/** Ordered clipboard commands for the platform, filtered by availability. */
export function clipboardCommandsFor(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  isAvailable: (name: string) => boolean = (name) => defaultIsAvailable(name, env),
): ClipboardCommand[] {
  if (platform === 'win32') {
    return [
      {
        command: 'powershell.exe',
        args: ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SET_CLIPBOARD_SCRIPT],
      },
      { command: 'clip', args: [], encoding: 'utf16le', bom: true },
    ];
  }
  if (platform === 'darwin') return [{ command: 'pbcopy', args: [] }];
  const candidates: ClipboardCommand[] = [
    { command: 'wl-copy', args: [] },
    { command: 'xclip', args: ['-selection', 'clipboard'] },
    { command: 'xsel', args: ['--clipboard', '--input'] },
  ];
  if (!env.WAYLAND_DISPLAY && !env.WAYLAND_SOCKET) {
    const wlIndex = candidates.findIndex((candidate) => candidate.command === 'wl-copy');
    if (wlIndex >= 0) {
      const [wl] = candidates.splice(wlIndex, 1);
      if (wl) candidates.push(wl);
    }
  }
  return candidates.filter((candidate) => isAvailable(candidate.command));
}

/** OSC 52 sequence for clipboard; wraps tmux passthrough when `tmux` is true. */
export function buildOsc52Sequence(text: string, options: { tmux?: boolean } = {}): string {
  const encoded = Buffer.from(text, 'utf8').toString('base64');
  const sequence = `\x1b]52;c;${encoded}\x07`;
  if (!options.tmux) return sequence;
  return `\x1bPtmux;${sequence.replace(/\x1b/g, '\x1b\x1b')}\x1b\\`;
}

/** Exact stdin bytes for a clipboard command (UTF-8 by default, never latin1/binary). */
export function encodeClipboardInput(command: ClipboardCommand, text: string): Buffer {
  if (command.encoding === 'utf16le') {
    const body = Buffer.from(text, 'utf16le');
    return command.bom ? Buffer.concat([Buffer.from([0xff, 0xfe]), body]) : body;
  }
  return Buffer.from(text, 'utf8');
}

export function runClipboardCommand(
  command: ClipboardCommand,
  text: string,
  options: { timeoutMs?: number; spawnFn?: typeof spawn } = {},
): Promise<boolean> {
  const spawnFn = options.spawnFn ?? spawn;
  const timeoutMs = options.timeoutMs ?? 1000;
  return new Promise<boolean>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve(ok);
    };
    try {
      const child = spawnFn(command.command, command.args, {
        stdio: ['pipe', 'ignore', 'ignore'],
        windowsHide: true,
      });
      child.once('error', () => finish(false));
      child.once('close', (code) => finish(code === 0));
      if (child.stdin) {
        child.stdin.on('error', () => undefined);
        child.stdin.end(encodeClipboardInput(command, text));
      }
      timer = setTimeout(() => {
        try {
          child.kill('SIGTERM');
        } catch {
          // Ignore.
        }
        finish(false);
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
    } catch {
      finish(false);
    }
  });
}

export interface CopyToClipboardOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  isAvailable?: (name: string) => boolean;
  runCommand?: (command: ClipboardCommand, text: string) => Promise<boolean>;
  renderer?: ClipboardRendererLike;
  write?: (data: string) => void;
  tmux?: boolean;
}

/** Try platform clipboard commands, then OSC 52 fallback; resolves unavailable instead of throwing. */
export async function copyToClipboard(
  text: string,
  options: CopyToClipboardOptions = {},
): Promise<ClipboardResult> {
  const chars = text.length;
  if (text === '') return { ok: false, method: 'unavailable', chars: 0 };
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const commands = clipboardCommandsFor(platform, env, options.isAvailable);
  const run =
    options.runCommand ?? ((command: ClipboardCommand, value: string) => runClipboardCommand(command, value));
  for (const command of commands) {
    try {
      if (await run(command, text)) return { ok: true, method: 'command', chars };
    } catch {
      // Try next backend.
    }
  }
  const renderer = options.renderer;
  if (renderer?.copyToClipboardOSC52) {
    try {
      if (renderer.isOsc52Supported?.() !== false && renderer.copyToClipboardOSC52(text)) {
        return { ok: true, method: 'osc52', chars };
      }
    } catch {
      // Fall through to raw OSC 52 write.
    }
  }
  if (options.write) {
    try {
      options.write(
        buildOsc52Sequence(text, { tmux: options.tmux ?? Boolean(env.TMUX) }),
      );
      return { ok: true, method: 'osc52', chars };
    } catch {
      // Unavailable.
    }
  }
  return { ok: false, method: 'unavailable', chars };
}

export function clipboardToastText(result: Pick<ClipboardResult, 'ok' | 'chars'>): string {
  if (!result.ok) return 'Clipboard unavailable';
  return `Copied ${result.chars} chars`;
}
