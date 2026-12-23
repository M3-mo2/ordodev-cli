/** Opt-in fullscreen alternate-screen sequences with clean restore helpers (default UI is inline). */

export const ENTER_ALT_SCREEN = '\x1b[?1049h';
export const EXIT_ALT_SCREEN = '\x1b[?1049l';
export const HIDE_CURSOR = '\x1b[?25l';
export const SHOW_CURSOR = '\x1b[?25h';
export const CLEAR_SCREEN = '\x1b[2J\x1b[H';
export const CLEAR_SCREEN_AND_SCROLLBACK = '\x1b[2J\x1b[3J\x1b[H';

export interface TerminalSession {
  readonly active: boolean;
  enter(): void;
  restore(): void;
}

export function createTerminalSession(write: (data: string) => void, enabled: boolean): TerminalSession {
  let active = false;
  return {
    get active() {
      return active;
    },
    enter() {
      if (!enabled || active) return;
      active = true;
      write(`${ENTER_ALT_SCREEN}${HIDE_CURSOR}${CLEAR_SCREEN}`);
    },
    restore() {
      if (!active) return;
      active = false;
      write(`${SHOW_CURSOR}${EXIT_ALT_SCREEN}`);
    },
  };
}
