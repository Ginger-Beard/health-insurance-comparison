// Renders an SbcDocument (from a plain-text fixture) into a small, real PDF with a ruled
// table, so the extraction + layout path can be tested without committing any real SBC.
// No dependencies: writes PDF syntax by hand (Helvetica, WinAnsi, uncompressed streams).
//
// The layout deliberately exercises what the importer has to undo:
//  - cells wrapped onto several lines, text top-aligned in tall rows;
//  - the "Common Medical Event" cell merged over several rows and printed once;
//  - rows that do not fit at the bottom of a page are split, the rest continuing on the
//    next page under a repeated header with a blank service cell;
//  - page footers ("Page n of m") below the table.

import type { SbcDocument } from '../../lib/sbc/layout';

const W = 792;
const H = 612;
const FONT = 8;
const LEAD = 10;
const PAD = 3;

interface Page {
  ops: string[];
}

function esc(s: string): string {
  return s
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/[^\x20-\x7e]/g, '?')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

/** Greedy word wrap by an approximate Helvetica character width. */
function wrap(text: string, width: number): string[] {
  const maxChars = Math.max(8, Math.floor((width - 2 * PAD) / (FONT * 0.56)));
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if (!line) line = word;
      else if ((line + ' ' + word).length <= maxChars) line += ' ' + word;
      else {
        out.push(line);
        line = word;
      }
    }
    if (line) out.push(line);
  }
  return out;
}

class Doc {
  pages: Page[] = [];
  page!: Page;
  footer = true;
  rules = true;
  newPage() {
    this.page = { ops: [] };
    this.pages.push(this.page);
  }
  text(x: number, top: number, s: string) {
    // `top` is the baseline measured from the top of the page.
    this.page.ops.push(`BT /F1 ${FONT} Tf ${x.toFixed(2)} ${(H - top).toFixed(2)} Td (${esc(s)}) Tj ET`);
  }
  /** A WinAnsi bullet (octal 225), which pdfjs reads back as "•". */
  bullet(x: number, top: number) {
    this.page.ops.push(`BT /F1 ${FONT} Tf ${x.toFixed(2)} ${(H - top).toFixed(2)} Td (\\225) Tj ET`);
  }
  hline(x0: number, x1: number, y: number) {
    if (!this.rules) return;
    this.page.ops.push(`${x0.toFixed(2)} ${(H - y).toFixed(2)} m ${x1.toFixed(2)} ${(H - y).toFixed(2)} l S`);
  }
  vline(x: number, y0: number, y1: number) {
    if (!this.rules) return;
    this.page.ops.push(`${x.toFixed(2)} ${(H - y0).toFixed(2)} m ${x.toFixed(2)} ${(H - y1).toFixed(2)} l S`);
  }
  bytes(): Uint8Array {
    const objs: string[] = [];
    objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
    const kids = this.pages.map((_, i) => `${4 + 2 * i} 0 R`).join(' ');
    objs[2] = `<< /Type /Pages /Kids [${kids}] /Count ${this.pages.length} >>`;
    objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
    this.pages.forEach((p, i) => {
      const total = this.pages.length;
      const footer = this.footer ? [`BT /F1 7 Tf ${W - 80} 20 Td (Page ${i + 1} of ${total}) Tj ET`] : [];
      const content = ['0.6 w', ...p.ops, ...footer].join('\n');
      objs[4 + 2 * i] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + 2 * i} 0 R >>`;
      objs[5 + 2 * i] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
    });
    let out = '%PDF-1.4\n';
    const offsets: number[] = [];
    for (let i = 1; i < objs.length; i++) {
      offsets[i] = out.length;
      out += `${i} 0 obj\n${objs[i]}\nendobj\n`;
    }
    const xref = out.length;
    out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
    for (let i = 1; i < objs.length; i++) out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
    out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    const bytes = new Uint8Array(out.length);
    for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xff;
    return bytes;
  }
}

export interface RenderStats {
  pages: number;
  splitRows: number;
}

/** Render a fixture document. `bottom` is where the table area ends on each page (smaller = more page breaks). */
export function renderSbcPdf(
  doc: SbcDocument,
  opts: { bottom?: number; splitRows?: number[]; rules?: boolean } = {}
): { bytes: Uint8Array; stats: RenderStats } {
  const d = new Doc();
  if (opts.rules === false) d.rules = false;
  const bottom = opts.bottom ?? 560;
  const stats: RenderStats = { pages: 0, splitRows: 0 };
  d.newPage();

  // Header lines.
  let y = 40;
  for (const line of doc.header) {
    d.text(30, y, line);
    y += 12;
  }
  y += 8;

  // Important Questions.
  const qx = [30, 175, 435, 762];
  const qHeader = (top: number) => {
    d.text(qx[0] + PAD, top + 10, 'Important Questions');
    d.text(qx[1] + PAD, top + 10, 'Answers');
    d.text(qx[2] + PAD, top + 10, 'Why This Matters:');
    d.hline(qx[0], qx[3], top);
    d.hline(qx[0], qx[3], top + 14);
    return top + 14;
  };
  let tableTop = y;
  y = qHeader(y);
  const closeQ = () => {
    for (const x of qx) d.vline(x, tableTop, y);
  };
  for (const row of doc.questions) {
    const cells = [wrap(row.question, qx[1] - qx[0]), wrap(row.answer, qx[2] - qx[1]), wrap(row.why, qx[3] - qx[2])];
    const h = Math.max(...cells.map((c) => c.length)) * LEAD + 2 * PAD;
    if (y + h > bottom) {
      closeQ();
      d.newPage();
      tableTop = 40;
      y = qHeader(40);
    }
    cells.forEach((lines, ci) => lines.forEach((l, li) => d.text(qx[ci] + PAD, y + PAD + 8 + li * LEAD, l)));
    y += h;
    d.hline(qx[0], qx[3], y);
  }
  closeQ();

  // Services table on a new page.
  const nPay = doc.payHeaders.length;
  const sx: number[] = [30, 150, 290];
  const payW = Math.floor((590 - 290) / nPay);
  for (let i = 1; i <= nPay; i++) sx.push(290 + payW * i);
  sx.push(762);
  const svcHeader = (top: number) => {
    d.text(sx[2] + PAD, top + 10, 'What You Will Pay');
    d.text(sx[0] + PAD, top + 22, 'Common Medical Event');
    d.text(sx[1] + PAD, top + 22, 'Services You May Need');
    let maxLines = 1;
    doc.payHeaders.forEach((hdr, i) => {
      const lines = wrap(hdr, payW);
      maxLines = Math.max(maxLines, lines.length);
      lines.forEach((l, li) => d.text(sx[2 + i] + PAD, top + 22 + li * LEAD, l));
    });
    const lim = wrap('Limitations, Exceptions, & Other Important Information', sx[sx.length - 1] - sx[sx.length - 2]);
    lim.forEach((l, li) => d.text(sx[sx.length - 2] + PAD, top + 22 + li * LEAD, l));
    maxLines = Math.max(maxLines, lim.length);
    const end = top + 22 + (maxLines - 1) * LEAD + 6;
    d.hline(sx[0], sx[sx.length - 1], top);
    d.hline(sx[0], sx[sx.length - 1], end);
    return end;
  };
  d.newPage();
  tableTop = 40;
  y = svcHeader(40);
  const closeS = () => {
    for (const x of sx) d.vline(x, tableTop, y);
    d.hline(sx[0], sx[sx.length - 1], y);
  };
  let prevEvent = '';
  doc.services.forEach((row, ri) => {
    const newEvent = row.event !== prevEvent;
    prevEvent = row.event;
    const cols = [
      newEvent ? wrap(row.event, sx[1] - sx[0]) : [],
      wrap(row.service, sx[2] - sx[1]),
      ...row.pay.map((p) => wrap(p, payW)),
      wrap(row.limitations, sx[sx.length - 1] - sx[sx.length - 2]),
    ];
    let remaining = cols.map((c) => c.slice());
    let first = true;
    if (newEvent && ri > 0) d.hline(sx[0], sx[1], y); // event boundary in the event column
    while (remaining.some((c) => c.length)) {
      const need = Math.max(...remaining.map((c) => c.length)) * LEAD + 2 * PAD;
      const room = Math.floor((bottom - y - 2 * PAD) / LEAD);
      let take = remaining.map((c) => c.length);
      const forced = first && (opts.splitRows || []).indexOf(ri) >= 0 && Math.max(...remaining.map((c) => c.length)) >= 2;
      if (forced) {
        // Pretend the page ends after this row's first line.
        take = remaining.map((c) => Math.min(c.length, 1));
        stats.splitRows++;
      } else if (y + need > bottom) {
        if (room >= 2 && first) {
          take = remaining.map((c) => Math.min(c.length, room));
          stats.splitRows++;
        } else {
          closeS();
          d.newPage();
          tableTop = 40;
          y = svcHeader(40);
          continue;
        }
      }
      const h = Math.max(...take) * LEAD + 2 * PAD;
      remaining.forEach((c, ci) => c.slice(0, take[ci]).forEach((l, li) => d.text(sx[ci] + PAD, y + PAD + 8 + li * LEAD, l)));
      remaining = remaining.map((c, ci) => c.slice(take[ci]));
      y += h;
      first = false;
      if (forced) {
        closeS();
        d.newPage();
        tableTop = 40;
        y = svcHeader(40);
        continue;
      }
      d.hline(sx[1], sx[sx.length - 1], y);
    }
  });
  closeS();

  // Excluded services and other covered services: bulleted lists in three columns, read
  // column by column, with long items wrapping onto a second line without a bullet.
  if (doc.excluded.length || doc.otherCovered.length) {
    d.newPage();
    let ly = 40;
    d.text(30, ly, 'Excluded Services & Other Covered Services:');
    ly += 18;
    const list = (heading: string, items: string[]) => {
      for (const l of wrap(heading, 600)) {
        d.text(30, ly, l);
        ly += LEAD;
      }
      ly += 4;
      const colX = [40, 280, 520];
      const colW = 230;
      const perCol = Math.ceil(items.length / 3);
      let maxY = ly;
      for (let c = 0; c < 3; c++) {
        let cy = ly;
        for (const item of items.slice(c * perCol, (c + 1) * perCol)) {
          d.bullet(colX[c], cy);
          wrap(item, colW - 14).forEach((l, li) => d.text(colX[c] + 12, cy + li * LEAD, l));
          cy += wrap(item, colW - 14).length * LEAD;
        }
        maxY = Math.max(maxY, cy);
      }
      ly = maxY + 14;
    };
    if (doc.excluded.length)
      list('Services Your Plan Generally Does NOT Cover (Check your policy or plan document for more information and a list of any other excluded services. This heading is long on purpose so that it wraps.)', doc.excluded);
    if (doc.otherCovered.length) list('Other Covered Services (Limitations may apply to these services. This isn\'t a complete list. Please see your plan document.)', doc.otherCovered);
    d.text(30, ly, 'Your Rights to Continue Coverage:');
    d.text(30, ly + 12, 'There are agencies that can help if you want to continue your coverage after it ends.');
  }

  // Coverage examples, three columns.
  if (doc.examples.length) {
    d.newPage();
    d.text(35, 40, 'About these Coverage Examples:');
    const xs = [40, 300, 560];
    doc.examples.forEach((ex, i) => {
      d.text(xs[i], 70, ex.title);
      ex.lines.forEach((l, li) => {
        // Amounts right-aligned in the column, like real SBCs: label left, amount at a fixed x.
        const m = /^(.*?)\s+(\$[\d,]+|\d+%)$/.exec(l);
        if (m) {
          d.text(xs[i], 90 + li * 12, m[1]);
          d.text(xs[i] + 170, 90 + li * 12, m[2]);
        } else d.text(xs[i], 90 + li * 12, l);
      });
    });
  }
  stats.pages = d.pages.length;
  return { bytes: d.bytes(), stats };
}

/** A one-page PDF with ruling lines but no text at all, like a scan without OCR. */
export function renderTextlessPdf(): Uint8Array {
  const d = new Doc();
  d.footer = false;
  d.newPage();
  for (let i = 0; i < 10; i++) d.hline(30, 760, 60 + i * 40);
  return d.bytes();
}
