/** P0 audit: final-reply streaming flicker / vertical jump / reflow evidence. */
import { describe, it } from 'vitest';
import { AuditController, baseState, mountAudit, Recorder, nonEmptyRows, wait } from './harness.js';
import type { TranscriptEntry } from '../../src/core/types.js';
import { renderEntryLines, styledLineText } from '../../src/ui/entryLines.js';
import { resolveTheme } from '../../src/ui/theme.js';
import { displayWidth } from '../../src/ui/width.js';

const plain = resolveTheme({ NO_COLOR: '1' }, true);
const user: TranscriptEntry = { id: 'u1', kind: 'user', text: 'hello' };

describe('AUDIT P0-1 reply streaming', () => {
  it('keeps live markdown rows stable (no downward reflow jumps) during streaming', async () => {
    const c = new AuditController(baseState());
    const v = mountAudit(c, { columns: 44, rows: 20 });
    await wait(100);
    const rec = new Recorder(v, { columns: 44, rows: 20 });
    rec.feed();
    c.setState({ status: 'streaming', transcript: [user] });
    await wait(80);
    rec.feed();
    const a: TranscriptEntry = { id: 'a1', kind: 'assistant', text: '' };
    const snaps: Array<{ label: string; rows: Array<[number, string]>; bytes: number; region: string }> = [];
    const set = async (label: string, text: string) => {
      c.setState({ transcript: [user, { ...a, text }] });
      await wait(70);
      const f = rec.feed();
      snaps.push({ label, rows: nonEmptyRows(f.rows), bytes: f.bytes, region: `${f.regionTop}-${f.regionBottom}` });
    };
    await set('start', 'Here is the result ');
    await set('link-open', 'Here is the result see [the docs page](https://example.com/some/very/long/path');
    await set('link-close', 'Here is the result see [the docs page](https://example.com/some/very/long/path)');
    await set('list-2-start', '\n\n1. first item that is long enough to wrap at forty four cols\n2');
    await set('list-2-dot', '\n\n1. first item that is long enough to wrap at forty four cols\n2. second');
    await set('table-start', '\n\n| Name | Value |\n| --- | ---: |\n| alpha | 1 |');
    await set('table-more', '\n\n| Name | Value |\n| --- | ---: |\n| alpha | 12 |\n| beta | 34 |');
    const findRow = (label: string, needle: string): number =>
      snaps.find((s) => s.label === label)!.rows.find(([, row]) => row.includes(needle))?.[0] ?? -1;

    const linkOpenLine = findRow('link-open', 'Here is the result');
    const linkCloseLine = findRow('link-close', 'Here is the result');
    const listStartLine = findRow('list-2-start', 'first item');
    const listDotLine = findRow('list-2-dot', 'first item');
    const tableStartLine = findRow('table-start', 'Name');
    const tableMoreLine = findRow('table-more', 'Name');

    console.log('AUDIT P0-1 frame sequence:');
    for (const snap of snaps) {
      console.log(`--- ${snap.label} region=${snap.region} bytes=${snap.bytes} ---`);
      console.log(snap.rows.map(([i, r]) => `${String(i).padStart(2)}|${r.trimEnd()}`).join('\n'));
    }
    console.log(
      `AUDIT P0-1 shifts: link open→close first-line row ${linkOpenLine}→${linkCloseLine} (${linkCloseLine > linkOpenLine ? 'DOWN' : 'UP'}), list 2→2. row ${listStartLine}→${listDotLine} (${listDotLine > listStartLine ? 'DOWN' : 'UP'}), table header row ${tableStartLine}→${tableMoreLine}`,
    );

    if (linkOpenLine < 0 || linkCloseLine < 0) throw new Error('Link line missing from live frame');
    if (linkCloseLine > linkOpenLine) throw new Error(`Link close jumped DOWN ${linkOpenLine}->${linkCloseLine}`);
    if (listStartLine < 0 || listDotLine < 0) throw new Error('List item missing from live frame');
    if (listDotLine > listStartLine) throw new Error(`List dot jumped DOWN ${listStartLine}->${listDotLine}`);
    if (tableMoreLine > tableStartLine) throw new Error(`Table header jumped DOWN ${tableStartLine}->${tableMoreLine}`);
    v.unmount();
  });

  it('measures pure prefix reflow (height is monotonic, no shrinking reflows)', () => {
    const samples: Array<{ name: string; text: string }> = [
      {
        name: 'link',
        text: 'See [the important documentation page](https://example.com/very/long/path/docs) for details.\n',
      },
      {
        name: 'ordered-list',
        text: 'Here are the steps:\n\n1. First step does a thing\n2. Second step does another longer thing that wraps the line\n3. Third step\n',
      },
      {
        name: 'code-fence',
        text: 'Example:\n\n```ts\nconst value = 1;\nfunction demo() { return value + 1; }\n```\n\nDone.\n',
      },
      {
        name: 'table',
        text: 'Here is a table:\n\n| Name | Value | Description |\n| --- | ---: | --- |\n| alpha | 12 | first long description |\n| beta | 34 | second |\n',
      },
      {
        name: 'arabic-mixed',
        text: 'مرحبا بالعالم هذا نص عربي طويل لاختبار ثبات الارتفاع أثناء البث المستمر مع كلمات إنجليزية مثل hello world ونص إضافي.\n',
      },
    ];
    const summary: string[] = [];
    for (const sample of samples) {
      let prev: string[] = [];
      let ups = 0;
      let downs = 0;
      let sameHeightReflows = 0;
      const events: string[] = [];
      for (let i = 1; i <= sample.text.length; i += 1) {
        const lines = renderEntryLines(
          { id: 'a', kind: 'assistant', text: sample.text.slice(0, i) },
          50,
          plain,
          { live: true },
        ).map((l) => styledLineText(l));
        if (prev.length > 0) {
          if (lines.length > prev.length) {
            ups += 1;
            events.push(`@${i} UP ${prev.length}->${lines.length}`);
          } else if (lines.length < prev.length) {
            downs += 1;
            events.push(`@${i} DOWN ${prev.length}->${lines.length}`);
          } else if (lines.filter((line, idx) => line !== prev[idx]).length > 1) {
            sameHeightReflows += 1;
          }
        }
        prev = lines;
      }
      summary.push(`${sample.name}: ups=${ups} downs=${downs} sameHeightReflows=${sameHeightReflows} events=${events.slice(0, 8).join(', ')}`);
    }
    console.log('AUDIT P0-1 scope reflow:\n' + summary.join('\n'));
    const linkLine = summary.find((s) => s.startsWith('link:'))!;
    const listLine = summary.find((s) => s.startsWith('ordered-list:'))!;
    const codeLine = summary.find((s) => s.startsWith('code-fence:'))!;
    const tableLine = summary.find((s) => s.startsWith('table:'))!;
    for (const line of [linkLine, listLine, codeLine, tableLine]) {
      const match = /downs=(\d+)/.exec(line);
      if (!match || Number.parseInt(match[1]!, 10) !== 0) {
        throw new Error(`Markdown prefix height shrank during streaming: ${line}`);
      }
    }
    const arabicLine = summary.find((entry) => entry.startsWith('arabic-mixed:'))!;
    for (const line of [linkLine, listLine, codeLine, tableLine, arabicLine]) {
      const match = /sameHeightReflows=(\d+)/.exec(line);
      if (!match || Number.parseInt(match[1]!, 10) !== 0) {
        throw new Error(`Same-height full reflow during streaming: ${line}`);
      }
    }
  });

  it('table streaming keeps row rewrites bounded and never moves rows down', async () => {
    const c = new AuditController(baseState());
    const v = mountAudit(c, { columns: 60, rows: 20 });
    await wait(100);
    const rec = new Recorder(v, { columns: 60, rows: 20 });
    rec.feed();
    c.setState({ status: 'streaming', transcript: [user] });
    await wait(80);
    rec.feed();
    const a: TranscriptEntry = { id: 'a1', kind: 'assistant', text: '' };
    const text =
      '| Name | Value | Notes |\n| --- | ---: | --- |\n| alpha | 12 | first row description here |\n| beta | 34 | second |';
    const prefix0 = '| Name | Value | Notes |\n| --- | ---: | --- |\n| ';
    let t = prefix0;
    c.setState({ transcript: [user, { ...a, text: t }] });
    await wait(70);
    let previous = rec.feed().rows;
    let maxChanged = 0;
    let framesWithManyChanged = 0;
    let downEvents = 0;
    let upEvents = 0;
    const counts: number[] = [];
    for (let i = prefix0.length; i < text.length; i += 1) {
      t = text.slice(0, i + 1);
      c.setState({ transcript: [user, { ...a, text: t }] });
      await wait(28);
      const f = rec.feed();
      const current = f.rows;
      let changed = 0;
      for (let row = 0; row < current.length; row += 1) {
        if (current[row] !== previous[row]) changed += 1;
      }
      counts.push(changed);
      maxChanged = Math.max(maxChanged, changed);
      if (changed >= 4) framesWithManyChanged += 1;
      const prevIndex = new Map(previous.map((row, index) => [row, index]));
      for (let row = 0; row < current.length; row += 1) {
        const rowText = current[row]!.trimEnd();
        if (rowText === '') continue;
        const old = prevIndex.get(rowText);
        if (old !== undefined && old !== row) {
          if (old < row) downEvents += 1;
          else upEvents += 1;
        }
      }
      previous = current;
    }
    const avg = counts.reduce((a, b) => a + b, 0) / counts.length;
    console.log(
      `AUDIT P0-1 table: steps=${counts.length} maxRowsChanged=${maxChanged} avgRowsChanged=${avg.toFixed(2)} framesChanged>=4=${framesWithManyChanged} rowMovesUp=${upEvents} rowMovesDown=${downEvents}`,
    );
    if (downEvents !== 0) throw new Error('Table rows moved down during streaming');
    if (avg > 2.5 || framesWithManyChanged > 4) throw new Error('Table streaming rewrote too many rows per character');
    v.unmount();
  });

  it('a >3-screen reply commits completed rows incrementally and finalizes without a jump/blank band', async () => {
    const c = new AuditController(baseState());
    const v = mountAudit(c, { columns: 80, rows: 24 });
    await wait(100);
    const rec = new Recorder(v, { columns: 80, rows: 24 });
    rec.feed();
    let text = '';
    for (let i = 0; i < 30; i += 1) text += `assistant line ${String(i).padStart(2, '0')} with enough words to occupy a row\n`;
    text += 'FINAL_UNIQUE_MARK';
    const a: TranscriptEntry = { id: 'a1', kind: 'assistant', text };
    c.setState({ status: 'streaming', transcript: [user] });
    await wait(70);
    rec.feed();
    c.setState({ status: 'streaming', transcript: [user, a] });
    await wait(90);
    const live = rec.feed();
    const liveAll = [...live.scrollback, ...live.rows].join('\n');
    const liveText = live.rows.join('\n');
    c.setState({ status: 'idle', transcript: [user, a] });
    await wait(120);
    const final = rec.feed();
    const finalRows = nonEmptyRows(final.rows);
    const footerTop = final.rows.findIndex((r) => r.includes('What can I do for you'));
    let lastContent = 0;
    for (let i = footerTop - 1; i >= 0; i -= 1) {
      if (final.rows[i]!.trim() !== '') {
        lastContent = i;
        break;
      }
    }
    const blankBand = {
      footerTop,
      lastContent,
      blankCount: footerTop >= 0 ? footerTop - lastContent - 1 : 0,
    };
    console.log(
      `AUDIT P0-1 long reply: liveShowsFirstLine=${liveAll.includes('line 00')} liveShowsFinal=${liveText.includes('FINAL_UNIQUE_MARK')} liveScrollback=${live.scrollback.length}`,
    );
    console.log(`AUDIT P0-1 finalize: bytes=${final.bytes} scrollbackLines=${final.scrollback.length} finalFirstRow=${finalRows[0]?.[0]} footerTopRow=${blankBand.footerTop} lastContentRow=${blankBand.lastContent} trailingBlankRowsBeforeFooter=${blankBand.blankCount}`);
    console.log('AUDIT P0-1 finalize screen excerpt:\n' + final.rows.map((r, i) => `${String(i).padStart(2)}|${r.trimEnd()}`).join('\n'));
    if (!liveAll.includes('line 00')) throw new Error('Completed early reply lines were not committed during streaming');
    if (blankBand.blankCount >= 8) throw new Error('Finalize left a large blank band before footer');
    if (final.bytes > 2500) throw new Error(`Finalize replayed too much output (${final.bytes} bytes)`);
    v.unmount();
  });

  it('records reasoning ticker → assistant transition: ticker is flushed to scrollback and the live block resets', async () => {
    const c = new AuditController(baseState());
    const v = mountAudit(c, { columns: 80, rows: 24 });
    await wait(100);
    const rec = new Recorder(v, { columns: 80, rows: 24 });
    rec.feed();
    const reasoning: TranscriptEntry = {
      id: 'r1',
      kind: 'reasoning',
      text: Array.from({ length: 8 }, (_, i) => `thinking step ${i}`).join('\n'),
    };
    c.setState({ status: 'streaming', transcript: [user, reasoning] });
    await wait(90);
    const think = rec.feed();
    let reply = 'First answer line\n';
    c.setState({ status: 'streaming', transcript: [user, reasoning, { id: 'a1', kind: 'assistant', text: reply }] });
    await wait(90);
    const first = rec.feed();
    for (let i = 0; i < 4; i += 1) {
      reply += `next answer line ${i}\n`;
      c.setState({ status: 'streaming', transcript: [user, reasoning, { id: 'a1', kind: 'assistant', text: reply }] });
      await wait(60);
      rec.feed();
    }
    const last = rec.feed();
    const tickerRows = nonEmptyRows(think.rows);
    const firstRows = nonEmptyRows(first.rows);
    const scrollDelta = first.scrollback.length - think.scrollback.length;
    console.log(
      `AUDIT P0-1 reasoning transition: tickerRows=${tickerRows.length} region=${think.regionTop}-${think.regionBottom} -> assistant region=${first.regionTop}-${first.regionBottom} scrollback+${scrollDelta} bytes=${first.bytes}`,
    );
    console.log('AUDIT P0-1 reasoning frame:\n' + think.rows.map((r, i) => `${String(i).padStart(2)}|${r.trimEnd()}`).join('\n'));
    console.log('AUDIT P0-1 assistant-start frame:\n' + first.rows.map((r, i) => `${String(i).padStart(2)}|${r.trimEnd()}`).join('\n'));
    console.log(`AUDIT P0-1 assistant end nonblank rows=${nonEmptyRows(last.rows).length}`);
    void firstRows;
    v.unmount();
  });

  it('fast bursts vs slow trickle: writes and bytes per delta', async () => {
    const c = new AuditController(baseState());
    const v = mountAudit(c, { columns: 80, rows: 24 });
    await wait(100);
    const rec = new Recorder(v, { columns: 80, rows: 24 });
    rec.feed();
    const a: TranscriptEntry = { id: 'a1', kind: 'assistant', text: '' };
    c.setState({ status: 'streaming', transcript: [user, a] });
    await wait(80);
    rec.feed();
    let text = '';
    const burstWriteCounts: number[] = [];
    const burstBytes: number[] = [];
    for (let burst = 0; burst < 5; burst += 1) {
      for (let i = 0; i < 12; i += 1) text += `token${burst}_${i} `;
      c.setState({ transcript: [user, { ...a, text }] });
      await wait(50);
      const f = rec.feed();
      burstWriteCounts.push(f.writes.length);
      burstBytes.push(f.bytes);
    }
    const trickleWrites: number[] = [];
    const trickleBytes: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      text += `slow${i} `;
      c.setState({ transcript: [user, { ...a, text }] });
      await wait(50);
      const f = rec.feed();
      trickleWrites.push(f.writes.length);
      trickleBytes.push(f.bytes);
    }
    console.log(
      `AUDIT P0-1 pacing: burst(12 chunks/tick) writes=${JSON.stringify(burstWriteCounts)} bytes=${JSON.stringify(burstBytes)}; trickle(1/tick) writes=${JSON.stringify(trickleWrites)} bytes=${JSON.stringify(trickleBytes)}`,
    );
    const maxWidth = Math.max(...rec.feed().rows.map((r) => displayWidth(r)));
    console.log(`AUDIT P0-1 final max row width=${maxWidth}`);
    v.unmount();
  });
});
