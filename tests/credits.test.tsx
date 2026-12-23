import React from 'react';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from 'ink-testing-library';
import type { AgentState, SessionRecord, ServerEvent } from '../src/core/types.js';
import {
  creditsFromCents,
  formatBalanceCredits,
  formatCostCredits,
  formatCredits,
  resolveCredits,
  roundCredits,
} from '../src/core/credits.js';
import { InsufficientBalanceError } from '../src/core/errors.js';
import { OrdoAgentController } from '../src/engine/agentController.js';
import { errorFromEvent } from '../src/engine/turnLoop.js';
import { normalizeSessionRecord } from '../src/session/encryptedFileSessionStore.js';
import { StatusBar } from '../src/ui/components/StatusBar.js';
import { formatBalance, formatCost } from '../src/ui/spinner.js';
import { resolveTheme } from '../src/ui/theme.js';
import { FakeClock, ScriptedApiClient, fakeToolExecutor, makeTempDir } from './helpers/fakes.js';
import { EncryptedFileSessionStore } from '../src/session/encryptedFileSessionStore.js';
import { NodeFileSystem } from '../src/system/nodeFs.js';
import { FixedKeyProvider } from './helpers/fakes.js';

const theme = resolveTheme({ NO_COLOR: '1' }, true);

function state(overrides: Partial<AgentState> = {}): AgentState {
  return {
    status: 'idle',
    sessionId: 'sess-1',
    cwd: '/work',
    model: 'mock-model',
    balanceCredits: 49.85,
    costCredits: 0,
    promptTokens: 0,
    completionTokens: 0,
    lastPromptTokens: 0,
    lastCompletionTokens: 0,
    contextWindow: null,
    transcript: [],
    pendingApproval: null,
    error: null,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
});

describe('credit conversion and formatting', () => {
  it('prefers *_credits and falls back to cents / 3', () => {
    expect(creditsFromCents(300)).toBe(100);
    expect(resolveCredits(49.85, 999)).toBe(49.85);
    expect(resolveCredits(0, 999)).toBe(0);
    expect(resolveCredits(undefined, 150)).toBe(50);
    expect(resolveCredits(undefined, 1)).toBeCloseTo(1 / 3, 12);
    expect(resolveCredits(undefined, undefined)).toBeUndefined();
    expect(roundCredits(1 / 3)).toBe(0.333333);
    expect(roundCredits(49.85)).toBe(49.85);
  });

  it('formats balances and costs in credits without showing tiny amounts as 0.00', () => {
    expect(formatBalance(49.85)).toBe('49.85 cr');
    expect(formatBalance(0)).toBe('0.00 cr');
    expect(formatBalance(null)).toBe('—');
    expect(formatBalance(undefined)).toBe('—');
    expect(formatBalance(12)).toBe('12.00 cr');
    expect(formatCost(0.012345)).toBe('0.0123 cr');
    expect(formatCost(0.0132)).toBe('0.0132 cr');
    expect(formatCost(0)).toBe('0.00 cr');
    expect(formatCost(null)).toBe('—');
    expect(formatCost(0.00004)).toBe('0.00004 cr');
    expect(formatCost(0.000012)).toBe('0.000012 cr');
    expect(formatCredits(49.85)).toBe('49.85 cr');
    expect(formatCredits(0.012345)).toBe('0.0123 cr');
    expect(formatCredits(0)).toBe('0.00 cr');
    expect(formatCredits(null)).toBe('—');
    expect(formatBalanceCredits(49.85)).toBe('49.85 cr');
    expect(formatCostCredits(0.012345)).toBe('0.0123 cr');
  });
});

describe('credits protocol and errors', () => {
  it('parses credits fields on usage events and falls back to cents / 3', async () => {
    const api = new ScriptedApiClient();
    api.enqueueChat({
      events: [
        { type: 'delta', text: 'ok' },
        {
          type: 'usage',
          prompt_tokens: 10,
          completion_tokens: 5,
          cost_credits: 0.0132,
          balance_credits: 49.85,
          cost_cents: 99,
          balance_cents: 9999,
        },
        { type: 'done', finish_reason: 'stop' },
      ],
    });
    const temp = await makeTempDir();
    try {
      const sessions = new EncryptedFileSessionStore({
        sessionsDir: join(temp.dir, 'sessions'),
        fs: new NodeFileSystem(),
        keyProvider: new FixedKeyProvider(),
      });
      const controller = new OrdoAgentController({
        api,
        tools: fakeToolExecutor(),
        sessions,
        clock: new FakeClock(),
        cwd: temp.dir,
        approvalMode: 'noninteractive',
        generateId: () => 'credits-session',
      });
      await controller.submit('hi');
      expect(controller.getState().balanceCredits).toBe(49.85);
      expect(controller.getState().costCredits).toBe(0.0132);
      const saved = await sessions.load('credits-session');
      expect(saved?.balanceCredits).toBe(49.85);
      expect(saved?.usage.costCredits).toBe(0.0132);
      controller.quit();
    } finally {
      await temp.cleanup();
    }

    const legacy = new ScriptedApiClient();
    legacy.enqueueChat({
      events: [
        { type: 'delta', text: 'ok' },
        {
          type: 'usage',
          prompt_tokens: 4,
          completion_tokens: 2,
          cost_cents: 1,
          balance_cents: 1234,
        },
        { type: 'done', finish_reason: 'stop' },
      ],
    });
    const temp2 = await makeTempDir();
    try {
      const sessions = new EncryptedFileSessionStore({
        sessionsDir: join(temp2.dir, 'sessions'),
        fs: new NodeFileSystem(),
        keyProvider: new FixedKeyProvider(),
      });
      const controller = new OrdoAgentController({
        api: legacy,
        tools: fakeToolExecutor(),
        sessions,
        clock: new FakeClock(),
        cwd: temp2.dir,
        approvalMode: 'noninteractive',
        generateId: () => 'legacy-event',
      });
      await controller.submit('hi');
      expect(controller.getState().balanceCredits).toBe(1234 / 3);
      expect(controller.getState().costCredits).toBe(1 / 3);
      controller.quit();
    } finally {
      await temp2.cleanup();
    }
  });

  it('maps insufficient-balance errors to credits with readable text', () => {
    const withCredits: Extract<ServerEvent, { type: 'error' }> = {
      type: 'error',
      code: 'insufficient_balance',
      message: 'Not enough credit',
      balance_credits: 0.012345,
      balance_cents: 999,
    };
    const error = errorFromEvent(withCredits) as InsufficientBalanceError;
    expect(error.balanceCredits).toBe(0.012345);
    expect(error.message).toContain('0.0123 cr');
    expect(error.message).toContain('Not enough credit');

    const legacy = errorFromEvent({
      type: 'error',
      code: 'insufficient_balance',
      message: 'no money',
      balance_cents: 0,
    }) as InsufficientBalanceError;
    expect(legacy.balanceCredits).toBe(0);
    expect(legacy.message).toContain('0.00 cr');
    expect(legacy.message).not.toContain('$');

    expect(new InsufficientBalanceError(49.85).message).toContain('49.85 cr');
  });
});

describe('session credit hydration', () => {
  it('normalizes new and legacy records to decimal credits', async () => {
    const modern: SessionRecord = {
      id: 'modern',
      cwd: '/tmp',
      title: 'Modern',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      messages: [{ role: 'user', content: 'hi' }],
      usage: { promptTokens: 1, completionTokens: 2, costCredits: 0.0123456 },
      balanceCredits: 49.85,
    };
    const normalizedModern = normalizeSessionRecord(modern).record;
    expect(normalizedModern.usage.costCredits).toBe(0.012346);
    expect(normalizedModern.balanceCredits).toBe(49.85);

    const legacy = {
      id: 'legacy',
      cwd: '/tmp',
      title: 'Legacy',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      messages: [{ role: 'user', content: 'old' }],
      usage: { promptTokens: 10, completionTokens: 5, costCents: 3 },
      balanceCents: 4200,
    } as unknown as SessionRecord;
    const normalizedLegacy = normalizeSessionRecord(legacy).record;
    expect(normalizedLegacy.usage.costCredits).toBe(1);
    expect(normalizedLegacy.balanceCredits).toBe(1400);
    expect('costCents' in normalizedLegacy.usage).toBe(false);
    expect('balanceCents' in normalizedLegacy).toBe(false);

    const temp = await makeTempDir();
    try {
      const sessions = new EncryptedFileSessionStore({
        sessionsDir: join(temp.dir, 'sessions'),
        fs: new NodeFileSystem(),
        keyProvider: new FixedKeyProvider(),
      });
      await sessions.save(normalizedLegacy);
      const loaded = await sessions.load('legacy');
      expect(loaded?.usage.costCredits).toBe(1);
      expect(loaded?.balanceCredits).toBe(1400);
    } finally {
      await temp.cleanup();
    }
  });

  it('hydrates legacy controller records directly and fetches /me credits', async () => {
    const temp = await makeTempDir();
    try {
      const sessions = new EncryptedFileSessionStore({
        sessionsDir: join(temp.dir, 'sessions'),
        fs: new NodeFileSystem(),
        keyProvider: new FixedKeyProvider(),
      });
      const legacy = {
        id: 'legacy-controller',
        cwd: temp.dir,
        title: 'Legacy',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        messages: [{ role: 'user', content: 'old' }],
        usage: { promptTokens: 10, completionTokens: 5, costCents: 3 },
        balanceCents: 4200,
      } as unknown as SessionRecord;
      const controller = new OrdoAgentController({
        api: new ScriptedApiClient(),
        tools: fakeToolExecutor(),
        sessions,
        clock: new FakeClock(),
        cwd: temp.dir,
        approvalMode: 'noninteractive',
        record: legacy,
      });
      expect(controller.getState().balanceCredits).toBe(1400);
      expect(controller.getState().costCredits).toBe(1);
      controller.quit();
    } finally {
      await temp.cleanup();
    }
  });
});

describe('credits status bar', () => {
  it('renders balance credits in the footer and unknown as a dash', () => {
    const view = render(
      <StatusBar state={state({ balanceCredits: 49.85 })} startedAt={null} theme={theme} width={120} />,
    );
    const frame = view.lastFrame() ?? '';
    expect(frame).toContain('49.85 cr');
    expect(frame).not.toContain('$');
    view.rerender(
      <StatusBar state={state({ balanceCredits: null })} startedAt={null} theme={theme} width={120} />,
    );
    expect(view.lastFrame() ?? '').toContain('—');
    view.unmount();
  });
});
