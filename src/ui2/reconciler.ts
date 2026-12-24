/** Custom react-reconciler host config for engine2 (mutation mode). */

import Reconciler from 'react-reconciler';
import type { ReactNode } from 'react';
import {
  appendChild,
  createNode,
  insertBefore,
  removeChild,
  replaceText,
  updateNodeProps,
  type EngineNode,
  type EngineNodeType,
} from './nodes.js';

export interface EngineContainer {
  root: EngineNode;
  onCommit: () => void;
  onUnmount: () => void;
}

function asContainer(container: EngineContainer): EngineContainer {
  return container;
}

function cleanProps(props: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!props) return {};
  if (!('children' in props)) return props;
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (key === 'children') continue;
    copy[key] = value;
  }
  return copy;
}

function clearNode(node: EngineNode): void {
  for (const child of [...node.children]) removeChild(node, child);
}

const hostConfig = {
  supportsMutation: true,
  supportsPersistence: false,
  supportsHydration: false,
  isPrimaryRenderer: true,
  warnsIfNotActing: false,
  supportsMicrotasks: false,
  supportsTestSelectors: false,

  getRootHostContext: () => ({}),
  getChildHostContext: (parentHostContext: unknown) => parentHostContext,
  getPublicInstance: (instance: EngineNode) => instance,
  prepareForCommit: () => null,
  resetAfterCommit: (container: EngineContainer) => {
    asContainer(container).onCommit();
  },
  preparePortalMount: () => undefined,
  prepareScopeUpdate: () => undefined,
  getInstanceFromNode: () => null,
  getInstanceFromScope: () => null,
  beforeActiveInstanceBlur: () => undefined,
  afterActiveInstanceBlur: () => undefined,
  detachDeletedInstance: () => undefined,
  getCurrentEventPriority: () => 0,
  getBoundingRect: () => ({ x: 0, y: 0, width: 0, height: 0 }),

  createInstance(
    type: string,
    props: Record<string, unknown>,
    container: EngineContainer,
    _hostContext: unknown,
    _internalHandle: unknown,
  ): EngineNode {
    void container;
    return createNode(type as EngineNodeType, cleanProps(props));
  },
  createTextInstance(
    text: string,
    _container: EngineContainer,
    _hostContext: unknown,
    _internalHandle: unknown,
  ): EngineNode {
    return createNode('raw-text', {}, text);
  },
  appendInitialChild(parent: EngineNode, child: EngineNode): void {
    appendChild(parent, child);
  },
  finalizeInitialChildren: () => false,
  shouldSetTextContent: () => false,
  resetTextContent: () => undefined,

  appendChild,
  appendChildToContainer(container: EngineContainer, child: EngineNode): void {
    appendChild(asContainer(container).root, child);
  },
  insertBefore,
  insertInContainerBefore(container: EngineContainer, child: EngineNode, before: EngineNode): void {
    insertBefore(asContainer(container).root, child, before);
  },
  removeChild,
  removeChildFromContainer(container: EngineContainer, child: EngineNode): void {
    removeChild(asContainer(container).root, child);
  },
  clearContainer(container: EngineContainer): void {
    clearNode(asContainer(container).root);
  },

  prepareUpdate(
    _instance: EngineNode,
    _type: string,
    _oldProps: Record<string, unknown>,
    newProps: Record<string, unknown>,
  ): Record<string, unknown> | null {
    return newProps;
  },
  commitUpdate(
    instance: EngineNode,
    updatePayload: Record<string, unknown>,
    _type: string,
    _oldProps: Record<string, unknown>,
    newProps: Record<string, unknown>,
  ): void {
    updateNodeProps(instance, cleanProps((updatePayload as Record<string, unknown>) ?? newProps));
  },
  commitTextUpdate(textInstance: EngineNode, _oldText: string, newText: string): void {
    replaceText(textInstance, newText);
  },
  commitMount: () => undefined,
  hideInstance: (instance: EngineNode) => {
    instance.hidden = true;
  },
  hideTextInstance: (instance: EngineNode) => {
    instance.hidden = true;
  },
  unhideInstance: (instance: EngineNode) => {
    instance.hidden = false;
  },
  unhideTextInstance: (instance: EngineNode) => {
    instance.hidden = false;
  },

  scheduleTimeout: (fn: () => void, delay: number) => setTimeout(fn, delay),
  cancelTimeout: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
  noTimeout: -1,

  // Stubs for optional host config hooks that react-reconciler may probe.
  cloneInstance: (instance: EngineNode) => instance,
  cloneHiddenInstance: (instance: EngineNode) => instance,
  cloneHiddenTextInstance: (instance: EngineNode) => instance,
  supportsHydrationFlag: false,
  finalizeContainerChildren: () => undefined,
  replaceContainerChildren: () => undefined,
};

export type ReconcilerInstance = ReturnType<typeof Reconciler>;

export const engine2Reconciler = Reconciler(hostConfig as unknown as Parameters<typeof Reconciler>[0]);

export interface EngineRoot {
  container: EngineContainer;
  root: unknown;
  render(element: ReactNode): void;
  unmount(): void;
  flushSync<T>(fn: () => T): T;
}

export function createEngineRoot(onCommit: () => void, onUnmount: () => void): EngineRoot {
  const container: EngineContainer = {
    root: createNode('root'),
    onCommit,
    onUnmount,
  };
  const root = engine2Reconciler.createContainer(
    container,
    0,
    null,
    false,
    null,
    '',
    (error: unknown) => {
      throw error instanceof Error ? error : new Error(String(error));
    },
    null,
  );
  return {
    container,
    root,
    render(element: ReactNode): void {
      engine2Reconciler.updateContainer(element, root, null, null);
    },
    unmount(): void {
      engine2Reconciler.updateContainer(null, root, null, null);
      onUnmount();
    },
    flushSync<T>(fn: () => T): T {
      return engine2Reconciler.flushSync(fn);
    },
  };
}

export type { EngineNode };
