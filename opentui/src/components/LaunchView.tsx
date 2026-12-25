import { useEffect, useState } from 'react';
import type { AgentState } from '../../../src/core/types.js';
import { displayModel } from '../../../src/core/modelLabel.js';
import { formatBalanceCredits } from '../../../src/core/credits.js';
import { renderBrandLine } from '../../../src/ui/logo.js';
import { contextPercentUsed } from '../../../src/ui/spinner.js';
import {
  mascotVariantFor,
  mascotWidth,
  renderMascotLines,
  shouldAnimateMascot,
} from '../../../src/ui/mascot.js';
import type { Theme } from '../../../src/ui/theme.js';
import { role } from '../theme.js';
import { StyledLines } from '../Segments.js';

const MASCOT_FRAME_MS = 333;

export function LaunchView({
  width,
  height,
  theme,
  version,
  agent,
  env,
}: {
  width: number;
  height: number;
  theme: Theme;
  version: string;
  agent: AgentState;
  env?: NodeJS.ProcessEnv;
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

  const brand = renderBrandLine(width, theme);
  const accent = role(theme, 'accent');
  const accentAlt = role(theme, 'accentAlt');
  const muted = role(theme, 'muted');
  const description = role(theme, 'description');
  const border = role(theme, 'border');
  const sep = theme.ascii ? ' | ' : ' · ';
  const balance = formatBalanceCredits(agent.balanceCredits ?? null, theme.ascii);
  const narrow = width < 52;
  const dense = height < 12;
  const showTagline = height >= 3;
  const showChips = height >= 4;
  const model = displayModel(agent.model);
  const percent = contextPercentUsed(agent) ?? 0;
  const usageSummary =
    width >= 52
      ? `${agent.lastPromptTokens ?? agent.promptTokens ?? 0} / ${Math.round(
          (agent.contextWindow ?? 0) / 1000,
        )}k ctx`
      : `ctx ${percent}%`;

  const variant = mascotVariantFor(width, height);
  const mWidth = mascotWidth(variant);
  const mascotLines = renderMascotLines({
    theme,
    variant,
    tick: animate ? mascotTick : 0,
    width,
    height,
  });

  const chips: Array<{ label: string; value: string; color?: string }> = narrow
    ? [
        { label: '', value: model, color: accent },
        { label: '', value: balance, color: muted },
        { label: '', value: `ctx ${percent}%`, color: muted },
      ]
    : [
        { label: 'model ', value: model, color: accent },
        { label: 'balance ', value: balance, color: muted },
        { label: 'ctx ', value: usageSummary.replace(/ ctx$/, ''), color: muted },
      ];
  const chipBullet = theme.ascii ? '*' : '●';

  return (
    <box
      flexDirection="column"
      alignItems="center"
      justifyContent="center"
      width="100%"
      height="100%"
      gap={dense ? 0 : 1}
    >
      {mascotLines.length > 0 ? (
        <box flexDirection="column" alignItems="center">
          <StyledLines
            lines={mascotLines}
            theme={theme}
            width={mWidth}
            textAlign="center"
            selectable={false}
          />
        </box>
      ) : null}
      <box width={width} alignItems="center">
        <StyledLines lines={[brand]} theme={theme} textAlign="center" selectable={false} />
      </box>
      {showTagline ? (
        <box width={width} alignItems="center">
          <text height={1} wrapMode="none">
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
      <box width={width} alignItems="center">
        <text height={1} wrapMode="none">
          <span>
            <strong>Welcome to </strong>
          </span>
          <span fg={accent}>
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
        <box width={width} alignItems="center">
          <text height={1} wrapMode="none" fg={muted}>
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
