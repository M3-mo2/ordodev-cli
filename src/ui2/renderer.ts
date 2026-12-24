/** Engine2 frame renderer: Yoga layout + packed screen buffer + diff + inline/alt-screen hosts. */

import { performance } from 'node:perf_hooks';
import { FrameScheduler, resolveFrameIntervalMs } from '../ui/fullscreen.js';
import { isCompactStickySize } from '../ui/stickyFooter.js';
import { resolveStickyFooter } from '../ui/terminalSupport.js';
import {
  CLEAR_SCREEN_AND_SCROLLBACK,
  DISABLE_AUTOWRAP,
  ENABLE_AUTOWRAP,
  ENTER_ALT_SCREEN,
  EXIT_ALT_SCREEN,
  HIDE_CURSOR,
  RESET_SCROLL_REGION,
  SHOW_CURSOR,
  enterScrollRegion,
} from '../ui/terminal.js';
import { layoutStaticNode, layoutTree } from './layout.js';
import type { EngineNode } from './nodes.js';
import { paintStaticNode, paintTree } from './painter.js';
import { createEngineRoot, type EngineRoot } from './reconciler.js';
import {
  createDiffState,
  createScreenPools,
  renderLinesAnsi,
  ScreenBuffer,
  type DiffState,
  type ScreenPools,
} from './screen.js';
import type { EngineStyle, RendererColorDepth } from './style.js';
import {
  BRACKETED_PASTE_DISABLE,
  BRACKETED_PASTE_ENABLE,
  FOCUS_EVENTS_DISABLE,
  FOCUS_EVENTS_ENABLE,
  MOUSE_DISABLE,
  MOUSE_ENABLE,
} from './input.js';
import type { ReactNode } from 'react';

function resolveRendererMode(env: NodeJS.ProcessEnv, isTTY: boolean): 'inline' | 'fullscreen' {
  if (!isTTY) return 'inline';
  if (env.CI === '1' || env.CI === 'true') return 'inline';
  if (env.ORDODEV_INLINE === '1' || env.ORDODEV_INLINE === 'true') return 'inline';
  if (env.ORDODEV_FULLSCREEN === '0' || env.ORDODEV_NO_ALT_SCREEN === '1') return 'inline';
  if (env.ORDODEV_FULLSCREEN === '1' || env.ORDODEV_FULLSCREEN === 'true') return 'fullscreen';
  return 'inline';
}

export const SYNC_BEGIN = '\x1b[?2026h';
export const SYNC_END = '\x1b[?2026l';

export interface Engine2WriteStream {
  write(data: string): unknown;
  columns?: number;
  rows?: number;
  isTTY?: boolean;
  on?(event: string, listener: () => void): unknown;
  off?(event: string, listener: () => void): unknown;
  removeListener?(event: string, listener: () => void): unknown;
}

export interface Engine2Stdin {
  isTTY?: boolean;
  on?(event: string, listener: (data: string | Buffer) => void): unknown;
  off?(event: string, listener: (data: string | Buffer) => void): unknown;
  setRawMode?(mode: boolean): unknown;
  resume?(): unknown;
  pause?(): unknown;
}

export interface Engine2Options {
  stdout: Engine2WriteStream;
  stdin?: Engine2Stdin;
  env?: NodeJS.ProcessEnv;
  columns?: number;
  rows?: number;
  mode?: 'inline' | 'fullscreen';
  sticky?: boolean;
  colorDepth?: RendererColorDepth;
  colorEnabled?: boolean;
  syncOutput?: boolean;
  links?: boolean;
  fps?: number;
  trace?: boolean;
  exitOnCtrlC?: boolean;
  onKey?: (data: string | Buffer) => void;
}

export interface Engine2Stats {
  frames: number;
  commits: number;
  changedRows: number;
  changedCells: number;
  bytes: number;
  lastFrameMs: number;
  lastCommitMs: number;
  staticCommits: number;
}

export function resolveSyncOutput(options: {
  env?: NodeJS.ProcessEnv;
  isTTY?: boolean;
  term?: string;
  colorterm?: string;
  termProgram?: string;
} = {}): boolean {
  const env = options.env ?? process.env;
  const raw = (env.ORDODEV_SYNC_OUTPUT ?? '').trim().toLowerCase();
  if (raw === '0' || raw === 'false' || raw === 'off') return false;
  if (raw === '1' || raw === 'true' || raw === 'on') return true;
  const term = (options.term ?? env.TERM ?? '').toLowerCase();
  if (term === 'dumb') return false;
  if (env.CI === '1' || env.CI === 'true') return false;
  const colorterm = (options.colorterm ?? env.COLORTERM ?? '').toLowerCase();
  if (colorterm === 'truecolor' || colorterm === '24bit') return true;
  const program = (options.termProgram ?? env.TERM_PROGRAM ?? '').toLowerCase();
  if (/kitty|wezterm|ghostty|iterm|alacritty|vscode|foot/.test(program)) return true;
  if (/kitty|wezterm|alacritty|foot|xterm-256color|screen-256color|tmux-256color|truecolor|24bit|direct/.test(term)) {
    return true;
  }
  if (options.isTTY === false) return false;
  if (env.TMUX || env.WT_SESSION) return true;
  return false;
}

export function resolveRendererColorSettings(
  options: {
    env?: NodeJS.ProcessEnv;
    isTTY?: boolean;
    overrides?: { depth?: RendererColorDepth; enabled?: boolean };
  } = {},
): { depth: RendererColorDepth; colorEnabled: boolean; links: boolean } {
  const env = options.env ?? process.env;
  const noColor = env.NO_COLOR !== undefined && env.NO_COLOR !== '';
  const explicitDepth = (env.ORDODEV_COLOR_DEPTH ?? '').trim().toLowerCase();
  const colorterm = (env.COLORTERM ?? '').toLowerCase();
  const term = (env.TERM ?? '').toLowerCase();
  let depth: RendererColorDepth;
  if (options.overrides?.depth) depth = options.overrides.depth;
  else if (explicitDepth === 'truecolor' || explicitDepth === '24bit') depth = 'truecolor';
  else if (explicitDepth === '256') depth = '256';
  else if (explicitDepth === '16') depth = '16';
  else if (explicitDepth === 'none' || explicitDepth === '0') depth = 'none';
  else if (colorterm === 'truecolor' || colorterm === '24bit') depth = 'truecolor';
  else if (/truecolor|24bit|direct/.test(term)) depth = 'truecolor';
  else if (term.includes('256color') || env.COLORTERM) depth = '256';
  else depth = options.isTTY === false ? 'none' : '16';
  const colorEnabled = options.overrides?.enabled ?? (!noColor && depth !== 'none');
  if (noColor || depth === 'none' || !colorEnabled) {
    return { depth: 'none', colorEnabled: false, links: false };
  }
  const links = env.ORDODEV_HYPERLINKS !== '0' && term !== 'dumb' && options.isTTY !== false;
  return { depth, colorEnabled, links };
}

function clampSize(value: number | undefined, fallback: number): number {
  const numeric = typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
  return Math.max(1, numeric);
}

interface InlineGeometry {
  dynamicHeight: number;
  sticky: boolean;
  regionBottom: number;
}

export class Engine2 {
  readonly container: EngineNode;
  private root: EngineRoot;
  private readonly options: Engine2Options;
  private readonly env: NodeJS.ProcessEnv;
  private readonly stdout: Engine2WriteStream;
  private readonly stdin?: Engine2Stdin;
  private readonly pools: ScreenPools = createScreenPools();
  private buffer: ScreenBuffer;
  private diffState: DiffState = createDiffState();
  private scheduler: FrameScheduler;
  private columns: number;
  private rows: number;
  private mode: 'inline' | 'fullscreen';
  private stickyEnabled: boolean;
  private depth: RendererColorDepth;
  private colorEnabled: boolean;
  private linksEnabled: boolean;
  private syncEnabled: boolean;
  private trace: boolean;
  private mounted = false;
  private enteredAlt = false;
  private enteredSticky = false;
  private stickyModesEntered = false;
  private inputModesEntered = false;
  private active = false;
  private committedStatic = new Set<string>();
  private pendingStaticLines: string[] = [];
  private lastDynamicHeight = 0;
  private lastDynamicStart = 0;
  private lastColumns = 0;
  private lastRows = 0;
  private pendingResize = false;
  private firstFrame = true;
  private inlineAnchorRow = 0;
  private forceInlineFull = false;
  private schedulerRef: FrameScheduler;
  private readonly onResize = () => {
    this.resize();
  };
  private stats: Engine2Stats = {
    frames: 0,
    commits: 0,
    changedRows: 0,
    changedCells: 0,
    bytes: 0,
    lastFrameMs: 0,
    lastCommitMs: 0,
    staticCommits: 0,
  };
  private rawModeChanged = false;
  private dataListener?: (data: string | Buffer) => void;

  constructor(options: Engine2Options) {
    this.options = options;
    this.stdout = options.stdout;
    this.stdin = options.stdin;
    this.env = options.env ?? process.env;
    this.columns = clampSize(options.columns ?? this.stdout.columns, 80);
    this.rows = clampSize(options.rows ?? this.stdout.rows, 24);
    const envMode = resolveRendererMode(this.env, Boolean(this.stdout.isTTY));
    this.mode = options.mode ?? (envMode === 'fullscreen' ? 'fullscreen' : 'inline');
    const supportSticky =
      options.mode !== 'fullscreen' &&
      (options.sticky ??
        resolveStickyFooter({
          env: this.env,
          isTTY: Boolean(this.stdout.isTTY),
          platform: process.platform,
        }));
    this.stickyEnabled =
      this.mode === 'inline' &&
      supportSticky &&
      !isCompactStickySize(this.columns, this.rows);
    const colors = resolveRendererColorSettings({
      env: this.env,
      isTTY: this.stdout.isTTY,
      overrides: { depth: options.colorDepth, enabled: options.colorEnabled },
    });
    this.depth = colors.depth;
    this.colorEnabled = colors.colorEnabled;
    this.linksEnabled = options.links ?? colors.links;
    this.syncEnabled = options.syncOutput ?? resolveSyncOutput({ env: this.env, isTTY: this.stdout.isTTY });
    this.trace = options.trace ?? (this.env.ORDODEV_TRACE === '1' || this.env.ORDODEV_TRACE === 'true');
    this.buffer = new ScreenBuffer(this.columns, this.rows, this.pools);
    const fps = options.fps ?? resolveFrameIntervalMs(this.env);
    this.scheduler = new FrameScheduler(
      () => this.paint(),
      Number.isFinite(fps) && fps > 0 ? fps : resolveFrameIntervalMs(this.env),
    );
    this.schedulerRef = this.scheduler;
    this.root = createEngineRoot(
      () => this.handleCommit(),
      () => this.cleanup(),
    );
    this.container = this.root.container.root;
  }

  get containerNode(): EngineNode {
    return this.container;
  }

  getStats(): Engine2Stats {
    return { ...this.stats };
  }

  getPoolSizes(): { styles: number; strings: number; links: number } {
    return {
      styles: this.pools.styles.size(),
      strings: this.pools.strings.size(),
      links: this.pools.links.size(),
    };
  }

  get size(): { columns: number; rows: number } {
    return { columns: this.columns, rows: this.rows };
  }

  mount(element: ReactNode): this {
    if (this.mounted) {
      this.rerender(element);
      return this;
    }
    this.mounted = true;
    this.active = true;
    this.attachTerminal();
    if (this.mode === 'fullscreen') this.enterAltScreen();
    this.root.flushSync(() => {
      this.root.render(element);
    });
    return this;
  }

  rerender(element: ReactNode): void {
    this.root.flushSync(() => {
      this.root.render(element);
    });
  }

  private attachTerminal(): void {
    this.stdout.on?.('resize', this.onResize);
    process.on('SIGWINCH', this.onResize);
    if (this.stdin && Boolean(this.stdout.isTTY)) {
      let modes = BRACKETED_PASTE_ENABLE + FOCUS_EVENTS_ENABLE;
      if (this.env.ORDODEV_MOUSE === '1') modes += MOUSE_ENABLE;
      this.write(modes);
      this.inputModesEntered = true;
    }
    if (this.stdin) {
      if (typeof this.stdin.setRawMode === 'function') {
        try {
          this.stdin.setRawMode(true);
          this.rawModeChanged = true;
        } catch {
          // Ignore non-TTY streams.
        }
      }
      this.stdin.resume?.();
      this.dataListener = (data: string | Buffer) => {
        this.options.onKey?.(data);
      };
      this.stdin.on?.('data', this.dataListener);
    }
  }

  private detachTerminal(): void {
    this.stdout.off?.('resize', this.onResize) ?? this.stdout.removeListener?.('resize', this.onResize);
    process.off('SIGWINCH', this.onResize);
    if (this.inputModesEntered) {
      this.inputModesEntered = false;
      this.write(
        FOCUS_EVENTS_DISABLE +
          BRACKETED_PASTE_DISABLE +
          (this.env.ORDODEV_MOUSE === '1' ? MOUSE_DISABLE : ''),
      );
    }
    if (this.stdin) {
      if (this.dataListener) this.stdin.off?.('data', this.dataListener);
      if (this.rawModeChanged && typeof this.stdin.setRawMode === 'function') {
        try {
          this.stdin.setRawMode(false);
        } catch {
          // Ignore.
        }
      }
      this.stdin.pause?.();
    }
  }

  private enterAltScreen(): void {
    if (this.enteredAlt) return;
    this.enteredAlt = true;
    this.write(`${ENTER_ALT_SCREEN}${DISABLE_AUTOWRAP}${HIDE_CURSOR}\x1b[H`);
  }

  private leaveAltScreen(): void {
    if (!this.enteredAlt) return;
    this.enteredAlt = false;
    this.write(`\x1b[0m${ENABLE_AUTOWRAP}${SHOW_CURSOR}${EXIT_ALT_SCREEN}`);
  }

  private write(data: string): void {
    if (data !== '') this.stdout.write(data);
  }

  private writeFrame(body: string): void {
    if (body === '') return;
    if (this.syncEnabled && body.includes('\x1b')) {
      this.write(`${SYNC_BEGIN}${body}${SYNC_END}`);
    } else {
      this.write(body);
    }
  }

  private collectStaticNodes(): EngineNode[] {
    const nodes: EngineNode[] = [];
    const walk = (node: EngineNode): void => {
      if (node.type === 'static') {
        nodes.push(node);
        return;
      }
      for (const child of node.children) walk(child);
    };
    walk(this.container);
    return nodes;
  }

  private staticKey(node: EngineNode): string {
    const itemKey = node.props.itemKey;
    if (typeof itemKey === 'string' || typeof itemKey === 'number') return String(itemKey);
    if (node.key !== null) return node.key;
    return `static-${node.revision}`;
  }

  private handleCommit(): void {
    const commitStart = performance.now();
    this.stats.commits += 1;
    this.layoutNow();
    const elapsed = performance.now() - commitStart;
    this.stats.lastCommitMs = elapsed;
    if (this.trace && elapsed > 16) {
      console.error(`[engine2] slow commit ${elapsed.toFixed(1)}ms`);
    }
    this.scheduler.request();
  }

  private layoutNow(): void {
    const commitStatic = this.collectStaticNodes();
    const presentKeys = new Set<string>();
    for (const node of commitStatic) {
      const key = this.staticKey(node);
      presentKeys.add(key);
      if (this.committedStatic.has(key)) continue;
      this.committedStatic.add(key);
      const height = layoutStaticNode(node, this.columns).height;
      const buffer = paintStaticNode(node, this.columns, height);
      const lines = renderLinesAnsi(buffer, {
        depth: this.depth,
        colorEnabled: this.colorEnabled,
        links: this.linksEnabled,
      });
      this.pendingStaticLines.push(...lines);
      this.stats.staticCommits += 1;
    }
    layoutTree(this.container, this.columns, this.rows, { fillHeight: this.mode === 'fullscreen' });
  }

  private maxInlineRows(sticky: boolean): number {
    if (!sticky) return Math.max(1, this.rows);
    if (this.rows >= 2) return this.rows - 1;
    return Math.max(1, this.rows);
  }

  private computeInlineGeometry(): InlineGeometry {
    const rootHeight = Math.ceil(this.container.layout?.height ?? 0);
    const sticky = this.stickyEnabled && !isCompactStickySize(this.columns, this.rows);
    const maxRows = this.maxInlineRows(sticky);
    const dynamicHeight = Math.max(0, Math.min(maxRows, rootHeight));
    const regionBottom = Math.max(1, this.rows - dynamicHeight);
    return { dynamicHeight, sticky, regionBottom };
  }

  private ensureBuffer(rows: number): void {
    if (this.buffer.columns !== this.columns || this.buffer.rows !== Math.max(1, rows)) {
      this.buffer.resize(this.columns, Math.max(1, rows));
    }
  }

  /** Recompute layout and repaint on the next frame (leading-edge). */
  requestFrame(): void {
    if (!this.active) return;
    this.layoutNow();
    this.scheduler.request();
  }

  resize(columns?: number, rows?: number): void {
    const nextColumns = clampSize(columns ?? this.stdout.columns, this.columns);
    const nextRows = clampSize(rows ?? this.stdout.rows, this.rows);
    if (nextColumns === this.columns && nextRows === this.rows) return;
    this.columns = nextColumns;
    this.rows = nextRows;
    this.pendingResize = true;
    this.stickyEnabled =
      this.mode === 'inline' &&
      (this.options.sticky ??
        resolveStickyFooter({
          env: this.env,
          isTTY: Boolean(this.stdout.isTTY),
          platform: process.platform,
        })) &&
      !isCompactStickySize(this.columns, this.rows);
    if (this.active) {
      this.layoutNow();
      this.scheduler.request();
    }
  }

  private buildResizePrefix(): string {
    if (!this.pendingResize) return '';
    this.pendingResize = false;
    let out = '';
    if (this.mode === 'inline') {
      out += RESET_SCROLL_REGION;
      out += `\x1b[${this.rows};1H`;
      if (this.lastDynamicHeight > 0) {
        const start = Math.max(1, Math.min(this.rows, this.lastDynamicStart));
        const end = Math.min(this.rows, this.lastDynamicStart + this.lastDynamicHeight - 1);
        for (let row = start; row <= end; row += 1) {
          out += `\x1b[${row};1H\x1b[2K`;
        }
      }
      out += `\x1b[${this.rows};1H`;
      this.enteredSticky = false;
      this.lastDynamicHeight = 0;
      this.lastDynamicStart = 0;
      this.buffer.resize(this.columns, this.rows);
      this.diffState = createDiffState();
      this.diffState.row = this.rows - 1;
      this.firstFrame = true;
      this.inlineAnchorRow = 0;
      this.forceInlineFull = false;
    } else {
      this.buffer.resize(this.columns, this.rows);
      this.diffState = createDiffState();
      this.firstFrame = true;
    }
    return out;
  }

  private paintFullscreen(): void {
    const frameStart = performance.now();
    this.ensureBuffer(this.rows);
    paintTree(this.container, this.buffer);
    const forceFull = this.firstFrame || this.lastColumns !== this.columns || this.lastRows !== this.rows;
    const diff = this.buffer.diff({
      state: this.diffState,
      forceFull,
      fullClear: forceFull,
      rowOffset: 0,
      depth: this.depth,
      colorEnabled: this.colorEnabled,
      links: this.linksEnabled,
      sync: false,
    });
    this.buffer.copyBackToFront();
    this.writeFrame(diff.output);
    this.lastColumns = this.columns;
    this.lastRows = this.rows;
    this.firstFrame = false;
    this.lastDynamicHeight = this.rows;
    this.lastDynamicStart = 1;
    const frameMs = performance.now() - frameStart;
    this.recordFrame(diff.changedRows, diff.changedCells, diff.bytes, frameMs);
  }

  private paintInline(): void {
    const frameStart = performance.now();
    const geometry = this.computeInlineGeometry();
    const { dynamicHeight, sticky, regionBottom } = geometry;
    const rootHeight = Math.ceil(this.container.layout?.height ?? 0);
    const shiftY = -Math.max(0, rootHeight - dynamicHeight);
    let output = this.buildResizePrefix();

    const geometryChanged =
      this.firstFrame ||
      this.lastColumns !== this.columns ||
      this.lastRows !== this.rows ||
      dynamicHeight !== this.lastDynamicHeight ||
      (sticky && !this.enteredSticky);

    if (dynamicHeight <= 0) {
      // No dynamic region: just flush committed static lines into scrollback.
      const staticLines = this.pendingStaticLines;
      this.pendingStaticLines = [];
      if (staticLines.length > 0) {
        if (this.enteredSticky) {
          output += RESET_SCROLL_REGION;
          this.enteredSticky = false;
        }
        output += staticLines.map((line) => `${line}\r\n`).join('');
      }
      this.writeFrame(output);
      this.lastColumns = this.columns;
      this.lastRows = this.rows;
      this.firstFrame = false;
      this.lastDynamicHeight = 0;
      this.lastDynamicStart = 0;
      this.recordFrame(0, 0, output.length, performance.now() - frameStart);
      return;
    }

    this.ensureBuffer(dynamicHeight);
    paintTree(this.container, this.buffer, { shiftY });

    if (sticky) {
      const prevHeight = this.lastDynamicHeight;
      const prevSticky = this.enteredSticky;
      let full = this.firstFrame || this.lastColumns !== this.columns || this.lastRows !== this.rows;
      if (!prevSticky) {
        if (!this.stickyModesEntered) {
          output += `${DISABLE_AUTOWRAP}${HIDE_CURSOR}`;
          this.stickyModesEntered = true;
        }
        if (prevHeight === 0 && !this.firstFrame && this.lastColumns === this.columns && this.lastRows === this.rows) {
          // Re-entering sticky geometry.
          output += RESET_SCROLL_REGION;
        }
        output += `${enterScrollRegion(regionBottom)}\x1b[${regionBottom};1H`;
        this.enteredSticky = true;
        full = true;
      } else if (dynamicHeight !== prevHeight) {
        if (dynamicHeight > prevHeight) {
          const delta = dynamicHeight - prevHeight;
          output += '\n'.repeat(delta);
          output += `${RESET_SCROLL_REGION}${enterScrollRegion(regionBottom)}\x1b[${regionBottom};1H`;
        } else {
          const oldStart = Math.max(1, this.lastDynamicStart);
          output += RESET_SCROLL_REGION;
          for (let row = oldStart; row <= Math.min(this.rows, this.lastDynamicStart + prevHeight - 1); row += 1) {
            if (row >= regionBottom + 1) output += `\x1b[${row};1H\x1b[2K`;
          }
          output += `${enterScrollRegion(regionBottom)}\x1b[${regionBottom};1H`;
        }
        full = true;
      }
      if (full) {
        this.buffer.resize(this.columns, dynamicHeight);
        paintTree(this.container, this.buffer, { shiftY });
        const blank = new ScreenBuffer(this.columns, dynamicHeight, this.pools);
        this.buffer.front.set(blank.front);
        this.diffState = createDiffState();
        this.diffState.row = regionBottom - 1;
        this.diffState.col = 0;
      }
      // Commit static scrollback lines in the top region.
      if (this.pendingStaticLines.length > 0) {
        output += `\x1b[${regionBottom};1H`;
        output += this.pendingStaticLines.map((line) => `${line}\r\n`).join('');
        this.pendingStaticLines = [];
        this.diffState.row = regionBottom - 1;
        this.diffState.col = 0;
      }
      const diff = this.buffer.diff({
        state: this.diffState,
        forceFull: full,
        fullClear: false,
        rowOffset: regionBottom,
        depth: this.depth,
        colorEnabled: this.colorEnabled,
        links: this.linksEnabled,
        sync: false,
      });
      this.buffer.copyBackToFront();
      output += diff.output;
      this.lastDynamicStart = regionBottom + 1;
      this.lastDynamicHeight = dynamicHeight;
      this.writeFrame(output);
      this.lastColumns = this.columns;
      this.lastRows = this.rows;
      this.firstFrame = false;
      this.recordFrame(diff.changedRows, diff.changedCells, output.length, performance.now() - frameStart);
      return;
    }

    // Non-sticky inline fallback: dynamic area anchored below committed static lines.
    if (this.pendingStaticLines.length > 0) {
      const oldStart = this.lastDynamicStart;
      const oldHeight = this.lastDynamicHeight;
      if (oldHeight > 0 && oldStart > 0) {
        for (
          let row = Math.max(1, Math.min(this.rows, oldStart));
          row <= Math.min(this.rows, oldStart + oldHeight - 1);
          row += 1
        ) {
          output += `\x1b[${row};1H\x1b[2K`;
        }
      }
      if (this.enteredSticky) {
        output += RESET_SCROLL_REGION;
        this.enteredSticky = false;
      }
      const staticLines = this.pendingStaticLines;
      this.pendingStaticLines = [];
      const anchor = Math.max(0, Math.min(this.rows - 1, oldHeight > 0 ? oldStart - 1 : 0));
      output += `\x1b[${anchor + 1};1H`;
      for (const line of staticLines) output += `${line}\r\n`;
      this.inlineAnchorRow = Math.min(this.rows - 1, anchor + staticLines.length);
      this.forceInlineFull = true;
    }

    const anchorRow = Math.max(0, Math.min(this.rows - 1, this.inlineAnchorRow));
    const startRow = Math.min(anchorRow, Math.max(0, this.rows - dynamicHeight)) + 1;
    const full = geometryChanged || this.forceInlineFull || this.firstFrame;
    if (full) {
      const oldStart = this.lastDynamicStart;
      const oldHeight = this.lastDynamicHeight;
      if (oldHeight > 0 && oldStart > 0 && oldHeight !== dynamicHeight) {
        for (
          let row = Math.max(1, Math.min(this.rows, oldStart));
          row <= Math.min(this.rows, oldStart + oldHeight - 1);
          row += 1
        ) {
          output += `\x1b[${row};1H\x1b[2K`;
        }
      }
      this.buffer.resize(this.columns, dynamicHeight);
      paintTree(this.container, this.buffer, { shiftY });
      const blank = new ScreenBuffer(this.columns, dynamicHeight, this.pools);
      this.buffer.front.set(blank.front);
      this.diffState = createDiffState();
      this.diffState.row = startRow - 1;
      this.diffState.col = 0;
      for (let row = startRow; row < startRow + dynamicHeight; row += 1) {
        output += `\x1b[${row};1H\x1b[2K`;
      }
      this.diffState.row = Math.min(this.rows - 1, startRow + dynamicHeight - 2);
      this.diffState.col = 0;
      this.forceInlineFull = false;
    } else {
      this.buffer.resize(this.columns, dynamicHeight);
      paintTree(this.container, this.buffer, { shiftY });
    }
    const diff = this.buffer.diff({
      state: this.diffState,
      forceFull: full,
      fullClear: false,
      rowOffset: startRow - 1,
      depth: this.depth,
      colorEnabled: this.colorEnabled,
      links: this.linksEnabled,
      sync: false,
    });
    this.buffer.copyBackToFront();
    output += diff.output;
    this.lastColumns = this.columns;
    this.lastRows = this.rows;
    this.firstFrame = false;
    this.lastDynamicHeight = dynamicHeight;
    this.lastDynamicStart = startRow;
    this.writeFrame(output);
    this.recordFrame(diff.changedRows, diff.changedCells, output.length, performance.now() - frameStart);
  }

  private paint(): void {
    if (!this.active) return;
    if (this.mode === 'fullscreen') this.paintFullscreen();
    else this.paintInline();
  }

  private recordFrame(changedRows: number, changedCells: number, bytes: number, frameMs: number): void {
    this.stats.frames += 1;
    this.stats.changedRows += changedRows;
    this.stats.changedCells += changedCells;
    this.stats.bytes += bytes;
    this.stats.lastFrameMs = frameMs;
    if (this.trace) {
      const slow = frameMs > 16;
      console.error(
        `[engine2] frame ${frameMs.toFixed(1)}ms rows=${changedRows} cells=${changedCells} bytes=${bytes}${slow ? ' slow-frame' : ''}`,
      );
    }
  }

  flush(): void {
    this.scheduler.flush();
  }

  clear(): void {
    this.pendingStaticLines = [];
    this.committedStatic.clear();
    this.buffer.front.fill(0);
    const blank = new ScreenBuffer(this.columns, this.rows, this.pools);
    this.buffer.front.set(blank.front);
    this.diffState = createDiffState();
    this.firstFrame = true;
    this.writeFrame(`${RESET_SCROLL_REGION}${CLEAR_SCREEN_AND_SCROLLBACK}`);
    this.writeFrame('\x1b[H');
    this.scheduler.request();
  }

  resetStatic(): void {
    this.committedStatic.clear();
    this.pendingStaticLines = [];
  }

  suspend(): void {
    this.active = false;
    this.scheduler.cancel();
    let out = `\x1b[0m${RESET_SCROLL_REGION}${ENABLE_AUTOWRAP}${SHOW_CURSOR}`;
    if (this.mode === 'fullscreen' && this.enteredAlt) {
      out += EXIT_ALT_SCREEN;
      this.enteredAlt = false;
    }
    this.write(out);
    this.enteredSticky = false;
    this.stickyModesEntered = false;
  }

  resume(): void {
    if (this.active) return;
    this.active = true;
    if (this.mode === 'fullscreen') {
      this.write(`${ENTER_ALT_SCREEN}${DISABLE_AUTOWRAP}${HIDE_CURSOR}\x1b[H`);
      this.enteredAlt = true;
      this.buffer.resize(this.columns, this.rows);
      this.firstFrame = true;
      this.diffState = createDiffState();
    } else {
      this.firstFrame = true;
      this.buffer.resize(this.columns, this.rows);
      this.diffState = createDiffState();
    }
    this.scheduler.request();
  }

  unmount(): void {
    if (!this.mounted) return;
    this.mounted = false;
    this.active = false;
    this.scheduler.cancel();
    try {
      this.root.unmount();
    } catch {
      // Ignore unmount errors after exit.
    }
    this.cleanup();
  }

  private cleanup(): void {
    if (this.mounted && !this.active) {
      // unmount() calls cleanup too; guard with mounted flag below.
    }
    this.detachTerminal();
    this.scheduler.cancel();
    this.leaveAltScreen();
    if (this.enteredSticky || this.stickyModesEntered) {
      this.write(`\x1b[0m${RESET_SCROLL_REGION}${ENABLE_AUTOWRAP}${SHOW_CURSOR}`);
      this.enteredSticky = false;
      this.stickyModesEntered = false;
    }
    if (this.rawModeChanged) {
      this.rawModeChanged = false;
    }
  }
}

export interface RenderInstance {
  unmount(): void;
  waitUntilExit(): Promise<void>;
  rerender(element: ReactNode): void;
  clear(): void;
  flush(): void;
  engine: Engine2;
  container: EngineNode;
  exit(): void;
}

export interface RenderEngine2Options extends Engine2Options {
  exitOnCtrlC?: boolean;
}

export function createEngine2Renderer(
  element: ReactNode,
  options: RenderEngine2Options,
): RenderInstance {
  const engine = new Engine2(options);
  engine.mount(element);
  let resolveExit: (() => void) | null = null;
  const exitPromise = new Promise<void>((resolve) => {
    resolveExit = resolve;
  });
  let exited = false;
  const exit = () => {
    if (exited) return;
    exited = true;
    resolveExit?.();
  };
  if (options.exitOnCtrlC !== false) {
    // Ctrl+C is routed through the input parser/compat layer; this is a fallback.
    options.onKey;
  }
  return {
    engine,
    container: engine.containerNode,
    unmount(): void {
      engine.unmount();
      exit();
    },
    waitUntilExit(): Promise<void> {
      return exitPromise;
    },
    rerender(element: ReactNode): void {
      engine.rerender(element);
    },
    clear(): void {
      engine.clear();
    },
    flush(): void {
      engine.flush();
    },
    exit,
  };
}
