/** React hook subscribing to AgentController with coalesced live-update throttling. */

import { useEffect, useRef, useState } from 'react';
import type { AgentController, AgentState } from '../core/types.js';

export interface UseAgentStateOptions {
  /** Coalesce rapid same-shape updates (streaming deltas) to this cadence. */
  throttleMs?: number;
}

function isUrgent(previous: AgentState | null, next: AgentState): boolean {
  if (!previous) return true;
  return (
    next.status !== previous.status ||
    next.pendingApproval !== previous.pendingApproval ||
    next.sessionId !== previous.sessionId ||
    next.model !== previous.model ||
    next.balanceCredits !== previous.balanceCredits ||
    next.costCredits !== previous.costCredits ||
    next.error !== previous.error ||
    next.transcript.length !== previous.transcript.length
  );
}

export function useAgentState(controller: AgentController, options: UseAgentStateOptions = {}): AgentState {
  const throttleMs = options.throttleMs ?? 40;
  const [state, setState] = useState<AgentState>(() => controller.getState());
  const currentRef = useRef<AgentState>(state);
  const latestRef = useRef<AgentState>(state);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    currentRef.current = controller.getState();
    latestRef.current = currentRef.current;
    setState(currentRef.current);

    const clearTimer = () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const flush = () => {
      timerRef.current = null;
      const next = latestRef.current;
      if (next !== currentRef.current) {
        currentRef.current = next;
        setState(next);
      }
    };

    const unsubscribe = controller.subscribe((next) => {
      latestRef.current = next;
      if (throttleMs <= 0 || isUrgent(currentRef.current, next)) {
        clearTimer();
        currentRef.current = next;
        setState(next);
        return;
      }
      if (timerRef.current === null) {
        timerRef.current = setTimeout(flush, throttleMs);
      }
    });

    return () => {
      unsubscribe();
      clearTimer();
    };
  }, [controller, throttleMs]);

  return state;
}
