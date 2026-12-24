/** Terminal painter for the welcome/login screen: no scroll region, no alt screen, clean restore. */

import { ansiColorCode } from './gradient.js';
import { type Theme } from './theme.js';
import { CLEAR_SCREEN } from './terminal.js';
import {
  type WelcomeLine,
  type WelcomeSegment,
} from './welcomeView.js';

const HIDE_CURSOR = '\x1b[?25l';
const SHOW_CURSOR = '\x1b[?25h';
const CLEAR_SCREEN_AND_SCROLLBACK = '\x1b[2J\x1b[3J\x1b[H';

const NAMED_COLORS: Record<string, string> = {
  black: '30',
  red: '31',
  green: '32',
  yellow: '33',
  blue: '34',
  magenta: '35',
  cyan: '36',
  white: '37',
  gray: '90',
  grey: '90',
};

function segmentAnsi(seg: WelcomeSegment, theme: Theme, hyperlink: boolean): string {
  if (!theme.color) {
    return seg.href && hyperlink ? `\x1b]8;;${seg.href}\x07${seg.text}\x1b]8;;\x07` : seg.text;
  }
  const codes: string[] = [];
  if (seg.bold) codes.push('1');
  if (seg.dim) codes.push('2');
  if (seg.italic) codes.push('3');
  if (seg.inverse) codes.push('7');
  if (seg.color) {
    if (seg.color.startsWith('#')) {
      const code = ansiColorCode(seg.color, theme.colorDepth, false);
      if (code) codes.push(code);
    } else {
      const code = NAMED_COLORS[seg.color];
      if (code) codes.push(code);
    }
  }
  if (seg.bg) {
    if (seg.bg.startsWith('#')) {
      const code = ansiColorCode(seg.bg, theme.colorDepth, true);
      if (code) codes.push(code);
    }
  }
  let styled = seg.text;
  if (codes.length > 0) styled = `\x1b[${codes.join(';')}m${seg.text}\x1b[0m`;
  if (seg.href && hyperlink) {
    return `\x1b]8;;${seg.href}\x07${styled}\x1b]8;;\x07`;
  }
  return styled;
}

export function renderWelcomeLineAnsi(line: WelcomeLine, theme: Theme, hyperlink = true): string {
  return line.segments.map((seg) => segmentAnsi(seg, theme, hyperlink)).join('');
}

export interface WelcomePaintInfo {
  width: number;
  height: number;
  elapsedMs: number;
  frameIndex: number;
}

export interface WelcomeScreenOptions {
  write: (data: string) => void;
  stdin?: NodeJS.ReadStream;
  stdout?: NodeJS.WriteStream;
  env?: NodeJS.ProcessEnv;
  theme: Theme;
  hyperlinks?: boolean;
  now?: () => number;
  onCancel: () => void;
  render: (info: WelcomePaintInfo) => readonly WelcomeLine[];
}

export class WelcomeScreen {
  private readonly stdin: NodeJS.ReadStream;
  private readonly stdout: NodeJS.WriteStream;
  private readonly env: NodeJS.ProcessEnv;
  private readonly write: (data: string) => void;
  private readonly theme: Theme;
  private readonly hyperlink: boolean;
  private readonly now: () => number;
  private readonly startedAt: number;
  private width: number;
  private height: number;
  private previous: string[] = [];
  private previousWidth = 0;
  private previousHeight = 0;
  private clearNext = true;
  private clearScrollbackNext = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private paintScheduled = false;
  private active = false;
  private rawEnabled = false;
  private lastRows = 0;

  constructor(private readonly options: WelcomeScreenOptions) {
    this.stdin = options.stdin ?? process.stdin;
    this.stdout = options.stdout ?? process.stdout;
    this.env = options.env ?? process.env;
    this.write = options.write;
    this.theme = options.theme;
    this.now = options.now ?? (() => Date.now());
    this.startedAt = this.now();
    this.width = Math.max(1, Math.floor(this.stdout.columns || 80));
    this.height = Math.max(1, Math.floor(this.stdout.rows || 24));
    const term = (this.env.TERM ?? '').toLowerCase();
    this.hyperlink =
      options.hyperlinks ??
      (this.theme.color &&
        Boolean(this.stdout.isTTY) &&
        term !== 'dumb' &&
        this.env.ORDODEV_HYPERLINKS !== '0');
  }

  get size(): { width: number; height: number } {
    return { width: this.width, height: this.height };
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    try {
      const stdin = this.stdin as NodeJS.ReadStream & {
        setRawMode?: (mode: boolean) => void;
        isRaw?: boolean;
      };
      if (stdin.isTTY && typeof stdin.setRawMode === 'function') {
        stdin.setRawMode(true);
        this.rawEnabled = true;
      }
      stdin.resume?.();
    } catch {
      // A non-TTY stdin cannot enter raw mode; rendering still works.
    }
    this.stdin.on('data', this.onData);
    this.stdout.on('resize', this.onResize);
    process.on('SIGWINCH', this.onResize);
    process.on('SIGINT', this.onSigint);
    this.write(HIDE_CURSOR);
    this.paint();
    this.timer = setInterval(() => {
      if (this.active) this.paint();
    }, 50);
    (this.timer as unknown as { unref?: () => void }).unref?.();
  }

  requestPaint(): void {
    if (!this.active || this.paintScheduled) return;
    this.paintScheduled = true;
    queueMicrotask(() => {
      this.paintScheduled = false;
      if (this.active) this.paint();
    });
  }

  stop(options: { clear?: boolean } = {}): void {
    if (!this.active) return;
    this.active = false;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.stdin.off('data', this.onData);
    this.stdout.off('resize', this.onResize);
    process.off('SIGWINCH', this.onResize);
    process.off('SIGINT', this.onSigint);
    try {
      const stdin = this.stdin as NodeJS.ReadStream & { setRawMode?: (mode: boolean) => void };
      if (this.rawEnabled && typeof stdin.setRawMode === 'function') {
        stdin.setRawMode(false);
      }
    } catch {
      // Ignore terminals without raw mode.
    }
    let suffix = SHOW_CURSOR;
    if (options.clear) {
      suffix = `${SHOW_CURSOR}${CLEAR_SCREEN_AND_SCROLLBACK}`;
      this.previous = [];
      this.lastRows = 0;
    } else if (this.lastRows > 0) {
      const row = Math.min(Math.max(1, this.height), this.lastRows);
      suffix = `${SHOW_CURSOR}\x1b[${row};1H\r\n`;
    }
    this.write(suffix);
  }

  private readSize(): void {
    const nextWidth = Math.max(1, Math.floor(this.stdout.columns || 80));
    const nextHeight = Math.max(1, Math.floor(this.stdout.rows || 24));
    if (nextWidth !== this.width || nextHeight !== this.height) {
      this.width = nextWidth;
      this.height = nextHeight;
      this.clearNext = true;
      this.clearScrollbackNext = this.previous.length > 0;
      this.previous = [];
      this.previousWidth = 0;
      this.previousHeight = 0;
    }
  }

  private readonly onData = (data: string | Buffer): void => {
    const text = typeof data === 'string' ? data : data.toString('utf8');
    if (text.includes('\x03')) {
      this.options.onCancel();
      return;
    }
    if (text === '\x1b') {
      this.options.onCancel();
    }
  };

  private readonly onResize = (): void => {
    this.readSize();
    this.requestPaint();
  };

  private readonly onSigint = (): void => {
    this.options.onCancel();
  };

  private readonly paint = (): void => {
    if (!this.active) return;
    this.readSize();
    const elapsedMs = Math.max(0, this.now() - this.startedAt);
    const frameIndex = Math.floor(elapsedMs / 45);
    let lines: readonly WelcomeLine[];
    try {
      lines = this.options.render({
        width: this.width,
        height: this.height,
        elapsedMs,
        frameIndex,
      });
    } catch {
      return;
    }
    const capped = lines.slice(0, this.height);
    const rendered = capped.map((item) => renderWelcomeLineAnsi(item, this.theme, this.hyperlink));
    const forceFull =
      this.clearNext ||
      this.width !== this.previousWidth ||
      this.height !== this.previousHeight ||
      this.previous.length === 0;

    let output = '';
    if (forceFull) {
      output += this.clearScrollbackNext ? CLEAR_SCREEN_AND_SCROLLBACK : CLEAR_SCREEN;
    }
    const maxRows = Math.max(rendered.length, this.previous.length);
    for (let index = 0; index < maxRows; index += 1) {
      const row = rendered[index];
      const previousRow = this.previous[index];
      if (!forceFull && row === previousRow) continue;
      output += `\x1b[${index + 1};1H\x1b[2K`;
      if (row !== undefined) output += row;
    }
    if (output !== '') this.write(output);
    this.previous = rendered;
    this.previousWidth = this.width;
    this.previousHeight = this.height;
    this.clearNext = false;
    this.clearScrollbackNext = false;
    this.lastRows = rendered.length;
  };
}
