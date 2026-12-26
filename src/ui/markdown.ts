/** Small markdown tokenizer + code highlighting tokens (pure, no dependencies). */
import { traceEnd, traceStart } from '../system/perfTrace.js';

class BoundedMemo<T> {
  private readonly map = new Map<string, T>();
  constructor(private readonly limit: number, private readonly maxKeyLength: number) {}
  getOrCompute(key: string, compute: () => T): T {
    if (key.length > this.maxKeyLength) return compute();
    const cached = this.map.get(key);
    if (cached !== undefined) {
      this.map.delete(key);
      this.map.set(key, cached);
      return cached;
    }
    const value = compute();
    if (this.map.size >= this.limit) {
      const oldest = this.map.keys().next().value as string | undefined;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(key, value);
    return value;
  }
}

const markdownMemo = new BoundedMemo<MarkdownBlock[]>(16, 200_000);
const inlineMemo = new BoundedMemo<InlineToken[]>(512, 32_768);
const codeMemo = new BoundedMemo<CodeLine[]>(32, 200_000);

export type InlineToken =
  | { type: 'text'; text: string }
  | { type: 'bold'; text: string }
  | { type: 'italic'; text: string }
  | { type: 'strikethrough'; text: string }
  | { type: 'code'; text: string }
  | { type: 'link'; text: string; href: string }
  | { type: 'url'; text: string; href: string };

export type TableAlignment = 'left' | 'center' | 'right' | null;

export type MarkdownBlock =
  | { type: 'heading'; level: number; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'code'; lang: string; code: string }
  | { type: 'list'; ordered: boolean; items: string[]; start: number }
  | { type: 'quote'; text: string }
  | { type: 'hr' }
  | {
      type: 'table';
      header: string[];
      alignments: TableAlignment[];
      rows: string[][];
    };

/** Split a GFM table row on unescaped pipes outside inline-code spans. */
export function splitTableRow(line: string): string[] {
  let text = line.trim();
  if (text.startsWith('|')) text = text.slice(1);
  const cells: string[] = [];
  let current = '';
  let inCode = false;
  let escaped = false;
  let endedWithDelimiter = false;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index]!;
    if (escaped) {
      current += ch === '|' ? '|' : `\\${ch}`;
      escaped = false;
      endedWithDelimiter = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      current += ch;
      endedWithDelimiter = false;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(current.trim());
      current = '';
      endedWithDelimiter = true;
      continue;
    }
    current += ch;
    if (!/\s/.test(ch)) endedWithDelimiter = false;
  }
  if (escaped) current += '\\';
  if (!endedWithDelimiter) cells.push(current.trim());
  return cells.length > 0 ? cells : [''];
}

export function parseTableAlignments(cells: readonly string[]): TableAlignment[] | null {
  if (cells.length === 0) return null;
  const alignments: TableAlignment[] = [];
  for (const raw of cells) {
    const cell = raw.trim();
    if (!/^:?-{3,}:?$/.test(cell)) return null;
    if (cell.startsWith(':') && cell.endsWith(':')) alignments.push('center');
    else if (cell.endsWith(':')) alignments.push('right');
    else if (cell.startsWith(':')) alignments.push('left');
    else alignments.push(null);
  }
  return alignments;
}

function isTableStart(lines: readonly string[], index: number): boolean {
  const headerLine = lines[index];
  const separatorLine = lines[index + 1];
  if (headerLine === undefined || separatorLine === undefined) return false;
  if (!headerLine.includes('|') || !separatorLine.includes('|')) return false;
  const header = splitTableRow(headerLine);
  const separator = splitTableRow(separatorLine);
  if (header.length === 0 || header.length !== separator.length) return false;
  return parseTableAlignments(separator) !== null;
}

export function parseMarkdown(source: string): MarkdownBlock[] {
  return markdownMemo.getOrCompute(source, () => parseMarkdownUncached(source));
}

function parseMarkdownUncached(source: string): MarkdownBlock[] {
  const trace = traceStart();
  const lines = normalizeNewlines(source).split('\n');
  const blocks: MarkdownBlock[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index]!;

    if (line.trim() === '') {
      index += 1;
      continue;
    }

    const fence = /^\s*```\s*([\w.+#-]*)\s*$/.exec(line);
    if (fence) {
      const lang = fence[1] ?? '';
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length && !/^\s*```\s*$/.test(lines[index]!)) {
        codeLines.push(lines[index]!);
        index += 1;
      }
      if (index < lines.length) index += 1;
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    if (isTableStart(lines, index)) {
      const header = splitTableRow(line);
      const alignments = parseTableAlignments(splitTableRow(lines[index + 1]!)) ?? header.map(() => null);
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length) {
        const current = lines[index]!;
        if (current.trim() === '' || !current.includes('|') || /^\s*```/.test(current)) break;
        const cells = splitTableRow(current);
        const normalized = Array.from({ length: header.length }, (_, cellIndex) => cells[cellIndex] ?? '');
        rows.push(normalized);
        index += 1;
      }
      blocks.push({ type: 'table', header, alignments, rows });
      continue;
    }

    const heading = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1]!.length, text: heading[2]!.trim() });
      index += 1;
      continue;
    }

    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      blocks.push({ type: 'hr' });
      index += 1;
      continue;
    }

    if (/^\s{0,3}>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (index < lines.length && /^\s{0,3}>\s?/.test(lines[index]!)) {
        quoteLines.push(lines[index]!.replace(/^\s{0,3}>\s?/, ''));
        index += 1;
      }
      blocks.push({ type: 'quote', text: quoteLines.join('\n') });
      continue;
    }

    const listMatch = /^(\s{0,3})([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (listMatch) {
      const marker = listMatch[2]!;
      const baseIndent = listMatch[1]!.length;
      const ordered = /\d/.test(marker);
      const start = ordered ? Number.parseInt(marker, 10) || 1 : 1;
      const items: string[] = [];
      while (index < lines.length) {
        const current = lines[index]!;
        const itemMatch = /^(\s{0,3})([-*+]|\d+[.)])\s+(.*)$/.exec(current);
        if (!itemMatch) break;
        if (/\d/.test(itemMatch[2]!) !== ordered) break;
        const indent = itemMatch[1]!.length;
        if (indent > baseIndent && items.length > 0) {
          items[items.length - 1] += `\n${' '.repeat(indent)}${itemMatch[2]} ${itemMatch[3]}`;
          index += 1;
          continue;
        }
        let item = itemMatch[3]!;
        index += 1;
        while (
          index < lines.length &&
          /^\s{2,}\S/.test(lines[index]!) &&
          !/^\s{0,3}([-*+]|\d+[.)])\s+/.test(lines[index]!)
        ) {
          item += `\n${lines[index]!.trim()}`;
          index += 1;
        }
        items.push(item);
      }
      blocks.push({ type: 'list', ordered, items, start });
      continue;
    }

    const paragraphLines: string[] = [];
    while (index < lines.length) {
      const current = lines[index]!;
      if (
        current.trim() === '' ||
        /^\s*```/.test(current) ||
        /^\s{0,3}#{1,6}\s+/.test(current) ||
        /^\s{0,3}([-*+]|\d+[.)])\s+/.test(current) ||
        /^\s{0,3}>\s?/.test(current) ||
        isTableStart(lines, index)
      ) {
        break;
      }
      paragraphLines.push(current);
      index += 1;
    }
    blocks.push({ type: 'paragraph', text: paragraphLines.join('\n') });
  }

  traceEnd(trace, 'markdown.parse', { chars: source.length, blocks: blocks.length });
  return blocks;
}

export function parseInline(text: string): InlineToken[] {
  return inlineMemo.getOrCompute(text, () => parseInlineUncached(text, false));
}

/** Streaming variant: styles trailing unclosed emphasis/code/link markers instead of dropping them. */
export function parseInlineStreaming(text: string): InlineToken[] {
  return inlineMemo.getOrCompute(`\u0001${text}`, () => parseInlineUncached(text, true));
}

const BARE_URL_RE = /^(?:https?:\/\/[^\s<>"'`]+|www\.[^\s<>"'`]+)/i;
const TRIM_URL_TAIL = /[.,;:!?)\]}]+$/;

function isUrlStartBoundary(text: string, index: number): boolean {
  if (index === 0) return true;
  const previous = text[index - 1]!;
  return /[\s(\[<{>"']/.test(previous);
}

function parseInlineUncached(text: string, streaming: boolean): InlineToken[] {
  const trace = traceStart();
  const tokens: InlineToken[] = [];
  let plain = '';
  let index = 0;

  const flush = () => {
    if (plain.length > 0) {
      tokens.push({ type: 'text', text: plain });
      plain = '';
    }
  };

  while (index < text.length) {
    const ch = text[index]!;

    if (ch === '\\' && index + 1 < text.length) {
      plain += text[index + 1]!;
      index += 2;
      continue;
    }

    if (ch === '`') {
      let fence = 1;
      while (text[index + fence] === '`') fence += 1;
      const marker = '`'.repeat(fence);
      const end = text.indexOf(marker, index + fence);
      if (end !== -1) {
        flush();
        const value = text.slice(index + fence, end);
        if (value.length > 0) tokens.push({ type: 'code', text: value });
        index = end + fence;
        continue;
      }
      if (streaming) {
        flush();
        const value = text.slice(index + fence);
        if (value.length > 0) tokens.push({ type: 'code', text: value });
        index = text.length;
        continue;
      }
    }

    if (text.startsWith('**', index) || text.startsWith('__', index)) {
      const marker = text.slice(index, index + 2);
      const end = text.indexOf(marker, index + 2);
      if (end !== -1 && end > index + 2) {
        flush();
        tokens.push({ type: 'bold', text: text.slice(index + 2, end) });
        index = end + 2;
        continue;
      }
      if (streaming) {
        flush();
        const value = text.slice(index + 2);
        if (value.length > 0) tokens.push({ type: 'bold', text: value });
        index = text.length;
        continue;
      }
    }

    if (text.startsWith('~~', index)) {
      const end = text.indexOf('~~', index + 2);
      if (end !== -1 && end > index + 2) {
        flush();
        tokens.push({ type: 'strikethrough', text: text.slice(index + 2, end) });
        index = end + 2;
        continue;
      }
      if (streaming) {
        flush();
        const value = text.slice(index + 2);
        if (value.length > 0) tokens.push({ type: 'strikethrough', text: value });
        index = text.length;
        continue;
      }
    }

    if (ch === '*' || ch === '_') {
      const end = text.indexOf(ch, index + 1);
      if (end !== -1 && end > index + 1) {
        const before = index === 0 ? ' ' : text[index - 1]!;
        const after = end + 1 >= text.length ? ' ' : text[end + 1]!;
        const validBoundary = ch === '*' || (!/\w/.test(before) && !/\w/.test(after));
        if (validBoundary) {
          flush();
          tokens.push({ type: 'italic', text: text.slice(index + 1, end) });
          index = end + 1;
          continue;
        }
      }
    }

    if (ch === '<') {
      const autolink = /^<((?:https?:\/\/|mailto:)[^\s>]+)>/i.exec(text.slice(index));
      if (autolink) {
        flush();
        tokens.push({ type: 'url', text: autolink[1]!, href: autolink[1]! });
        index += autolink[0].length;
        continue;
      }
    }

    if (ch === '[') {
      const close = text.indexOf(']', index + 1);
      if (close !== -1 && text[close + 1] === '(') {
        const end = text.indexOf(')', close + 2);
        if (end !== -1) {
          flush();
          const label = text.slice(index + 1, close);
          const href = text.slice(close + 2, end);
          tokens.push({ type: 'link', text: label.length > 0 ? label : href, href });
          index = end + 1;
          continue;
        }
        if (streaming) {
          flush();
          const label = text.slice(index + 1, close);
          if (label.length > 0) tokens.push({ type: 'link', text: label, href: '' });
          index = text.length;
          continue;
        }
      } else if (streaming && close === text.length - 1) {
        flush();
        const label = text.slice(index + 1, close);
        if (label.length > 0) tokens.push({ type: 'text', text: label });
        index = close + 1;
        continue;
      }
    }

    if ((ch === 'h' || ch === 'H' || ch === 'w' || ch === 'W') && isUrlStartBoundary(text, index)) {
      const match = BARE_URL_RE.exec(text.slice(index));
      if (match) {
        let url = match[0];
        let consumed = url.length;
        const trimmed = url.replace(TRIM_URL_TAIL, '');
        consumed -= url.length - trimmed.length;
        url = trimmed;
        if (url.length > 0) {
          flush();
          const href = /^www\./i.test(url) ? `http://${url}` : url;
          tokens.push({ type: 'url', text: url, href });
          index += consumed;
          continue;
        }
      }
    }

    plain += ch;
    index += 1;
  }
  flush();
  traceEnd(trace, 'markdown.inline', { chars: text.length, tokens: tokens.length, streaming });
  return tokens;
}

export type CodeTokenType =
  | 'plain'
  | 'keyword'
  | 'string'
  | 'comment'
  | 'number'
  | 'punct'
  | 'operator'
  | 'function'
  | 'type'
  | 'variable'
  | 'property'
  | 'constant'
  | 'tag'
  | 'attribute'
  | 'escape';

export interface CodeToken {
  type: CodeTokenType;
  text: string;
}

export interface CodeLine {
  tokens: CodeToken[];
}

const KEYWORDS = new Set([
  'async',
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'def',
  'default',
  'do',
  'elif',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'from',
  'function',
  'if',
  'import',
  'in',
  'interface',
  'let',
  'new',
  'nil',
  'none',
  'None',
  'null',
  'of',
  'package',
  'pass',
  'private',
  'protected',
  'public',
  'raise',
  'return',
  'self',
  'static',
  'struct',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'True',
  'False',
  'try',
  'type',
  'typeof',
  'undefined',
  'var',
  'void',
  'while',
  'yield',
  'except',
  'with',
  'as',
  'lambda',
  'and',
  'or',
  'not',
  'is',
  'del',
  'assert',
  'global',
  'nonlocal',
  'finally',
  'implements',
  'abstract',
  'declare',
  'namespace',
  'keyof',
  'infer',
  'satisfies',
  'readonly',
  'constructor',
  'instanceof',
  'delete',
  'debugger',
  'then',
  'fi',
  'done',
  'do',
  'esac',
  'until',
  'local',
  'export',
  'source',
]);

const HASH_COMMENT_LANGS = new Set(['py', 'python', 'sh', 'bash', 'shell', 'zsh', 'rb', 'ruby', 'yaml', 'yml']);
const SLASH_COMMENT_LANGS = new Set([
  'js',
  'javascript',
  'jsx',
  'ts',
  'typescript',
  'tsx',
  'json',
  'jsonc',
  'c',
  'cpp',
  'cs',
  'java',
  'go',
  'rust',
  'rs',
  'css',
  'scss',
]);

export function normalizeCodeLanguage(lang: string): string {
  const language = lang.trim().toLowerCase();
  if (language === 'py') return 'python';
  if (language === 'js' || language === 'jsx' || language === 'mjs' || language === 'cjs') return 'javascript';
  if (language === 'ts' || language === 'tsx' || language === 'mts' || language === 'cts') return 'typescript';
  if (language === 'sh' || language === 'zsh' || language === 'shell' || language === 'console') return 'bash';
  if (language === 'rb') return 'ruby';
  if (language === 'rs') return 'rust';
  if (language === 'yml') return 'yaml';
  if (language === 'htm' || language === 'xhtml' || language === 'svg') return 'html';
  if (language === 'md') return 'markdown';
  return language;
}

const MARKUP_LANGS = new Set(['html', 'xml', 'vue', 'svelte']);
const CSS_LANGS = new Set(['css', 'scss', 'less']);
const SHELL_LANGS = new Set(['bash']);
const KEY_VALUE_LANGS = new Set(['yaml']);

function tokenizeMarkupLine(line: string): CodeToken[] {
  const tokens: CodeToken[] = [];
  let index = 0;
  let plain = '';
  const flush = () => {
    if (plain.length > 0) {
      tokens.push({ type: 'plain', text: plain });
      plain = '';
    }
  };
  while (index < line.length) {
    const ch = line[index]!;
    if (ch === '<') {
      flush();
      if (line.startsWith('<!--', index)) {
        tokens.push({ type: 'comment', text: line.slice(index) });
        break;
      }
      let cursor = index + 1;
      if (line[cursor] === '/' || line[cursor] === '!' || line[cursor] === '?') cursor += 1;
      tokens.push({ type: 'punct', text: line.slice(index, cursor) });
      const nameMatch = /^[A-Za-z][\w:.-]*/.exec(line.slice(cursor));
      if (nameMatch) {
        tokens.push({ type: 'tag', text: nameMatch[0] });
        cursor += nameMatch[0].length;
      }
      while (cursor < line.length) {
        const rest = line.slice(cursor);
        if (rest.startsWith('/>')) {
          tokens.push({ type: 'punct', text: '/>' });
          cursor += 2;
          break;
        }
        if (rest.startsWith('>')) {
          tokens.push({ type: 'punct', text: '>' });
          cursor += 1;
          break;
        }
        const attr = /^\s*([A-Za-z_:][\w:.-]*)/.exec(rest);
        if (attr) {
          if (attr[0].startsWith(' ') || attr[0].startsWith('\t')) {
            tokens.push({ type: 'plain', text: attr[0].match(/^\s*/)![0] });
          }
          tokens.push({ type: 'attribute', text: attr[1]! });
          cursor += attr[0].length;
          continue;
        }
        const ws = /^\s+/.exec(rest);
        if (ws) {
          tokens.push({ type: 'plain', text: ws[0] });
          cursor += ws[0].length;
          continue;
        }
        if (rest.startsWith('=')) {
          tokens.push({ type: 'operator', text: '=' });
          cursor += 1;
          continue;
        }
        if (rest[0] === '"' || rest[0] === "'") {
          const quote = rest[0];
          const endQuote = rest.indexOf(quote, 1);
          const raw = endQuote === -1 ? rest : rest.slice(0, endQuote + 1);
          tokens.push({ type: 'string', text: raw });
          cursor += raw.length;
          continue;
        }
        plain += rest[0]!;
        cursor += 1;
        flush();
      }
      index = cursor;
      continue;
    }
    plain += ch;
    index += 1;
  }
  flush();
  return tokens.length > 0 ? tokens : [{ type: 'plain', text: line }];
}

export function tokenizeCodeLine(line: string, lang = ''): CodeToken[] {
  const language = normalizeCodeLanguage(lang);
  if (MARKUP_LANGS.has(language)) return tokenizeMarkupLine(line);
  const tokens: CodeToken[] = [];
  const hashComment = HASH_COMMENT_LANGS.has(language) || language === '';
  const slashComment = SLASH_COMMENT_LANGS.has(language) || language === '';
  const shell = SHELL_LANGS.has(language) || language === '';
  const css = CSS_LANGS.has(language);
  const keyValue = KEY_VALUE_LANGS.has(language);
  const typed = language === 'javascript' || language === 'typescript' || language === '';
  let index = 0;
  let plain = '';

  const flush = () => {
    if (plain.length > 0) {
      tokens.push({ type: 'plain', text: plain });
      plain = '';
    }
  };

  const previousSignificant = (at: number): string => {
    for (let cursor = at - 1; cursor >= 0; cursor -= 1) {
      const candidate = line[cursor]!;
      if (!/\s/.test(candidate)) return candidate;
    }
    return '';
  };

  const nextSignificant = (at: number): string => {
    for (let cursor = at; cursor < line.length; cursor += 1) {
      const candidate = line[cursor]!;
      if (!/\s/.test(candidate)) return candidate;
    }
    return '';
  };

  while (index < line.length) {
    const ch = line[index]!;

    if (css && ch === '#' && /^#[0-9a-fA-F]{3,8}\b/.test(line.slice(index))) {
      const match = /^#[0-9a-fA-F]{3,8}/.exec(line.slice(index))![0];
      flush();
      tokens.push({ type: 'constant', text: match });
      index += match.length;
      continue;
    }

    if ((slashComment && line.startsWith('//', index)) || (hashComment && ch === '#')) {
      flush();
      tokens.push({ type: 'comment', text: line.slice(index) });
      index = line.length;
      continue;
    }

    if (shell && ch === '$') {
      const variable = /^\$(?:\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_][A-Za-z0-9_]*|[?@#*!$0-9])/.exec(
        line.slice(index),
      );
      if (variable) {
        flush();
        tokens.push({ type: 'variable', text: variable[0] });
        index += variable[0].length;
        continue;
      }
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      let end = index + 1;
      while (end < line.length) {
        if (line[end] === '\\') {
          end += 2;
          continue;
        }
        if (line[end] === quote) {
          end += 1;
          break;
        }
        end += 1;
      }
      flush();
      tokens.push({ type: 'string', text: line.slice(index, end) });
      index = end;
      continue;
    }

    if (/[0-9]/.test(ch) && (index === 0 || !/[\w$]/.test(line[index - 1]!))) {
      let end = index + 1;
      while (end < line.length && /[0-9a-fA-F._xX]/.test(line[end]!)) end += 1;
      flush();
      tokens.push({ type: 'number', text: line.slice(index, end) });
      index = end;
      continue;
    }

    if (/[A-Za-z_$]/.test(ch)) {
      let end = index + 1;
      while (end < line.length && (/[\w$]/.test(line[end]!) || (css && line[end] === '-'))) end += 1;
      const word = line.slice(index, end);
      const next = nextSignificant(end);
      const previous = previousSignificant(index);
      let type: CodeTokenType | null = null;
      if (KEYWORDS.has(word)) {
        type = 'keyword';
      } else if (css && next === ':') {
        type = 'property';
      } else if (keyValue && next === ':' && (previous === '' || /[\s-]/.test(previous))) {
        type = 'property';
      } else if (typed && next === ':' && (previous === '{' || previous === ',')) {
        type = 'property';
      } else if (line[end] === '(') {
        type = 'function';
      } else if (/^[A-Z]/.test(word) && word.length > 1) {
        type = 'type';
      }
      if (type) {
        flush();
        tokens.push({ type, text: word });
      } else {
        plain += word;
      }
      index = end;
      continue;
    }

    if (/[+\-*/%=&|!?<>~^]/.test(ch)) {
      flush();
      tokens.push({ type: 'operator', text: ch });
      index += 1;
      continue;
    }

    if (/[{}()[\].,;:]/.test(ch)) {
      flush();
      tokens.push({ type: 'punct', text: ch });
      index += 1;
      continue;
    }

    plain += ch;
    index += 1;
  }
  flush();
  return tokens.length > 0 ? tokens : [{ type: 'plain', text: line }];
}

export function tokenizeCode(code: string, lang = ''): CodeLine[] {
  return codeMemo.getOrCompute(`${lang}\u0000${code}`, () => {
    const trace = traceStart();
    const lines = normalizeNewlines(code)
      .split('\n')
      .map((line) => ({ tokens: tokenizeCodeLine(line, lang) }));
    traceEnd(trace, 'markdown.tokenize', { chars: code.length, lines: lines.length, lang });
    return lines;
  });
}

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}
