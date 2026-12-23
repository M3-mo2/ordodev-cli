/** Terminal sequences with clean restore helpers (inline mode never enters alt screen). */

export const ENTER_ALT_SCREEN = '\x1b[?1049h';
export const EXIT_ALT_SCREEN = '\x1b[?1049l';
export const HIDE_CURSOR = '\x1b[?25l';
export const SHOW_CURSOR = '\x1b[?25h';
export const CLEAR_SCREEN = '\x1b[2J\x1b[H';
export const CLEAR_SCREEN_AND_SCROLLBACK = '\x1b[2J\x1b[3J\x1b[H';
export const DISABLE_AUTOWRAP = '\x1b[?7l';
export const ENABLE_AUTOWRAP = '\x1b[?7h';
export const RESET_SCROLL_REGION = '\x1b[r';

export function enterScrollRegion(top: number): string {
  return `\x1b[1;${Math.max(1, Math.floor(top))}r`;
}

export function createStickyTerminalSession(
  write: (data: string) => void,
  enabled: boolean,
): TerminalSession {
  let active = false;
  return {
    get active() {
      return active;
    },
    enter() {
      if (!enabled || active) return;
      active = true;
      write(`${DISABLE_AUTOWRAP}${HIDE_CURSOR}`);
    },
    restore() {
      if (!active) return;
      active = false;
      write(`${RESET_SCROLL_REGION}${ENABLE_AUTOWRAP}${SHOW_CURSOR}`);
    },
  };
}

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
      write(`${ENTER_ALT_SCREEN}${DISABLE_AUTOWRAP}${HIDE_CURSOR}\x1b[H`);
    },
    restore() {
      if (!active) return;
      active = false;
      write(`${ENABLE_AUTOWRAP}${SHOW_CURSOR}${EXIT_ALT_SCREEN}`);
    },
  };
}
