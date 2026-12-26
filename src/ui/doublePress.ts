/** Shared double-press timing gate (Esc×2 interrupt and Ctrl+C×2 quit). */

export const ESC_INTERRUPT_WINDOW_MS = 1000;
export const CTRL_C_QUIT_WINDOW_MS = 1500;

export interface DoublePressGateOptions {
  windowMs: number;
  now?: () => number;
  onArmedChange?: (armed: boolean) => void;
}

/**
 * First press arms the gate and starts an expiry timer; a second press for the
 * same action within `windowMs` (inclusive) fires. The timer expires at
 * `windowMs + 1` so a press exactly at the boundary is still accepted.
 */
export class DoublePressGate<T extends string = string> {
  private armedAt = 0;
  private armedAction: T | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly options: DoublePressGateOptions) {}

  get armed(): boolean {
    return this.armedAt > 0;
  }

  get action(): T | null {
    return this.armedAction;
  }

  press(action: T): 'armed' | 'fire' {
    const now = this.now();
    if (
      this.armedAt > 0 &&
      this.armedAction === action &&
      now - this.armedAt <= this.options.windowMs
    ) {
      this.reset();
      return 'fire';
    }
    this.armedAt = now;
    this.armedAction = action;
    this.scheduleExpiry();
    this.options.onArmedChange?.(true);
    return 'armed';
  }

  reset(): void {
    const wasArmed = this.armedAt > 0;
    this.clearTimer();
    this.armedAt = 0;
    this.armedAction = null;
    if (wasArmed) this.options.onArmedChange?.(false);
  }

  dispose(): void {
    this.clearTimer();
    this.armedAt = 0;
    this.armedAction = null;
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private scheduleExpiry(): void {
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.armedAt = 0;
      this.armedAction = null;
      this.options.onArmedChange?.(false);
    }, this.options.windowMs + 1);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }
}
