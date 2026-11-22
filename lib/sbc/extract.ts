// PDF -> positioned text items and ruling lines, using pdfjs-dist.
//
// This is the only file in lib/sbc that touches pdfjs. Everything after it (layout.ts,
// parse.ts) is pure and works on the SbcPage[] this returns, so it can be unit-tested
// without a PDF.
//
// Browser: the caller must point pdfjs at its worker before the first call, e.g.
//   import { GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.js';
//   GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/legacy/build/pdf.worker.min.js', import.meta.url).toString();
// or pass `workerSrc` in the options (see README.md). Node (tests): nothing to set up;
// pdfjs's legacy build runs a "fake worker" in-process.

/** One run of text as pdfjs reports it. Coordinates are PDF points, origin top-left. */
export interface SbcTextItem {
  str: string;
  /** Left edge. */
  x: number;
  /** Baseline, measured from the top of the page. */
  y: number;
  w: number;
  /** Font size (approximately the line height). */
  h: number;
}

/** A horizontal (y fixed) or vertical (x fixed) ruling line or rectangle edge, origin top-left. */
export interface SbcRule {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

export interface SbcPage {
  pageNumber: number;
  width: number;
  height: number;
  items: SbcTextItem[];
  /** Horizontal rules: y0 === y1. */
  hRules: SbcRule[];
  /** Vertical rules: x0 === x1. */
  vRules: SbcRule[];
}

export type SbcExtractErrorCode = 'NO_TEXT_LAYER' | 'NOT_A_PDF' | 'ENCRYPTED' | 'NOT_AN_SBC' | 'PDF_ERROR';

export class SbcExtractError extends Error {
  code: SbcExtractErrorCode;
  constructor(code: SbcExtractErrorCode, message: string) {
    super(message);
    this.name = 'SbcExtractError';
    this.code = code;
  }
}

export interface ExtractOptions {
  /** URL of pdf.worker(.min).js for the browser. Ignored in Node. */
  workerSrc?: string;
  /** Inject an already-loaded pdfjs module (anything with getDocument/OPS/GlobalWorkerOptions). */
  pdfjs?: unknown;
  /** Stop after this many pages (an SBC is 6-12 pages; default 30). */
  maxPages?: number;
}

type Matrix = [number, number, number, number, number, number];

function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

function apply(m: Matrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function loadPdfjs(options: ExtractOptions): Promise<any> {
  if (options.pdfjs) return options.pdfjs;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mod: any = await import('pdfjs-dist/legacy/build/pdf.js');
  return mod && mod.getDocument ? mod : mod.default;
}

/**
 * Collect stroked/filled line segments from a page's operator list, in page space with the
 * origin at the top-left. Only axis-aligned segments longer than 4pt are kept: that is what
 * table borders and cell rectangles are made of.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function collectRules(ops: any, fnArray: number[], argsArray: any[], pageHeight: number, viewportTransform: Matrix) {
  const hRules: SbcRule[] = [];
  const vRules: SbcRule[] = [];
  const paintOps = [
    ops.stroke,
    ops.closeStroke,
    ops.fill,
    ops.eoFill,
    ops.fillStroke,
    ops.eoFillStroke,
    ops.closeFillStroke,
    ops.closeEOFillStroke,
  ];
  let ctm: Matrix = viewportTransform;
  const stack: Matrix[] = [];
  let pending: [number, number, number, number][] = [];

  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = argsArray[i];
    if (fn === ops.save) stack.push(ctm);
    else if (fn === ops.restore) ctm = stack.pop() || ctm;
    else if (fn === ops.transform) ctm = multiply(ctm, args as Matrix);
    else if (fn === ops.constructPath) {
      const pathOps: number[] = args[0];
      const coords: number[] = args[1];
      let k = 0;
      let cur: [number, number] | null = null;
      let start: [number, number] | null = null;
      for (let j = 0; j < pathOps.length; j++) {
        const op = pathOps[j];
        if (op === ops.moveTo) {
          cur = apply(ctm, coords[k], coords[k + 1]);
          start = cur;
          k += 2;
        } else if (op === ops.lineTo) {
          const p = apply(ctm, coords[k], coords[k + 1]);
          k += 2;
          if (cur) pending.push([cur[0], cur[1], p[0], p[1]]);
          cur = p;
        } else if (op === ops.rectangle) {
          const x = coords[k];
          const y = coords[k + 1];
          const w = coords[k + 2];
          const h = coords[k + 3];
          k += 4;
          const pts = [apply(ctm, x, y), apply(ctm, x + w, y), apply(ctm, x + w, y + h), apply(ctm, x, y + h)];
          for (let q = 0; q < 4; q++) {
            const a = pts[q];
            const b = pts[(q + 1) % 4];
            pending.push([a[0], a[1], b[0], b[1]]);
          }
          cur = pts[0];
          start = pts[0];
        } else if (op === ops.curveTo) {
          k += 6;
        } else if (op === ops.curveTo2 || op === ops.curveTo3) {
          k += 4;
        } else if (op === ops.closePath) {
          if (cur && start) pending.push([cur[0], cur[1], start[0], start[1]]);
          cur = start;
        }
      }
    } else if (paintOps.indexOf(fn) >= 0) {
      for (let j = 0; j < pending.length; j++) {
        const [ax, ay, bx, by] = pending[j];
        // The viewport transform already flips y, so these are top-left coordinates.
        if (Math.abs(ay - by) < 0.6 && Math.abs(ax - bx) > 4) {
          const y = (ay + by) / 2;
          hRules.push({ x0: Math.min(ax, bx), x1: Math.max(ax, bx), y0: y, y1: y });
        } else if (Math.abs(ax - bx) < 0.6 && Math.abs(ay - by) > 4) {
          const x = (ax + bx) / 2;
          vRules.push({ x0: x, x1: x, y0: Math.min(ay, by), y1: Math.max(ay, by) });
        }
      }
      pending = [];
    } else if (fn === ops.endPath) {
      pending = [];
    }
  }
  void pageHeight;
  return { hRules, vRules };
}

/**
 * Extract positioned text and ruling lines from every page of a PDF.
 * Throws SbcExtractError('NO_TEXT_LAYER') for scanned documents.
 */
export async function extractSbcText(data: ArrayBuffer | Uint8Array, options: ExtractOptions = {}): Promise<SbcPage[]> {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.length < 8 || String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4]) !== '%PDF-') {
    // Some PDFs have junk before the header; pdfjs tolerates up to 1KB of it.
    let found = false;
    for (let i = 0; i < Math.min(bytes.length - 5, 1024); i++) {
      if (bytes[i] === 0x25 && bytes[i + 1] === 0x50 && bytes[i + 2] === 0x44 && bytes[i + 3] === 0x46 && bytes[i + 4] === 0x2d) {
        found = true;
        break;
      }
    }
    if (!found) throw new SbcExtractError('NOT_A_PDF', 'This file is not a PDF.');
  }

  const pdfjs = await loadPdfjs(options);
  const isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined';
  if (isBrowser && pdfjs.GlobalWorkerOptions) {
    if (options.workerSrc) pdfjs.GlobalWorkerOptions.workerSrc = options.workerSrc;
    if (!pdfjs.GlobalWorkerOptions.workerSrc) {
      throw new SbcExtractError(
        'PDF_ERROR',
        'PDF reader is not configured: set GlobalWorkerOptions.workerSrc or pass { workerSrc } (see lib/sbc/README.md).'
      );
    }
  }

  // pdfjs transfers the buffer to its worker; give it a copy so the caller's stays usable.
  // (Also turns a Node Buffer, which pdfjs rejects, into a plain Uint8Array.)
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let doc: any;
  try {
    doc = await pdfjs.getDocument({ data: copy, isEvalSupported: false, useSystemFonts: false, verbosity: 0 }).promise;
  } catch (err) {
    const e = err as { name?: string; message?: string };
    if (e && e.name === 'PasswordException') {
      throw new SbcExtractError('ENCRYPTED', 'This PDF is password-protected. Open it, print or save it without a password, and try again.');
    }
    throw new SbcExtractError('PDF_ERROR', `Could not read the PDF: ${e && e.message ? e.message : String(err)}`);
  }

  const pages: SbcPage[] = [];
  const maxPages = Math.min(doc.numPages, options.maxPages ?? 30);
  let textChars = 0;
  try {
    for (let p = 1; p <= maxPages; p++) {
      const page = await doc.getPage(p);
      const viewport = page.getViewport({ scale: 1 });
      const vt = viewport.transform as Matrix;
      const content = await page.getTextContent();
      const items: SbcTextItem[] = [];
      for (const raw of content.items) {
        // TextMarkedContent entries have no `str`.
        if (!raw || typeof raw.str !== 'string') continue;
        const str = raw.str.replace(/\s+/g, ' ');
        if (!str.trim()) continue;
        const t = raw.transform as Matrix;
        // Only horizontal text is meaningful for an SBC table; skip rotated runs.
        if (Math.abs(t[1]) > 0.01 || Math.abs(t[2]) > 0.01) continue;
        const [x, y] = apply(vt, t[4], t[5]);
        const h = Math.abs(t[3]) || raw.height || 10;
        items.push({ str, x, y, w: raw.width || str.length * h * 0.5, h });
        textChars += str.replace(/\s/g, '').length;
      }
      const opList = await page.getOperatorList();
      const { hRules, vRules } = collectRules(pdfjs.OPS, opList.fnArray, opList.argsArray, viewport.height, vt);
      pages.push({ pageNumber: p, width: viewport.width, height: viewport.height, items, hRules, vRules });
      if (typeof page.cleanup === 'function') page.cleanup();
    }
  } finally {
    if (typeof doc.destroy === 'function') await doc.destroy();
  }

  if (textChars < 40 * Math.max(1, Math.min(pages.length, 2))) {
    throw new SbcExtractError(
      'NO_TEXT_LAYER',
      'This PDF has no selectable text (it looks scanned or is an image). Use the insurer\'s original digital SBC, or run it through OCR first.'
    );
  }
  return pages;
}
