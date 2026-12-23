/** React hook subscribing to an AgentController state stream. */

import { useEffect, useState } from 'react';
import type { AgentController, AgentState } from '../core/types.js';

export function useAgentState(controller: AgentController): AgentState {
  const [state, setState] = useState<AgentState>(() => controller.getState());
  useEffect(() => {
    setState(controller.getState());
    return controller.subscribe((next) => setState(next));
  }, [controller]);
  return state;
}
