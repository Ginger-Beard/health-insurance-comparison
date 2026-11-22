// Positioned text -> the SBC's logical structure (header lines, "Important Questions" rows,
// "Common Medical Event" table rows, coverage example blocks). Pure: no pdfjs here.
//
// Rows are found from the table's ruling lines when the PDF draws them (almost every SBC
// does: the federal template is a bordered table). Reading order is never trusted: every
// text run is placed by its coordinates into a column (by x) and a row (by y), so cells that
// wrap onto several lines, cells whose text is vertically centred, and table rows or
// "Common Medical Event" cells that continue onto the next page are put back together.
// When a page has no rules, a text-gap heuristic is used instead and a warning is added.
//
// `parseSbcPlainText` builds the same structure from the plain-text fixture format used
// by the tests (see README.md), so parse.ts never needs to know where the text came from.

import type { SbcPage, SbcRule, SbcTextItem } from './extract';

export interface SbcQuestionRow {
  question: string;
  answer: string;
  why: string;
}

export interface SbcServiceRow {
  /** "Common Medical Event" text (inherited from the merged cell above when blank). */
  event: string;
  /** "Services You May Need" text. */
  service: string;
  /** Every "What You Will Pay" column, left to right. Lines inside a cell are joined with "\n". */
  pay: string[];
  /** First pay column: in-network (or the most preferred network tier). */
  inNetwork: string;
  /** Last pay column when it is the out-of-network one, else "". */
  outOfNetwork: string;
  limitations: string;
  page: number;
}

export interface SbcExampleBlock {
  title: string;
  lines: string[];
}

export interface SbcDocument {
  source: 'pdf' | 'text';
  /** Page-1 lines above the "Important Questions" table (plan name, coverage period...). */
  header: string[];
  questions: SbcQuestionRow[];
  /** Headers of the "What You Will Pay" columns, left to right. */
  payHeaders: string[];
  services: SbcServiceRow[];
  examples: SbcExampleBlock[];
  /** "Services Your Plan Generally Does NOT Cover", one item each. */
  excluded: string[];
  /** "Other Covered Services", one item each. */
  otherCovered: string[];
  /** Everything, in rough reading order, for last-resort searches (e.g. "Plan Name:"). */
  text: string;
  warnings: string[];
}

// ---------------------------------------------------------------------------
// Lines and segments
// ---------------------------------------------------------------------------

interface Seg {
  text: string;
  x0: number;
  x1: number;
  /** Baseline from the top of the page. */
  y: number;
  h: number;
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Visual middle of a text run (baseline minus about a third of the font size). */
const mid = (s: Seg) => s.y - s.h * 0.35;

/**
 * Group items that share a baseline into runs. A run is split at large gaps and at any
 * of `splitXs` (known column boundaries), so text from two cells never merges.
 */
function buildSegments(items: SbcTextItem[], splitXs: number[] = []): Seg[] {
  const sorted = items.slice().sort((a, b) => a.y - b.y || a.x - b.x);
  const lines: SbcTextItem[][] = [];
  for (const it of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last[0].y - it.y) <= Math.max(2, it.h * 0.2)) last.push(it);
    else lines.push([it]);
  }
  const segs: Seg[] = [];
  for (const line of lines) {
    line.sort((a, b) => a.x - b.x);
    let cur: Seg | null = null;
    for (const it of line) {
      const gap = cur ? it.x - cur.x1 : 0;
      const crosses = cur ? splitXs.some((x) => cur!.x1 <= x + 1 && it.x >= x - 1) : false;
      if (cur && !crosses && gap < Math.max(6, it.h * 0.9)) {
        const needsSpace = gap > it.h * 0.12 && !/\s$/.test(cur.text) && !/^\s/.test(it.str);
        cur.text += (needsSpace ? ' ' : '') + it.str;
        cur.x1 = Math.max(cur.x1, it.x + it.w);
        cur.h = Math.max(cur.h, it.h);
      } else {
        if (cur) segs.push(cur);
        cur = { text: it.str, x0: it.x, x1: it.x + it.w, y: it.y, h: it.h };
      }
    }
    if (cur) segs.push(cur);
  }
  for (const s of segs) s.text = norm(s.text);
  return segs.filter((s) => s.text.length > 0);
}

/** Join segments into text: same visual line -> space, new line -> "\n". */
function joinLines(segs: Seg[]): string {
  const sorted = segs.slice().sort((a, b) => a.y - b.y || a.x0 - b.x0);
  const out: string[] = [];
  let lastY = -1e9;
  for (const s of sorted) {
    if (out.length && Math.abs(s.y - lastY) <= Math.max(2, s.h * 0.2)) out[out.length - 1] += ' ' + s.text;
    else out.push(s.text);
    lastY = s.y;
  }
  return out.join('\n');
}

const isPageFooter = (t: string) => /^Page \d+ of \d+$/i.test(t);

// ---------------------------------------------------------------------------
// Columns and rows
// ---------------------------------------------------------------------------

interface Col {
  key: string;
  x0: number;
  x1: number;
  header: string;
}

/** Cluster the x positions of vertical rules that cross the body; keep the ones that run a fair way down it. */
function verticalBoundaries(vRules: SbcRule[], top: number, bottom: number): number[] {
  const spans: { x: number; len: number }[] = [];
  for (const r of vRules) {
    const a = Math.max(r.y0, top);
    const b = Math.min(r.y1, bottom);
    if (b - a > 4) spans.push({ x: r.x0, len: b - a });
  }
  spans.sort((p, q) => p.x - q.x);
  const clusters: { x: number; len: number; n: number }[] = [];
  for (const s of spans) {
    const c = clusters[clusters.length - 1];
    if (c && s.x - c.x / c.n <= 2.5) {
      c.x += s.x;
      c.n++;
      c.len += s.len;
    } else clusters.push({ x: s.x, len: s.len, n: 1 });
  }
  const height = Math.max(1, bottom - top);
  // Cell rectangles draw each border twice or three times; merged lengths can exceed the height.
  return clusters.filter((c) => c.len >= height * 0.3).map((c) => c.x / c.n);
}

/**
 * Column intervals for header anchors (centre x of each header). Uses vertical rules when
 * they separate every pair of anchors, otherwise the left edges of the body text.
 */
function columnsFor(
  anchors: { key: string; cx: number; header: string }[],
  page: SbcPage,
  bodySegs: Seg[],
  top: number,
  bottom: number
): { cols: Col[]; ruled: boolean } {
  anchors = anchors.slice().sort((a, b) => a.cx - b.cx);
  const vb = verticalBoundaries(page.vRules, top, bottom);
  const between = (a: number, b: number) => vb.filter((x) => x > a && x < b);
  let ruled = vb.length >= 2;
  for (let i = 0; ruled && i + 1 < anchors.length; i++) {
    if (between(anchors[i].cx, anchors[i + 1].cx).length === 0) ruled = false;
  }
  const cols: Col[] = [];
  if (ruled) {
    for (let i = 0; i < anchors.length; i++) {
      const a = anchors[i];
      const left = vb.filter((x) => x < a.cx);
      const right = vb.filter((x) => x > a.cx);
      cols.push({
        key: a.key,
        header: a.header,
        x0: left.length ? left[left.length - 1] : 0,
        x1: right.length ? right[0] : page.width,
      });
    }
    return { cols, ruled };
  }
  // Fallback: a column starts at the leftmost body text that begins between the previous
  // header's centre and its own centre (cell text is left-aligned or centred, so it never
  // starts right of its header's centre).
  const starts: number[] = [];
  for (let i = 0; i < anchors.length; i++) {
    const lo = i === 0 ? 0 : anchors[i - 1].cx;
    const hi = anchors[i].cx;
    const xs = bodySegs.filter((s) => s.x0 > lo + 1 && s.x0 <= hi).map((s) => s.x0);
    starts.push(xs.length ? Math.min.apply(null, xs) - 2 : i === 0 ? 0 : (lo + hi) / 2);
  }
  for (let i = 0; i < anchors.length; i++) {
    cols.push({
      key: anchors[i].key,
      header: anchors[i].header,
      x0: i === 0 ? 0 : starts[i],
      x1: i + 1 < anchors.length ? starts[i + 1] : page.width,
    });
  }
  return { cols, ruled };
}

function colOf(s: Seg, cols: Col[]): Col | null {
  const x = s.x0 + 1;
  for (const c of cols) if (x >= c.x0 - 1 && x < c.x1) return c;
  return null;
}

/** Underline = a rule hugging the baseline of a text run with the same horizontal extent. */
function isUnderline(r: SbcRule, items: SbcTextItem[]): boolean {
  for (const it of items) {
    const dy = r.y0 - it.y;
    if (dy > -0.5 && dy < 3 && Math.abs(r.x0 - it.x) < 3 && r.x1 <= it.x + it.w + 3) return true;
  }
  return false;
}

/** y positions of horizontal rules spanning most of a column, within [top, bottom]. */
function rowBoundaries(page: SbcPage, col: Col, top: number, bottom: number): number[] {
  const w = col.x1 - col.x0;
  const ys = page.hRules
    .filter(
      (r) =>
        r.y0 >= top - 3 &&
        r.y0 <= bottom + 3 &&
        Math.min(r.x1, col.x1) - Math.max(r.x0, col.x0) >= w * 0.6 &&
        !isUnderline(r, page.items)
    )
    .map((r) => r.y0)
    .sort((a, b) => a - b);
  const out: number[] = [];
  for (const y of ys) if (!out.length || y - out[out.length - 1] > 2) out.push(y);
  return out;
}

/** Split [top, bottom] at the boundaries into intervals. */
function intervals(bounds: number[], top: number, bottom: number): [number, number][] {
  const pts = [top].concat(bounds.filter((y) => y > top + 1 && y < bottom - 1), [bottom]);
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < pts.length; i++) out.push([pts[i], pts[i + 1]]);
  return out;
}

/** Group text runs into vertical blocks separated by more than the usual line pitch. */
function gapBlocks(segs: Seg[]): { top: number; bottom: number }[] {
  const ys = segs
    .map((s) => s.y)
    .sort((a, b) => a - b)
    .filter((y, i, arr) => i === 0 || y - arr[i - 1] > 1);
  if (!ys.length) return [];
  const h = segs[0].h;
  const diffs: number[] = [];
  for (let i = 1; i < ys.length; i++) diffs.push(ys[i] - ys[i - 1]);
  const small = diffs.filter((d) => d < h * 1.6).sort((a, b) => a - b);
  const pitch = small.length ? small[Math.floor(small.length / 2)] : h * 1.2;
  const blocks: { top: number; bottom: number }[] = [{ top: ys[0] - h, bottom: ys[0] }];
  for (let i = 1; i < ys.length; i++) {
    if (ys[i] - ys[i - 1] > pitch * 1.35) blocks.push({ top: ys[i] - h, bottom: ys[i] });
    else blocks[blocks.length - 1].bottom = ys[i];
  }
  return blocks;
}

/**
 * No rules: rows are separated by horizontal bands of white space that run across every
 * column except "Common Medical Event" (whose cells span several rows).
 */
function heuristicIntervals(rowSegs: Seg[], top: number, bottom: number): [number, number][] {
  const blocks = gapBlocks(rowSegs);
  if (!blocks.length) return [[top, bottom]];
  const out: [number, number][] = [];
  for (let i = 0; i < blocks.length; i++) {
    const a = i === 0 ? top : (blocks[i - 1].bottom + blocks[i].top) / 2;
    const b = i + 1 === blocks.length ? bottom : (blocks[i].bottom + blocks[i + 1].top) / 2;
    out.push([a, b]);
  }
  return out;
}

function cellText(segs: Seg[], col: Col | undefined, a: number, b: number): string {
  if (!col) return '';
  return joinLines(segs.filter((s) => s.x0 + 1 >= col.x0 - 1 && s.x0 + 1 < col.x1 && mid(s) >= a && mid(s) < b));
}

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

const RX_SERVICES_HEADER = /services you may need/i;
const RX_EVENT_HEADER = /^(common|medical event|common medical event)$/i;
const RX_LIMITS_HEADER = /limitations|exceptions/i;
const RX_PAY_HEADER = /what you will pay/i;
const RX_HEADER_VOCAB =
  /common|medical event|services you may need|what you will pay|network|provider|you will pay|limitations|exceptions|important information|participating|tier|preferred|pay the (least|most)/i;
const RX_TABLE_END =
  /^(excluded services|services your plan generally does not cover|other covered services|your rights to continue|about these coverage examples|coverage examples)/i;

interface ServiceTableState {
  cols: Col[] | null;
  ended: boolean;
}

function serviceTablePage(
  page: SbcPage,
  state: ServiceTableState,
  doc: SbcDocument,
  pending: { rows: SbcServiceRow[]; event: string }
) {
  if (state.ended) return;
  const raw = buildSegments(page.items).filter((s) => !isPageFooter(s.text));
  const svcHead = raw.find((s) => RX_SERVICES_HEADER.test(s.text));
  let top: number;
  let anchors: { key: string; cx: number; header: string }[] | null = null;

  if (svcHead) {
    const band = raw.filter((s) => Math.abs(s.y - svcHead.y) <= 25 && RX_HEADER_VOCAB.test(s.text));
    const cx = (s: Seg) => (s.x0 + s.x1) / 2;
    const ev = band.find((s) => RX_EVENT_HEADER.test(s.text) || /common medical event/i.test(s.text));
    const lim = band.find((s) => RX_LIMITS_HEADER.test(s.text));
    const svcCx = cx(svcHead);
    const limCx = lim ? cx(lim) : Infinity;
    const payParts = band.filter(
      (s) => cx(s) > svcCx + 20 && cx(s) < limCx - 20 && !RX_PAY_HEADER.test(s.text) && s !== lim
    );
    // Cluster pay headers by centre.
    const payCols: { cx: number; parts: Seg[] }[] = [];
    for (const s of payParts.sort((a, b) => cx(a) - cx(b))) {
      const c = payCols[payCols.length - 1];
      if (c && Math.abs(cx(s) - c.cx) < 35) c.parts.push(s);
      else payCols.push({ cx: cx(s), parts: [s] });
    }
    anchors = [];
    if (ev) anchors.push({ key: 'event', cx: cx(ev), header: 'Common Medical Event' });
    anchors.push({ key: 'service', cx: svcCx, header: 'Services You May Need' });
    payCols.forEach((c, i) => anchors!.push({ key: `pay${i}`, cx: c.cx, header: joinLines(c.parts).replace(/\n/g, ' ') }));
    if (lim) anchors.push({ key: 'limits', cx: limCx, header: 'Limitations, Exceptions, & Other Important Information' });
    const headerBottom = Math.max.apply(
      null,
      band.map((s) => s.y)
    );
    top = headerBottom + 3;
  } else if (state.cols) {
    // Continuation page without a repeated header.
    const firstText = raw.length ? Math.min.apply(null, raw.map((s) => s.y - s.h)) : 0;
    top = firstText - 2;
  } else {
    return;
  }

  // Table end on this page.
  const endSeg = raw.find((s) => s.y > top && RX_TABLE_END.test(s.text));
  let bottom = endSeg ? endSeg.y - endSeg.h - 1 : page.height;
  if (endSeg) state.ended = true;

  // For finding columns, end the body at the table's lowest wide rule when there is one, so
  // a table that fills only part of the page still has its vertical rules recognised.
  const wide = page.hRules.filter((r) => r.y0 > top && r.y0 < bottom && r.x1 - r.x0 > page.width * 0.4).map((r) => r.y0);
  const colBottom = wide.length ? Math.max.apply(null, wide) : bottom;

  let cols: Col[];
  let ruled = true;
  if (anchors) {
    const body = raw.filter((s) => s.y > top && s.y < colBottom);
    const r = columnsFor(anchors, page, body, top, colBottom);
    cols = r.cols;
    state.cols = cols;
    if (!doc.payHeaders.length) doc.payHeaders = cols.filter((c) => /^pay/.test(c.key)).map((c) => c.header);
  } else {
    cols = state.cols!;
  }

  const segs = buildSegments(
    page.items,
    cols.map((c) => c.x0).filter((x) => x > 0)
  ).filter((s) => !isPageFooter(s.text) && s.y > top && s.y - s.h * 0.35 < bottom);
  if (!segs.length) return;
  const svcCol = cols.find((c) => c.key === 'service')!;
  const evCol = cols.find((c) => c.key === 'event');
  const payCols = cols.filter((c) => /^pay/.test(c.key));
  const limCol = cols.find((c) => c.key === 'limits');

  // The table's own bottom border, when drawn, keeps page footers out of the last row.
  let rows = rowBoundaries(page, svcCol, top, bottom);
  if (rows.length >= 2 && !endSeg) {
    bottom = Math.min(bottom, rows[rows.length - 1] + 1);
  }
  let rowIv: [number, number][];
  if (rows.length >= 2) {
    rowIv = intervals(rows, top, bottom);
  } else if (!anchors) {
    // A page without the table header and without table rules is not a continuation.
    state.ended = true;
    return;
  } else {
    ruled = false;
    rowIv = heuristicIntervals(
      segs.filter((s) => colOf(s, cols) !== evCol),
      top,
      bottom
    );
  }
  if (!ruled && doc.warnings.indexOf('NO_RULES') < 0) {
    doc.warnings.push('NO_RULES');
  }

  const evIv = evCol ? (rows.length >= 2 ? intervals(rowBoundaries(page, evCol, top, bottom), top, bottom) : null) : null;
  const evSegs = evCol ? segs.filter((s) => colOf(s, cols) === evCol) : [];
  const evBlocks = evIv ? [] : gapBlocks(evSegs);
  /** Index of the event cell a row belongs to, and that cell's text. */
  const eventAt = (y: number): { idx: number; text: string } => {
    if (!evCol) return { idx: -1, text: '' };
    if (evIv) {
      const idx = evIv.findIndex(([a, b]) => y >= a && y < b);
      return { idx, text: idx >= 0 ? cellText(segs, evCol, evIv[idx][0], evIv[idx][1]).replace(/\n/g, ' ') : '' };
    }
    // No rules: the event label block that overlaps this row (rows below it inherit it).
    const iv = rowIv.find(([a, b]) => y >= a && y < b);
    if (!iv) return { idx: -1, text: '' };
    const idx = evBlocks.findIndex((blk) => Math.min(blk.bottom, iv[1]) - Math.max(blk.top, iv[0]) > 0);
    if (idx < 0) return { idx: -1, text: '' };
    const blk = evBlocks[idx];
    return { idx, text: joinLines(evSegs.filter((s) => s.y >= blk.top && s.y <= blk.bottom + 0.5)).replace(/\n/g, ' ') };
  };

  let firstOnPage = true;
  let firstEventIdx: number | null = null;
  let currentIdx: number | null = null;
  for (const [a, b] of rowIv) {
    const service = cellText(segs, svcCol, a, b);
    const pay = payCols.map((c) => cellText(segs, c, a, b));
    const limitations = cellText(segs, limCol, a, b);
    if (!service && !pay.some(Boolean) && !limitations) continue;
    const ev = eventAt((a + b) / 2);
    if (ev.idx !== currentIdx) {
      currentIdx = ev.idx;
      if (firstEventIdx === null) {
        firstEventIdx = ev.idx;
        // The first event cell on a page may be the rest of a merged cell from the previous
        // page: blank, or text that does not start like an event ("If you ...").
        if (ev.text && (!pending.event || /^if\b/i.test(ev.text))) pending.event = ev.text;
        else if (ev.text && pending.event) pending.event = pending.event + ' ' + ev.text;
      } else if (ev.text) {
        pending.event = ev.text;
      }
    }
    const prev = pending.rows[pending.rows.length - 1];
    // A row split across a page break continues at the top of the next page with a blank
    // service cell, or with the rest of the wrapped service label (starts in lower case).
    const continues = firstOnPage && (!service || /^[a-z(&,]/.test(service));
    if (prev && (continues || (!service && (!ruled || pay.every((p) => !p))))) {
      if (service) prev.service = prev.service + '\n' + service;
      prev.pay = prev.pay.map((p, i) => [p, pay[i] || ''].filter(Boolean).join('\n'));
      prev.limitations = [prev.limitations, limitations].filter(Boolean).join('\n');
      firstOnPage = false;
      continue;
    }
    firstOnPage = false;
    pending.rows.push({
      event: pending.event,
      service,
      pay,
      inNetwork: '',
      outOfNetwork: '',
      limitations,
      page: page.pageNumber,
    });
  }
}

function questionsTablePage(page: SbcPage, out: SbcQuestionRow[], state: { done: boolean; warnings: string[] }) {
  if (state.done) return;
  const raw = buildSegments(page.items).filter((s) => !isPageFooter(s.text));
  const qHead = raw.find((s) => /^important questions$/i.test(s.text));
  if (!qHead) return;
  const band = raw.filter((s) => Math.abs(s.y - qHead.y) <= 6);
  const cx = (s: Seg) => (s.x0 + s.x1) / 2;
  const ans = band.find((s) => /^answers?$/i.test(s.text));
  const why = band.find((s) => /why this matters/i.test(s.text));
  if (!ans) return;
  const anchors = [{ key: 'q', cx: cx(qHead), header: 'q' }, { key: 'a', cx: cx(ans), header: 'a' }];
  if (why) anchors.push({ key: 'w', cx: cx(why), header: 'w' });
  const top = Math.max.apply(null, band.map((s) => s.y)) + 3;
  // The questions end where the services table starts, or at the page end.
  const stop = raw.find(
    (s) => s.y > top && (RX_SERVICES_HEADER.test(s.text) || /^all copayment/i.test(s.text) || RX_PAY_HEADER.test(s.text))
  );
  let bottom = stop ? stop.y - stop.h - 2 : page.height;
  if (stop) state.done = true;
  const body = raw.filter((s) => s.y > top && s.y < bottom);
  const { cols } = columnsFor(anchors, page, body, top, bottom);
  const segs = buildSegments(page.items, cols.map((c) => c.x0).filter((x) => x > 0)).filter(
    (s) => !isPageFooter(s.text) && s.y > top && mid(s) < bottom
  );
  const qCol = cols.find((c) => c.key === 'q')!;
  const bounds = rowBoundaries(page, qCol, top, bottom);
  if (bounds.length >= 2 && !stop) bottom = Math.min(bottom, bounds[bounds.length - 1] + 1);
  let iv: [number, number][];
  if (bounds.length >= 2) iv = intervals(bounds, top, bottom);
  else {
    // No rules: rows are separated by white space across all three columns.
    iv = heuristicIntervals(segs, top, bottom);
    if (state.warnings.indexOf('NO_RULES') < 0) state.warnings.push('NO_RULES');
  }
  for (const [a, b] of iv) {
    const question = cellText(segs, qCol, a, b).replace(/\n/g, ' ');
    const answer = cellText(segs, cols.find((c) => c.key === 'a'), a, b);
    const w = cellText(segs, cols.find((c) => c.key === 'w'), a, b);
    if (!question && !answer) continue;
    if (!question && out.length) {
      out[out.length - 1].answer += '\n' + answer;
      out[out.length - 1].why += (w ? '\n' + w : '');
      continue;
    }
    out.push({ question, answer, why: w });
  }
}

const EXAMPLE_TITLES = [/having a baby/i, /diabetes/i, /simple fracture|fracture/i];

function examplesFromPages(pages: SbcPage[]): SbcExampleBlock[] {
  for (const page of pages) {
    const segs = buildSegments(page.items).filter((s) => !isPageFooter(s.text));
    const titles: Seg[] = [];
    for (const rx of EXAMPLE_TITLES) {
      const t = segs.find((s) => rx.test(s.text) && s.text.length < 60 && !/^this example/i.test(s.text));
      if (t) titles.push(t);
    }
    if (titles.length < 2) continue;
    titles.sort((a, b) => a.x0 - b.x0);
    const cx = titles.map((t) => (t.x0 + t.x1) / 2);
    // Column starts: the left-aligned "Total Example Cost" labels when there is one per
    // example; otherwise halfway between the (usually centred) titles.
    const anchors = segs
      .filter((s) => /^total example cost/i.test(s.text))
      .map((s) => s.x0)
      .sort((a, b) => a - b);
    const bounds =
      anchors.length === titles.length
        ? anchors.slice(1).map((x) => x - 2)
        : cx.slice(1).map((c, i) => (cx[i] + c) / 2);
    const topY = Math.min.apply(null, titles.map((t) => t.y)) - 1;
    const cols: Seg[][] = titles.map(() => []);
    for (const s of segs) {
      if (s.y < topY) continue;
      const sc = (s.x0 + s.x1) / 2;
      // Full-width sentences (e.g. "The plan would be responsible...") belong to no column.
      if (s.x1 - s.x0 > (bounds[0] ?? page.width) * 0.95 && titles.length > 1) continue;
      let i = 0;
      while (i < bounds.length && sc >= bounds[i]) i++;
      cols[i].push(s);
    }
    return titles.map((t, i) => ({
      title: t.text,
      lines: joinLines(cols[i].filter((s) => s !== t)).split('\n'),
    }));
  }
  return [];
}

// ---------------------------------------------------------------------------
// Excluded services / other covered services (bulleted lists in columns)
// ---------------------------------------------------------------------------

const RX_EXCLUDED_HEAD = /^services your plan generally does not cover|^excluded services(?!\s*&)/i;
const RX_OTHER_COVERED_HEAD = /^other covered services/i;
const RX_LIST_END =
  /^(other covered services|services your plan generally does not cover|your rights to continue|your grievance|does this plan provide|does this plan meet|language access|about these coverage examples|to see examples of how)/i;
/** A text run that is only a bullet glyph (including symbol-font private-use characters). */
const RX_BULLET_ONLY = /^(?:[•\u2022\u2023\u2043\u2219\u25aa\u25ab\u25cf\u25e6\u25a0\u25a1\u00b7\u2013\u2014*-]|[\ue000-\uf8ff])$/;
const RX_BULLET_LEAD = /^(?:[•\u2022\u2023\u2043\u2219\u25aa\u25ab\u25cf\u25e6\u25a0\u25a1\u00b7]|[\ue000-\uf8ff])\s*/;

/** Drop trailing punctuation, but keep the period of an abbreviation such as "U.S.". */
export function stripListEnd(s: string): string {
  const t = s.trim();
  if (/\b[A-Z]\.[A-Z]\.$/.test(t)) return t;
  return t.replace(/[.;,:]+$/, '').trim();
}

/**
 * Items of the bulleted list under a heading (e.g. "Services Your Plan Generally Does NOT
 * Cover"). The lists are printed in two or three columns, read top to bottom, column by
 * column; an item that wraps continues on the next line at the same x without a bullet.
 */
function bulletList(pages: SbcPage[], head: RegExp): string[] {
  for (const page of pages) {
    const segs = buildSegments(page.items).filter((s) => !isPageFooter(s.text));
    const h = segs.find((s) => head.test(s.text));
    if (!h) continue;
    const end = segs.find((s) => s.y > h.y + 1 && s !== h && RX_LIST_END.test(s.text) && !head.test(s.text));
    const bottom = end ? end.y - end.h * 0.5 : page.height;
    // Lines of the heading itself ("(Check your policy ... excluded services.)") wrap at the left margin.
    const region = segs.filter((s) => s.y > h.y + 1 && s.y < bottom);
    const bullets = region.filter((s) => RX_BULLET_ONLY.test(s.text));
    type T = { text: string; x0: number; y: number; h: number; starts: boolean };
    const texts: T[] = region
      .filter((s) => !RX_BULLET_ONLY.test(s.text))
      .map((s) => {
        const lead = RX_BULLET_LEAD.exec(s.text);
        const bulletBefore = bullets.some((b) => Math.abs(b.y - s.y) <= Math.max(2, s.h * 0.3) && b.x1 <= s.x0 + 1 && s.x0 - b.x1 < 30);
        return { text: lead ? s.text.slice(lead[0].length) : s.text, x0: s.x0, y: s.y, h: s.h, starts: !!lead || bulletBefore };
      })
      .filter((t) => t.text.trim());
    const anyBullet = texts.some((t) => t.starts);
    if (!texts.length) return [];
    // Column starts: x of item starts (or of every run when the list has no bullets).
    const xs = texts
      .filter((t) => t.starts || !anyBullet)
      .map((t) => t.x0)
      .sort((a, b) => a - b);
    const cols: number[] = [];
    for (const x of xs) if (!cols.length || x - cols[cols.length - 1] > 6) cols.push(x);
    const colOfX = (x: number) => {
      let c = 0;
      for (let i = 0; i < cols.length; i++) if (x >= cols[i] - 3) c = i;
      return c;
    };
    const items: string[] = [];
    for (let c = 0; c < cols.length; c++) {
      const inCol = texts.filter((t) => colOfX(t.x0) === c).sort((a, b) => a.y - b.y);
      let cur: { text: string; y: number } | null = null;
      for (const t of inCol) {
        if (t.starts || !anyBullet) {
          if (cur) items.push(cur.text);
          cur = { text: t.text, y: t.y };
        } else if (cur && t.y - cur.y <= t.h * 1.9) {
          cur.text += ' ' + t.text;
          cur.y = t.y;
        }
      }
      if (cur) items.push(cur.text);
    }
    return items.map((i) => stripListEnd(norm(i).replace(/-\s+(?=[a-z])/g, '-'))).filter(Boolean);
  }
  return [];
}

/** Build the logical SBC structure from extracted PDF pages. */
export function layoutSbc(pages: SbcPage[]): SbcDocument {
  const doc: SbcDocument = {
    source: 'pdf',
    header: [],
    questions: [],
    payHeaders: [],
    services: [],
    examples: [],
    excluded: [],
    otherCovered: [],
    text: '',
    warnings: [],
  };
  if (!pages.length) return doc;

  // Header: page-1 runs above "Important Questions".
  const p1 = buildSegments(pages[0].items).filter((s) => !isPageFooter(s.text));
  const iq = p1.find((s) => /^important questions$/i.test(s.text));
  const headerSegs = iq ? p1.filter((s) => s.y < iq.y - 2) : p1.slice(0, 8);
  doc.header = headerSegs.sort((a, b) => a.y - b.y || a.x0 - b.x0).map((s) => s.text);

  const qState = { done: false, warnings: doc.warnings };
  for (const page of pages) questionsTablePage(page, doc.questions, qState);

  const st: ServiceTableState = { cols: null, ended: false };
  const pending = { rows: [] as SbcServiceRow[], event: '' };
  for (const page of pages) serviceTablePage(page, st, doc, pending);
  const lastPay = doc.payHeaders.length - 1;
  const oonIdx = lastPay >= 1 && /out[- ]of[- ]network|non[- ]?(participating|network|preferred)/i.test(doc.payHeaders[lastPay]) ? lastPay : -1;
  for (const r of pending.rows) {
    r.inNetwork = r.pay[0] || '';
    r.outOfNetwork = oonIdx >= 0 ? r.pay[oonIdx] || '' : '';
  }
  doc.services = pending.rows;

  doc.examples = examplesFromPages(pages);
  doc.excluded = bulletList(pages, RX_EXCLUDED_HEAD);
  doc.otherCovered = bulletList(pages, RX_OTHER_COVERED_HEAD);
  doc.text = pages.map((p) => joinLines(buildSegments(p.items))).join('\n');
  return doc;
}

// ---------------------------------------------------------------------------
// Plain-text fixture format
// ---------------------------------------------------------------------------

/**
 * Parse the plain-text layout used by tests/sbc/fixtures (and handy for pasting an SBC by hand):
 *
 *   === HEADER          one line per header line
 *   === QUESTIONS       question | answer | why this matters
 *   === SERVICES        first line: column headers; then event | service | pay... | limitations
 *                       (blank event = same as the row above)
 *   === EXCLUDED        one excluded service per line ("Services Your Plan Generally Does NOT Cover")
 *   === OTHER_COVERED   one item per line ("Other Covered Services")
 *   === EXAMPLES        "--- <title>" starts an example; following lines belong to it
 *
 * Inside a cell, "<br>" is a line break. Lines starting with "#" are comments.
 */
export function parseSbcPlainText(text: string): SbcDocument {
  const doc: SbcDocument = {
    source: 'text',
    header: [],
    questions: [],
    payHeaders: [],
    services: [],
    examples: [],
    excluded: [],
    otherCovered: [],
    text: '',
    warnings: [],
  };
  let section = '';
  let svcHeader: string[] | null = null;
  let lastEvent = '';
  const cell = (s: string) =>
    s
      .split(/<br\s*\/?>/i)
      .map((x) => norm(x))
      .filter(Boolean)
      .join('\n');
  const allText: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const sec = /^===\s*(\w+)/.exec(line);
    if (sec) {
      section = sec[1].toUpperCase();
      continue;
    }
    allText.push(line.replace(/<br\s*\/?>/gi, '\n').replace(/\s*\|\s*/g, '\n'));
    if (section === 'HEADER') doc.header.push(norm(line));
    else if (section === 'QUESTIONS') {
      const parts = line.split('|').map(cell);
      doc.questions.push({ question: (parts[0] || '').replace(/\n/g, ' '), answer: parts[1] || '', why: parts[2] || '' });
    } else if (section === 'SERVICES') {
      const parts = line.split('|').map(cell);
      if (!svcHeader) {
        svcHeader = parts;
        doc.payHeaders = parts.slice(2, parts.length - 1).map((p) => p.replace(/\n/g, ' '));
        continue;
      }
      const nPay = svcHeader.length - 3;
      if (parts[0]) lastEvent = parts[0];
      const pay = parts.slice(2, 2 + nPay);
      const lastPay = doc.payHeaders.length - 1;
      const oon =
        lastPay >= 1 && /out[- ]of[- ]network|non[- ]?(participating|network|preferred)/i.test(doc.payHeaders[lastPay])
          ? pay[lastPay] || ''
          : '';
      doc.services.push({
        event: lastEvent,
        service: parts[1] || '',
        pay,
        inNetwork: pay[0] || '',
        outOfNetwork: oon,
        limitations: parts[2 + nPay] || '',
        page: 0,
      });
    } else if (section === 'EXCLUDED' || section === 'OTHER_COVERED') {
      const item = stripListEnd(norm(line).replace(/^[•*-]\s*/, ''));
      if (item) (section === 'EXCLUDED' ? doc.excluded : doc.otherCovered).push(item);
    } else if (section === 'EXAMPLES') {
      const t = /^---\s*(.+)$/.exec(line);
      if (t) doc.examples.push({ title: norm(t[1]), lines: [] });
      else if (doc.examples.length) doc.examples[doc.examples.length - 1].lines.push(norm(line));
    }
  }
  doc.text = allText.join('\n');
  return doc;
}
