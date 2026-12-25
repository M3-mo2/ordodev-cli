import { commandUsage, type SlashCommandSpec } from '../../../src/cli/slashCommands.js';
import { paletteMatches } from '../model.js';
import { clamp } from '../../../src/ui/layout.js';
import { displayWidth, truncateDisplay } from '../../../src/ui/width.js';
import type { Theme } from '../../../src/ui/theme.js';
import { role } from '../theme.js';

export const MAX_PALETTE_ROWS = 8;

export function CommandPalette({
  query,
  selectedIndex,
  width,
  theme,
  matches: matchesProp,
}: {
  query: string;
  selectedIndex: number;
  width: number;
  theme: Theme;
  matches?: readonly SlashCommandSpec[];
}) {
  const effectiveQuery = query.trim() === '' ? '/' : query;
  const matches = matchesProp ?? paletteMatches(effectiveQuery);
  const innerWidth = Math.max(16, width - 4);
  const count = matches.length;
  if (count === 0) {
    return (
      <box
        flexDirection="column"
        width={width}
        paddingX={1}
        border
        borderStyle={theme.ascii ? 'single' : 'rounded'}
        borderColor={role(theme, 'border')}
        backgroundColor={role(theme, 'dialogBg')}
      >
        <text fg={role(theme, 'muted')} attributes={3}>
          no matches
        </text>
      </box>
    );
  }
  const selected = clamp(selectedIndex, 0, count - 1);
  const windowStart = Math.max(
    0,
    Math.min(selected - Math.floor(MAX_PALETTE_ROWS / 2), count - MAX_PALETTE_ROWS),
  );
  const visible = matches.slice(windowStart, windowStart + MAX_PALETTE_ROWS);
  const nameColumn = Math.max(
    ...matches.map((spec) => displayWidth(commandUsage(spec))),
    Math.min(24, Math.floor(innerWidth * 0.4)),
  );
  const accent = role(theme, 'accent');
  const accentAlt = role(theme, 'accentAlt');
  const description = role(theme, 'description');
  const selectionBg = role(theme, 'selectionBg');
  const selectionFg = role(theme, 'selectionFg');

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
      {visible.map((spec, offset) => {
        const isSelected = windowStart + offset === selected;
        const usage = commandUsage(spec);
        const pad = ' '.repeat(Math.max(2, nameColumn - displayWidth(usage) + 2));
        const available = Math.max(8, innerWidth - 2 - nameColumn - 2);
        const label = truncateDisplay(spec.description, available, theme.glyphs.ellipsis);
        return (
          <box
            key={spec.name}
            flexDirection="row"
            width={innerWidth}
            height={1}
            backgroundColor={isSelected ? selectionBg : undefined}
          >
            <text height={1} wrapMode="none">
              <span
                fg={isSelected ? accent : accentAlt}
                attributes={isSelected ? 1 : 0}
              >
                {isSelected ? `${theme.glyphs.user} ` : '  '}
              </span>
              <span
                fg={isSelected ? selectionFg : accent}
                attributes={isSelected ? 1 : 0}
              >
                {usage}
              </span>
              <span
                fg={isSelected ? selectionFg : description}
                attributes={isSelected ? 1 : 0}
              >
                {pad}
              </span>
              <span
                fg={isSelected ? selectionFg : description}
                attributes={isSelected ? 1 : 2}
              >
                {label}
              </span>
            </text>
          </box>
        );
      })}
    </box>
  );
}
