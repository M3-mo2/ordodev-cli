import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CTRL_C_QUIT_WINDOW_MS,
  DoublePressGate,
  ESC_INTERRUPT_WINDOW_MS,
} from '../src/ui/doublePress.js';

describe('double-press timing gate', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function makeEscGate() {
    const states: boolean[] = [];
    const gate = new DoublePressGate<'interrupt' | 'quit'>({
      windowMs: ESC_INTERRUPT_WINDOW_MS,
      onArmedChange: (armed) => states.push(armed),
    });
    return { gate, states };
  }

  it('uses a 1000ms Esc window and a 1500ms Ctrl+C window', () => {
    expect(ESC_INTERRUPT_WINDOW_MS).toBe(1000);
    expect(CTRL_C_QUIT_WINDOW_MS).toBe(1500);
  });

  it('interrupts on a second Esc after 300ms', () => {
    const { gate, states } = makeEscGate();
    expect(gate.press('interrupt')).toBe('armed');
    expect(gate.armed).toBe(true);
    vi.advanceTimersByTime(300);
    expect(gate.press('interrupt')).toBe('fire');
    expect(gate.armed).toBe(false);
    expect(states).toEqual([true, false]);
  });

  it('accepts a second Esc at exactly 1000ms (inclusive)', () => {
    const { gate, states } = makeEscGate();
    expect(gate.press('interrupt')).toBe('armed');
    vi.advanceTimersByTime(1000);
    expect(gate.armed).toBe(true);
    expect(gate.press('interrupt')).toBe('fire');
    expect(states).toEqual([true, false]);
  });

  it('does not interrupt after 1200ms and resets the hint before re-arming', () => {
    const { gate, states } = makeEscGate();
    expect(gate.press('interrupt')).toBe('armed');
    vi.advanceTimersByTime(1001);
    expect(gate.armed).toBe(false);
    expect(states).toEqual([true, false]);
    vi.advanceTimersByTime(199);
    expect(gate.armed).toBe(false);
    expect(gate.press('interrupt')).toBe('armed');
    expect(gate.armed).toBe(true);
    expect(states).toEqual([true, false, true]);
  });

  it('does not interrupt after 2000ms', () => {
    const { gate, states } = makeEscGate();
    expect(gate.press('interrupt')).toBe('armed');
    vi.advanceTimersByTime(2000);
    expect(gate.armed).toBe(false);
    expect(gate.press('interrupt')).toBe('armed');
    expect(gate.armed).toBe(true);
    expect(states).toEqual([true, false, true]);
  });

  it('does not fire across different actions or after an overlay reset', () => {
    const { gate, states } = makeEscGate();
    expect(gate.press('interrupt')).toBe('armed');
    vi.advanceTimersByTime(200);
    expect(gate.press('quit')).toBe('armed');
    expect(gate.armed).toBe(true);
    gate.reset();
    expect(gate.armed).toBe(false);
    expect(gate.press('quit')).toBe('armed');
    expect(states).toEqual([true, true, false, true]);
  });
});
