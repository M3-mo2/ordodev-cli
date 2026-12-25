import { clamp } from '../../../src/ui/layout.js';
import type { MentionCandidate } from '../../../src/ui/mentions.js';
import { displayWidth, truncateMiddleDisplay } from '../../../src/ui/width.js';
import type { Theme } from '../../../src/ui/theme.js';
import { role } from '../theme.js';

export const MAX_MENTION_ROWS = 8;

export function MentionPopup({
  candidates,
  selectedIndex,
  width,
  theme,
  query,
}: {
  candidates: readonly (string | MentionCandidate)[];
  selectedIndex: number;
  width: number;
  theme: Theme;
  query: string;
}) {
  const innerWidth = Math.max(12, width - 4);
  const count = candidates.length;
  const borderColor = role(theme, 'tableBorder');
  const accent = role(theme, 'accent');
  const selectionBg = role(theme, 'selectionBg');
  const selectionFg = role(theme, 'selectionFg');

  if (count === 0) {
    return (
      <box
        flexDirection="column"
        width={width}
        paddingX={1}
        border
        borderStyle={theme.ascii ? 'single' : 'rounded'}
        borderColor={borderColor}
        backgroundColor={role(theme, 'dialogBg')}
      >
        <text fg={role(theme, 'muted')} attributes={3}>
          {query ? `no matching paths for @${query}` : 'no paths'}
        </text>
      </box>
    );
  }

  const selected = clamp(selectedIndex, 0, Math.max(0, count - 1));
  const windowStart = Math.max(
    0,
    Math.min(selected - Math.floor(MAX_MENTION_ROWS / 2), count - MAX_MENTION_ROWS),
  );
  const visible = candidates.slice(windowStart, windowStart + MAX_MENTION_ROWS);

  return (
    <box
      flexDirection="column"
      width={width}
      paddingX={1}
      border
      borderStyle={theme.ascii ? 'single' : 'rounded'}
      borderColor={borderColor}
      backgroundColor={role(theme, 'dialogBg')}
    >
      {visible.map((candidate, offset) => {
        const isSelected = windowStart + offset === selected;
        const path = typeof candidate === 'string' ? candidate : candidate.path;
        const dir = typeof candidate === 'string' ? false : candidate.isDirectory;
        const label = `@${path}${dir && !path.endsWith('/') ? '/' : ''}`;
        const key = `${path}:${dir ? 'd' : 'f'}`;
        const available = Math.max(8, innerWidth - 2);
        const shown =
          displayWidth(label) <= available
            ? label
            : truncateMiddleDisplay(label, available, theme.glyphs.ellipsis);
        return (
          <box
            key={key}
            flexDirection="row"
            width={innerWidth}
            height={1}
            backgroundColor={isSelected ? selectionBg : undefined}
          >
            <text height={1} wrapMode="none">
              <span fg={accent} attributes={isSelected ? 1 : 0}>
                {isSelected ? `${theme.glyphs.user} ` : '  '}
              </span>
              <span
                fg={isSelected ? selectionFg : accent}
                attributes={isSelected ? 1 : 0}
              >
                {shown}
              </span>
            </text>
          </box>
        );
      })}
    </box>
  );
}
