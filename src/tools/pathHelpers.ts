/** Small path helpers shared by tool implementations. */

import { dirname } from 'node:path';

export { resolveSafePath, capOutput } from './pathSafety.js';

export function dirnameOf(filePath: string): string {
  return dirname(filePath);
}
