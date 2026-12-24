/** React primitives and hooks for the engine2 reconciler plus the v2 render() host. */

import React, {
  createContext,
  createElement,
  forwardRef,
  Fragment,
  useContext,
  useEffect,
  useRef,
  type ReactNode,
} from 'react';
import { Engine2, type Engine2Options, type Engine2Stdin, type Engine2WriteStream, type RenderInstance } from './renderer.js';
import { KeyParser, type ParsedKey } from './input.js';
import { virtualizeLines } from './virtual.js';
import type { EngineNode } from './nodes.js';
import { layoutStaticNode, layoutTree } from './layout.js';
import { paintTree } from './painter.js';

export interface Engine2ContextValue {
  engine: Engine2;
  stdout: Engine2WriteStream;
  stdin?: Engine2Stdin;
  exit: () => void;
  unmount: () => void;
  registerInput: (handler: (key: ParsedKey) => void) => () => void;
}

export const Engine2Context = createContext<Engine2ContextValue | null>(null);

export function useEngine2Context(): Engine2ContextValue | null {
  return useContext(Engine2Context);
}

type AnyProps = Record<string, unknown> & { children?: ReactNode };

function hostProps(props: AnyProps): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (key === 'children') continue;
    out[key] = value;
  }
  return out;
}

export const Box = forwardRef<EngineNode, AnyProps>((props, ref) => {
  return createElement('box', { ...hostProps(props), ref }, props.children as ReactNode);
});
Box.displayName = 'Box';

const TextDepth = createContext(0);

export const Text = forwardRef<EngineNode, AnyProps>((props, ref) => {
  const depth = useContext(TextDepth);
  const type = depth === 0 ? 'text' : 'virtual-text';
  const node = createElement(type, { ...hostProps(props), ref }, props.children as ReactNode);
  return createElement(TextDepth.Provider, { value: depth + 1 }, node);
});
Text.displayName = 'Text';

export const VirtualText = forwardRef<EngineNode, AnyProps>((props, ref) => {
  return createElement('virtual-text', { ...hostProps(props), ref }, props.children as ReactNode);
});
VirtualText.displayName = 'VirtualText';

export interface StaticProps<T> {
  items: readonly T[];
  children: (item: T, index: number) => ReactNode;
}

export function Static<T>({ items, children }: StaticProps<T>) {
  return createElement(
    Fragment,
    null,
    items.map((item, index) => {
      const record = item as { key?: string | number };
      const itemKey = record && (typeof record.key === 'string' || typeof record.key === 'number')
        ? String(record.key)
        : String(index);
      return createElement(
        'static',
        { key: itemKey, itemKey },
        children(item, index),
      );
    }),
  );
}

export const Transform = forwardRef<EngineNode, AnyProps>((props, ref) => {
  return createElement('transform', { ...hostProps(props), ref }, props.children as ReactNode);
});
Transform.displayName = 'Transform';

export interface LinkProps extends AnyProps {
  href?: string;
  url?: string;
}

export const Link = forwardRef<EngineNode, LinkProps>((props, ref) => {
  const href = props.href ?? props.url;
  return createElement('link', { ...hostProps(props), href, url: href, ref }, props.children as ReactNode);
});
Link.displayName = 'Link';

export interface VirtualListProps<T> {
  items: readonly T[];
  height: number;
  scrollTop?: number;
  overscan?: number;
  renderItem: (item: T, index: number) => ReactNode;
}

export function VirtualList<T>({ items, height, scrollTop = 0, overscan = 2, renderItem }: VirtualListProps<T>) {
  const slice = virtualizeLines(
    items as unknown as readonly string[],
    height,
    scrollTop,
    overscan,
  );
  const visible: ReactNode[] = [];
  for (let index = slice.start; index < slice.end; index += 1) {
    visible.push(createElement(Fragment, { key: index }, renderItem(items[index]!, index)));
  }
  return createElement('box', { flexDirection: 'column' }, ...visible);
}

export function useInput(
  handler: (input: string, key: Record<string, boolean>) => void,
  options: { isActive?: boolean } = {},
): void {
  const context = useEngine2Context();
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  const active = options.isActive !== false;
  useEffect(() => {
    if (!context || !active) return;
    return context.registerInput((parsed) => {
      const key: Record<string, boolean> = {};
      let input = '';
      if (parsed.type === 'text') {
        input = parsed.text;
      } else if (parsed.type === 'paste') {
        input = parsed.text;
      } else if (parsed.type === 'enter') {
        key.return = true;
      } else if (parsed.type === 'newline') {
        key.return = true;
        key.meta = true;
      } else if (parsed.type === 'escape') {
        key.escape = true;
      } else if (parsed.type === 'tab') {
        key.tab = true;
        if (parsed.shift) key.shift = true;
      } else if (parsed.type === 'backspace') {
        key.backspace = true;
        key.delete = true;
      } else if (parsed.type === 'delete') {
        key.delete = true;
      } else if (parsed.type === 'up') {
        key.upArrow = true;
      } else if (parsed.type === 'down') {
        key.downArrow = true;
      } else if (parsed.type === 'left') {
        key.leftArrow = true;
      } else if (parsed.type === 'right') {
        key.rightArrow = true;
      } else if (parsed.type === 'home') {
        key.home = true;
      } else if (parsed.type === 'end') {
        key.end = true;
      } else if (parsed.type === 'pageup') {
        key.pageUp = true;
      } else if (parsed.type === 'pagedown') {
        key.pageDown = true;
      } else if (parsed.type === 'ctrl') {
        key.ctrl = true;
        input = parsed.key;
      }
      handlerRef.current(input, key);
    });
  }, [context, active]);
}

export function useApp(): { exit: (error?: Error) => void; unmount: (error?: Error) => void } {
  const context = useEngine2Context();
  return {
    exit: (error?: Error) => {
      void error;
      context?.exit();
    },
    unmount: (error?: Error) => {
      void error;
      context?.unmount();
    },
  };
}

export function useStdout(): {
  stdout: Engine2WriteStream;
  write: (data: string) => boolean;
} {
  const context = useEngine2Context();
  const stdout = context?.stdout ?? (process.stdout as unknown as Engine2WriteStream);
  return {
    stdout,
    write: (data: string) => {
      stdout.write(data);
      return true;
    },
  };
}

export function useStdin(): {
  stdin: Engine2Stdin;
  setRawMode: (mode: boolean) => void;
  isRawModeSupported: boolean;
} {
  const context = useEngine2Context();
  const stdin = context?.stdin ?? (process.stdin as unknown as Engine2Stdin);
  return {
    stdin,
    setRawMode: (mode: boolean) => {
      if (typeof stdin.setRawMode === 'function') {
        try {
          stdin.setRawMode(mode);
        } catch {
          // Ignore non-TTY streams.
        }
      }
    },
    isRawModeSupported: typeof stdin.isTTY === 'boolean' ? stdin.isTTY : true,
  };
}

export interface ElementMeasurement {
  width: number;
  height: number;
}

export function measureElement(node: EngineNode | { current?: EngineNode | null } | null | undefined): ElementMeasurement {
  if (!node) return { width: 0, height: 0 };
  const target = ('current' in node ? node.current : node) as EngineNode | null | undefined;
  if (!target || !target.layout) return { width: 0, height: 0 };
  return { width: target.layout.width, height: target.layout.height };
}

export interface RenderEngine2Options extends Engine2Options {
  cols?: number;
  rows?: number;
}

export function renderEngine2(
  element: ReactNode,
  options: RenderEngine2Options = { stdout: process.stdout as unknown as Engine2WriteStream },
): RenderInstance {
  const stdout = options.stdout;
  const stdin = options.stdin;
  const env = options.env ?? process.env;
  const parser = new KeyParser();
  const handlers = new Set<(key: ParsedKey) => void>();
  let resolveExit: (() => void) | null = null;
  let exited = false;
  const exitPromise = new Promise<void>((resolve) => {
    resolveExit = resolve;
  });
  const exit = () => {
    if (exited) return;
    exited = true;
    resolveExit?.();
  };
  const dispatchData = (data: string | Buffer): void => {
    const text = typeof data === 'string' ? data : data.toString('utf8');
    const keys = parser.feed(text, { mouse: env.ORDODEV_MOUSE === '1' });
    for (const key of keys) {
      for (const handler of handlers) handler(key);
    }
    options.onKey?.(data);
  };
  const engine = new Engine2({
    ...options,
    columns: options.columns ?? options.cols,
    rows: options.rows,
    onKey: dispatchData,
  });
  const context: Engine2ContextValue = {
    engine,
    stdout,
    stdin,
    exit,
    unmount: () => {
      engine.unmount();
      exit();
    },
    registerInput: (handler) => {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },
  };
  const wrapped = createElement(Engine2Context.Provider, { value: context }, element);
  engine.mount(wrapped);
  return {
    engine,
    container: engine.containerNode,
    unmount: () => {
      engine.unmount();
      exit();
    },
    waitUntilExit: () => exitPromise,
    rerender: (next: ReactNode) => {
      engine.rerender(createElement(Engine2Context.Provider, { value: context }, next));
    },
    clear: () => engine.clear(),
    flush: () => engine.flush(),
    exit,
  };
}

export { layoutStaticNode, layoutTree, paintTree };
export type { ParsedKey };
