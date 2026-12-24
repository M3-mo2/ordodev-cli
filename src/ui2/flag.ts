/** Renderer selection flag (ORDODEV_RENDERER) shared by CLI and tests. */

export type RendererEngine = 'v1' | 'v2';

export function resolveRenderer(env: NodeJS.ProcessEnv = process.env): RendererEngine {
  const raw = (env.ORDODEV_RENDERER ?? '').trim().toLowerCase();
  if (raw === '2' || raw === 'v2') return 'v2';
  return 'v1';
}

export function rendererLabel(env: NodeJS.ProcessEnv = process.env): string {
  return resolveRenderer(env);
}
