/** Focused inline approval panel above the input. */

import React, { useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { ApprovalDecision, ApprovalRequest } from '../../core/types.js';
import { colorName, type Theme } from '../theme.js';

export const APPROVAL_OPTIONS: readonly ApprovalDecision[] = ['once', 'always', 'deny'];
export const APPROVAL_OPTION_LABELS: Record<ApprovalDecision, string> = {
  once: 'Yes',
  always: 'Yes, always for this session',
  deny: 'No',
};
export const APPROVAL_OVERLAY_ROWS = 5;

export function decisionForChar(ch: string): ApprovalDecision | null {
  const lower = ch.toLowerCase();
  if (lower === 'y') return 'once';
  if (lower === 'a') return 'always';
  if (lower === 'n') return 'deny';
  return null;
}

export function nextApprovalSelection(current: number, delta: number): number {
  const next = current + delta;
  return Math.max(0, Math.min(APPROVAL_OPTIONS.length - 1, next));
}

export interface ApprovalPanelProps {
  request: ApprovalRequest;
  theme: Theme;
  width: number;
  onDecision?: (decision: ApprovalDecision) => void;
  autoInput?: boolean;
  selectedIndex?: number;
}

export function ApprovalPanel({
  request,
  theme,
  width,
  onDecision,
  autoInput = true,
  selectedIndex,
}: ApprovalPanelProps) {
  const [internalSelection, setInternalSelection] = useState(0);
  const selection = selectedIndex ?? internalSelection;

  useEffect(() => {
    setInternalSelection(0);
  }, [request.id]);

  useInput(
    (input, key) => {
      if (!onDecision) return;
      if (input) {
        const decision = decisionForChar(input);
        if (decision) {
          onDecision(decision);
          return;
        }
      }
      if (key.leftArrow || key.upArrow) {
        setInternalSelection((value) => nextApprovalSelection(value, -1));
        return;
      }
      if (key.rightArrow || key.downArrow) {
        setInternalSelection((value) => nextApprovalSelection(value, 1));
        return;
      }
      if (key.return) {
        const decision = APPROVAL_OPTIONS[selection] ?? 'deny';
        onDecision(decision);
      }
    },
    { isActive: autoInput && Boolean(onDecision) },
  );

  const question =
    request.tool === 'run_command'
      ? `Allow OrdoDev to run: ${request.target}?`
      : `Allow OrdoDev to use ${request.tool} on ${request.target}?`;
  return (
    <Box flexDirection="column" width={width} paddingX={1}>
      <Text bold color={colorName(theme, 'yellow')}>
        {question}
      </Text>
      <Text>
        <Text color={colorName(theme, 'cyan')}>{theme.glyphs.prompt} </Text>
        {APPROVAL_OPTIONS.map((decision, index) => (
          <React.Fragment key={decision}>
            {index > 0 ? '  ' : ''}
            <Text inverse={index === selection} bold={index === selection}>
              {`${index + 1}. ${APPROVAL_OPTION_LABELS[decision]}`}
            </Text>
          </React.Fragment>
        ))}
      </Text>
      <Text dimColor>
        {request.tool} · {request.permission} · [y] allow once · [a] always this session · [n] deny
      </Text>
    </Box>
  );
}
