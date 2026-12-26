# Cline-quality inline text coloring (v0.20.2)

This document records the Cline CLI TUI research and the OrdoDev implementation
of token-level inline markdown/code styling across the shared renderer
(`src/ui/markdown.ts`, `src/ui/entryLines.ts`, `src/ui/textLayout.ts`, theme
roles) and the OpenTUI path (`opentui/src/Segments.tsx`). No Cline source files
were copied; the rules were re-implemented in OrdoDev's pure line/run renderer.

## Cline sources examined

- Repository: <https://github.com/cline/cline>
- Commit: `9989d14323e87ca176c90916100e9437751b9129` (`chore(vscode): release
  v4.1.30`, 2026-12-16)
- Files inspected (read-only clone, sparse checkout of `apps/cli/src/tui`):
  - `apps/cli/src/tui/themes.ts` — `baseSyntaxColors`, `baseAccents`,
    `ThemeSyntaxColors` (`keyword`, `operator`, `type`, `functionName`,
    `variable`, `string`, `number`, `comment`, `punctuation`, `property`,
    `constant`, `tag`, `attribute`, `escape`, `markdownCode`,
    `markdownMuted`, `markdownItalic`, `markdownDefault`).
  - `apps/cli/src/tui/palette.ts` — `palette` (`act #79b8ff`, `plan #ffea7f`,
    `success #99e89b`, `error red`, `muted gray`), `themePalette`,
    `diffPalettes`, OKLAB surfaces.
  - `apps/cli/src/tui/utils/syntax-style.ts` — `getSyntaxStyle()` maps every
    OpenTUI syntax scope to fg + bold/italic/underline. This is where headings,
    strong, emphasis, links, quotes, lists and code tokens get their colors.
  - `apps/cli/src/tui/components/chat-entry.tsx` — assistant text renders through
    OpenTUI `<markdown content=... syntaxStyle={getSyntaxStyle(theme, mode)}
    streaming internalBlockMode="top-level" tableOptions={{ style: "grid" }}>`;
    tool outputs and inline commands use `<code filetype=... syntaxStyle=...>`.
  - `apps/cli/src/tui/components/tool-output.tsx` — `<code>` usage for diffs and
    command output.
  - `@opentui/core@0.4.3` (the version Cline pins):
    `assets/markdown/highlights.scm`, `assets/markdown_inline/highlights.scm`
    and the bundled `MarkdownRenderable` inline renderer. Cline delegates
    markdown parsing to `marked` + tree-sitter markdown grammars; the scope map
    above is applied by OpenTUI's `createChunk()/renderInlineToken()`.

## Cline token rules (implemented in OrdoDev)

| Token / scope | Dark | Light | Attributes | OrdoDev role |
| --- | --- | --- | --- | --- |
| default prose (`default`) | terminal default (`undefined`; input `#f0f0f0`) | `#1a1a1a` | normal | `foreground` |
| heading 1–6 (`markup.heading.*`) | `#79b8ff` | `#0f72cb` | bold; `#` markers concealed | `heading` (= `accent`) |
| bold / strong (`markup.strong`, `markup.bold`) | `#79b8ff` | `#0f72cb` | bold | `heading` |
| italic (`markup.italic`) | `#dfca7d` | `#8250df` | italic | `markdownItalic` |
| strikethrough (`markup.strikethrough`) | terminal default | `#1a1a1a` | strikethrough | `foreground` + `strikethrough` |
| inline code (`markup.raw`, `markup.raw.inline`) | `#99e89b` | `#116329` | normal (no dim) | `codeInline` (`markdownCode`) |
| links + URLs (`markup.link`, `.label`, `.url`, `string.special.url`) | `#79b8ff` | `#0f72cb` | underline (clickable href) | `link` (= `accent`) |
| list markers (`markup.list`) | `#79b8ff` | `#0f72cb` | normal | `accent` |
| quote content (`markup.quote`) | `#808080` | `#6e7781` | italic | `markdownMuted` |
| quote marker / block continuation (`punctuation.special`) | `#abb2bf` | `#57606a` | normal | `codePunct` |
| horizontal rule (`conceal` border) | `#808080` | `#6e7781` | normal | `markdownMuted` |
| code keyword / keyword.control | `#d7a0e3` | `#cf222e` | bold | `codeKeyword` |
| code keyword.operator / operator / escape | `#9bbbdd` | `#0550ae` | normal | `codeOperator` |
| code type / type.builtin | `#dfca7d` | `#953800` | normal | `codeType` |
| code function / function.method | `#79b8ff` | `#8250df` | normal | `codeFunction` |
| code variable / variable.parameter | `#ee939b` | `#953800` | normal | `codeVariable` |
| code string / string.special | `#99e89b` | `#0a3069` | normal | `codeString` |
| code number | `#f0ad7f` | `#0550ae` | normal | `codeNumber` |
| code comment | `#5c6370` | `#6e7781` | italic (not dim) | `codeComment` |
| code punctuation | `#abb2bf` | `#57606a` | normal | `codePunct` |
| code property | `#ee939b` | `#0550ae` | normal | `codeProperty` |
| code constant | `#f0ad7f` | `#0550ae` | normal | `codeConstant` |
| code tag | `#ee939b` | `#116329` | normal | `codeTag` |
| code attribute | `#f0ad7f` | `#0550ae` | normal | `codeAttribute` |
| diff added / removed bg | `#1a4d1a` / `#4d1a1a` | `#e6ffed` / `#ffebe9` | — | `diffAddBg` / `diffDelBg` |
| diff added / removed sign | `#99e89b` / `#ef4444` | `#116329` / `#b42318` | — | `diffAdd` / `diffDel` |
| error / warning | `red` / `#ffea7f` | `#b42318` / `#867100` | — | `error` / `warning` |
| code block surface | `#1a1a1a` | `#f6f8fa` | border `#3e4451` / `#d0d7de` | `codeBg` / `codeBorder` |

Cline's explicit named "Cline Dark" theme uses `#ef4444` as its error accent;
its default `auto` dark palette and OrdoDev's existing parity tests use ANSI
named `red`, so OrdoDev keeps named `red` on dark and `#b42318` on light.

## What OrdoDev implements

- `src/ui/markdown.ts` parses inline tokens: bold (`**`, `__`), italic (`*`,
  `_`), strikethrough (`~~`), inline code (single/multi-backtick spans), links
  `[label](href)`, bare `http(s)://` / `www.` URLs, `<https://…>` autolinks and
  streaming-prefixed partial markers. It also extends the lightweight code
  tokenizer with Cline scopes: keyword (bold), comment (italic), string, number,
  operator, punctuation, function, type, shell `$VAR`/`${VAR}` variables, CSS
  properties and `#hex` constants, HTML/XML tags and attributes, JS/TS object
  properties; language aliases cover JS/TS/JSX/TSX/Py/Rb/Rust/Sh/Bash/Yaml/
  CSS/SCSS/Less/HTML/XML/JSON/unknown fences.
- `src/ui/entryLines.ts` turns every inline token into its own `StyledSegment`
  run (color + bold/italic/dim/underline/strikethrough + href) instead of one
  color per markdown block. Headings are accent bold; strong is accent bold;
  italic is `markdownItalic` italic; inline code is `codeInline` without dim;
  links/URLs are accent underline and carry an href; strikethrough keeps default
  fg with the strikethrough attribute; list markers use accent; quote markers
  use punctuation color and quote content is muted italic; horizontal rules use
  muted. Streaming preview (`AssistantStream` / `streamingInlineSegments`) uses
  the same token rules so colors do not flash when a line freezes.
- `src/ui/textLayout.ts` preserves all style fields through bidi cluster
  reordering and Arabic shaping; the layout cache key includes
  underline/strikethrough. Style runs stay attached to grapheme clusters, so an
  Arabic paragraph with inline code, English paths, bold Arabic words and URLs
  keeps correct visual order and shaping per run (covered by
  `tests/textColors.test.ts`).
- `opentui/src/segmentAttributes.ts` + `opentui/src/Segments.tsx` map runs to
  OpenTUI `TextAttributes` (BOLD, DIM, ITALIC, UNDERLINE, STRIKETHROUGH,
  INVERSE); link runs render as `<a href=...>`.
- Performance: inline tokens are memoized (`inlineMemo`, bounded), code lines
  are memoized (`codeMemo`), markdown blocks are memoized (`markdownMemo`), and
  `renderEntryLines` keeps the existing per-entry/width/theme cache. No new
  dependency was added; long code blocks (40+ lines) stay on the cached
  tokenizer path.
- Palette: `src/ui/palette.ts` / `src/ui/theme.ts` expose the exact Cline
  `markdownItalic`/`markdownMuted`/`markdownCode` tokens and add `heading` and
  `link` roles (both aliases of `accent`), coherent for dark, light and minimal.

## Approximations / deliberate differences

- Cline uses tree-sitter WASM grammars through OpenTUI; OrdoDev uses a small
  per-line tokenizer so the bundle stays dependency-free and lazy-free. It does
  not parse multi-line strings/comments or full ASTs; multi-line C/JS `/* ... */`
  comments are not highlighted as a single token.
- Cline's OpenTUI markdown conceal mode renders links as `label (href)`. OrdoDev
  keeps the markdown source compact by styling the label and attaching the
  clickable `href`, and renders bare URLs as their URL text; both label and URL
  use the accent underline link style.
- Cline's markdown grammar highlights inline `code` (`markup.raw`), URLs and
  fenced code blocks; it does **not** color bare paths, bare `$ command` text or
  numbers outside code spans/fences. OrdoDev follows the same rule: commands and
  paths are highlighted inside backticks/fences (shell variables in bash fences,
  properties in CSS/JS, etc.). Table cells keep OrdoDev's Cline grid table
  borders and bold default-fg header behavior.
- Code blocks keep the terminal background (Cline passes the theme background,
  not a separate code background); the `codeBg` role remains available in the
  theme table.
- Cline's named theme registry (Tokyo Night, Gruvbox, Nord, …) is not cloned;
  OrdoDev keeps its `vivid`/`minimal` + dark/light scheme variants.

## Before / after frame

Same assistant markdown rendered at 96 columns on the dark truecolor theme.

Before (`6b22f6f`): tokens rendered as one foreground color, inline code was dim,
links used `accentAlt` without underline, bold had no accent color, comments
were dim not italic, and bare URLs / strikethrough / shell variables had no
styling:

```text
\x1b[38;2;121;184;255m* \x1b[0m\x1b[1;38;2;121;184;255mRelease notes\x1b[0m

  Use \x1b[1mbold\x1b[0m, \x1b[3mitalic\x1b[0m, ~~old~~, \x1b[2;38;2;153;232;155mnpm test\x1b[0m, \x1b[38;2;215;160;227mdocs\x1b[0m and https://example.com/bare.

  \x1b[38;2;121;184;255m• \x1b[0mfirst item with \x1b[2;38;2;153;232;155msrc/app.ts\x1b[0m

  \x1b[2;3m│ quoted text\x1b[0m
```

After (this branch): each token has its own Cline color/attribute run; the
following is the real ANSI output from `renderEntryLines` / `styledLineToAnsi`:

```text
\x1b[38;2;121;184;255m* \x1b[0m\x1b[1;38;2;121;184;255mRelease notes\x1b[0m

  Use \x1b[1;38;2;121;184;255mbold\x1b[0m, \x1b[3;38;2;223;202;125mitalic\x1b[0m, \x1b[9mold\x1b[0m, \x1b[38;2;153;232;155mnpm test\x1b[0m, \x1b[4;38;2;121;184;255mdocs\x1b[0m and \x1b[4;38;2;121;184;255mhttps://example.com/bare\x1b[0m.

  \x1b[38;2;121;184;255m• \x1b[0mfirst item with \x1b[38;2;153;232;155msrc/app.ts\x1b[0m

  \x1b[38;2;171;178;191m│ \x1b[0m\x1b[3;38;2;128;128;128mquoted text\x1b[0m

  \x1b[38;2;121;184;255m╭─\x1b[0m\x1b[1;38;2;121;184;255m ts \x1b[0m\x1b[38;2;62;68;81m────...──╮\x1b[0m
  \x1b[38;2;121;184;255m│\x1b[0m \x1b[1;38;2;215;160;227mconst\x1b[0m answer \x1b[38;2;155;187;221m=\x1b[0m \x1b[38;2;240;173;127m42\x1b[0m\x1b[38;2;171;178;191m;\x1b[0m \x1b[3;38;2;92;99;112m// note\x1b[0m ...
  \x1b[38;2;62;68;81m╰────...──╯\x1b[0m

  \x1b[38;2;121;184;255m╭─\x1b[0m\x1b[1;38;2;121;184;255m code \x1b[0m\x1b[38;2;62;68;81m────...──╮\x1b[0m
  \x1b[38;2;121;184;255m│\x1b[0m echo \x1b[38;2;238;147;155m$HOME\x1b[0m \x1b[3;38;2;92;99;112m# plain fence\x1b[0m ...
  \x1b[38;2;62;68;81m╰────...──╯\x1b[0m
```

Stripped visual frame (identical text layout before and after; colors and
attributes are the change):

```text
* Release notes

  Use bold, italic, old, npm test, docs and https://example.com/bare.

  • first item with src/app.ts

  │ quoted text

  ╭─ ts ───────────────────────────────────────────────────────────────────────────────────────╮
  │ const answer = 42; // note                                                                 │
  ╰────────────────────────────────────────────────────────────────────────────────────────────╯

  ╭─ code ─────────────────────────────────────────────────────────────────────────────────────╮
  │ echo $HOME # plain fence                                                                   │
  ╰────────────────────────────────────────────────────────────────────────────────────────────╯
```

Tests: `tests/textColors.test.ts` (tokenizer/style runs/Arabic/ANSI snapshot)
and `tests/opentui/textColors.test.ts` (OpenTUI attribute map + per-token spans
+ table regression).
