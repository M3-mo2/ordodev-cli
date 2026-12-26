import { useEffect, useState } from 'react';
import type { AgentState } from '../../../src/core/types.js';
import { displayModel } from '../../../src/core/modelLabel.js';
import { formatBalanceCredits } from '../../../src/core/credits.js';
import { renderBrandLine } from '../../../src/ui/logo.js';
import { contextPercentUsed } from '../../../src/ui/spinner.js';
import {
  mascotHeight,
  mascotLookFromCursor,
  mascotVariantFor,
  mascotWidth,
  renderMascotLines,
  shouldAnimateMascot,
  type MascotVariant,
} from '../../../src/ui/mascot.js';
import type { Theme } from '../../../src/ui/theme.js';
import { role } from '../theme.js';
import { StyledLines } from '../Segments.js';

const MASCOT_FRAME_MS = 333;

function heroRows(
  variant: MascotVariant,
  gap: number,
  showTagline: boolean,
  showChips: boolean,
): number {
  const mascot = mascotHeight(variant);
  const items = (mascot > 0 ? 1 : 0) + 1 + (showTagline ? 1 : 0) + 1 + (showChips ? 1 : 0);
  return mascot + 1 + (showTagline ? 1 : 0) + 1 + (showChips ? 1 : 0) + Math.max(0, items - 1) * gap;
}

export function LaunchView({
  width,
  height,
  terminalWidth,
  availableHeight,
  theme,
  version,
  agent,
  env,
  cursor,
}: {
  width: number;
  height: number;
  terminalWidth?: number;
  availableHeight?: number;
  theme: Theme;
  version: string;
  agent: AgentState;
  env?: NodeJS.ProcessEnv;
  cursor?: { x: number; y: number } | null;
}) {
  const environment = env ?? process.env;
  const animate = shouldAnimateMascot(theme, environment);
  const [mascotTick, setMascotTick] = useState(0);

  useEffect(() => {
    if (!animate) return;
    const timer = setInterval(() => setMascotTick((value) => value + 1), MASCOT_FRAME_MS);
    if (typeof timer.unref === 'function') timer.unref();
    return () => clearInterval(timer);
  }, [animate]);

  const screenWidth = terminalWidth ?? width;
  const brand = renderBrandLine(width, theme);
  const accentAlt = role(theme, 'accentAlt');
  const muted = role(theme, 'muted');
  const description = role(theme, 'description');
  const border = role(theme, 'border');
  const sep = theme.ascii ? ' | ' : ' · ';
  const balance = formatBalanceCredits(agent.balanceCredits ?? null, theme.ascii);
  const narrow = width < 52;
  const dense = height < 12;
  let gap = dense ? 0 : 1;
  let showTagline = height >= 3;
  let showChips = height >= 4;
  const model = displayModel(agent.model);
  const percent = contextPercentUsed(agent) ?? 0;
  const usageSummary =
    width >= 52
      ? `${agent.lastPromptTokens ?? agent.promptTokens ?? 0} / ${Math.round(
          (agent.contextWindow ?? 0) / 1000,
        )}k ctx`
      : `ctx ${percent}%`;

  let variant = mascotVariantFor(screenWidth, height);
  if (availableHeight !== undefined) {
    while (
      variant !== 'none' &&
      heroRows(variant, gap, showTagline, showChips) > availableHeight
    ) {
      variant = variant === 'full' ? 'compact' : 'none';
    }
    if (heroRows(variant, gap, showTagline, showChips) > availableHeight && showChips) {
      showChips = false;
    }
    if (heroRows(variant, gap, showTagline, showChips) > availableHeight && showTagline) {
      showTagline = false;
    }
    if (heroRows(variant, gap, showTagline, showChips) > availableHeight && gap > 0) {
      gap = 0;
    }
  }
  const mWidth = mascotWidth(variant);
  const look =
    animate && cursor
      ? mascotLookFromCursor(
          cursor,
          {
            x: Math.floor(screenWidth / 2),
            y: Math.max(1, Math.floor(height / 2) - 3),
          },
          { deadZoneX: Math.max(3, Math.floor(screenWidth * 0.06)), deadZoneY: 2 },
        )
      : null;
  const mascotLines = renderMascotLines({
    theme,
    variant,
    tick: animate ? mascotTick : 0,
    look,
    animate,
    width: screenWidth,
    height,
  });

  const chips: Array<{ label: string; value: string; color?: string }> = narrow
    ? [
        { label: '', value: model, color: role(theme, 'accent') },
        { label: '', value: balance, color: muted },
        { label: '', value: `ctx ${percent}%`, color: muted },
      ]
    : [
        { label: 'model ', value: model, color: role(theme, 'accent') },
        { label: 'balance ', value: balance, color: muted },
        { label: 'ctx ', value: usageSummary.replace(/ ctx$/, ''), color: muted },
      ];
  const chipBullet = theme.ascii ? '*' : '●';

  return (
    <box
      flexDirection="column"
      alignItems="center"
      width="100%"
      gap={gap}
    >
      {mascotLines.length > 0 ? (
        <box flexDirection="column" alignItems="center" flexShrink={0}>
          <StyledLines
            lines={mascotLines}
            theme={theme}
            width={mWidth}
            textAlign="left"
            selectable={false}
          />
        </box>
      ) : null}
      <box width={width} alignItems="center" flexShrink={0}>
        <StyledLines lines={[brand]} theme={theme} textAlign="center" selectable={false} />
      </box>
      {showTagline ? (
        <box width={width} alignItems="center" flexShrink={0}>
          <text height={1} wrapMode="none" selectable={false}>
            <span fg={accentAlt}>
              <strong>v{version}</strong>
            </span>
            <span fg={muted}>
              {sep}
              {narrow ? 'terminal agent for Ordo' : 'your terminal agent for Ordo'}
            </span>
          </text>
        </box>
      ) : null}
      <box width={width} alignItems="center" flexShrink={0}>
        <text height={1} wrapMode="none" selectable={false}>
          <span>
            <strong>Welcome to </strong>
          </span>
          <span fg={role(theme, 'accent')}>
            <strong>OrdoDev</strong>
          </span>
          {narrow ? null : (
            <span fg={description}>
              {theme.ascii
                ? ' - ask anything, / commands, @ files'
                : ' — ask anything, / commands, @ files'}
            </span>
          )}
        </text>
      </box>
      {showChips ? (
        <box width={width} alignItems="center" flexShrink={0}>
          <text height={1} wrapMode="none" fg={muted} selectable={false}>
            {chips.map((chip, index) => (
              <span key={index}>
                {index > 0 ? <span fg={border}>   </span> : null}
                <span fg={accentAlt}>{chipBullet} </span>
                {chip.label !== '' ? <span fg={muted}>{chip.label}</span> : null}
                <span fg={chip.color}>{chip.value}</span>
              </span>
            ))}
          </text>
        </box>
      ) : null}
    </box>
  );
}
