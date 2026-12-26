import { afterEach, describe, expect, it } from 'vitest';
import { parseInline, parseInlineStreaming, parseMarkdown, tokenizeCodeLine } from '../src/ui/markdown.js';
import { renderEntryLines, styledLineText, styledLinesText } from '../src/ui/entryLines.js';
import { renderFrameRows } from '../src/ui/fullscreen.js';
import { resolveTheme } from '../src/ui/theme.js';
import { displayWidth } from '../src/ui/width.js';

const vivid = resolveTheme({ COLORTERM: 'truecolor' }, true);
const light = resolveTheme({ COLORTERM: 'truecolor', ORDODEV_BG: '#ffffff' }, true);
const plain = resolveTheme({ NO_COLOR: '1' }, true);

function allSegments(lines: ReturnType<typeof renderEntryLines>) {
  return lines.flatMap((line) => line.segments);
}

afterEach(() => {
  delete process.env.ORDODEV_BIDI;
  delete process.env.ORDODEV_SHAPING;
});

describe('Cline-style inline tokenizer', () => {
  it('parses bold, italic, inline code, links, bare URLs, autolinks and strikethrough', () => {
    const tokens = parseInline(
      'See **bold** *italic* ~~gone~~ `code` [docs](https://example.com/docs) https://example.com/raw <https://example.com/auto>.',
    );
    expect(tokens).toEqual([
      { type: 'text', text: 'See ' },
      { type: 'bold', text: 'bold' },
      { type: 'text', text: ' ' },
      { type: 'italic', text: 'italic' },
      { type: 'text', text: ' ' },
      { type: 'strikethrough', text: 'gone' },
      { type: 'text', text: ' ' },
      { type: 'code', text: 'code' },
      { type: 'text', text: ' ' },
      { type: 'link', text: 'docs', href: 'https://example.com/docs' },
      { type: 'text', text: ' ' },
      { type: 'url', text: 'https://example.com/raw', href: 'https://example.com/raw' },
      { type: 'text', text: ' ' },
      { type: 'url', text: 'https://example.com/auto', href: 'https://example.com/auto' },
      { type: 'text', text: '.' },
    ]);
  });

  it('keeps Arabic text intact around Latin code, bold and URLs and streams partial markers', () => {
    const arabic = 'استخدم `npm test` مع **ملاحظة** ثم https://example.com/x';
    const tokens = parseInline(arabic);
    expect(tokens.map((token) => token.text).join('')).toBe(
      'استخدم npm test مع ملاحظة ثم https://example.com/x',
    );
    expect(tokens.find((token) => token.type === 'code')?.text).toBe('npm test');
    expect(tokens.find((token) => token.type === 'bold')?.text).toBe('ملاحظة');
    expect(tokens.find((token) => token.type === 'url')?.href).toBe('https://example.com/x');

    expect(parseInlineStreaming('`npm te')).toEqual([{ type: 'code', text: 'npm te' }]);
    expect(parseInlineStreaming('**bold')).toEqual([{ type: 'bold', text: 'bold' }]);
    expect(parseInlineStreaming('[docs](https://x.test')).toEqual([
      { type: 'link', text: 'docs', href: '' },
    ]);
  });
});

describe('Cline-style styled runs', () => {
  it('maps each inline token to its own Cline color/attribute run', () => {
    const lines = renderEntryLines(
      {
        id: 'rich',
        kind: 'assistant',
        text: [
          '# Heading',
          '',
          'Text **strong** *soft* ~~old~~ `inline` [link](https://example.com) https://example.com/bare',
          '',
          '- bullet',
          '',
          '> quoted',
          '',
          '---',
        ].join('\n'),
      },
      96,
      vivid,
    );
    const segments = allSegments(lines);
    const heading = segments.find((segment) => segment.text.includes('Heading'))!;
    expect(heading.color).toBe(vivid.roles.heading);
    expect(heading.bold).toBe(true);

    const strong = segments.find((segment) => segment.text === 'strong')!;
    expect(strong.color).toBe(vivid.roles.heading);
    expect(strong.bold).toBe(true);

    const italic = segments.find((segment) => segment.text === 'soft')!;
    expect(italic.color).toBe(vivid.roles.markdownItalic);
    expect(italic.italic).toBe(true);

    const struck = segments.find((segment) => segment.text === 'old')!;
    expect(struck.strikethrough).toBe(true);
    expect(struck.color).toBeUndefined();

    const code = segments.find((segment) => segment.text === 'inline')!;
    expect(code.color).toBe(vivid.roles.codeInline);
    expect(code.dim).not.toBe(true);

    const link = segments.find((segment) => segment.text === 'link')!;
    expect(link.color).toBe(vivid.roles.link);
    expect(link.underline).toBe(true);
    expect(link.href).toBe('https://example.com');

    const bare = segments.find((segment) => segment.text === 'https://example.com/bare')!;
    expect(bare.color).toBe(vivid.roles.link);
    expect(bare.underline).toBe(true);
    expect(bare.href).toBe('https://example.com/bare');

    const bullet = segments.find((segment) => segment.text.includes('•'))!;
    expect(bullet.color).toBe(vivid.roles.accent);

    const quote = segments.find((segment) => segment.text.includes('quoted'))!;
    expect(quote.color).toBe(vivid.roles.markdownMuted);
    expect(quote.italic).toBe(true);
    const quoteMarker = segments.find((segment) => segment.text.includes('│'))!;
    expect(quoteMarker.color).toBe(vivid.roles.codePunct);

    const rule = segments.find((segment) => segment.text.includes('────'))!;
    expect(rule.color).toBe(vivid.roles.markdownMuted);
  });

  it('uses coherent light-scheme markdown tokens', () => {
    const lines = renderEntryLines(
      { id: 'light', kind: 'assistant', text: '# Heading\n\n**bold** *italic* `code` [link](https://x.test)\n\n> quote' },
      72,
      light,
    );
    const segments = allSegments(lines);
    expect(segments.find((segment) => segment.text.includes('Heading'))?.color).toBe('#0f72cb');
    expect(segments.find((segment) => segment.text === 'italic')?.color).toBe('#8250df');
    expect(segments.find((segment) => segment.text === 'code')?.color).toBe('#116329');
    expect(segments.find((segment) => segment.text === 'link')?.color).toBe('#0f72cb');
    expect(segments.find((segment) => segment.text === 'quote')?.color).toBe('#6e7781');
    expect(light.roles.markdownMuted).not.toBe(vivid.roles.markdownMuted);
  });

  it('highlights fenced code with and without a language using Cline syntax roles and attributes', () => {
    const withLang = renderEntryLines(
      {
        id: 'code-ts',
        kind: 'assistant',
        text: '```ts\nconst answer = "yes"; // note\nfunction greet() { return 42; }\n```',
      },
      80,
      vivid,
    );
    const tsSegments = allSegments(withLang);
    const keyword = tsSegments.find((segment) => segment.text === 'const')!;
    expect(keyword.color).toBe(vivid.roles.codeKeyword);
    expect(keyword.bold).toBe(true);
    const string = tsSegments.find((segment) => segment.text === '"yes"')!;
    expect(string.color).toBe(vivid.roles.codeString);
    const comment = tsSegments.find((segment) => segment.text === '// note')!;
    expect(comment.color).toBe(vivid.roles.codeComment);
    expect(comment.italic).toBe(true);
    expect(comment.dim).not.toBe(true);
    const fun = tsSegments.find((segment) => segment.text === 'greet')!;
    expect(fun.color).toBe(vivid.roles.codeFunction);
    const number = tsSegments.find((segment) => segment.text === '42')!;
    expect(number.color).toBe(vivid.roles.codeNumber);

    const withoutLang = renderEntryLines(
      { id: 'code-plain', kind: 'assistant', text: '```\nlet value = 7 # note\n```' },
      80,
      vivid,
    );
    expect(styledLinesText(withoutLang)).toContain('─ code ─');
    const plainSegments = allSegments(withoutLang);
    expect(plainSegments.find((segment) => segment.text === 'let')?.color).toBe(vivid.roles.codeKeyword);
    expect(plainSegments.find((segment) => segment.text === '# note')?.color).toBe(vivid.roles.codeComment);
    expect(plainSegments.find((segment) => segment.text === '7')?.color).toBe(vivid.roles.codeNumber);
  });

  it('tokenizes shell variables, CSS properties, HTML tags/attributes and JS properties', () => {
    expect(tokenizeCodeLine('echo $HOME # hi', 'bash').some((token) => token.type === 'variable' && token.text === '$HOME')).toBe(true);
    expect(tokenizeCodeLine('.btn { color: #fff; }', 'css').some((token) => token.type === 'property' && token.text === 'color')).toBe(true);
    expect(tokenizeCodeLine('<div class="x">hi</div>', 'html').some((token) => token.type === 'tag' && token.text === 'div')).toBe(true);
    expect(tokenizeCodeLine('<div class="x">hi</div>', 'html').some((token) => token.type === 'attribute' && token.text === 'class')).toBe(true);
    expect(tokenizeCodeLine('{ foo: 1, bar: "x" }', 'ts').some((token) => token.type === 'property' && token.text === 'foo')).toBe(true);
  });
});

describe('Arabic RTL inline style composition', () => {
  it('keeps styles attached to reordered graphemes with inline code, paths, bold and URL', () => {
    process.env.ORDODEV_BIDI = 'on';
    process.env.ORDODEV_SHAPING = 'off';
    const source = 'استخدم `npm test` مع **ملاحظة مهمة** في src/app.ts ثم https://example.com/docs';
    const lines = renderEntryLines({ id: 'ar', kind: 'assistant', text: source }, 94, vivid);
    const text = styledLinesText(lines);
    for (const line of lines) {
      expect(displayWidth(styledLineText(line))).toBeLessThanOrEqual(94);
      expect(styledLineText(line)).not.toMatch(/[\u200E\u200F\u202A-\u202E]/);
    }
    expect(text).toContain('npm test');
    expect(text).toContain('src/app.ts');
    expect(text).toContain('https://example.com/docs');
    const segments = allSegments(lines);
    const code = segments.find((segment) => segment.text.includes('npm test'))!;
    expect(code.color).toBe(vivid.roles.codeInline);
    const bold = segments.find((segment) => segment.bold && /[\u0600-\u06FF]/.test(segment.text))!;
    expect(bold.color).toBe(vivid.roles.heading);
    const url = segments.find((segment) => segment.text.includes('https://example.com/docs'))!;
    expect(url.color).toBe(vivid.roles.link);
    expect(url.underline).toBe(true);
    expect(url.href).toBe('https://example.com/docs');
  });

  it('composes inline style runs with Arabic shaping when shaping is enabled', () => {
    process.env.ORDODEV_BIDI = 'on';
    process.env.ORDODEV_SHAPING = 'on';
    const lines = renderEntryLines(
      { id: 'ar-shape', kind: 'assistant', text: 'راجع `src/app.ts` ثم **ملاحظة** و https://example.com/x' },
      94,
      vivid,
    );
    const text = styledLinesText(lines);
    expect(text).toContain('src/app.ts');
    expect(text).toContain('https://example.com/x');
    expect(/[\uFB50-\uFEFF]/.test(text)).toBe(true);
    const segments = allSegments(lines);
    expect(segments.some((segment) => segment.color === vivid.roles.codeInline && segment.text.includes('src/app.ts'))).toBe(true);
    expect(segments.some((segment) => segment.bold && segment.color === vivid.roles.heading)).toBe(true);
    expect(segments.some((segment) => segment.underline && segment.color === vivid.roles.link)).toBe(true);
  });
});

describe('ANSI frame snapshots for multi-color token runs', () => {
  it('emits distinct truecolor SGR codes and style attributes per token', () => {
    const source = [
      '# Release notes',
      '',
      'Use **bold**, *italic*, ~~old~~, `npm test`, [docs](https://example.com) and https://example.com/bare.',
      '',
      '- first item',
      '',
      '> quoted text',
      '',
      '```ts',
      'const answer = 42; // note',
      '```',
    ].join('\n');
    const lines = renderEntryLines({ id: 'snap', kind: 'assistant', text: source }, 96, vivid);
    const frame = renderFrameRows(lines, 96, lines.length, vivid).join('\n');
    expect(frame).toContain('\x1b[1;38;2;121;184;255mRelease notes');
    expect(frame).toContain('\x1b[1;38;2;121;184;255mbold');
    expect(frame).toContain('\x1b[3;38;2;223;202;125mitalic');
    expect(frame).toContain('\x1b[9mold');
    expect(frame).toContain('\x1b[38;2;153;232;155mnpm test');
    expect(frame).toContain('\x1b[4;38;2;121;184;255mdocs');
    expect(frame).toContain('\x1b[4;38;2;121;184;255mhttps://example.com/bare');
    expect(frame).toContain('\x1b[3;38;2;128;128;128mquoted text');
    expect(frame).toContain('\x1b[1;38;2;215;160;227mconst');
    expect(frame).toContain('\x1b[3;38;2;92;99;112m// note');
    const colors = new Set(
      Array.from(frame.matchAll(/38;2;(\d+);(\d+);(\d+)/g), (match) => match[0]),
    );
    expect(colors.size).toBeGreaterThanOrEqual(7);
    expect(renderFrameRows(lines, 96, lines.length, plain).join('\n')).not.toContain('\x1b[');
  });
});
