// SBC logical structure -> draft PlanDoc, with a field-by-field audit trail.
//
// Pure functions only. Input is an SbcDocument (from layout.ts: either a PDF run through
// extract.ts + layoutSbc, or the plain-text fixture format via parseSbcPlainText).
// Every value written into the plan is recorded in `fields` with the text it came from;
// anything a rule did not match, or matched only by inference, is listed in `needsReview`.

import type { CostShare, CoverageTier, LimitKey, MaternityShares, PlanDoc, RxMailKey, SbcDetails, SbcRow, ServiceKey } from '../schema';
import {
  deductibleApplies,
  describeShareBrief,
  parseCell,
  sameShare,
  toCostShare,
  type CellClause,
  type ParsedCell,
  type ShareResult,
} from './cell';
import { detectInsurer } from '../networkPrices/insurers';
import { parseSbcPlainText, stripListEnd, type SbcDocument, type SbcServiceRow } from './layout';

type PlanType = PlanDoc['type'];

export interface SbcField {
  path: string;
  label: string;
  value: unknown;
  sourceText: string;
  confidence: 'high' | 'low';
  note?: string;
}

export interface SbcReviewItem {
  path: string;
  label: string;
  reason: string;
  sourceText?: string;
}

export interface SbcExample {
  key: 'baby' | 'diabetes' | 'fracture';
  totalCost: number;
  deductibles: number;
  copayments: number;
  coinsurance: number;
  notCovered: number;
  youPay: number;
  /** The plan parameters the SBC printed above the example ("The plan's overall deductible" ...), as text. */
  parameters?: { overallDeductible?: number; specialist?: string; hospital?: string; other?: string };
}

export interface SbcParseResult {
  plan: PlanDoc;
  fields: SbcField[];
  needsReview: SbcReviewItem[];
  unmatchedRows: { label: string; sourceText: string }[];
  examples: SbcExample[];
  warnings: string[];
  meta: { planName?: string; sponsor?: string; coveragePeriod?: string; planType?: string; coverageFor?: string; insurer?: string; network?: string };
}

// Local copies of the key lists, so this module only depends on schema *types*.
const SERVICE_KEYS: ServiceKey[] = [
  'pcp',
  'specialist',
  'telehealth',
  'urgentCare',
  'emergencyRoom',
  'inpatient',
  'outpatientSurgery',
  'mentalHealth',
  'physicalTherapy',
  'chiroAcupuncture',
  'labXray',
  'echo',
  'imaging',
  'rxGeneric',
  'rxPreferred',
  'rxNonPreferred',
  'rxSpecialty',
];
const RX_MAIL: RxMailKey[] = ['rxGeneric', 'rxPreferred', 'rxNonPreferred'];
const TIERS: CoverageTier[] = ['employee', 'employeeSpouse', 'employeeChildren', 'family'];

export const SERVICE_LABELS: Record<ServiceKey, string> = {
  pcp: 'Primary care visit',
  specialist: 'Specialist visit',
  telehealth: 'Telehealth visit',
  urgentCare: 'Urgent care',
  emergencyRoom: 'Emergency room',
  inpatient: 'Hospital stay (facility)',
  outpatientSurgery: 'Outpatient surgery (facility)',
  mentalHealth: 'Mental health office visit',
  physicalTherapy: 'Physical therapy',
  chiroAcupuncture: 'Chiropractic / acupuncture',
  labXray: 'Lab work and X-rays',
  echo: 'Echocardiogram / ultrasound',
  imaging: 'Imaging (CT/PET/MRI)',
  rxGeneric: 'Generic drugs',
  rxPreferred: 'Preferred brand drugs',
  rxNonPreferred: 'Non-preferred brand drugs',
  rxSpecialty: 'Specialty drugs',
};

const MATERNITY_LABELS: Record<keyof MaternityShares, string> = {
  officeVisits: 'Pregnancy: office visits',
  deliveryFacility: 'Childbirth: facility services',
  deliveryProfessional: 'Childbirth: professional services',
};

const flat = (s: string) =>
  s
    .replace(/-\s*\n\s*/g, '-')
    .replace(/\s*\n\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const money = (s: string) => parseFloat(s.replace(/[$,\s]/g, ''));

// ---------------------------------------------------------------------------
// Meta
// ---------------------------------------------------------------------------

function parseMeta(doc: SbcDocument): SbcParseResult['meta'] {
  const meta: SbcParseResult['meta'] = {};
  const lines = doc.header.slice(0, 12);
  for (const line of lines) {
    let m: RegExpExecArray | null;
    if ((m = /coverage period:?\s*(.+?)(?:\s{2,}|$)/i.exec(line)) && !meta.coveragePeriod) meta.coveragePeriod = m[1].trim();
    if ((m = /coverage for:?\s*([^|]+)/i.exec(line)) && !meta.coverageFor) meta.coverageFor = m[1].trim();
    if ((m = /plan type:?\s*([A-Za-z0-9+/ -]+)/i.exec(line)) && !meta.planType) meta.planType = m[1].trim();
  }
  for (const line of lines) {
    if (/summary of benefits|coverage period|coverage for|plan type|what this plan covers|^the summary|^the sbc/i.test(line)) continue;
    const m = /^(.{2,80}?):\s+(.{2,120})$/.exec(line);
    if (m && !/https?:|www\./i.test(line)) {
      meta.sponsor = m[1].trim();
      meta.planName = m[2].trim();
      break;
    }
  }
  if (!meta.planName) {
    const m = /plan name:\s*([^\n]+?)(?:\s+(?:ben ver|plan id|policy|group)\b|$)/im.exec(doc.text);
    if (m) meta.planName = m[1].trim();
  }
  // An explicit network line ("Network: Wide Access Network", "Network name: ..."), never an amount.
  const net = /^\s*(?:provider\s+)?network(?:\s+name)?\s*:\s*([^\n|]{2,80}?)\s*$/im.exec([...lines, doc.text].join('\n'));
  if (net && !/^[$\d]/.test(net[1])) meta.network = net[1].trim();
  const answer = doc.questions.find((x) => /network provider/i.test(x.question))?.answer;
  const insurer = detectInsurer({ header: lines, sponsor: meta.sponsor, networkAnswer: answer, text: doc.text });
  if (insurer) meta.insurer = insurer;
  return meta;
}

// ---------------------------------------------------------------------------
// Important Questions
// ---------------------------------------------------------------------------

/** The in-network part of an answer ("For in-network providers: ... For out-of-network providers: ..."). */
function inNetworkPart(text: string): string {
  const t = flat(text);
  const cut = t.search(/(?:for\s+)?(?:out[- ]of[- ]network|non[- ]network|non[- ]participating|non[- ]preferred provider)/i);
  return cut > 0 ? t.slice(0, cut) : cut === 0 ? '' : t;
}

interface IndFam {
  individual?: number;
  family?: number;
  ambiguous: boolean;
  source: string;
}

function parseIndividualFamily(answer: string): IndFam {
  const part = inNetworkPart(answer);
  const out: IndFam = { ambiguous: false, source: part };
  if (/^\s*(?:no\b|none\b|n\/a\b|\$0\b|there is no)/i.test(part) && !/\$[1-9]/.test(part)) {
    out.individual = 0;
    out.family = 0;
    return out;
  }
  const rx = /\$(\d[\d,]*(?:\.\d+)?)/g;
  const hits: { amount: number; start: number; end: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = rx.exec(part))) hits.push({ amount: money(m[1]), start: m.index, end: m.index + m[0].length });
  const ind: number[] = [];
  const fam: number[] = [];
  const kw = /\b(individuals?|person|persons|member|self(?:-only)?|single|employee|each\s+(?:person|member|individual)|per\s+covered|family|families)\b/i;
  hits.forEach((h, i) => {
    const after = part.slice(h.end, i + 1 < hits.length ? hits[i + 1].start : part.length).slice(0, 50);
    const before = part.slice(i > 0 ? hits[i - 1].end : 0, h.start).slice(-30);
    let k = kw.exec(after);
    if (!k) {
      // "Individual: $500" — the keyword precedes the amount.
      const all = before.match(new RegExp(kw.source, 'gi'));
      k = all ? ([all[all.length - 1]] as unknown as RegExpExecArray) : null;
    }
    if (!k) return;
    if (/famil/i.test(k[0])) fam.push(h.amount);
    else ind.push(h.amount);
  });
  if (ind.length) out.individual = ind[0];
  if (fam.length) out.family = fam[0];
  const distinct = (xs: number[]) => xs.filter((x, i) => xs.indexOf(x) === i).length;
  out.ambiguous = distinct(ind) > 1 || distinct(fam) > 1 || (hits.length > 0 && !ind.length && !fam.length);
  return out;
}

const RX_EMBEDDED =
  /each family member must meet (?:their|his or her|its) own individual|no more than \$[\d,]+ per (?:individual|person|member)|\bembedded\b|per (?:individual|person|member)\s*[-–]?\s*within (?:a|the) family|they have to meet their own out-of-pocket limits|individual (?:deductible|limit)[^.]{0,60}within (?:a|the) family|once an individual meets/i;
const RX_AGGREGATE =
  /overall family (?:deductible|out-of-pocket limit) must be met before|entire family (?:deductible|out-of-pocket)|family (?:deductible|out-of-pocket limit) must be (?:met|satisfied) before|\bnon-?embedded\b|\baggregate\b|must meet the (?:overall |total )?family (?:deductible|out-of-pocket)/i;

function accumulationOf(raw: string): 'embedded' | 'aggregate' | null {
  const text = flat(raw);
  const e = RX_EMBEDDED.test(text);
  const a = RX_AGGREGATE.test(text);
  if (e && !a) return 'embedded';
  if (a && !e) return 'aggregate';
  return null;
}

/** What a drug wording in the page-1 list waives the deductible for. */
export type RxListing = { keys: ServiceKey[] } | { tier: number } | { unclear: true };

/**
 * One drug item of "services covered before you meet your deductible", mapped to its own tiers
 * only: generic -> generic; "preferred brand" (without "non") -> preferred; "non-preferred" ->
 * non-preferred; "brand" alone -> preferred and non-preferred; specialty -> specialty; "Tier N" ->
 * that tier (resolved against the plan's drug rows by the caller); a bare "drugs" / "prescription
 * drugs" -> every tier; any other wording -> unclear (a review item).
 */
export function rxListing(item: string): RxListing {
  // Keep the drug phrase only: "prescription drugs and preventive care are covered ..." -> "prescription drugs".
  const it = item
    .toLowerCase()
    .replace(/\bin-?\s*network\b/g, ' ')
    .replace(/\s+(?:are|is)\s+covered\b.*$/, '')
    .split(/\s+(?:and|&)\s+/)
    .filter((part) => /drug|medication|prescription|\brx\b|pharmacy|generic|brand|preferred|specialty|tier/.test(part) || !/\b(?:care|visits?|services?|screenings?|immunizations?|tests?|exams?)\b/.test(part))
    .join(' and ')
    .replace(/\s+/g, ' ')
    .trim();
  const tier = /\btier\s*(\d)\b/.exec(it);
  if (tier) return { tier: parseInt(tier[1], 10) };
  if (/^(?:all\s+)?(?:covered\s+)?(?:outpatient\s+)?(?:prescription\s+|rx\s+)?(?:drugs?|medications?|prescriptions?|rx|pharmacy)(?:\s+(?:coverage|benefits?|drug coverage))?$/.test(it)) {
    return { keys: ['rxGeneric', 'rxPreferred', 'rxNonPreferred', 'rxSpecialty'] };
  }
  const keys: ServiceKey[] = [];
  const t2 = it.replace(/non-?\s*preferred(?:\s+brand(?:[- ]name)?)?/g, ' NONPREF ');
  if (/generic/.test(t2)) keys.push('rxGeneric');
  const pref = /\bpreferred\b/.test(t2);
  const nonPref = /NONPREF/.test(t2);
  if (pref) keys.push('rxPreferred');
  if (nonPref) keys.push('rxNonPreferred');
  if (!pref && !nonPref && /\bbrand(?:[- ]name)?\b/.test(t2)) keys.push('rxPreferred', 'rxNonPreferred');
  if (/specialty/.test(t2)) keys.push('rxSpecialty');
  return keys.length ? { keys } : { unclear: true };
}

/** Services named in "Are there services covered before you meet your deductible?". */
function preDeductibleServices(answer: string): {
  keys: Set<ServiceKey>;
  notes: string[];
  unknown: string[];
  preventiveRx: string | null;
  /** Preventive care is in the list (prenatal office visits are preventive care). */
  preventiveCare: boolean;
  /** Drug items to resolve or review: "Tier N" and wordings no rule maps to a tier. */
  rxPending: { raw: string; listing: RxListing }[];
} {
  const keys = new Set<ServiceKey>();
  const notes: string[] = [];
  const unknown: string[] = [];
  const rxPending: { raw: string; listing: RxListing }[] = [];
  let preventiveRx: string | null = null;
  let preventiveCare = false;
  const t = flat(answer);
  if (!t || /^no\b/i.test(t)) return { keys, notes, unknown, preventiveRx, preventiveCare, rxPending };
  const body = t.replace(/^yes[.,:;]?\s*/i, '');
  const items = body
    .split(/,|;|\.\s/)
    .map((s) => s.trim().replace(/\.$/, ''))
    .filter(Boolean);
  const add = (...ks: ServiceKey[]) => ks.forEach((k) => keys.add(k));
  for (const raw of items) {
    const it = raw.toLowerCase().replace(/\bin-?\s*network\b/g, '').trim();
    if (!it) continue;
    if (/(?:preventive|preventative|maintenance)\s+(?:[\w-]+\s+){0,2}(?:drugs?|medications?|rx|prescriptions?)/.test(it)) {
      notes.push(`Preventive drugs are covered before the deductible ("${raw}"): the plan is marked as paying listed preventive medicines before the deductible. The population estimate prices the survey's fills of a standard federal list of preventive medicine classes that way; other drugs follow the drug rows.`);
      preventiveRx = preventiveRx ?? raw;
      continue;
    }
    let matched = false;
    const m = (rx: RegExp, ...ks: ServiceKey[]) => {
      if (rx.test(it)) {
        add(...ks);
        matched = true;
      }
    };
    m(/office visits?|physician (?:office )?visits?|doctor(?:'s)? visits?/, 'pcp', 'specialist', 'mentalHealth', 'telehealth');
    m(/primary care|\bpcp\b/, 'pcp');
    m(/specialist/, 'specialist');
    m(/telehealth|virtual|telemedicine|mdlive|video visit/, 'telehealth');
    m(/urgent care/, 'urgentCare');
    m(/emergency/, 'emergencyRoom');
    m(/inpatient/, 'inpatient');
    m(/outpatient (?:hospital|surgery|facility)|ambulatory surg/, 'outpatientSurgery');
    if (/(prescription|drugs?|\brx\b|pharmacy)/.test(it)) {
      matched = true;
      const listing = rxListing(raw);
      if ('keys' in listing) add(...listing.keys);
      else rxPending.push({ raw, listing });
    }
    m(/\blab|diagnostic|x-?ray|blood work/, 'labXray', 'echo');
    m(/imaging|\bmri\b|\bct\b|\bpet\b/, 'imaging');
    m(/mental|behavioral/, 'mentalHealth');
    m(/physical therapy|rehabilitation|therapy services/, 'physicalTherapy');
    m(/chiropractic|acupuncture/, 'chiroAcupuncture');
    if (/preventive|preventative|well(?:ness)? (?:care|visit)/.test(it)) preventiveCare = true;
    if (!matched && !/preventive|preventative|immuniz|screening|well(?:ness)? (?:care|visit)/.test(it)) unknown.push(raw);
  }
  return { keys, notes, unknown, preventiveRx, preventiveCare, rxPending };
}

/**
 * True when the answer to "What is not included in the out-of-pocket limit?" lists care the plan
 * does not cover (the standard wording: "health care this plan doesn't cover").
 */
export function listsUncoveredCare(items: readonly string[]): boolean {
  return items.some((x) => /(?:care|services?|treatments?|charges?|expenses?|items?)\s+(?:that\s+)?(?:this|the|your)\s+plan\s+(?:doesn'?t|does not|won'?t|will not)\s+cover|non-?\s*covered|not\s+covered|excluded\s+services|services?\s+(?:that\s+are\s+)?excluded/i.test(x.replace(/[’‘]/g, "'")));
}

// ---------------------------------------------------------------------------
// SBC details (informational block: plan.sbc)
// ---------------------------------------------------------------------------

const RX_OON_WORD = /out[- ]of[- ]network|non[- ]network|non[- ]participating|non[- ]preferred provider/i;
const RX_IN_WORD = /\bin[- ]network\b|\bnetwork provider|\bparticipating provider/i;

/** The out-of-network part of a deductible / out-of-pocket answer, as individual and family amounts. */
export function outOfNetworkAmounts(answer: string): { individual?: number; family?: number } {
  const t = answer.replace(/-\s*\n\s*/g, '-');
  const m = RX_OON_WORD.exec(t);
  if (!m) return {};
  // Amounts after the marker ("For out-of-network providers: $2,250/individual ..."), up to an
  // in-network marker; otherwise the amounts just before it ("$6,400 / $12,800 out-of-network").
  let seg = t.slice(m.index + m[0].length);
  const stop = seg.search(RX_IN_WORD);
  if (stop >= 0) seg = seg.slice(0, stop);
  if (!/\$\d/.test(seg)) {
    const before = t.slice(0, m.index);
    const cut = Math.max(before.lastIndexOf('\n'), before.lastIndexOf(';'), before.lastIndexOf(')'));
    seg = before.slice(cut + 1);
  }
  seg = flat(seg);
  const amounts: number[] = [];
  const rx = /\$(\d[\d,]*(?:\.\d+)?)/g;
  let a: RegExpExecArray | null;
  while ((a = rx.exec(seg))) amounts.push(money(a[1]));
  if (!amounts.length) return {};
  const kw = parseIndividualFamily(seg.replace(RX_OON_WORD, ' '));
  if (kw.individual !== undefined || kw.family !== undefined) return { individual: kw.individual, family: kw.family };
  return { individual: amounts[0], family: amounts[1] };
}

/** Split a list answer ("Penalties for ..., premiums, balance-billing charges, and health care ...") into items. */
export function splitSbcList(answer: string): string[] {
  let t = flat(answer)
    .replace(/^yes[.,:;]?\s*/i, '')
    .replace(/\s+(?:are|is)\s+covered before (?:you meet )?(?:your|the) deductible\.?$/i, '');
  if (!t || /^(?:no|none|n\/a)\b\.?$/i.test(t)) return [];
  // Split at commas and semicolons outside parentheses.
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of t) {
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if ((ch === ',' || ch === ';') && depth === 0) {
      parts.push(cur);
      cur = '';
    } else cur += ch;
  }
  parts.push(cur);
  let items = parts.map((x) => x.trim().replace(/^and\s+/i, '')).filter(Boolean);
  // "generic drugs and preventive care" at the end of the list is two items.
  if (items.length >= 1) {
    const last = items[items.length - 1];
    const and = /^(.+?)\s+and\s+(.+)$/i.exec(last);
    if (and && /(?:drugs|care|services|visits|immunizations|tests|screenings|supplies|premiums|charges|amounts)$/i.test(and[1])) items = items.slice(0, -1).concat([and[1], and[2]]);
  }
  return items.map((x) => stripListEnd(x)).filter(Boolean).map((x) => x.charAt(0).toUpperCase() + x.slice(1));
}

const stripMarks = (s: string) => s.replace(/[*†‡^]+/g, '').replace(/\s+/g, ' ').trim();

/** A pay cell condensed to one line in the SBC's own words: clauses joined with "; ". */
export function condenseCell(text: string): string {
  if (!text.trim()) return '';
  const cell = parseCell(text);
  if (!cell.clauses.length) return stripMarks(flat(text)).replace(/[;,]+$/, '');
  let out = cell.clauses.map((c) => stripMarks(c.text).replace(/[;,]+$/, '')).join('; ');
  const marker = cell.cellMarker || (cell.footnote ? cell.footnote.marker : null);
  if (marker === 'waived' && !/deductible/i.test(out)) out += '; deductible does not apply';
  if (marker === 'applies' && !/deductible/i.test(out)) out += ' after deductible';
  return out;
}

const RX_LIMIT =
  /\b\d+\s+(?:visits?|days?|sessions?|treatments?|exams?|trips?|hours?)\b|\bannual max|\bper (?:calendar |plan )?year\b|\bper lifetime\b|penalty|waived if admitted|prior authori[sz]ation|pre-?authori[sz]ation|pre-?certification|\bprecert\b|referral (?:is )?required|\bone (?:exam|pair|visit)\b/i;

/** Sentences of a "Limitations, Exceptions" cell that state a cap, a penalty or a condition. */
export function limitSentences(text: string): string[] {
  const t = flat(text);
  if (!t || /^none\.?$/i.test(t)) return [];
  return t
    .replace(/([.!?])\s+(?=[A-Z$(])/g, '$1\u0000')
    .split('\u0000')
    .map((x) => x.trim())
    .filter((x) => x && !/^\(/.test(x) && RX_LIMIT.test(x));
}

/** A stable label for a row the calculator does not model, so the same row lines up across plans. */
export function sbcRowLabel(event: string, service: string): string {
  const ev = flat(event).toLowerCase();
  const sv = flat(service).toLowerCase();
  const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);
  if (/durable medical equipment|\bdme\b/.test(sv)) return 'Durable medical equipment';
  if (/home health/.test(sv)) return 'Home health care';
  if (/ambulance|emergency medical transportation|transportation/.test(sv)) return 'Ambulance (emergency transportation)';
  if (/skilled nursing/.test(sv)) return 'Skilled nursing care';
  if (/hospice/.test(sv)) return 'Hospice services';
  if (/habilitation/.test(sv) && !/rehabilitation/.test(sv)) return 'Habilitation services';
  if (/children.s eye|child.* eye exam|pediatric eye|vision exam/.test(sv)) return "Children's eye exam";
  if (/glasses|eyewear|lenses/.test(sv)) return "Children's glasses";
  if (/dental/.test(sv)) return "Children's dental check-up";
  if (/pregnan|childbirth|maternity|delivery/.test(ev + ' ' + sv)) {
    if (/professional|physician/.test(sv)) return 'Childbirth: professional services';
    if (/facility/.test(sv)) return 'Childbirth: facility services';
    if (/office/.test(sv)) return 'Pregnancy: office visits';
    return 'Pregnancy: ' + flat(service).replace(/^\w/, (c) => c.toLowerCase());
  }
  if (/mental|behavioral|substance/.test(ev)) return 'Mental health: ' + (/inpatient/.test(sv) ? 'inpatient services' : flat(service).toLowerCase());
  if (/physician|surgeon|professional/.test(sv)) {
    if (/outpatient surgery/.test(ev)) return 'Outpatient surgery: physician/surgeon fees';
    if (/hospital stay|inpatient/.test(ev)) return 'Hospital stay: physician/surgeon fees';
  }
  return cap(flat(service) || flat(event));
}

/** Most common value; ties go to the one seen first. */
function mode(xs: number[]): number | undefined {
  let best: number | undefined;
  let bestN = 0;
  for (const x of xs) {
    const n = xs.filter((y) => y === x).length;
    if (n > bestN) {
      best = x;
      bestN = n;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Service rows
// ---------------------------------------------------------------------------

type RowRole =
  | { key: ServiceKey; mail?: boolean; tierNumberOnly?: boolean }
  | { role: 'maternity'; which: keyof MaternityShares }
  | { role: 'preventive' | 'surgeonOutpatient' | 'surgeonInpatient' | 'surgeonEmergency' | 'other' };

function classifyRow(row: SbcServiceRow, rxSeen: Set<string>): RowRole {
  const ev = flat(row.event).toLowerCase();
  const sv = flat(row.service).toLowerCase();
  const both = ev + ' | ' + sv;
  const isDrugRow = /drug|prescription|pharmacy|formulary|\brx\b/.test(both) || /^tier\s*\d/.test(sv);
  if (/preventive|screening|immunization/.test(sv)) return { role: 'preventive' };
  if (/pregnan|childbirth|maternity|delivery/.test(both) && !isDrugRow) {
    // The SBC's own pregnancy rows ("If you are pregnant": office visits; childbirth/delivery
    // professional services; childbirth/delivery facility services).
    if (/professional|physician|doctor|surgeon/.test(sv)) return { role: 'maternity', which: 'deliveryProfessional' };
    if (/facility|hospital/.test(sv)) return { role: 'maternity', which: 'deliveryFacility' };
    if (/office|prenatal|visit/.test(sv)) return { role: 'maternity', which: 'officeVisits' };
    return { role: 'other' };
  }
  if (/mental|behavioral|substance/.test(ev)) {
    if (/inpatient/.test(sv)) return { role: 'other' };
    if (/outpatient|office/.test(sv)) return { key: 'mentalHealth' };
    return { role: 'other' };
  }
  if (isDrugRow && !/surgery|hospital/.test(ev)) {
    const mail = /mail|home delivery|90[- ]day/.test(sv);
    const mk = (k: ServiceKey, tierNumberOnly = false): RowRole => {
      const id = k + (mail ? ':mail' : '');
      if (rxSeen.has(id)) return { role: 'other' };
      rxSeen.add(id);
      return { key: k, mail, tierNumberOnly };
    };
    if (/specialty/.test(sv)) return mk('rxSpecialty');
    if (/non-?\s*preferred generic/.test(sv) && rxSeen.has('rxGeneric')) return { role: 'other' };
    if (/generic/.test(sv)) return mk('rxGeneric');
    if (/non-?\s*preferred|non-?\s*formulary/.test(sv)) return mk('rxNonPreferred');
    if (/preferred|formulary brand|brand/.test(sv)) return mk('rxPreferred');
    const tier = /tier\s*(\d)/.exec(sv);
    if (tier) {
      const map: Record<string, ServiceKey> = { '1': 'rxGeneric', '2': 'rxPreferred', '3': 'rxNonPreferred', '4': 'rxSpecialty' };
      if (map[tier[1]]) return mk(map[tier[1]], true);
    }
    return { role: 'other' };
  }
  if (/primary care|\bpcp\b/.test(sv)) return { key: 'pcp' };
  if (/^specialist|specialist (?:office )?visit/.test(sv)) return { key: 'specialist' };
  if (/telehealth|virtual|telemedicine|video visit/.test(sv)) return { key: 'telehealth' };
  if (/chiropractic|spinal manipulation/.test(sv)) return { key: 'chiroAcupuncture' };
  if (/acupuncture/.test(sv)) return { key: 'chiroAcupuncture' };
  if (/diagnostic test|x-?ray|blood work|\blab/.test(sv)) return { key: 'labXray' };
  if (/imaging|\bct\b|\bpet\b|\bmri/.test(sv)) return { key: 'imaging' };
  if (/emergency/.test(both) && /physician|surgeon|professional|doctor/.test(sv) && !/transportation|ambulance/.test(sv)) return { role: 'surgeonEmergency' };
  if (/emergency room|emergency department|\ber\b visit|emergency care/.test(sv)) return { key: 'emergencyRoom' };
  if (/ambulance|transportation/.test(sv)) return { role: 'other' };
  if (/urgent care/.test(sv)) return { key: 'urgentCare' };
  if (/outpatient surgery/.test(ev) || /ambulatory surg|outpatient surg/.test(sv)) {
    if (/physician|surgeon|professional/.test(sv)) return { role: 'surgeonOutpatient' };
    if (/facility/.test(sv) || /ambulatory surg|outpatient surg/.test(sv)) return { key: 'outpatientSurgery' };
  }
  if (/hospital stay|inpatient/.test(ev) || /hospital room|inpatient hospital/.test(sv)) {
    if (/physician|surgeon|professional/.test(sv)) return { role: 'surgeonInpatient' };
    if (/facility|hospital room|inpatient hospital/.test(sv)) return { key: 'inpatient' };
  }
  if (/rehabilitation|physical therapy|rehab/.test(sv)) return { key: 'physicalTherapy' };
  return { role: 'other' };
}

const RX_TELE = /mdlive|telehealth|virtual|telemedicine|video|online|teladoc|amwell|doctor on demand|e-?visit/;
const RX_TIER1 = /\btier\s*(?:1|one|i)\b|preferred (?:provider|tier)|designated|high[- ]performance|value network|plus network/;
const RX_NON_TIER1 = /non-?\s*tier\s*(?:1|one)|tier\s*(?:2|3|two|three|ii)\b|non-?\s*preferred|non-?\s*designated|other (?:network )?providers?/;

interface Pick {
  clause: CellClause;
  result: ShareResult;
  applies: boolean;
  source: string;
}

// ---------------------------------------------------------------------------
// Examples
// ---------------------------------------------------------------------------

function parseExamples(doc: SbcDocument): SbcExample[] {
  const out: SbcExample[] = [];
  for (const block of doc.examples) {
    const title = block.title.toLowerCase();
    const key: SbcExample['key'] | null = /baby|pregnan/.test(title)
      ? 'baby'
      : /diabetes/.test(title)
      ? 'diabetes'
      : /fracture/.test(title)
      ? 'fracture'
      : null;
    if (!key) continue;
    const ex: SbcExample = { key, totalCost: NaN, deductibles: NaN, copayments: NaN, coinsurance: NaN, notCovered: NaN, youPay: NaN };
    const params: NonNullable<SbcExample['parameters']> = {};
    for (const raw of block.lines) {
      const line = raw.replace(/^[^A-Za-z$]+/, '').trim();
      let m: RegExpExecArray | null;
      if ((m = /total example cost:?\s*\$([\d,]+)/i.exec(line))) ex.totalCost = money(m[1]);
      else if ((m = /^deductibles?:?\s*\$([\d,]+)$/i.exec(line))) ex.deductibles = money(m[1]);
      else if ((m = /^copay(?:ment)?s?:?\s*\$([\d,]+)$/i.exec(line))) ex.copayments = money(m[1]);
      else if ((m = /^coinsurance:?\s*\$([\d,]+)$/i.exec(line))) ex.coinsurance = money(m[1]);
      else if ((m = /(?:limits or exclusions|what isn't covered|not covered):?\s*\$([\d,]+)$/i.exec(line))) ex.notCovered = money(m[1]);
      else if ((m = /total .{1,20} would pay is:?\s*\$([\d,]+)/i.exec(line))) ex.youPay = money(m[1]);
      else if ((m = /overall deductible:?\s*\$([\d,]+)/i.exec(line))) params.overallDeductible = money(m[1]);
      else if ((m = /^specialist (?:copay(?:ment)?|coinsurance):?\s*(\$[\d,]+|\d+%)/i.exec(line))) params.specialist = m[1];
      else if ((m = /^hospital \(facility\) (?:copay(?:ment)?|coinsurance):?\s*(\$[\d,]+|\d+%)/i.exec(line))) params.hospital = m[1];
      else if ((m = /^other (?:copay(?:ment)?|coinsurance):?\s*(\$[\d,]+|\d+%)/i.exec(line))) params.other = m[1];
    }
    if (Object.keys(params).length) ex.parameters = params;
    out.push(ex);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'imported-plan'
  );
}

/** Parse the plain-text fixture format straight to a result. */
export function parseSbcText(text: string): SbcParseResult {
  return parseSbcDocument(parseSbcPlainText(text));
}

export function parseSbcDocument(doc: SbcDocument): SbcParseResult {
  const fields: SbcField[] = [];
  const needsReview: SbcReviewItem[] = [];
  const unmatchedRows: { label: string; sourceText: string }[] = [];
  const warnings: string[] = [];
  const notes: string[] = [];

  if (doc.warnings.indexOf('NO_RULES') >= 0) {
    warnings.push('Some tables have no ruling lines; rows were grouped by text spacing and may be mis-assigned. Check every service.');
  }
  if (!doc.questions.length && !doc.services.length) {
    warnings.push('This does not look like a Summary of Benefits and Coverage: no "Important Questions" or "Common Medical Event" table was found.');
  }

  const meta = parseMeta(doc);
  const examples = parseExamples(doc);

  const field = (path: string, label: string, value: unknown, sourceText: string, confidence: 'high' | 'low', note?: string) => {
    fields.push({ path, label, value, sourceText, confidence, ...(note ? { note } : {}) });
    if (confidence === 'low') needsReview.push({ path, label, reason: note || 'Inferred, not stated directly.', sourceText });
  };
  const review = (path: string, label: string, reason: string, sourceText?: string) =>
    needsReview.push({ path, label, reason, ...(sourceText !== undefined ? { sourceText } : {}) });

  const q = (rx: RegExp) => doc.questions.find((x) => rx.test(x.question));
  /** Among the questions a pattern matches, the one whose answer carries dollar amounts (else the first). */
  const qWithAmounts = (match: (question: string) => boolean) => {
    const all = doc.questions.filter((x) => match(flat(x.question)));
    return all.find((x) => /\$\s?\d/.test(inNetworkPart(x.answer))) ?? all[0];
  };

  // --- Deductible and out-of-pocket limit -----------------------------------------------
  // "What is not included in the out-of-pocket limit?" is never the limit itself, whatever order
  // the questions come in; "out-of-pocket maximum" wording is accepted as well as "limit".
  const RX_OOP_WORDS = /out[- ]of[- ]pocket\s+(?:limit|maximum|max)\b/i;
  const RX_NOT_INCLUDED = /not\s+included|not\s+count|doesn'?t\s+count|don'?t\s+count|excluded\s+from|not\s+part\s+of|what\s+(?:isn'?t|is\s+not)\b/i;
  const dq =
    qWithAmounts((x) => /overall deductible/i.test(x)) ??
    qWithAmounts((x) => /\bdeductible\b/i.test(x) && !/other deductibles|specific services|before you meet|covered before/i.test(x));
  const oq = qWithAmounts((x) => RX_OOP_WORDS.test(x) && !RX_NOT_INCLUDED.test(x.replace(/[’‘]/g, "'")));
  const ded = dq ? parseIndividualFamily(dq.answer) : null;
  const oop = oq ? parseIndividualFamily(oq.answer) : null;

  // A limit that could not be read is "not entered" (stored as 0, never priced): the comparison asks
  // for it instead of pricing covered care against a $0 limit.
  const limitsEntered: Record<LimitKey, boolean> = { deductibleIndividual: true, deductibleFamily: true, oopMaxIndividual: true, oopMaxFamily: true };
  const numberField = (path: LimitKey, label: string, v: number | undefined, src: string, ambiguous: boolean, missingWhy: string) => {
    if (v === undefined || isNaN(v)) {
      review(path, label, `${missingWhy} Not entered: the plans are compared once you enter it.`, src || undefined);
      limitsEntered[path] = false;
      return 0;
    }
    field(path, label, v, src, ambiguous ? 'low' : 'high', ambiguous ? 'More than one amount found (network tiers?); the first in-network one was used.' : undefined);
    return v;
  };
  const dedInd = numberField('deductibleIndividual', 'Deductible (individual)', ded?.individual, dq ? flat(dq.answer) : '', !!ded?.ambiguous, dq ? 'Could not read the individual deductible.' : 'No "What is the overall deductible?" answer found.');
  let dedFam: number;
  if (ded && ded.family === undefined && ded.individual !== undefined) {
    dedFam = ded.individual === 0 ? 0 : ded.individual * 2;
    if (ded.individual === 0) field('deductibleFamily', 'Deductible (family)', 0, flat(dq!.answer), 'high');
    else review('deductibleFamily', 'Deductible (family)', `No family amount found; set to 2 × individual ($${dedFam}).`, flat(dq!.answer));
  } else dedFam = numberField('deductibleFamily', 'Deductible (family)', ded?.family, dq ? flat(dq.answer) : '', !!ded?.ambiguous, 'Could not read the family deductible.');
  // "No out-of-pocket limit" is not a $0 limit: it is treated as not read.
  const oopRead = (v: number | undefined) => (v === 0 ? undefined : v);
  const oopInd = numberField('oopMaxIndividual', 'Out-of-pocket limit (individual)', oopRead(oop?.individual), oq ? flat(oq.answer) : '', !!oop?.ambiguous, oq ? 'Could not read the individual out-of-pocket limit.' : 'No out-of-pocket limit answer found.');
  let oopFam: number;
  if (oop && oop.family === undefined && oopRead(oop.individual) !== undefined) {
    oopFam = oop.individual! * 2;
    review('oopMaxFamily', 'Out-of-pocket limit (family)', `No family amount found; set to 2 × individual ($${oopFam}).`, flat(oq!.answer));
  } else oopFam = numberField('oopMaxFamily', 'Out-of-pocket limit (family)', oopRead(oop?.family), oq ? flat(oq.answer) : '', !!oop?.ambiguous, 'Could not read the family out-of-pocket limit.');
  if (oq && /not include|separate|medical only|does not include (?:pharmacy|prescription)/i.test(flat(oq.answer)) && /pharmacy|prescription|drug/i.test(flat(oq.answer)) && !/combined/i.test(flat(oq.answer))) {
    warnings.push('The out-of-pocket limit may be separate for medical and pharmacy; the calculator uses one combined limit.');
  }

  // --- Family accumulation -------------------------------------------------------------
  const accDed = dq ? accumulationOf(dq.answer + ' ' + dq.why) : null;
  const accOop = oq ? accumulationOf(oq.answer + ' ' + oq.why) : null;
  let familyAccumulation: 'embedded' | 'aggregate' = 'embedded';
  if (accDed) {
    familyAccumulation = accDed;
    const conflict = accOop && accOop !== accDed;
    field(
      'familyAccumulation',
      'Family deductible style',
      accDed,
      flat(dq!.answer + ' ' + dq!.why),
      conflict ? 'low' : 'high',
      conflict ? `The deductible is ${accDed} but the out-of-pocket limit reads as ${accOop}; the calculator uses one style for both.` : undefined
    );
  } else if (accOop) {
    familyAccumulation = accOop;
    field('familyAccumulation', 'Family deductible style', accOop, flat(oq!.answer + ' ' + oq!.why), 'low', 'Taken from the out-of-pocket limit wording; the deductible answer does not say.');
  } else {
    review('familyAccumulation', 'Family deductible style', 'The SBC does not say whether the family deductible is embedded or aggregate; assumed embedded.', dq ? flat(dq.answer + ' ' + dq.why) : undefined);
  }

  // --- Services covered before the deductible ------------------------------------------
  const pq = q(/covered before|before you meet/i);
  const pre = preDeductibleServices(pq ? pq.answer : '');
  notes.push(...pre.notes);
  if (pre.preventiveRx) field('preventiveRxBeforeDeductible', 'Preventive medicines before the deductible', true, flat(pq!.answer), 'high');
  for (const u of pre.unknown) warnings.push(`"Services covered before the deductible" lists "${u}", which no rule understood.`);
  if (!pq) warnings.push('No "Are there services covered before you meet your deductible?" answer found; cells without a deductible marker are treated as subject to the deductible.');
  // Drug wordings that need the plan's own tiers ("Tier 2 drugs") or that no rule maps to a tier.
  {
    const DEFAULT_TIER: Record<number, ServiceKey> = { 1: 'rxGeneric', 2: 'rxPreferred', 3: 'rxNonPreferred', 4: 'rxSpecialty' };
    const tierKeys: Record<number, ServiceKey> = {};
    const seen = new Set<string>();
    for (const row of doc.services) {
      const m = /tier\s*(\d)/i.exec(flat(row.service));
      const role = classifyRow(row, seen);
      if (m && 'key' in role && role.key.indexOf('rx') === 0 && !role.mail) tierKeys[parseInt(m[1], 10)] = role.key;
    }
    for (const p of pre.rxPending) {
      if ('tier' in p.listing && tierKeys[p.listing.tier]) {
        pre.keys.add(tierKeys[p.listing.tier]);
        continue;
      }
      const guess = 'tier' in p.listing ? DEFAULT_TIER[p.listing.tier] ?? 'rxGeneric' : 'rxGeneric';
      const why =
        'tier' in p.listing
          ? `"Services covered before the deductible" lists "${p.raw}", but the drug rows do not say which tier is which. The drug rows were left as their cells say; check whether this one is covered before the deductible.`
          : `"Services covered before the deductible" lists "${p.raw}", which does not say which drug tier it means. The drug rows were left as their cells say; check whether this one is covered before the deductible.`;
      review(`services.${guess}`, SERVICE_LABELS[guess], why, flat(pq!.answer));
    }
  }
  // "What is not included in the out-of-pocket limit?": care the plan does not cover is outside the
  // limit when the answer says so (the standard wording); otherwise not-covered rows are reviewed.
  const nq = doc.questions.find((x) => RX_NOT_INCLUDED.test(flat(x.question).replace(/[’‘]/g, "'")) && /out[- ]of[- ]pocket/i.test(x.question));
  const notInOop = nq ? splitSbcList(nq.answer) : null;
  const uncoveredOutsideLimit = notInOop ? listsUncoveredCare(notInOop) : false;
  const notCoveredReview = notInOop
    ? 'The SBC says this is not covered, but its list of what does not count toward the out-of-pocket limit does not mention care the plan doesn’t cover. Modeled as not covered (you pay the full price, outside the limit); if the plan counts it toward the limit, choose “% after deductible” at 100%.'
    : 'The SBC says this is not covered, and no answer to “What is not included in the out-of-pocket limit?” was found. Modeled as not covered (you pay the full price, outside the limit).';

  // --- Fallback share --------------------------------------------------------------------
  let fallback: CostShare = { kind: 'coinsurance', rate: 0.2 };
  let fallbackWhy = 'assumed 20% after the deductible';
  const otherPct = examples.map((e) => e.parameters?.other).find((x) => x && /%$/.test(x));
  if (otherPct) {
    fallback = { kind: 'coinsurance', rate: parseFloat(otherPct) / 100 };
    fallbackWhy = `set to the SBC's "Other coinsurance" of ${otherPct} after the deductible`;
  }

  // --- Service rows -------------------------------------------------------------------
  const services = {} as Record<ServiceKey, CostShare>;
  const mailOrder = {} as Record<RxMailKey, CostShare>;
  let tier1: PlanDoc['tier1'];
  const tier1Parts: Partial<Record<'pcp' | 'specialist', CostShare>> = {};
  const rxSeen = new Set<string>();
  const done = new Set<string>();
  let telehealthFromOffice: { pick: Pick; src: string; from: string } | null = null;
  let chiroFromRehab: { pick: Pick; src: string } | null = null;
  const surgeonRows: { which: string; row: SbcServiceRow }[] = [];
  const otherRows: SbcRow[] = [];
  const serviceLimits: NonNullable<SbcDetails['limits']> = [];
  const facilityShares: Record<string, CostShare | null> = {};
  const facilitySources: Partial<Record<ServiceKey, string>> = {};
  const doctorClauses: { key: ServiceKey; pick: Pick; src: string }[] = [];

  const evalCell = (cell: ParsedCell, key: ServiceKey | null, specialty = false): Pick[] =>
    cell.clauses.map((clause) => {
      const d = deductibleApplies(clause, cell, key ? pre.keys.has(key) : false);
      return { clause, applies: d.applies, source: d.source, result: toCostShare(clause, d.applies, { specialty }) };
    });

  const setService = (key: ServiceKey, pick: Pick | null, src: string, extraNote?: string, forceLow = false) => {
    if (done.has('services.' + key)) return;
    done.add('services.' + key);
    const path = `services.${key}`;
    if (pick && pick.clause.kind === 'notCovered') {
      services[key] = { kind: 'notCovered' };
      if (uncoveredOutsideLimit) field(path, SERVICE_LABELS[key], services[key], src, 'high', 'Not covered: you pay the full price, outside the deductible and the out-of-pocket limit (the SBC says care the plan doesn’t cover does not count toward the limit).');
      else {
        fields.push({ path, label: SERVICE_LABELS[key], value: services[key], sourceText: src, confidence: 'low', note: notCoveredReview });
        review(path, SERVICE_LABELS[key], notCoveredReview, src);
      }
      return;
    }
    if (!pick || !pick.result.share) {
      services[key] = fallback;
      review(path, SERVICE_LABELS[key], `No rule matched a value; placeholder ${fallbackWhy}.`, src || undefined);
      return;
    }
    services[key] = pick.result.share;
    const note = [pick.result.note, extraNote, pick.source === 'list' ? 'No marker in the cell; the deductible does not apply because the service is listed among services covered before the deductible.' : undefined]
      .filter(Boolean)
      .join(' ');
    field(path, SERVICE_LABELS[key], pick.result.share, src, forceLow || pick.result.confidence === 'low' ? 'low' : 'high', note || undefined);
  };

  /** The one clause to use when several are printed; low confidence when they disagree. */
  const choose = (picks: Pick[], prefer?: RegExp, avoid?: RegExp): { pick: Pick | null; disagree: boolean } => {
    const usable = picks.filter((p) => !avoid || !avoid.test(p.clause.qualifier));
    const pool = usable.length ? usable : picks;
    if (!pool.length) return { pick: null, disagree: false };
    const pref = prefer ? pool.find((p) => prefer.test(p.clause.qualifier)) : undefined;
    const pick = pref || pool[0];
    const disagree = pool.some((p) => !sameShare(p.result.share, pick.result.share));
    return { pick, disagree };
  };

  const maternity: Partial<MaternityShares> = {};
  const maternityPresent = new Set<keyof MaternityShares>();
  for (const row of doc.services) {
    const role = classifyRow(row, rxSeen);
    const src = flat(row.inNetwork);
    const label = flat(row.service) || flat(row.event);
    if ('role' in role && role.role === 'maternity') {
      const which = role.which;
      if (maternityPresent.has(which)) continue;
      maternityPresent.add(which);
      const path = `maternity.${which}`;
      const mlabel = MATERNITY_LABELS[which];
      const cell = parseCell(row.inNetwork);
      // Prenatal office visits are preventive care: covered before the deductible when the page-1
      // list names preventive care or office visits; the delivery rows follow the hospital stay's listing.
      const listed = which === 'officeVisits' ? pre.preventiveCare || pre.keys.has('specialist') || pre.keys.has('pcp') : pre.keys.has('inpatient');
      const picks: Pick[] = cell.clauses.map((clause) => {
        const d = deductibleApplies(clause, cell, listed);
        return { clause, applies: d.applies, source: d.source, result: toCostShare(clause, d.applies) };
      });
      const { pick, disagree } = choose(picks.filter((p) => !RX_TELE.test(p.clause.qualifier)), which === 'officeVisits' ? /office|prenatal|visit/ : undefined);
      if (!pick || !pick.result.share) {
        review(path, mlabel, 'The in-network cell did not match the cell grammar; the hospital-stay rule is used for now.', src || undefined);
        maternityPresent.delete(which);
        continue;
      }
      maternity[which] = pick.result.share;
      if (pick.result.share.kind === 'notCovered' && !uncoveredOutsideLimit) {
        fields.push({ path, label: mlabel, value: pick.result.share, sourceText: src, confidence: 'low', note: notCoveredReview });
        review(path, mlabel, notCoveredReview, src);
      } else {
        const note = [pick.result.note, disagree ? 'The cell lists different amounts; the first was used.' : undefined, pick.source === 'list' ? 'No marker in the cell; the deductible does not apply because the page-1 list covers it before the deductible.' : undefined].filter(Boolean).join(' ');
        field(path, mlabel, pick.result.share, src, disagree || pick.result.confidence === 'low' ? 'low' : 'high', note || undefined);
      }
      continue;
    }
    if (!('key' in role)) {
      if (role.role === 'surgeonOutpatient' || role.role === 'surgeonInpatient' || role.role === 'surgeonEmergency') surgeonRows.push({ which: role.role, row });
      unmatchedRows.push({ label: [flat(row.event), label].filter(Boolean).join(' — '), sourceText: src });
      if (role.role !== 'preventive') {
        const other: SbcRow = { label: sbcRowLabel(row.event, row.service), inNetwork: condenseCell(row.inNetwork) };
        const oon = row.outOfNetwork ? condenseCell(row.outOfNetwork) : '';
        if (oon) other.outOfNetwork = oon;
        const lim = limitSentences(row.limitations).join(' ');
        if (lim) other.limits = lim;
        if (other.inNetwork && !otherRows.some((r) => r.label === other.label)) otherRows.push(other);
      }
      continue;
    }
    const key = role.key;
    if (key.indexOf('rx') !== 0) {
      // Drug-row limitation cells are usually one merged cell split across rows; they are skipped.
      for (const text of limitSentences(row.limitations)) {
        if (!serviceLimits.some((l) => l.service === key && l.text === text)) serviceLimits.push({ service: key, text });
      }
    }
    const cell = parseCell(row.inNetwork);
    if (!cell.clauses.length) {
      if (!done.has('services.' + key)) review(`services.${key}`, SERVICE_LABELS[key], 'The in-network cell did not match the cell grammar.', src);
      continue;
    }
    // A deductible statement in the limitations column ("Deductible does not apply") when the cell has none.
    if (!cell.cellMarker && !cell.footnote && !cell.clauses.some((c) => c.marker) && /deductible (?:does not|doesn't) apply|deductible waived/i.test(row.limitations)) {
      cell.cellMarker = 'waived';
      warnings.push(`${SERVICE_LABELS[key]}: "deductible does not apply" was found in the limitations column and applied to the cell.`);
    }
    const isRx = key.indexOf('rx') === 0;
    const picks = evalCell(cell, key, key === 'rxSpecialty');

    if (key === 'pcp' || key === 'specialist') {
      const tele = picks.find((p) => RX_TELE.test(p.clause.qualifier));
      const t1 = picks.find((p) => RX_TIER1.test(p.clause.qualifier) && !RX_NON_TIER1.test(p.clause.qualifier) && !RX_TELE.test(p.clause.qualifier));
      const others = picks.filter((p) => p !== tele && p !== t1);
      const { pick, disagree } = choose(others, /office|non-?\s*tier|visit/);
      if (tele && !telehealthFromOffice) {
        // Telehealth "No charge/MDLIVE visit" follows the cell's rules; resolve with the telehealth key's own list membership.
        const d = deductibleApplies(tele.clause, cell, pre.keys.has('telehealth') || pre.keys.has(key));
        telehealthFromOffice = { pick: { ...tele, applies: d.applies, source: d.source, result: toCostShare(tele.clause, d.applies) }, src, from: SERVICE_LABELS[key] };
      }
      if (t1 && t1.result.share) tier1Parts[key] = t1.result.share;
      const main = pick || t1 || null;
      setService(key, main, src, disagree ? 'The cell lists different amounts; the first general one was used.' : t1 && !pick ? 'Only a preferred-tier amount was found.' : undefined, disagree || (!!t1 && !pick));
      continue;
    }
    if (isRx) {
      const rk = key;
      const mailPicks = picks.filter((p) => /90|mail|home delivery|three[- ]month|3[- ]month/.test(p.clause.qualifier));
      const retailPicks = picks.filter((p) => mailPicks.indexOf(p) < 0);
      const tierNote = 'tierNumberOnly' in role && role.tierNumberOnly ? 'Drug row named only by tier number; mapped Tier 1-4 to generic/preferred/non-preferred/specialty.' : undefined;
      if ('mail' in role && role.mail) {
        if (rk !== 'rxSpecialty' && !done.has('mailOrder.' + rk)) {
          const { pick, disagree } = choose(picks);
          if (pick && pick.result.share) {
            mailOrder[rk as RxMailKey] = pick.result.share;
            done.add('mailOrder.' + rk);
            field(`mailOrder.${rk}`, `${SERVICE_LABELS[rk]} (90-day mail)`, pick.result.share, src, disagree || tierNote ? 'low' : 'high', tierNote);
          }
        }
        continue;
      }
      const { pick, disagree } = choose(retailPicks.length ? retailPicks : picks, /retail|30/);
      setService(rk, pick, src, [disagree ? 'The cell lists different retail amounts; the first was used.' : undefined, tierNote].filter(Boolean).join(' ') || undefined, disagree || !!tierNote);
      if (rk !== 'rxSpecialty' && mailPicks.length && !done.has('mailOrder.' + rk)) {
        const mp = mailPicks[0];
        if (mp.result.share) {
          mailOrder[rk as RxMailKey] = mp.result.share;
          done.add('mailOrder.' + rk);
          field(`mailOrder.${rk}`, `${SERVICE_LABELS[rk]} (90-day mail)`, mp.result.share, src, mp.result.confidence === 'low' || !!tierNote ? 'low' : 'high', tierNote);
        }
      }
      continue;
    }
    if (key === 'physicalTherapy') {
      const chiro = picks.find((p) => /chiropractic|spinal/.test(p.clause.qualifier));
      const { pick, disagree } = choose(picks.filter((p) => p !== chiro), /physical|\bpt\b/, /chiropractic|speech only/);
      if (chiro) chiroFromRehab = { pick: chiro, src };
      setService('physicalTherapy', pick, src, disagree ? 'The cell lists different amounts; the physical-therapy one was used.' : undefined, disagree);
      continue;
    }
    if (key === 'mentalHealth') {
      const { pick, disagree } = choose(picks, /office/);
      const office = !!pick && /office/.test(pick.clause.qualifier);
      setService('mentalHealth', pick, src, disagree && !office ? 'The cell lists different amounts; the first was used.' : undefined, disagree && !office);
      // The estimate's mental-health bills are counselling visits, so the office clause is the right
      // rule; the other clause is recorded as a plan note, not a review item.
      if (office && disagree) {
        for (const other of picks.filter((p) => p !== pick && !sameShare(p.result.share, pick!.result.share))) {
          const what = other.clause.qualifier ? other.clause.qualifier.replace(/^other\s+/, '').replace(/\s*services?$/, '') : 'other outpatient';
          notes.push(`Other ${/mental|behavio/.test(what) ? what : `${what} mental health`} services: ${describeShareBrief(other.result.share)}; this estimate prices counselling visits at the office-visit rule.`);
        }
      }
      continue;
    }
    if (key === 'imaging') {
      const { pick, disagree } = choose(picks, /outpatient|facility/);
      setService('imaging', pick, src, disagree ? 'Office and facility amounts differ; the facility one was used.' : undefined, disagree);
      continue;
    }
    if (key === 'labXray') {
      const { pick, disagree } = choose(picks);
      setService('labXray', pick, src, disagree ? 'The cell lists different amounts; the first was used.' : undefined, disagree);
      if (!done.has('services.echo') && pick && pick.result.share) {
        done.add('services.echo');
        services.echo = pick.result.share;
        field('services.echo', SERVICE_LABELS.echo, pick.result.share, src, disagree ? 'low' : 'high', 'SBCs have no echocardiogram line; uses the "Diagnostic test (x-ray, blood work)" row.');
      }
      continue;
    }
    if (key === 'telehealth') {
      const { pick, disagree } = choose(picks);
      setService('telehealth', pick, src, undefined, disagree);
      continue;
    }
    // A clause for the doctors' fees inside a facility cell ("20% coinsurance/physician fee") is
    // kept apart: it decides whether the doctor part goes to the deductible (below).
    const RX_DOCTOR = /physician|surgeon|professional|doctor/;
    const doctorPick = (key === 'emergencyRoom' || key === 'inpatient' || key === 'outpatientSurgery') && picks.length > 1 ? picks.find((p) => RX_DOCTOR.test(p.clause.qualifier)) : undefined;
    if (doctorPick) doctorClauses.push({ key, pick: doctorPick, src });
    const { pick, disagree } = choose(doctorPick ? picks.filter((p) => p !== doctorPick) : picks);
    if (key === 'inpatient' || key === 'outpatientSurgery') facilityShares[key] = pick ? pick.result.share : null;
    setService(key, pick, src, disagree ? 'The cell lists different amounts; the first was used.' : undefined, disagree);
    if (pick) facilitySources[key] = src;
  }

  // Telehealth from the office-visit cells.
  if (!done.has('services.telehealth')) {
    if (telehealthFromOffice) {
      const t = telehealthFromOffice as { pick: Pick; src: string; from: string };
      setService('telehealth', t.pick, t.src, `From the "${t.from}" row.`);
    } else if (services.pcp) {
      services.telehealth = services.pcp;
      done.add('services.telehealth');
      review('services.telehealth', SERVICE_LABELS.telehealth, 'No telehealth line found; set equal to the primary care visit.');
    }
  }
  // Chiropractic from the rehabilitation cell.
  if (!done.has('services.chiroAcupuncture')) {
    if (chiroFromRehab) {
      const c = chiroFromRehab as { pick: Pick; src: string };
      setService('chiroAcupuncture', c.pick, c.src, 'From the "Rehabilitation services" row.');
    } else if (services.physicalTherapy) {
      services.chiroAcupuncture = services.physicalTherapy;
      done.add('services.chiroAcupuncture');
      const listed = /chiropractic/i.test(doc.text);
      review(
        'services.chiroAcupuncture',
        SERVICE_LABELS.chiroAcupuncture,
        listed
          ? 'Chiropractic care is mentioned but has no amount of its own; set equal to physical therapy.'
          : 'No chiropractic line found (may not be covered); set equal to physical therapy.'
      );
    }
  }
  // Anything still missing.
  for (const k of SERVICE_KEYS) {
    if (!services[k]) setService(k, null, '');
  }
  if (tier1Parts.pcp || tier1Parts.specialist) {
    tier1 = { pcp: tier1Parts.pcp || services.pcp, specialist: tier1Parts.specialist || services.specialist };
    const src = doc.services.filter((r) => /primary care|specialist/i.test(r.service)).map((r) => flat(r.inNetwork)).join(' | ');
    field('tier1', 'Preferred-tier office visits', tier1, src, tier1Parts.pcp && tier1Parts.specialist ? 'high' : 'low', tier1Parts.pcp && tier1Parts.specialist ? undefined : 'Only one of the two office visit rows has a preferred-tier amount.');
  }
  for (const k of RX_MAIL) {
    if (!mailOrder[k]) {
      const retail = services[k];
      let guess: CostShare = retail;
      if (retail.kind === 'copay') guess = { kind: 'copay', amount: retail.amount * 3 };
      else if (retail.kind === 'copayAfterDeductible') guess = { kind: 'copayAfterDeductible', amount: retail.amount * 3 };
      // Copay plus coinsurance: three copays per 90-day fill; the coinsurance applies to the whole fill as before.
      else if (retail.kind === 'copayPlusCoinsurance') guess = { kind: 'copayPlusCoinsurance', copay: retail.copay * 3, rate: retail.rate };
      mailOrder[k] = guess;
      review(`mailOrder.${k}`, `${SERVICE_LABELS[k]} (90-day mail)`, 'No 90-day / mail-order amount found; set to three retail fills (no mail discount).');
    }
  }

  // Physician / surgeon fees. When the facility is charged a copay (or a per-day copay) outside the
  // deductible but the physician/surgeon fees are subject to it, the plan records that the doctor
  // part of the bill goes to the deductible (`doctorFees`; the share itself comes from the survey at
  // pricing time) and the doctor fees' own coinsurance after it. Otherwise a note when they differ.
  const whichOf: Record<string, { key: ServiceKey; words: string }> = {
    surgeonOutpatient: { key: 'outpatientSurgery', words: 'outpatient surgery' },
    surgeonInpatient: { key: 'inpatient', words: 'hospital stays' },
    surgeonEmergency: { key: 'emergencyRoom', words: 'emergency room visits' },
  };
  const doctorSources = [
    ...surgeonRows.map((s) => {
      const cellParsed = parseCell(s.row.inNetwork);
      return { key: whichOf[s.which].key, words: whichOf[s.which].words, pick: evalCell(cellParsed, whichOf[s.which].key)[0] as Pick | undefined, src: flat(s.row.inNetwork) };
    }),
    ...doctorClauses.map((d) => ({ key: d.key, words: whichOf[d.key === 'emergencyRoom' ? 'surgeonEmergency' : d.key === 'inpatient' ? 'surgeonInpatient' : 'surgeonOutpatient'].words, pick: d.pick as Pick | undefined, src: d.src })),
  ];
  const doctorDone = new Set<ServiceKey>();
  for (const d of doctorSources) {
    if (doctorDone.has(d.key)) continue;
    const facility = services[d.key];
    const share = d.pick ? d.pick.result.share : null;
    const facilityCopay = !!facility && (facility.kind === 'copay' || facility.kind === 'perDayCopay') && facility.deductibleShare === undefined && !facility.doctorFees && done.has('services.' + d.key);
    const doctorRate = share && d.pick!.applies ? (share.kind === 'coinsurance' ? share.rate : null) : null;
    if (facilityCopay && doctorRate !== null && doctorRate < 1) {
      doctorDone.add(d.key);
      const next = { ...(facility as Extract<CostShare, { kind: 'copay' | 'perDayCopay' }>), doctorFees: { rate: doctorRate } } as CostShare;
      services[d.key] = next;
      const f = fields.find((x) => x.path === `services.${d.key}`);
      if (f) f.value = next;
      notes.push(
        `Doctor fees for ${d.words} go to the deductible: the SBC charges the facility "${facilitySources[d.key] ?? describeShareBrief(facility)}" outside the deductible but physician/surgeon fees "${d.src}" after it. The calculator sends the doctor part of each bill (the survey's share of such bills) to the deductible${doctorRate > 0 ? `, then ${Math.round(doctorRate * 100)}%` : ''}.`
      );
      continue;
    }
    if (d.pick && facility && !sameShare(share, facility)) {
      doctorDone.add(d.key);
      notes.push(
        `Physician/surgeon fees for ${d.words}: the SBC says "${d.src}" (${describeShareBrief(share)}), which differs from the facility fee (${describeShareBrief(facility)}). The calculator models the facility fee only.`
      );
    }
  }

  // --- The SBC's own pregnancy rows ----------------------------------------------------------
  // Any of the three rows present: the block is filled, rows the SBC does not print taking the
  // calculator's usual rule (free prenatal visits, the hospital stay's rule for the delivery).
  let maternityBlock: MaternityShares | undefined;
  if (maternityPresent.size > 0) {
    const stay = services.inpatient;
    const doctorRate = (stay.kind === 'copay' || stay.kind === 'perDayCopay') && stay.doctorFees ? stay.doctorFees.rate : null;
    const plain = (s: CostShare): CostShare => (s.kind === 'copay' || s.kind === 'perDayCopay' ? (({ deductibleShare: _d, doctorFees: _f, ...rest }) => rest as CostShare)(s) : s);
    const fallbackFor: Record<keyof MaternityShares, CostShare> = {
      officeVisits: { kind: 'copay', amount: 0 },
      deliveryFacility: plain(stay),
      deliveryProfessional: doctorRate !== null ? { kind: 'coinsurance', rate: doctorRate } : plain(stay),
    };
    for (const k of ['officeVisits', 'deliveryFacility', 'deliveryProfessional'] as const) {
      if (maternity[k]) continue;
      maternity[k] = fallbackFor[k];
      review(`maternity.${k}`, MATERNITY_LABELS[k], k === 'officeVisits' ? 'No pregnancy office-visit row found; prenatal visits are treated as free preventive care.' : 'No row found for this part of the delivery; set to the hospital-stay rule.');
    }
    maternityBlock = { officeVisits: maternity.officeVisits!, deliveryFacility: maternity.deliveryFacility!, deliveryProfessional: maternity.deliveryProfessional! };
  }

  // --- Out-of-network coverage ------------------------------------------------------------
  let hasOON = true;
  const oonRows = doc.services.filter(
    (r) => r.outOfNetwork && !/emergency|ambulance|transportation|preventive/i.test(r.service) && !/^not covered/i.test(flat(r.inNetwork))
  );
  if (doc.payHeaders.length >= 2 && oonRows.length >= 3) {
    const notCov = oonRows.filter((r) => /^not covered/i.test(flat(r.outOfNetwork)));
    hasOON = notCov.length < oonRows.length * 0.9;
    field(
      'hasOutOfNetworkCoverage',
      'Covers out-of-network care',
      hasOON,
      `${notCov.length} of ${oonRows.length} non-emergency out-of-network cells say "Not covered"`,
      notCov.length <= oonRows.length * 0.25 || !hasOON ? 'high' : 'low',
      notCov.length && hasOON ? `Not covered out-of-network: ${notCov.map((r) => flat(r.service)).join('; ')}.` : undefined
    );
  } else if (doc.payHeaders.length === 1) {
    hasOON = false;
    field('hasOutOfNetworkCoverage', 'Covers out-of-network care', false, 'The table has no out-of-network column.', 'low');
  } else {
    review('hasOutOfNetworkCoverage', 'Covers out-of-network care', 'No out-of-network column found; assumed covered.');
  }

  // --- Informational SBC details (plan.sbc) --------------------------------------------------
  const sbc: SbcDetails = { otherRows };
  if (doc.payHeaders.length >= 1) {
    const oon: NonNullable<SbcDetails['outOfNetwork']> = { covered: hasOON };
    const er = doc.services.find((r) => /emergency room|emergency department|emergency care/i.test(r.service));
    if (er && flat(er.outOfNetwork)) oon.emergencyCovered = !/^not covered/i.test(flat(er.outOfNetwork));
    const dOon = dq ? outOfNetworkAmounts(dq.answer) : {};
    const oOon = oq ? outOfNetworkAmounts(oq.answer) : {};
    if (hasOON) {
      if (dOon.individual !== undefined) oon.deductibleIndividual = dOon.individual;
      if (dOon.family !== undefined) oon.deductibleFamily = dOon.family;
      if (oOon.individual !== undefined) oon.oopMaxIndividual = oOon.individual;
      if (oOon.family !== undefined) oon.oopMaxFamily = oOon.family;
      const rates = oonRows
        .filter((r) => !/^not covered/i.test(flat(r.outOfNetwork)))
        .map((r) => {
          const c = parseCell(r.outOfNetwork).clauses[0];
          return c && (c.kind === 'coinsurance' || c.kind === 'copayPlusCoinsurance') && c.rate !== undefined ? c.rate : NaN;
        })
        .filter((x) => !isNaN(x));
      const typical = mode(rates);
      if (typical !== undefined) oon.typicalCoinsurance = typical;
      const notCov = oonRows
        .filter((r) => /^not covered/i.test(flat(r.outOfNetwork)))
        .map((r) => (/drug|prescription|pharmacy|formulary/i.test(r.event + ' ' + r.service) ? 'prescription drugs' : sbcRowLabel(r.event, r.service).toLowerCase()));
      if (notCov.length) oon.note = `Not covered out-of-network: ${notCov.filter((x, i) => notCov.indexOf(x) === i).join(', ')}.`;
    }
    for (const k of Object.keys(oon) as (keyof typeof oon)[]) if (oon[k] === undefined) delete oon[k];
    sbc.outOfNetwork = oon;
  }
  if (notInOop) sbc.notInOopLimit = notInOop;
  if (pq) sbc.coveredBeforeDeductible = splitSbcList(pq.answer);
  if (doc.excluded.length) sbc.excludedServices = doc.excluded.slice();
  if (doc.otherCovered.length) sbc.otherCoveredServices = doc.otherCovered.slice();
  if (serviceLimits.length) sbc.limits = serviceLimits;
  const exs = examples.filter((e) => !isNaN(e.youPay) && !isNaN(e.totalCost)).map((e) => ({ key: e.key, youPay: e.youPay, totalCost: e.totalCost }));
  if (exs.length) sbc.examples = exs;
  if (!doc.excluded.length && doc.services.length) warnings.push('No "Services Your Plan Generally Does NOT Cover" list was found.');

  // --- Plan type and HSA (always a guess) --------------------------------------------------
  const name = meta.planName || 'Imported plan';
  const footerName = /plan name:\s*([^\n]+)/i.exec(doc.text);
  const nm = (name + ' ' + (meta.planType || '') + ' ' + (footerName ? footerName[1] : '')).toUpperCase();
  const referral = q(/referral/i);
  const needsReferral = referral ? /^yes/i.test(flat(referral.answer)) : false;
  const officeAfterDed = ['pcp', 'specialist'].every((k) => {
    const s = services[k as ServiceKey];
    return s.kind === 'coinsurance' || s.kind === 'copayAfterDeductible';
  });
  const rxAfterDed = (['rxGeneric', 'rxPreferred'] as ServiceKey[]).every((k) => {
    const s = services[k];
    return s.kind === 'coinsurance' || s.kind === 'copayAfterDeductible';
  });
  let type: PlanType;
  let typeWhy: string;
  if (/HDHP|\bHSA\b|HIGH DEDUCTIBLE|QUALIFIED HIGH|HDHPQ|\bCDHP\b/.test(nm)) {
    type = 'HDHP';
    typeWhy = `plan name "${name}" suggests a high-deductible plan`;
  } else if (/\bEPO\b|EXCLUSIVE PROVIDER/.test(nm)) {
    type = 'EPO';
    typeWhy = `plan name "${name}"`;
  } else if (/\bHMO\b/.test(nm)) {
    type = 'HMO';
    typeWhy = `plan name "${name}"`;
  } else if (/\bPOS\b|POINT OF SERVICE/.test(nm)) {
    type = 'POS';
    typeWhy = `plan name "${name}"`;
  } else if (/\bPPO\b|PREFERRED PROVIDER/.test(nm)) {
    type = 'PPO';
    typeWhy = `plan name "${name}"`;
  } else if (officeAfterDed && rxAfterDed) {
    type = 'HDHP';
    typeWhy = 'office visits and drugs are all subject to the deductible';
  } else if (!hasOON) {
    type = needsReferral ? 'HMO' : 'EPO';
    typeWhy = `no out-of-network coverage${needsReferral ? ' and specialist referrals required' : ''}`;
  } else {
    type = 'PPO';
    typeWhy = 'covers out-of-network care';
  }
  fields.push({ path: 'type', label: 'Plan type', value: type, sourceText: name, confidence: 'low', note: `Guess: ${typeWhy}.` });
  review('type', 'Plan type', `Guessed ${type}: ${typeWhy}. Confirm from your enrollment materials.`, name);
  const hsaEligible = type === 'HDHP';
  fields.push({ path: 'hsaEligible', label: 'HSA eligible', value: hsaEligible, sourceText: name, confidence: 'low', note: 'An SBC does not say whether a plan is HSA-qualified.' });
  review('hsaEligible', 'HSA eligible', `Guessed ${hsaEligible ? 'yes' : 'no'} from the plan type. An SBC does not state HSA eligibility.`);
  if (type === 'HDHP' && !officeAfterDed) warnings.push('Plan looks like an HDHP by name, but office visits are not subject to the deductible.');

  // --- Things an SBC never contains ------------------------------------------------------------
  const zeros = () => TIERS.reduce((acc, t) => ({ ...acc, [t]: 0 }), {} as Record<CoverageTier, number>);
  review('premiumPerPaycheck', 'Premium per paycheck', 'Not in an SBC — enter from your enrollment materials.');
  review('employerHSA', 'Employer HSA/HRA contribution', 'Not in an SBC — enter from your enrollment materials.');
  if (meta.planName) field('name', 'Plan name', name, meta.planName, 'high');
  else review('name', 'Plan name', 'No plan name found.');
  if (meta.insurer) field('insurer', 'Insurer', meta.insurer, meta.sponsor ?? meta.insurer, 'high');
  if (meta.network) field('network', 'Network', meta.network, meta.network, 'high');

  // --- Cross-checks against the coverage examples -------------------------------------------
  for (const ex of examples) {
    const parts = [ex.deductibles, ex.copayments, ex.coinsurance, ex.notCovered];
    if (parts.every((x) => !isNaN(x)) && !isNaN(ex.youPay)) {
      const sum = parts.reduce((a, b) => a + b, 0);
      if (Math.abs(sum - ex.youPay) > 1) warnings.push(`Coverage example "${ex.key}": parts add up to $${sum} but the SBC prints $${ex.youPay}; the example may have been read wrongly.`);
    }
    const p = ex.parameters;
    if (p && p.overallDeductible !== undefined && p.overallDeductible !== dedInd) {
      warnings.push(`Coverage example "${ex.key}" uses an overall deductible of $${p.overallDeductible}, but $${dedInd} was read from page 1.`);
    }
    if (p && p.specialist && ex.key === 'fracture') {
      const v = p.specialist;
      const cand = [services.specialist, tier1 ? tier1.specialist : undefined].filter(Boolean) as CostShare[];
      const ok = cand.some((s) =>
        /%$/.test(v)
          ? (s.kind === 'coinsurance' || s.kind === 'copayPlusCoinsurance') && Math.abs(s.rate * 100 - parseFloat(v)) < 0.5
          : (s.kind === 'copay' || s.kind === 'copayAfterDeductible') && s.amount === money(v)
      );
      if (!ok) warnings.push(`The coverage examples use a specialist cost of ${v}, which matches neither parsed specialist amount; check the specialist row.`);
    }
    if (!isNaN(ex.youPay) && oopInd > 0 && !isNaN(ex.notCovered) && ex.youPay - ex.notCovered > oopInd + 1) {
      warnings.push(`Coverage example "${ex.key}" has the person paying $${ex.youPay}, above the $${oopInd} out-of-pocket limit.`);
    }
  }
  if (!examples.length) warnings.push('No coverage examples found.');

  notes.unshift(
    `Imported from an SBC${meta.planName ? ` ("${meta.planName}"` : ''}${meta.coveragePeriod ? `, ${meta.coveragePeriod}` : ''}${meta.planName ? ')' : ''}. In-network costs only; review every field marked for review.`
  );

  const plan: PlanDoc = {
    id: slug(name),
    name,
    type,
    hsaEligible,
    ...(meta.insurer ? { insurer: meta.insurer } : {}),
    ...(meta.network ? { network: meta.network } : {}),
    hasOutOfNetworkCoverage: hasOON,
    deductibleIndividual: dedInd,
    deductibleFamily: dedFam,
    oopMaxIndividual: oopInd,
    oopMaxFamily: oopFam,
    familyAccumulation,
    premiumPerPaycheck: zeros(),
    // An SBC has no premiums: none is entered until the user types one (0 is a valid premium).
    premiumEntered: { employee: false, employeeSpouse: false, employeeChildren: false, family: false },
    // Deductibles and maximums that could not be read are not entered (never priced as $0).
    limitsEntered,
    employerHSA: zeros(),
    services,
    ...(tier1 ? { tier1 } : {}),
    mailOrder,
    ...(pre.preventiveRx ? { preventiveRxBeforeDeductible: true } : {}),
    ...(maternityBlock ? { maternity: maternityBlock } : {}),
    notes,
    sbc,
  };

  return { plan, fields, needsReview, unmatchedRows, examples, warnings, meta };
}
