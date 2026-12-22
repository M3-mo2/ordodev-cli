/** Ink UI component: renders AgentState and forwards input to AgentController commands. */

import { useEffect, useState } from 'react';
import { Box, Text, useApp, useInput } from 'ink';
import { formatMoney } from '../core/errors.js';
import type { AgentController, AgentState, ApprovalRequest, JsonValue, TranscriptEntry } from '../core/types.js';
import { useAgentState } from './useAgentState.js';

export interface InkAppProps {
  controller: AgentController;
  version: string;
}

const MAX_VISIBLE_ENTRIES = 80;

export function InkApp({ controller, version }: InkAppProps) {
  const state = useAgentState(controller);
  const { exit } = useApp();
  const [input, setInput] = useState('');
  const [ctrlCArmed, setCtrlCArmed] = useState(false);

  const active = state.status === 'streaming' || state.status === 'awaiting_approval';

  useEffect(() => {
    if (state.status === 'exited') exit();
  }, [state.status, exit]);

  useInput((ch, key) => {
    if (key.ctrl && ch === 'c') {
      if (!ctrlCArmed) {
        setCtrlCArmed(true);
        if (active) controller.interrupt();
      } else {
        controller.quit();
      }
      return;
    }

    if (state.pendingApproval) {
      const id = state.pendingApproval.id;
      if (ch === 'y' || ch === 'Y') controller.approve(id, 'once');
      else if (ch === 'a' || ch === 'A') controller.approve(id, 'always');
      else if (ch === 'n' || ch === 'N') controller.approve(id, 'deny');
      return;
    }

    if (key.escape) {
      if (active) controller.interrupt();
      return;
    }
    if (key.return) {
      if (active || input.trim() === '') return;
      const text = input;
      setInput('');
      setCtrlCArmed(false);
      void controller.submit(text);
      return;
    }
    if (key.backspace || key.delete) {
      setInput((previous) => previous.slice(0, -1));
      return;
    }
    if (key.ctrl || key.meta || key.tab) return;
    if (ch) setInput((previous) => previous + ch);
  });

  const visibleEntries =
    state.transcript.length > MAX_VISIBLE_ENTRIES
      ? state.transcript.slice(state.transcript.length - MAX_VISIBLE_ENTRIES)
      : state.transcript;

  return (
    <Box flexDirection="column">
      <Box flexDirection="column" marginBottom={1}>
        <Text bold color="cyan">
          OrdoDev v{version}
        </Text>
        <Text dimColor>
          session {state.sessionId} · cwd {state.cwd}
        </Text>
      </Box>

      <Box flexDirection="column">
        {visibleEntries.map((entry) => (
          <EntryView key={entry.id} entry={entry} />
        ))}
      </Box>

      {state.pendingApproval && <ApprovalBox request={state.pendingApproval} />}

      <Box
        borderStyle="round"
        borderColor={active ? 'gray' : 'cyan'}
        paddingX={1}
        marginTop={1}
        flexDirection="column"
      >
        {active ? (
          <Text dimColor>
            {state.status === 'awaiting_approval'
              ? 'Waiting for approval...'
              : 'Working... (Esc or Ctrl+C interrupts)'}
          </Text>
        ) : (
          <Box>
            <Text color="cyan">{'> '}</Text>
            <Text>{input}</Text>
            <Text inverse> </Text>
          </Box>
        )}
      </Box>

      {ctrlCArmed && !active && <Text color="yellow">Press Ctrl+C again to exit.</Text>}

      <Box marginTop={1}>
        <Text dimColor>{statusLine(state)}</Text>
      </Box>
    </Box>
  );
}

function EntryView({ entry }: { entry: TranscriptEntry }) {
  if (entry.kind === 'user') {
    return (
      <Box marginTop={1}>
        <Text color="cyan" bold>
          {'> '}
        </Text>
        <Text>{entry.text}</Text>
      </Box>
    );
  }
  if (entry.kind === 'assistant') {
    return (
      <Box marginTop={1}>
        <Text>{entry.text}</Text>
      </Box>
    );
  }
  if (entry.kind === 'reasoning') {
    return (
      <Box marginTop={1}>
        <Text dimColor italic>
          {entry.text}
        </Text>
      </Box>
    );
  }
  if (entry.kind === 'tool' && entry.tool) {
    const tool = entry.tool;
    const color = toolStatusColor(tool.status);
    return (
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor={color}
        paddingX={1}
        marginTop={1}
      >
        <Text>
          <Text bold>{tool.name}</Text> <Text color={color}>[{toolStatusLabel(tool.status)}]</Text>
        </Text>
        <Text dimColor>{formatArguments(tool.arguments)}</Text>
        {tool.result !== undefined && tool.result.length > 0 && (
          <Text color={tool.status === 'error' || tool.status === 'denied' ? 'red' : undefined}>
            {clipText(tool.result, 2000)}
          </Text>
        )}
      </Box>
    );
  }
  if (entry.kind === 'error') {
    return (
      <Box marginTop={1}>
        <Text color="red">{entry.text}</Text>
      </Box>
    );
  }
  return (
    <Box marginTop={1}>
      <Text dimColor>{entry.text}</Text>
    </Box>
  );
}

function ApprovalBox({ request }: { request: ApprovalRequest }) {
  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor="yellow"
      paddingX={1}
      marginTop={1}
    >
      <Text bold color="yellow">
        Permission required: {request.tool} ({request.permission})
      </Text>
      <Text>{request.target}</Text>
      <Text dimColor>[y] once   [a] always for this session   [n] deny</Text>
    </Box>
  );
}

function statusLine(state: AgentState): string {
  const model = state.model || 'model —';
  const balance = state.balanceCents === null ? 'balance —' : `balance ${formatMoney(state.balanceCents)}`;
  const tokens = `${state.promptTokens + state.completionTokens} tokens (${state.promptTokens} in / ${state.completionTokens} out)`;
  return `${model} · ${balance} · ${tokens} · ${state.status}`;
}

function toolStatusLabel(status: NonNullable<TranscriptEntry['tool']>['status']): string {
  switch (status) {
    case 'awaiting_approval':
      return 'awaiting approval';
    case 'running':
      return 'running';
    case 'done':
      return 'ok';
    case 'denied':
      return 'denied';
    case 'error':
      return 'error';
    default:
      return status;
  }
}

function toolStatusColor(status: NonNullable<TranscriptEntry['tool']>['status']): string {
  switch (status) {
    case 'done':
      return 'green';
    case 'awaiting_approval':
      return 'yellow';
    case 'denied':
    case 'error':
      return 'red';
    default:
      return 'cyan';
  }
}

function formatArguments(args: JsonValue): string {
  let text: string;
  if (typeof args === 'string') {
    text = args;
  } else {
    try {
      text = JSON.stringify(args);
    } catch {
      text = String(args);
    }
  }
  return clipText(text, 300);
}

function clipText(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}… [clipped]`;
}
