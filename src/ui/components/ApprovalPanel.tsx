/** Focused Codex-style inline approval panel above the input. */

import React, { useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { ApprovalDecision, ApprovalRequest } from '../../core/types.js';
import { layoutStyledRuns, type StyledGrapheme } from '../textLayout.js';
import { colorName, roleColor, roleHex, selectionColors, type Theme } from '../theme.js';

export const APPROVAL_OPTIONS: readonly ApprovalDecision[] = ['once', 'always', 'deny'];
export const APPROVAL_OPTION_LABELS: Record<ApprovalDecision, string> = {
  once: 'Yes, proceed',
  always: "Yes, and don't ask again for this command in this session",
  deny: 'No, and tell OrdoDev what to do differently',
};
export const APPROVAL_OPTION_SHORTCUTS: Record<ApprovalDecision, string> = {
  once: 'y',
  always: 'a',
  deny: 'n',
};
export const APPROVAL_OVERLAY_ROWS = 11;

export function decisionForChar(ch: string): ApprovalDecision | null {
  const lower = ch.toLowerCase();
  if (lower === 'y') return 'once';
  if (lower === 'a') return 'always';
  if (lower === 'n' || lower === 'd') return 'deny';
  return null;
}

export function nextApprovalSelection(current: number, delta: number): number {
  const next = current + delta;
  return Math.max(0, Math.min(APPROVAL_OPTIONS.length - 1, next));
}

export function approvalOptionLabel(decision: ApprovalDecision, request: ApprovalRequest): string {
  if (decision === 'always' && (request.tool === 'write_file' || request.tool === 'edit_file')) {
    return "Yes, and don't ask again for these files";
  }
  return APPROVAL_OPTION_LABELS[decision];
}

export interface ApprovalPanelProps {
  request: ApprovalRequest;
  theme: Theme;
  width: number;
  onDecision?: (decision: ApprovalDecision) => void;
  autoInput?: boolean;
  selectedIndex?: number;
}

export function approvalOptionStyle(theme: Theme, selected: boolean, decision: ApprovalDecision) {
  const selection = selectionColors(theme, selected);
  const optionColor =
    decision === 'once'
      ? roleColor(theme, 'success')
      : decision === 'always'
        ? roleColor(theme, 'accent')
        : roleColor(theme, 'error');
  return {
    marker: selected ? `${theme.glyphs.user} ` : '  ',
    markerColor: selected ? selection.foreground : optionColor,
    labelColor: selected ? selection.foreground : optionColor,
    backgroundColor: selection.background,
    bold: selection.bold,
    inverse: selection.inverse,
  };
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

  const isEdit = request.tool === 'write_file' || request.tool === 'edit_file';
  const question =
    request.tool === 'run_command'
      ? 'Would you like to run the following command?'
      : isEdit
        ? 'Would you like to make the following edits?'
        : `Would you like to use ${request.tool} on ${request.target}?`;
  const subject =
    request.tool === 'run_command'
      ? `$ ${request.target}`
      : openFileTarget(request);
  const innerWidth = Math.max(8, width - 4);
  const renderLine = (line: readonly StyledGrapheme[]) =>
    line.map((grapheme, index) => (
      <Text
        key={index}
        color={colorName(theme, grapheme.style.color)}
        backgroundColor={colorName(theme, grapheme.style.bg)}
        bold={grapheme.style.bold}
        dimColor={grapheme.style.dim}
        italic={grapheme.style.italic}
        inverse={grapheme.style.inverse}
      >
        {grapheme.text}
      </Text>
    ));
  const questionLayout = layoutStyledRuns(
    [{ text: question, style: { bold: true, color: roleHex(theme, 'warning') } }],
    innerWidth,
    { align: 'auto' },
  );
  const subjectLayout = layoutStyledRuns(
    [{ text: subject, style: { dim: !isEdit, color: isEdit ? undefined : roleHex(theme, 'muted') } }],
    innerWidth,
    { align: 'auto', forceLtr: request.tool === 'run_command', codeContext: true },
  );
  return (
    <Box
      flexDirection="column"
      width={width}
      paddingX={1}
      borderStyle={theme.ascii ? 'classic' : 'round'}
      borderColor={roleColor(theme, 'warning')}
    >
      {questionLayout.lines.map((line, index) => (
        <Text key={`q${index}`} bold color={roleColor(theme, 'warning')}>
          {renderLine(line)}
        </Text>
      ))}
      <Text> </Text>
      {subjectLayout.lines.map((line, index) => (
        <Text key={`s${index}`} dimColor={!isEdit} color={isEdit ? undefined : roleColor(theme, 'muted')}>
          {line.map((grapheme) => grapheme.text).join('')}
        </Text>
      ))}
      <Text> </Text>
      {APPROVAL_OPTIONS.map((decision, index) => {
        const selected = index === selection;
        const label = `${index + 1}. ${approvalOptionLabel(decision, request)} (${APPROVAL_OPTION_SHORTCUTS[decision]})`;
        const styles = approvalOptionStyle(theme, selected, decision);
        const runs = [
          {
            text: styles.marker,
            style: {
              color: styles.markerColor,
              bg: styles.backgroundColor,
              bold: styles.bold,
            },
          },
          {
            text: label,
            style: {
              color: styles.labelColor,
              bg: styles.backgroundColor,
              bold: styles.bold,
            },
          },
        ];
        const layout = layoutStyledRuns(runs, innerWidth, { align: 'auto' });
        return (
          <Box key={decision} flexDirection="column">
            {layout.lines.map((line, lineIndex) => (
              <Text
                key={lineIndex}
                bold={styles.bold}
                backgroundColor={styles.backgroundColor}
              >
                {renderLine(line)}
              </Text>
            ))}
          </Box>
        );
      })}
      <Text> </Text>
      <Text>
        <Text dimColor>Press </Text>
        <Text bold color={roleColor(theme, 'accent')}>
          enter
        </Text>
        <Text dimColor> to confirm or </Text>
        <Text bold color={roleColor(theme, 'accent')}>
          esc
        </Text>
        <Text dimColor> to cancel</Text>
      </Text>
    </Box>
  );
}

function openFileTarget(request: ApprovalRequest): string {
  if (request.tool === 'write_file' || request.tool === 'edit_file') {
    return `Destination: ${request.target}`;
  }
  return `Target: ${request.target}`;
}
