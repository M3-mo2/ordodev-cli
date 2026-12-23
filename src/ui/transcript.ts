/** Pure state machine for inline transcript scroll mode (PgUp/PgDn, End/Esc). */

export interface TranscriptState {
  readonly mode: 'live' | 'scroll';
  readonly scrollTop: number;
}

export function createTranscriptState(): TranscriptState {
  return { mode: 'live', scrollTop: 0 };
}

export function isTranscriptActive(state: TranscriptState): boolean {
  return state.mode === 'scroll';
}

export function clampScrollTop(scrollTop: number, totalLines: number, height: number): number {
  const maxScrollTop = Math.max(0, totalLines - Math.max(1, height));
  if (!Number.isFinite(scrollTop)) return 0;
  return Math.max(0, Math.min(maxScrollTop, Math.floor(scrollTop)));
}

export function enterTranscript(
  state: TranscriptState,
  totalLines: number,
  height: number,
): TranscriptState {
  const page = Math.max(1, Math.floor(height));
  if (totalLines <= page) return state;
  if (state.mode === 'scroll') return state;
  return { mode: 'scroll', scrollTop: clampScrollTop(totalLines - page, totalLines, page) };
}

export function scrollTranscript(
  state: TranscriptState,
  delta: number,
  totalLines: number,
  height: number,
): TranscriptState {
  if (state.mode !== 'scroll') return state;
  const next = clampScrollTop(state.scrollTop + delta, totalLines, height);
  return { mode: 'scroll', scrollTop: next };
}

export function pageUpTranscript(
  state: TranscriptState,
  totalLines: number,
  height: number,
): TranscriptState {
  const page = Math.max(1, Math.floor(height));
  const entered = enterTranscript(state, totalLines, height);
  return scrollTranscript(entered, -Math.max(1, page - 1), totalLines, page);
}

export function pageDownTranscript(
  state: TranscriptState,
  totalLines: number,
  height: number,
): TranscriptState {
  const page = Math.max(1, Math.floor(height));
  const entered = enterTranscript(state, totalLines, height);
  if (entered.mode === 'live') return entered;
  const next = scrollTranscript(entered, Math.max(1, page - 1), totalLines, page);
  if (next.scrollTop >= clampScrollTop(totalLines - page, totalLines, page)) {
    return next;
  }
  return next;
}

export function toggleTranscript(
  state: TranscriptState,
  totalLines: number,
  height: number,
): TranscriptState {
  if (state.mode === 'scroll') return exitTranscript(state);
  return enterTranscript(state, totalLines, height);
}

export function jumpTopTranscript(
  state: TranscriptState,
  totalLines: number,
  height: number,
): TranscriptState {
  if (state.mode !== 'scroll') return state;
  return { mode: 'scroll', scrollTop: clampScrollTop(0, totalLines, height) };
}

export function exitTranscript(_state: TranscriptState): TranscriptState {
  return { mode: 'live', scrollTop: 0 };
}

export function resetOnMessage(_state: TranscriptState): TranscriptState {
  return { mode: 'live', scrollTop: 0 };
}

export function resizeTranscript(
  state: TranscriptState,
  totalLines: number,
  height: number,
): TranscriptState {
  if (state.mode !== 'scroll') return state;
  const nextScrollTop = clampScrollTop(state.scrollTop, totalLines, height);
  if (totalLines <= Math.max(1, Math.floor(height))) return { mode: 'live', scrollTop: 0 };
  return { mode: 'scroll', scrollTop: nextScrollTop };
}
