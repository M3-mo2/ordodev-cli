import type { SessionSummary } from '../../../src/core/types.js';
import { formatBalanceCredits } from '../../../src/core/credits.js';
import { clamp } from '../../../src/ui/layout.js';
import { displayWidth, truncateDisplay } from '../../../src/ui/width.js';
import type { Theme } from '../../../src/ui/theme.js';
import { role } from '../theme.js';

export const MAX_PICKER_ROWS = 8;

function formatAge(updatedAt: string): string {
  const then = Date.parse(updatedAt);
  if (!Number.isFinite(then)) return updatedAt;
  const seconds = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function stateLabel(state: SessionSummary['state'], ascii: boolean): string {
  if (state === 'running') return ascii ? '* running' : '● running';
  if (state === 'waiting_approval') return ascii ? '* approval' : '● approval';
  if (state === 'error') return ascii ? 'x error' : '✘ error';
  return ascii ? 'o idle' : '○ idle';
}

export function SessionPicker({
  sessions,
  selectedIndex,
  width,
  theme,
}: {
  sessions: SessionSummary[];
  selectedIndex: number;
  width: number;
  theme: Theme;
}) {
  const accent = role(theme, 'accent');
  const muted = role(theme, 'muted');
  const selectionBg = role(theme, 'selectionBg');
  const selectionFg = role(theme, 'selectionFg');
  const innerWidth = Math.max(20, width - 2);
  const count = sessions.length;
  const selected = clamp(selectedIndex, 0, Math.max(0, count - 1));
  const windowStart = Math.max(
    0,
    Math.min(selected - Math.floor(MAX_PICKER_ROWS / 2), count - MAX_PICKER_ROWS),
  );
  const visible = sessions.slice(windowStart, windowStart + MAX_PICKER_ROWS);
  const sep = theme.ascii ? ' | ' : ' · ';

  return (
    <box
      flexDirection="column"
      width={width}
      paddingX={1}
      border
      borderStyle={theme.ascii ? 'single' : 'rounded'}
      borderColor={accent}
      backgroundColor={role(theme, 'dialogBg')}
    >
      <text selectable={false} fg={accent} attributes={1}>
        Sessions
      </text>
      {visible.map((session, offset) => {
        const isSelected = windowStart + offset === selected;
        const age = formatAge(session.updatedAt);
        const stateText = stateLabel(session.state, theme.ascii);
        const balance =
          session.balanceCredits !== undefined
            ? `${sep}${formatBalanceCredits(session.balanceCredits, theme.ascii)}`
            : '';
        const meta = `${stateText}${sep}${age}${sep}${session.messageCount} msg${balance}`;
        const titleWidth = Math.max(8, innerWidth - displayWidth(session.id) - displayWidth(meta) - 4);
        const title = truncateDisplay(session.title || '(untitled)', titleWidth, theme.glyphs.ellipsis);
        const line = `${session.id} ${title} ${meta}`;
        const available = Math.max(8, innerWidth - 2);
        return (
          <box
            key={session.id}
            flexDirection="row"
            width={innerWidth}
            height={1}
            backgroundColor={isSelected ? selectionBg : undefined}
          >
            <text selectable={false} height={1} wrapMode="none">
              <span fg={accent} attributes={isSelected ? 1 : 0}>
                {isSelected ? `${theme.glyphs.user} ` : '  '}
              </span>
              <span
                fg={isSelected ? selectionFg : muted}
                attributes={isSelected ? 1 : 0}
              >
                {truncateDisplay(line, available, theme.glyphs.ellipsis)}
              </span>
            </text>
          </box>
        );
      })}
      <text selectable={false} fg={muted} attributes={2}>
        {theme.ascii ? '^v move | Enter resume | Esc cancel' : '↑↓ move · Enter resume · Esc cancel'}
      </text>
    </box>
  );
}
