import type { AgentState } from '../../../src/core/types.js';
import { displayModel } from '../../../src/core/modelLabel.js';
import { formatBalanceCredits } from '../../../src/core/credits.js';
import { renderBrandLine } from '../../../src/ui/logo.js';
import { shortenCwd, formatUsageSummary } from '../../../src/ui/spinner.js';
import type { Theme } from '../../../src/ui/theme.js';
import { role } from '../theme.js';
import { StyledLines } from '../Segments.js';

export function LaunchView({
  width,
  theme,
  version,
  agent,
}: {
  width: number;
  theme: Theme;
  version: string;
  agent: AgentState;
}) {
  const brand = renderBrandLine(width, theme);
  const accent = role(theme, 'accent');
  const accentAlt = role(theme, 'accentAlt');
  const muted = role(theme, 'muted');
  const description = role(theme, 'description');
  const border = role(theme, 'border');
  const sep = theme.ascii ? ' | ' : ' · ';
  const shortSession = agent.sessionId.slice(0, 8) || '-';
  const balance = formatBalanceCredits(agent.balanceCredits ?? null, theme.ascii);
  const cwd = shortenCwd(agent.cwd, Math.max(12, width - 6));
  const usage = formatUsageSummary(agent, undefined, theme.ascii);
  const narrow = width < 52;
  const padX = narrow ? 1 : 2;

  return (
    <box
      flexDirection="column"
      alignItems="center"
      justifyContent="center"
      width="100%"
      height="100%"
      gap={1}
    >
      <box width={width} alignItems="center">
        <StyledLines lines={[brand]} theme={theme} textAlign="center" />
      </box>
      <text>
        <span fg={accent}>
          <strong>OrdoDev </strong>
        </span>
        <span fg={accentAlt}>
          <strong>{version}</strong>
        </span>
        <span fg={muted}>
          {sep}
          {displayModel(agent.model)}
        </span>
      </text>
      <box
        width={width}
        flexDirection="column"
        border
        borderStyle={theme.ascii ? 'single' : 'rounded'}
        borderColor={border}
        paddingX={padX}
        paddingY={1}
        gap={0}
      >
        <text>
          <span>
            <strong>Welcome to </strong>
          </span>
          <span fg={accent}>
            <strong>OrdoDev</strong>
          </span>
          {narrow ? null : (
            <span fg={description}>
              {theme.ascii
                ? ' - your terminal agent for Ordo'
                : ' — your terminal agent for Ordo'}
            </span>
          )}
        </text>
        <text>
          <span fg={accentAlt}>{theme.glyphs.bullet} </span>
          <span fg={muted}>
            {narrow
              ? `${theme.ascii ? '>' : '›'} commands${sep}? shortcuts`
              : `${theme.ascii ? '>' : '›'} commands${sep}? shortcuts${sep}Ctrl+P palette${sep}Ctrl+Q quit`}
          </span>
        </text>
        {narrow ? (
          <>
            <text fg={muted}>
              model {displayModel(agent.model)}
              {sep}
              {balance}
            </text>
            <text fg={muted}>
              session {shortSession}
              {sep}
              {agent.status}
            </text>
            <text fg={muted}>ctx {usage}</text>
            <text fg={muted}>cwd {shortenCwd(agent.cwd, Math.max(8, width - padX * 2 - 4))}</text>
          </>
        ) : (
          <>
            <text fg={muted}>
              model {displayModel(agent.model)}
              {sep}session {shortSession}
              {sep}balance {balance}
            </text>
            <text fg={muted}>
              cwd {cwd}
              {sep}
              {usage}
            </text>
          </>
        )}
      </box>
    </box>
  );
}
