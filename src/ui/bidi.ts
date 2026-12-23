/** Compatibility facade over the library-backed text layout module. */

import {
  getParagraphDirection,
  hasRtl,
  isRtlParagraph,
  reorderText,
  resolveParagraphDirection,
  reorderAtomicTexts,
  stripBidiMarks,
  type BidiReorderResult,
  type ParagraphLayoutOptions,
} from './textLayout.js';

export { LRM, RLM, LRI, RLI, PDI } from './textLayout.js';
export type Direction = 'ltr' | 'rtl' | 'neutral';

export interface BidiOptions {
  direction?: 'auto' | 'ltr' | 'rtl';
  forceLtr?: boolean;
  codeContext?: boolean;
  shaping?: boolean;
  softwareBidi?: boolean;
}

export interface BidiClusterResult extends BidiReorderResult {}

export function bidiClusters(clusters: readonly string[], options: BidiOptions = {}): BidiClusterResult {
  return reorderAtomicTexts(clusters, {
    direction: options.direction,
    forceLtr: options.forceLtr,
    codeContext: options.codeContext,
    softwareBidi: options.softwareBidi ?? true,
  });
}

export function bidiText(text: string, options: BidiOptions = {}): string {
  return reorderText(text, {
    direction: options.direction,
    forceLtr: options.forceLtr,
    codeContext: options.codeContext,
    shaping: options.shaping ?? false,
    softwareBidi: options.softwareBidi ?? true,
  });
}

export { getParagraphDirection, hasRtl, isRtlParagraph, resolveParagraphDirection, stripBidiMarks };
export type { ParagraphLayoutOptions };
