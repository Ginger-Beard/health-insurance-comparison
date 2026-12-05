// The SBC cell grammar: one "What You Will Pay" cell -> clauses -> CostShare.
//
// A cell is a short list of clauses, each "<cost> [/qualifier] [deductible marker]":
//   $40 copay/office visit**          copay, qualifier "office visit", footnoted
//   No charge/MDLIVE visit**          no charge, qualifier "mdlive visit", footnoted
//   **Deductible does not apply       footnote: applies to the clauses marked **
//   $150 copay/visit, plus 20% coinsurance
//   20% coinsurance but not more than $250/prescription
//   $500 copay/day, for 3 days per year
//   $10 copay/prescription (retail 30 days), $20 copay/prescription (home delivery 90 days)
//   Tier 1: $10 copay / Tier 2: $25 copay
//   30% coinsurance after deductible ; $30 copay per visit, deductible waived ; Not covered
// Pure and table-driven so it can be unit-tested; see tests/sbc/run.ts for the vocabulary.

import type { CostShare } from '../schema';

export type ClauseKind = 'copay' | 'coinsurance' | 'noCharge' | 'notCovered' | 'copayPlusCoinsurance' | 'perDay';
export type DeductibleMarker = 'waived' | 'applies' | null;

export interface CellClause {
  /** The clause as printed (normalised whitespace). */
  text: string;
  /** What the clause applies to, lower-case: "office visit", "tier 1 visit", "prescription (retail 30 days)"... */
  qualifier: string;
  kind: ClauseKind;
  amount?: number;
  rate?: number;
  /** "but not more than $X" cap on a coinsurance clause. */
  cap?: number;
  /** The cap is per year ("up to $1,500 per calendar year"), not per fill or per visit: never a per-fill maximum. */
  capPerYear?: boolean;
  /** A stated minimum ("minimum $10"), which no cost share can express. */
  minimum?: number;
  /**
   * "$30 copay for the first 3 visits, then 20% coinsurance": the first clause holds for the first
   * N visits only and `then` is what follows. Not simultaneous: the first clause is kept as the rule.
   */
  firstVisits?: { n: number; then: string };
  maxDays?: number;
  /** Day limit is per year (vs. per admission). */
  perYear?: boolean;
  /** Deductible marker written in this clause itself ("after deductible", "deductible waived"). */
  marker: DeductibleMarker;
  /** Clause carries the footnote symbol that a "**Deductible does not apply" line refers to. */
  footnoted: boolean;
}

export interface ParsedCell {
  text: string;
  clauses: CellClause[];
  /** Marker that applies to the whole cell (a line of its own such as "Deductible does not apply"). */
  cellMarker: DeductibleMarker;
  /** Footnote marker -> meaning, e.g. "**" -> waived. */
  footnote: { symbol: string; marker: DeductibleMarker } | null;
  /** Text that no rule understood (besides qualifiers). Empty when fully parsed. */
  leftover: string;
}

const RX_WAIVED =
  /deductible\s+(?:does\s+not|doesn['’]t|do\s+not)\s+apply|deductible\s+(?:is\s+)?waived|not\s+subject\s+to\s+(?:the\s+)?(?:plan['’]?s?\s+)?deductible|no\s+deductible|deductible\s+not\s+applicable|before\s+(?:the\s+|you\s+meet\s+(?:the\s+|your\s+)?)?deductible|waives?\s+(?:the\s+)?deductible/i;
const RX_APPLIES =
  /after\s+(?:the\s+|your\s+)?(?:plan\s+)?deductible(?:\s+is\s+met)?|deductible\s+applies|subject\s+to\s+(?:the\s+)?deductible|once\s+(?:the\s+|your\s+)?deductible\s+is\s+met|when\s+deductible\s+is\s+met/i;

export function deductibleMarkerOf(text: string): DeductibleMarker {
  if (RX_WAIVED.test(text)) return 'waived';
  if (RX_APPLIES.test(text)) return 'applies';
  return null;
}

const money = (s: string) => parseFloat(s.replace(/[$,\s]/g, ''));
const usd = (n: number) => `$${n.toLocaleString('en-US')}`;

/** Normalise vocabulary: copayment/co-pay -> copay, co-insurance -> coinsurance, dashes, line-break hyphens. */
export function normaliseCellText(text: string): string {
  return text
    .replace(/[‐-―]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/-\s*\n\s*/g, '-')
    .replace(/\s*\n\s*/g, ' ')
    .replace(/\bco-?payments?\b/gi, 'copay')
    .replace(/\bco-?pays?\b/gi, 'copay')
    .replace(/\bco-insurance\b/gi, 'coinsurance')
    .replace(/(\d)\s+%/g, '$1%')
    .replace(/\$\s+(\d)/g, '$$$1')
    .replace(/\s+/g, ' ')
    .trim();
}

// Where a clause can start. A start right after "plus", "not more than", "up to"... is part of
// the previous clause, so those are filtered out below.
const RX_START =
  /\$\d[\d,]*(?:\.\d+)?|\b\d+(?:\.\d+)?%|\bno charge\b|\bnot covered\b|\bno cost\b|\bcovered in full\b|\bcovered at 100%|\bnothing\b|\bfree\b|\bfully covered\b/gi;
const RX_START_ONE = new RegExp(RX_START.source, 'i');
/** Words that make a following amount part of the same clause (a cap or minimum). */
const RX_CAP_JOINER =
  /(?:not more than|no more than|up to|maximum(?: of)?|max(?:imum)?|limit(?:ed)? to|capped at|cap of|minimum(?: of)?|min(?:imum)?|than|over|exceeds?|not to exceed|of)\s*$/i;
/** Words that join a percentage onto a preceding copay ("$150 copay plus 20% coinsurance"). */
const RX_PLUS_JOINER = /(?:plus|\+|and|then)\s*$/i;

function isNoCharge(t: string) {
  return /^(?:no charge|no cost|covered in full|covered at 100%|nothing|free|fully covered|\$0(?:\.00)?\b(?!\s*,?\d)|0%)/i.test(t);
}

/** Strip footnote statements like "**Deductible does not apply" and return them. */
function extractFootnote(text: string): { text: string; footnote: ParsedCell['footnote'] } {
  const rx = /(\*+|†+|‡+|\^+)\s*((?:the\s+)?(?:deductible[^.;*†‡^]*|not subject to[^.;*†‡^]*|no deductible[^.;*†‡^]*))/i;
  const m = rx.exec(text);
  if (!m) return { text, footnote: null };
  const marker = deductibleMarkerOf(m[2]);
  if (!marker) return { text, footnote: null };
  // The symbol must also be used elsewhere in the cell for this to be a footnote.
  const rest = text.slice(0, m.index) + ' ' + text.slice(m.index + m[0].length);
  if (rest.indexOf(m[1]) < 0) return { text, footnote: null };
  return { text: rest.replace(/\s+/g, ' ').trim(), footnote: { symbol: m[1], marker } };
}

/** Lines that are nothing but a deductible statement apply to the whole cell. */
function extractCellMarker(lines: string[]): { lines: string[]; marker: DeductibleMarker } {
  let marker: DeductibleMarker = null;
  const keep: string[] = [];
  for (const line of lines) {
    const bare = line.replace(/[.;,()*\s]+$/g, '').replace(/^[\s(*]+/, '');
    const m = deductibleMarkerOf(bare);
    // The whole line must be the statement ("Deductible does not apply", "after deductible"),
    // not the tail of a clause that wrapped ("visit, deductible waived").
    const w = RX_WAIVED.exec(bare) || RX_APPLIES.exec(bare);
    const whole = !!w && w.index <= 4 && w[0].length >= bare.length - 6;
    if (m && whole && !RX_START_ONE.test(bare)) {
      marker = m;
    } else keep.push(line);
  }
  return { lines: keep, marker };
}

function cleanQualifier(s: string): string {
  return s
    .replace(RX_WAIVED, ' ')
    .replace(RX_APPLIES, ' ')
    .replace(/[*†‡^]+/g, ' ')
    .replace(/^[\s/,;:.\-–]+|[\s/,;:.\-–]+$/g, '')
    .replace(/^(?:per|each|a|an)\s+/i, '')
    .replace(/\s+(?:and|or|&)$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function parseClause(raw: string, prefix: string, footSym: string | null): CellClause {
  const text = raw.trim();
  const footnoted = !!footSym && text.indexOf(footSym) >= 0;
  const marker = deductibleMarkerOf(text);
  const t = text.replace(/[*†‡^]+/g, ' ').replace(/\s+/g, ' ').trim();
  let kind: ClauseKind;
  let consumed = 0;
  const c: Partial<CellClause> = {};

  if (/^not covered/i.test(t)) {
    kind = 'notCovered';
    consumed = 'not covered'.length;
  } else if (isNoCharge(t) && !/^\$0(?:\.00)?\s*copay(?:\s*\/\s*[a-z]+|\s+(?:per|a|each)\s+[a-z]+)?\s*,?\s*(?:plus|\+|and|then)\s*\d/i.test(t)) {
    kind = 'noCharge';
    const m = /^(?:no charge|no cost|covered in full|covered at 100%|nothing|free|fully covered|\$0(?:\.00)?(?:\s*copay)?|0%(?:\s*coinsurance)?)/i.exec(t);
    consumed = m ? m[0].length : 0;
  } else if (/^\$/.test(t)) {
    const m = /^\$(\d[\d,]*(?:\.\d+)?)\s*(?:copay)?/i.exec(t)!;
    c.amount = money(m[1]);
    consumed = m[0].length;
    const plus = /(?:plus|\+|and|then)\s*(\d+(?:\.\d+)?)%\s*(?:coinsurance)?/i.exec(t);
    const perDay = /(?:\/\s*day|per\s+day|a\s+day|each\s+day|daily|per\s+diem)/i.test(t);
    const first = /\bfirst\s+(\d+)\s+(?:visits?|office visits?|sessions?|treatments?)\b/i.exec(t);
    if (first && plus) {
      // "$30 copay for the first 3 visits, then 20% coinsurance": not copay plus coinsurance on every visit.
      kind = 'copay';
      c.firstVisits = { n: parseInt(first[1], 10), then: t.slice(plus.index).replace(/^(?:plus|\+|and|then)\s*/i, '').replace(/\s*thereafter\b.*$/i, '').replace(/[;,.]\s*$/, '').trim() };
    } else if (plus) {
      kind = 'copayPlusCoinsurance';
      c.rate = parseFloat(plus[1]) / 100;
    } else if (perDay) {
      kind = 'perDay';
      const days = /(?:for|up\s+to|max(?:imum)?(?:\s+of)?|first|limit(?:ed)?\s+to)\s*(\d+)\s*days?/i.exec(t) || /(\d+)[\s-]*days?\s*(?:max|maximum|limit)/i.exec(t);
      if (days) c.maxDays = parseInt(days[1], 10);
      c.perYear = /per\s+(?:calendar\s+|plan\s+|benefit\s+)?year|\/\s*year|annual|each\s+year/i.test(t);
    } else {
      kind = 'copay';
    }
  } else {
    const m = /^(\d+(?:\.\d+)?)%\s*(?:coinsurance)?/i.exec(t);
    if (m) {
      kind = 'coinsurance';
      c.rate = parseFloat(m[1]) / 100;
      consumed = m[0].length;
      const cap =
        /(?:not more than|no more than|up to|max(?:imum)?(?:\s+of)?|capped at|cap of|limit(?:ed)? to|not to exceed)\s*\$(\d[\d,]*(?:\.\d+)?)/i.exec(t) ||
        /\$(\d[\d,]*(?:\.\d+)?)\s*(?:max(?:imum)?|cap)\b/i.exec(t);
      if (cap) {
        c.cap = money(cap[1]);
        // A yearly cap ("up to $1,500 per calendar year", "$1,500 maximum per year") is not a per-fill maximum.
        c.capPerYear = /^[^;$]{0,40}?(?:per\s+(?:calendar\s+|plan\s+|benefit\s+)?year|\/\s*year|a\s+year|annual(?:ly)?|each\s+year|yearly)/i.test(t.slice(cap.index + cap[0].length)) || /annual\s+(?:max|cap|limit)/i.test(t);
      }
      const min = /(?:minimum(?:\s+of)?|min\.?|at least)\s*\$(\d[\d,]*(?:\.\d+)?)/i.exec(t) || /\$(\d[\d,]*(?:\.\d+)?)\s*min(?:imum)?\b/i.exec(t);
      if (min) c.minimum = money(min[1]);
    } else {
      kind = 'noCharge'; // unreachable in practice: RX_START only finds the forms above
    }
  }
  let rest = t.slice(consumed);
  // Remove the parts already interpreted so the qualifier is just "what it applies to".
  rest = rest
    .replace(/,?\s*(?:plus|\+|and|then)\s*\d+(?:\.\d+)?%\s*(?:coinsurance)?/i, ' ')
    .replace(/,?\s*(?:but\s+)?(?:not more than|no more than|up to|max(?:imum)?(?:\s+of)?|capped at|cap of|not to exceed)\s*\$[\d,.]+/i, ' ')
    .replace(/,?\s*\$[\d,.]+\s*(?:max(?:imum)?|min(?:imum)?|cap)\b/i, ' ')
    .replace(/,?\s*(?:minimum(?:\s+of)?|min\.?|at least)\s*\$[\d,.]+/i, ' ')
    .replace(/,?\s*(?:per\s+(?:calendar\s+|plan\s+|benefit\s+)?year|annual(?:ly)?)/i, ' ')
    .replace(/,?\s*(?:for\s+)?(?:the\s+)?first\s+\d+\s+(?:visits?|office visits?|sessions?|treatments?)\b.*$/i, ' ')
    .replace(/,?\s*(?:for|up to|max(?:imum)? of|first)\s*\d+\s*days?(?:\s*per\s+(?:calendar\s+|plan\s+)?(?:year|admission|stay))?/i, ' ')
    .replace(/(?:\/\s*day|per\s+day|a\s+day|each\s+day|daily)/i, ' ');
  return {
    text,
    qualifier: cleanQualifier((prefix ? prefix + ' ' : '') + rest),
    kind,
    ...c,
    marker,
    footnoted,
  } as CellClause;
}

/** Split a cell into clauses and read each one. */
export function parseCell(cellText: string): ParsedCell {
  const lines0 = cellText
    .split(/\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  // Footnote lines ("**Deductible does not apply") first: they only cover the clauses marked with the symbol.
  let lineFootnote: ParsedCell['footnote'] = null;
  const lines1: string[] = [];
  for (const line of lines0) {
    const fm = /^(\*+|†+|‡+|\^+)\s*(.+)$/.exec(line);
    const mk = fm ? deductibleMarkerOf(fm[2]) : null;
    if (fm && mk && !lineFootnote && lines0.some((l) => l !== line && l.indexOf(fm[1]) >= 0)) {
      lineFootnote = { symbol: fm[1], marker: mk };
    } else lines1.push(line);
  }
  const { lines, marker: cellMarker } = extractCellMarker(lines1);
  let text = normaliseCellText(lines.join('\n'));
  const fn = lineFootnote ? { text, footnote: lineFootnote } : extractFootnote(text);
  text = fn.text;
  const footSym = fn.footnote ? fn.footnote.symbol : null;

  // Find clause starts.
  const starts: number[] = [];
  RX_START.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = RX_START.exec(text))) {
    const before = text.slice(Math.max(0, m.index - 30), m.index);
    if (RX_CAP_JOINER.test(before)) continue;
    if (/%$/.test(m[0]) && RX_PLUS_JOINER.test(before) && starts.length && /^\$/.test(text.slice(starts[starts.length - 1]))) continue;
    // ", $1,500 maximum per calendar year", ", $10 minimum": a cap or minimum of the clause before it.
    if (starts.length && /^\$/.test(m[0]) && /^\s*(?:max(?:imum)?|min(?:imum)?|cap|limit)\b/i.test(text.slice(m.index + m[0].length))) continue;
    starts.push(m.index);
  }
  const clauses: CellClause[] = [];
  let prefix = text.slice(0, starts.length ? starts[0] : text.length).trim();
  const leftoverParts: string[] = [];
  if (!starts.length) {
    return { text: cellText, clauses, cellMarker, footnote: fn.footnote, leftover: text };
  }
  for (let i = 0; i < starts.length; i++) {
    let seg = text.slice(starts[i], i + 1 < starts.length ? starts[i + 1] : text.length);
    let nextPrefix = '';
    if (i + 1 < starts.length) {
      // "...; Mail order: $25 copay": the label before the next cost belongs to the next clause.
      // A label is a capitalised phrase ending in ":" ("Tier 2 provider:", "Virtual visit:"),
      // or a network/fill word ("retail", "mail order", "tier 2") right before the amount.
      const lab =
        /(?:^|[\s;,/])([A-Z][\w ()&'/.-]{0,40}?):\s*$/.exec(seg) ||
        /(?:[;,]|\s\/)\s*((?:tier\s*\d|retail|mail(?:\s*order)?|home delivery)[^$%:;,/]{0,25}):?\s*$/i.exec(seg);
      if (lab) {
        nextPrefix = lab[1];
        seg = seg.slice(0, lab.index + (lab[0].length - lab[0].replace(/^[\s;,/]/, '').length));
      }
    }
    clauses.push(parseClause(seg, prefix.replace(/:$/, ''), footSym));
    prefix = nextPrefix;
  }
  return { text: cellText, clauses, cellMarker, footnote: fn.footnote, leftover: leftoverParts.join(' ') };
}

/** Does the deductible apply to this clause? `listedBeforeDeductible`: the service is named in the page-1 answer. */
export function deductibleApplies(
  clause: CellClause,
  cell: ParsedCell,
  listedBeforeDeductible: boolean
): { applies: boolean; source: 'clause' | 'footnote' | 'cell' | 'list' | 'header' } {
  if (clause.marker) return { applies: clause.marker === 'applies', source: 'clause' };
  if (cell.footnote && clause.footnoted) return { applies: cell.footnote.marker === 'applies', source: 'footnote' };
  if (cell.cellMarker) return { applies: cell.cellMarker === 'applies', source: 'cell' };
  if (listedBeforeDeductible) return { applies: false, source: 'list' };
  // "All copayment and coinsurance costs shown in this chart are after your deductible has been met, if a deductible applies."
  return { applies: true, source: 'header' };
}

export interface ShareResult {
  share: CostShare | null;
  confidence: 'high' | 'low';
  note?: string;
}

/**
 * Turn one clause into the calculator's CostShare.
 *  copay, deductible waived              -> copay
 *  copay, deductible applies             -> copayAfterDeductible
 *  no charge, waived                     -> copay 0
 *  no charge, applies                    -> coinsurance 0
 *  X% coinsurance, applies               -> coinsurance
 *  X% coinsurance, waived                -> copayPlusCoinsurance { copay: 0 } (no deductible)
 *  $C copay plus X%, waived              -> copayPlusCoinsurance
 *  $D/day for N days, waived             -> perDayCopay
 *  X% up to $M (specialty drugs)         -> specialty
 */
export function toCostShare(clause: CellClause, applies: boolean, opts: { specialty?: boolean } = {}): ShareResult {
  switch (clause.kind) {
    case 'notCovered':
      // Whether it counts toward the out-of-pocket limit is decided by parse.ts from the SBC's
      // "What is not included in the out-of-pocket limit?" answer.
      return { share: { kind: 'notCovered' }, confidence: 'high', note: 'The SBC says this service is not covered in-network: you pay the full price.' };
    case 'noCharge':
      return applies
        ? { share: { kind: 'coinsurance', rate: 0 }, confidence: 'high' }
        : { share: { kind: 'copay', amount: 0 }, confidence: 'high' };
    case 'copay': {
      const share: CostShare = applies ? { kind: 'copayAfterDeductible', amount: clause.amount! } : { kind: 'copay', amount: clause.amount! };
      if (clause.firstVisits) {
        const { n, then } = clause.firstVisits;
        return {
          share,
          confidence: 'low',
          note: `The SBC charges the $${clause.amount} copay for the first ${n} visits only, then ${then}; modeled as the $${clause.amount} copay on every visit.`,
        };
      }
      return { share, confidence: 'high' };
    }
    case 'copayPlusCoinsurance':
      // "$0 copay, plus 20% coinsurance" is plain coinsurance.
      if (clause.amount === 0) {
        return applies
          ? { share: { kind: 'coinsurance', rate: clause.rate! }, confidence: 'high' }
          : { share: { kind: 'copayPlusCoinsurance', copay: 0, rate: clause.rate! }, confidence: 'high', note: 'Coinsurance with no deductible: modeled as a $0 copay plus coinsurance.' };
      }
      if (!applies) return { share: { kind: 'copayPlusCoinsurance', copay: clause.amount!, rate: clause.rate! }, confidence: 'high' };
      return {
        share: { kind: 'copayPlusCoinsurance', copay: clause.amount!, rate: clause.rate! },
        confidence: 'low',
        note: 'Copay plus coinsurance after the deductible cannot be expressed; modeled without the deductible.',
      };
    case 'perDay': {
      const maxDays = clause.maxDays;
      const share: CostShare = { kind: 'perDayCopay', amount: clause.amount!, maxDays: maxDays ?? 365, perYear: !!clause.perYear };
      if (applies) {
        return { share, confidence: 'low', note: 'Per-day copay after the deductible cannot be expressed; modeled without the deductible.' };
      }
      if (maxDays === undefined) return { share, confidence: 'low', note: 'No day limit stated; modeled as unlimited days.' };
      return { share, confidence: 'high' };
    }
    case 'coinsurance': {
      const rate = clause.rate!;
      const minNote = clause.minimum !== undefined ? `The SBC also states a minimum of ${usd(clause.minimum)}, which is not modeled.` : undefined;
      if (opts.specialty && clause.cap !== undefined && !clause.capPerYear) {
        return { share: { kind: 'specialty', rate, maxPerFill: clause.cap, afterDeductible: applies }, confidence: minNote ? 'low' : 'high', ...(minNote ? { note: minNote } : {}) };
      }
      const capNote =
        clause.cap === undefined
          ? undefined
          : clause.capPerYear
            ? `The SBC caps this at ${usd(clause.cap)} per year; the yearly cap is not modeled.`
            : `The SBC caps this at ${usd(clause.cap)}; the cap is not modeled for this service.`;
      const extra = [capNote, minNote].filter(Boolean) as string[];
      const confidence = extra.length ? 'low' : 'high';
      if (applies) return { share: { kind: 'coinsurance', rate }, confidence, ...(extra.length ? { note: extra.join(' ') } : {}) };
      return {
        share: { kind: 'copayPlusCoinsurance', copay: 0, rate },
        confidence,
        note: ['Coinsurance with no deductible: modeled as a $0 copay plus coinsurance.', ...extra].join(' '),
      };
    }
  }
}

/** Convenience for tests and callers: interpret a whole cell. */
export function interpretCell(
  cellText: string,
  opts: { listedBeforeDeductible?: boolean; specialty?: boolean } = {}
): { clause: CellClause; applies: boolean; source: string; result: ShareResult }[] {
  const cell = parseCell(cellText);
  return cell.clauses.map((clause) => {
    const d = deductibleApplies(clause, cell, !!opts.listedBeforeDeductible);
    return { clause, applies: d.applies, source: d.source, result: toCostShare(clause, d.applies, { specialty: opts.specialty }) };
  });
}

export function sameShare(a: CostShare | null, b: CostShare | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function describeShareBrief(s: CostShare | null): string {
  if (!s) return 'not covered';
  switch (s.kind) {
    case 'copay':
      return s.amount === 0 ? 'no charge (deductible does not apply)' : `$${s.amount} copay (deductible does not apply)`;
    case 'coinsurance':
      return s.rate === 0 ? 'no charge after deductible' : `${Math.round(s.rate * 100)}% after deductible`;
    case 'copayAfterDeductible':
      return `$${s.amount} copay after deductible`;
    case 'copayPlusCoinsurance':
      return s.copay ? `$${s.copay} copay + ${Math.round(s.rate * 100)}% (no deductible)` : `${Math.round(s.rate * 100)}% (no deductible)`;
    case 'perDayCopay':
      return `$${s.amount}/day up to ${s.maxDays} days${s.perYear ? ' per year' : ' per stay'}`;
    case 'specialty':
      return `${Math.round(s.rate * 100)}% up to $${s.maxPerFill}/fill${s.afterDeductible ? ' after deductible' : ''}`;
    case 'notCovered':
      return 'not covered (you pay the full price, outside the out-of-pocket limit)';
  }
}
