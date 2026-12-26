import type { ApprovalDecision, ApprovalRequest } from '../../../src/core/types.js';
import { displayWidth, truncateDisplay } from '../../../src/ui/width.js';
import type { Theme } from '../../../src/ui/theme.js';
import { toolDisplayLabel } from '../../../src/ui/toolFormat.js';
import { role } from '../theme.js';

export const APPROVAL_OPTIONS: readonly ApprovalDecision[] = ['once', 'always', 'deny'];
export const APPROVAL_SHORTCUTS: Record<ApprovalDecision, string> = {
  once: 'y',
  always: 'a',
  deny: 'n',
};

function optionLabel(decision: ApprovalDecision, request: ApprovalRequest): string {
  if (decision === 'once') return 'Yes, proceed';
  if (decision === 'always') {
    return request.tool === 'write_file' || request.tool === 'edit_file'
      ? "Yes, and don't ask again for these files"
      : "Yes, and don't ask again for this command in this session";
  }
  return 'No, and tell OrdoDev what to do differently';
}

export function ApprovalPanel({
  request,
  selectedIndex,
  width,
  theme,
}: {
  request: ApprovalRequest;
  selectedIndex: number;
  width: number;
  theme: Theme;
}) {
  const warning = role(theme, 'warning');
  const muted = role(theme, 'muted');
  const accent = role(theme, 'accent');
  const success = role(theme, 'success');
  const error = role(theme, 'error');
  const selectionBg = role(theme, 'selectionBg');
  const selectionFg = role(theme, 'selectionFg');
  const isEdit = request.tool === 'write_file' || request.tool === 'edit_file';
  const question =
    request.tool === 'run_command'
      ? 'Would you like to run the following command?'
      : isEdit
        ? 'Would you like to make the following edits?'
        : `Would you like to use ${toolDisplayLabel(request.tool)} on ${request.target}?`;
  const subject = request.tool === 'run_command' ? `$ ${request.target}` : `Target: ${request.target}`;
  const innerWidth = Math.max(10, width - 4);
  const selected = Math.max(0, Math.min(APPROVAL_OPTIONS.length - 1, selectedIndex));

  return (
    <box
      flexDirection="column"
      width={width}
      paddingX={1}
      border
      borderStyle={theme.ascii ? 'single' : 'rounded'}
      borderColor={warning}
      backgroundColor={role(theme, 'dialogBg')}
    >
      <text selectable={false} fg={warning} attributes={1} height={1} wrapMode="none">
        {truncateDisplay(question, innerWidth, theme.glyphs.ellipsis)}
      </text>
      <text selectable={false}
        fg={isEdit ? role(theme, 'foreground') : muted}
        attributes={isEdit ? 0 : 2}
        height={1}
        wrapMode="none"
      >
        {truncateDisplay(subject, innerWidth, theme.glyphs.ellipsis)}
      </text>
      <text selectable={false} height={1}> </text>
      {APPROVAL_OPTIONS.map((decision, index) => {
        const isSelected = index === selected;
        const color =
          decision === 'once' ? success : decision === 'always' ? accent : error;
        const label = `${index + 1}. ${optionLabel(decision, request)} (${APPROVAL_SHORTCUTS[decision]})`;
        const available = Math.max(8, innerWidth - 2);
        return (
          <box
            key={decision}
            flexDirection="row"
            width={innerWidth}
            height={1}
            backgroundColor={isSelected ? selectionBg : undefined}
          >
            <text selectable={false} height={1} wrapMode="none">
              <span fg={isSelected ? accent : color} attributes={isSelected ? 1 : 0}>
                {isSelected ? `${theme.glyphs.user} ` : '  '}
              </span>
              <span
                fg={isSelected ? selectionFg : color}
                attributes={isSelected ? 1 : 0}
              >
                {truncateDisplay(label, available, theme.glyphs.ellipsis)}
              </span>
            </text>
          </box>
        );
      })}
      <text selectable={false} height={1}> </text>
      <text selectable={false}>
        <span fg={muted} attributes={2}>
          Press{' '}
        </span>
        <span fg={accent} attributes={1}>
          enter
        </span>
        <span fg={muted} attributes={2}>
          {' '}
          to confirm or{' '}
        </span>
        <span fg={accent} attributes={1}>
          esc
        </span>
        <span fg={muted} attributes={2}>
          {' '}
          to cancel
        </span>
      </text>
    </box>
  );
}
