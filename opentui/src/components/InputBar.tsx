import type { Theme } from '../../../src/ui/theme.js';
import type { StyledLine, StyledSegment } from '../../../src/ui/entryLines.js';
import { layoutStyledRuns } from '../../../src/ui/textLayout.js';
import { MAX_INPUT_ROWS } from '../../../src/ui/layout.js';
import { role } from '../theme.js';
import { StyledLines } from '../Segments.js';

export function InputBar({
  width,
  theme,
  draft,
  placeholder = 'What can I do for you?',
}: {
  width: number;
  theme: Theme;
  draft: string;
  placeholder?: string;
}) {
  const promptGlyph = theme.ascii ? '>' : theme.glyphs.prompt;
  const accent = role(theme, 'accent');
  const rule = role(theme, 'composerBorder');
  const inputText = role(theme, 'inputText');
  const placeholderColor = role(theme, 'placeholder');
  const innerWidth = Math.max(4, width - 5);

  let lines: StyledLine[] = [];
  if (draft === '') {
    const layout = layoutStyledRuns(
      [{ text: placeholder, style: { color: placeholderColor } }],
      innerWidth,
      { align: 'auto' },
    );
    lines = layout.lines.map((line) => ({
      segments: line.map((grapheme) => ({
        ...grapheme.style,
        text: grapheme.text,
      })),
    }));
  } else {
    const paragraphs = draft.split('\n');
    let lastDirection: 'ltr' | 'rtl' = 'ltr';
    paragraphs.forEach((paragraph, paragraphIndex) => {
      const layout = layoutStyledRuns(
        [{ text: paragraph, style: { color: inputText } }],
        innerWidth,
        { align: 'auto' },
      );
      lastDirection = layout.direction;
      const mapped = layout.lines.map((line) => ({
        segments: line.map((grapheme) => ({
          ...grapheme.style,
          text: grapheme.text,
        })),
      }));
      if (paragraphIndex === paragraphs.length - 1) {
        const last = mapped[mapped.length - 1] ?? { segments: [] as StyledSegment[] };
        if (mapped.length === 0) mapped.push(last);
        const cursor: StyledSegment = { text: '▌', color: accent, bold: true };
        if (lastDirection === 'rtl') {
          const firstText = last.segments.findIndex((segment) => segment.text.trim() !== '');
          if (firstText > 0) last.segments.splice(firstText, 0, cursor);
          else if (firstText === -1) last.segments.push(cursor);
          else last.segments.unshift(cursor);
        } else {
          last.segments.push(cursor);
        }
      }
      lines.push(...mapped);
    });
  }

  if (lines.length === 0) lines = [{ segments: [{ text: ' ' }] }];
  if (lines.length > MAX_INPUT_ROWS) {
    const hidden = lines.length - (MAX_INPUT_ROWS - 1);
    const visible = lines.slice(-(MAX_INPUT_ROWS - 1));
    lines = [
      {
        segments: [
          {
            text: `${theme.glyphs.ellipsis} +${hidden} lines`,
            color: role(theme, 'muted'),
            dim: true,
          },
        ],
      },
      ...visible,
    ];
  }

  return (
    <box width={width} flexDirection="column">
      <box
        width={width}
        flexDirection="row"
        border={['top', 'bottom']}
        borderStyle="single"
        borderColor={rule}
        paddingX={1}
      >
        <text fg={accent} height={1} attributes={1}>
          {promptGlyph}
        </text>
        <box flexGrow={1} paddingLeft={2} flexDirection="column">
          <StyledLines lines={lines} theme={theme} />
        </box>
      </box>
    </box>
  );
}
