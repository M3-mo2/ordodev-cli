import { useCallback, useRef, useState } from 'react';

export interface MascotCursorPosition {
  x: number;
  y: number;
}

const THROTTLE_MS = 30;

/** Throttled terminal mouse-move tracker for the mascot's cursor-following gaze. */
export function useMascotCursor(enabled = true) {
  const [cursor, setCursor] = useState<MascotCursorPosition | null>(null);
  const lastUpdateRef = useRef(0);

  const onMouseMove = useCallback(
    (event: { x: number; y: number }) => {
      if (!enabled) return;
      const now = Date.now();
      if (now - lastUpdateRef.current < THROTTLE_MS) return;
      lastUpdateRef.current = now;
      setCursor({ x: event.x, y: event.y });
    },
    [enabled],
  );

  return { cursor, onMouseMove };
}
