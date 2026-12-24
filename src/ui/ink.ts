/**
 * Compatibility layer over Ink v1 and engine2. Existing UI imports this module;
 * the default (ORDODEV_RENDERER unset/v1) forwards to Ink untouched.
 */

import React, { useContext, type ReactNode } from 'react';
import * as ink from 'ink';
import {
  Box as V2Box,
  Engine2Context,
  Link as V2Link,
  Static as V2Static,
  Text as V2Text,
  Transform as V2Transform,
  measureElement as v2MeasureElement,
  renderEngine2,
  useApp as v2UseApp,
  useInput as v2UseInput,
  useStdin as v2UseStdin,
  useStdout as v2UseStdout,
} from '../ui2/components.js';
import { resolveRenderer } from '../ui2/flag.js';

export const ORDODEV_RENDERER_ENV = 'ORDODEV_RENDERER';
export { resolveRenderer };

function useV2(): boolean {
  return useContext(Engine2Context) !== null;
}

type AnyProps = Record<string, unknown> & { children?: ReactNode };

export const Box = React.forwardRef<unknown, AnyProps>((props, ref) => {
  const v2 = useV2();
  if (v2) return React.createElement(V2Box as unknown as React.ComponentType<AnyProps>, { ...props, ref });
  return React.createElement(ink.Box as unknown as React.ComponentType<AnyProps>, { ...props, ref });
});
Box.displayName = 'Box';

export const Text = React.forwardRef<unknown, AnyProps>((props, ref) => {
  const v2 = useV2();
  if (v2) return React.createElement(V2Text as unknown as React.ComponentType<AnyProps>, { ...props, ref });
  return React.createElement(ink.Text as unknown as React.ComponentType<AnyProps>, { ...props, ref });
});
Text.displayName = 'Text';

export const Transform = React.forwardRef<unknown, AnyProps>((props, ref) => {
  const v2 = useV2();
  if (v2) return React.createElement(V2Transform as unknown as React.ComponentType<AnyProps>, { ...props, ref });
  return React.createElement(ink.Transform as unknown as React.ComponentType<AnyProps>, { ...props, ref });
});
Transform.displayName = 'Transform';

export const Link = React.forwardRef<unknown, AnyProps>((props, ref) => {
  const v2 = useV2();
  if (v2) return React.createElement(V2Link as unknown as React.ComponentType<AnyProps>, { ...props, ref });
  return React.createElement(ink.Box as unknown as React.ComponentType<AnyProps>, { ...props, ref });
});
Link.displayName = 'Link';

export function Static<T>(props: {
  items: readonly T[];
  children: (item: T, index: number) => ReactNode;
  style?: Record<string, unknown>;
}): React.ReactElement | null {
  const v2 = useV2();
  if (v2) {
    return React.createElement(V2Static as unknown as React.ComponentType<typeof props>, props);
  }
  return React.createElement(ink.Static as unknown as React.ComponentType<typeof props>, props);
}

export function useInput(
  handler: (input: string, key: Record<string, boolean>) => void,
  options: { isActive?: boolean } = {},
): void {
  const v2 = useV2();
  if (v2) {
    v2UseInput(handler, options);
    return;
  }
  ink.useInput(handler as Parameters<typeof ink.useInput>[0], options);
}

export function useApp(): ReturnType<typeof ink.useApp> {
  const v2 = useV2();
  if (v2) {
    const app = v2UseApp();
    return app as unknown as ReturnType<typeof ink.useApp>;
  }
  return ink.useApp();
}

export function useStdout(): ReturnType<typeof ink.useStdout> {
  const v2 = useV2();
  if (v2) {
    const out = v2UseStdout();
    return out as unknown as ReturnType<typeof ink.useStdout>;
  }
  return ink.useStdout();
}

export function useStdin(): ReturnType<typeof ink.useStdin> {
  const v2 = useV2();
  if (v2) {
    const input = v2UseStdin();
    return input as unknown as ReturnType<typeof ink.useStdin>;
  }
  return ink.useStdin();
}

export function measureElement(node: unknown): { width: number; height: number } {
  if (node && typeof node === 'object' && 'type' in node && 'layout' in node) {
    return v2MeasureElement(node as Parameters<typeof v2MeasureElement>[0]);
  }
  if (node && typeof node === 'object' && 'current' in node) {
    return v2MeasureElement(node as Parameters<typeof v2MeasureElement>[0]);
  }
  return ink.measureElement(node as Parameters<typeof ink.measureElement>[0]) as unknown as {
    width: number;
    height: number;
  };
}

export interface RenderOptions extends ink.RenderOptions {
  env?: NodeJS.ProcessEnv;
  columns?: number;
  rows?: number;
  mode?: 'inline' | 'fullscreen';
  sticky?: boolean;
  colorDepth?: 'truecolor' | '256' | '16' | 'none';
  trace?: boolean;
}

export function render(element: ReactNode, options: RenderOptions = {}): ReturnType<typeof ink.render> {
  const env = options.env ?? process.env;
  const engine = resolveRenderer(env);
  if (engine === 'v2') {
    const stdout = (options.stdout ?? process.stdout) as unknown as NonNullable<Parameters<typeof renderEngine2>[1]>['stdout'];
    const instance = renderEngine2(element, {
      stdout,
      stdin: options.stdin as unknown as NonNullable<Parameters<typeof renderEngine2>[1]>['stdin'],
      env,
      columns: options.columns,
      rows: options.rows,
      mode: options.mode,
      sticky: options.sticky,
      colorDepth: options.colorDepth,
      trace: options.trace,
    });
    return instance as unknown as ReturnType<typeof ink.render>;
  }
  return ink.render(element, options);
}

export type { Key } from 'ink';
export default ink;
