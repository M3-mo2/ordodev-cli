import { commandUsage, type SlashCommandSpec } from '../../../src/cli/slashCommands.js';
import { paletteMatches } from '../model.js';
import { clamp } from '../../../src/ui/layout.js';
import { displayWidth, truncateDisplay } from '../../../src/ui/width.js';
import type { Theme } from '../../../src/ui/theme.js';
import { role } from '../theme.js';
import { MAX_PALETTE_ROWS, paletteOverlayHeight, paletteTone } from '../layoutMetrics.js';

export { MAX_PALETTE_ROWS, paletteOverlayHeight, paletteTone } from '../layoutMetrics.js';

export function CommandPalette({
  query,
  selectedIndex,
  width,
  theme,
  matches: matchesProp,
  maxRows = MAX_PALETTE_ROWS,
}: {
  query: string;
  selectedIndex: number;
  width: number;
  theme: Theme;
  matches?: readonly SlashCommandSpec[];
  maxRows?: number;
}) {
  const effectiveQuery = query.trim() === '' ? '/' : query;
  const matches = matchesProp ?? paletteMatches(effectiveQuery);
  const innerWidth = Math.max(16, width - 4);
  const count = matches.length;
  const { neutral, accent, selectionBg, border } = paletteTone(theme);
  if (count === 0) {
    return (
      <box
        flexDirection="column"
        width={width}
        paddingX={1}
        border
        borderStyle={theme.ascii ? 'single' : 'rounded'}
        borderColor={border}
        backgroundColor={role(theme, 'dialogBg')}
      >
        <text selectable={false} fg={role(theme, 'muted')} attributes={3}>
          no matches
        </text>
      </box>
    );
  }
  const limit = Math.max(1, Math.min(maxRows, MAX_PALETTE_ROWS));
  const selected = clamp(selectedIndex, 0, count - 1);
  const windowStart = Math.max(
    0,
    Math.min(selected - Math.floor(limit / 2), count - limit),
  );
  const visible = matches.slice(windowStart, windowStart + limit);
  const nameColumn = Math.max(
    ...matches.map((spec) => displayWidth(commandUsage(spec))),
    Math.min(24, Math.floor(innerWidth * 0.4)),
  );

  return (
    <box
      flexDirection="column"
      width={width}
      paddingX={1}
      border
      borderStyle={theme.ascii ? 'single' : 'rounded'}
      borderColor={border}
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
            <text selectable={false} height={1} wrapMode="none">
              <span
                fg={isSelected ? accent : neutral}
                attributes={isSelected ? 1 : 0}
              >
                {isSelected ? `${theme.glyphs.user} ` : '  '}
              </span>
              <span
                fg={isSelected ? accent : neutral}
                attributes={isSelected ? 1 : 0}
              >
                {usage}
              </span>
              <span
                fg={isSelected ? accent : neutral}
                attributes={isSelected ? 1 : 0}
              >
                {pad}
              </span>
              <span
                fg={isSelected ? accent : neutral}
                attributes={isSelected ? 1 : 0}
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
