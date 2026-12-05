// "What might happen" model. Users describe care patterns, never conditions:
//  - every person has everyday baseline risks (sick visits, urgent care, ER, hospital, surgery),
//    scaled by the expected-care level (4 levels; detailed estimate only);
//  - opt-in "care patterns" (blocks) add planned care that is certain every year and/or
//    chance or rate events with editable odds.
// `buildRisks` turns a household into `RiskEvent`s for the simulation; `effectivePeople` adds
// the blocks' planned care on top of each person's own planned-care inputs.

import { utilizationTableFor } from '../data/utilization';
import { addStays } from './calculator';
import type { CalcUsage } from './calculator';
import type { AgeBand, Household, Person, PersonBlock, PersonUsage, RiskLevel, Workspace } from './schema';
import type { SimRiskEvent as RiskEvent } from './simulation';
import { lookupCell } from './surveyTables';
import type { RateCell, UtilizationMeasureKey, UtilizationTable } from './surveyTables';

/** An event before it belongs to a person: `key` is unique within its block (or within the baseline). */
export interface EventTemplate {
  key: string;
  label: string;
  kind: 'chance' | 'rate';
  /** Percent chance per year ('chance') or average times per year ('rate'). */
  value: number;
  usage: Partial<PersonUsage>;
  /** Where the default odds come from (baseline events only); shown as a small marker. */
  source?: OddsSource;
  /** Chance events: the care starts in a month spread over the year, monthly fills only for the months left (`SimRiskEvent`). */
  startsDuringYear?: boolean;
}

/** 'survey': from the bundled MEPS utilization table; 'default': an unsourced default. */
export interface OddsSource {
  kind: 'survey' | 'default';
  /** Plain words, e.g. "2024 MEPS, privately insured adults 18-64" or "child figure used: too few infants". */
  note: string;
}

export interface RiskBlock {
  id: string;
  label: string;
  /** Care pattern in plain words (never a diagnosis). */
  description: string;
  appliesTo: AgeBand[];
  /** Certain care added every year. */
  planned?: Partial<PersonUsage>;
  events: EventTemplate[];
}

/** Detailed estimate: multipliers on the everyday odds (unsourced; 'veryHeavy' added with schema version 3). */
export const RISK_LEVEL_MULTIPLIER: Record<RiskLevel, number> = { light: 0.5, typical: 1, heavy: 2, veryHeavy: 3 };

export const RISK_LEVEL_LABELS: Record<RiskLevel, string> = { light: 'Light', typical: 'Typical', heavy: 'Heavy', veryHeavy: 'Very heavy' };

export const MAX_CHANCE = 95;

/** Most times a year a 'rate' event may happen on average (once a day); saved and typed odds are clamped to it. */
export const MAX_RATE_PER_YEAR = 365;

/** Scale baseline odds by a level; chances are capped at 95%. */
export function scaleOdds(kind: 'chance' | 'rate', value: number, level: RiskLevel): number {
  const scaled = value * RISK_LEVEL_MULTIPLIER[level];
  return kind === 'chance' ? Math.min(MAX_CHANCE, scaled) : scaled;
}

// ---------------------------------------------------------------------------
// Baseline (everyday) events
// ---------------------------------------------------------------------------

/**
 * Everyday odds come from the bundled MEPS utilization table (data/utilization/<year>.json,
 * privately insured people under 65, national figures, by age band: infant under 2, child 2-17,
 * adult 18-64):
 *   sick      in-person problem visits to a primary care doctor per person per year -> 'rate',
 *             priced as a primary care visit. (Doctor visits only: the survey gives no specialty
 *             for nurse practitioners and physician assistants, so counting them would include
 *             specialty-clinic nurse care and roughly double the rate.)
 *   er        emergency visits that did not end in an admission, per person per year -> 'rate'
 *             (the survey's ER payment covers the facility and doctor, tests included, so no
 *             separate test is added)
 *   hospital  hospital stays not related to childbirth per person per year -> 'rate' (repeat
 *             stays count; the share of people with a stay left out about a fifth of stays), with
 *             the median nights per stay from the stay-level table (the survey's stay payment
 *             includes scans done in hospital, so none is added)
 *   surgery   adults only: share with a hospital outpatient surgery -> 'chance' (%)
 * Where a band's cell is suppressed (too few cases or too uncertain; many infant cells), the
 * child figure is used and labelled; if that is missing too, the unsourced default below.
 * Urgent care has no survey figure (the survey has no urgent-care setting): unsourced default.
 */
const UNSOURCED: Record<'sick' | 'urgent' | 'er' | 'hospital', Record<AgeBand, number>> & { surgeryAdult: number; nights: number } = {
  sick: { adult: 0.5, child: 1, infant: 2 }, // unsourced default (only if the table lacks a figure)
  urgent: { adult: 0.3, child: 0.4, infant: 0.3 }, // unsourced default (always: no survey figure)
  er: { adult: 0.45, child: 0.41, infant: 0.99 }, // unsourced default (only if the table lacks a figure)
  hospital: { adult: 0.04, child: 0.02, infant: 0.04 }, // unsourced default, stays per person (only if the table lacks a figure)
  surgeryAdult: 4, // unsourced default, percent (only if the table lacks a figure)
  nights: 3, // unsourced default (only if the table lacks a figure)
};

const BAND_WORDS: Record<AgeBand, string> = { adult: 'adults 18-64', child: 'children 2-17', infant: 'infants under 2' };

/** A national survey figure for a band, falling back to the child band for infants. */
export function surveyRate(
  table: UtilizationTable,
  measure: UtilizationMeasureKey,
  ageBand: AgeBand
): { value: number; source: OddsSource } | null {
  const own = lookupCell<RateCell>(table.bands[ageBand]?.[measure], null);
  const prefix = `${table.dataYear} MEPS survey, privately insured ${BAND_WORDS[ageBand]}`;
  if (own) return { value: own.cell.estimate, source: { kind: 'survey', note: `${prefix} (${own.cell.n.toLocaleString('en-US')} people)` } };
  if (ageBand === 'infant') {
    const child = lookupCell<RateCell>(table.bands.child?.[measure], null);
    if (child) {
      return {
        value: child.cell.estimate,
        source: { kind: 'survey', note: `${table.dataYear} MEPS survey: the figure for children 2-17 is used because too few infants were surveyed for a reliable estimate` },
      };
    }
  }
  return null;
}

const round = (v: number, dp: number) => Math.round(v * 10 ** dp) / 10 ** dp;
const DEFAULT_NOTE = 'Unsourced default, not from a survey';

/** Everyday risks every covered person has, before the expected-care scaling. */
export function baselineEvents(ageBand: AgeBand, table: UtilizationTable = utilizationTableFor()): EventTemplate[] {
  const pick = (measure: UtilizationMeasureKey, fallback: number, scale = 1, dp = 4) => {
    const r = surveyRate(table, measure, ageBand);
    return r ? { value: round(r.value * scale, dp), source: r.source } : { value: fallback, source: { kind: 'default' as const, note: DEFAULT_NOTE } };
  };
  const nightsCell = table.stays?.nightsPerNonChildbirthStay;
  const nights = nightsCell && !('suppressed' in nightsCell) && nightsCell.median ? Math.round(nightsCell.median) : UNSOURCED.nights;
  const sick = pick('pcpSickVisitsDoctor', UNSOURCED.sick[ageBand], 1, 5);
  const er = pick('erVisitsNotAdmitted', UNSOURCED.er[ageBand], 1, 5);
  const hospital = pick('staysNonChildbirth', UNSOURCED.hospital[ageBand], 1, 5);
  const events: EventTemplate[] = [
    { key: 'sick', label: 'Sick visit to the doctor', kind: 'rate', value: sick.value, usage: { pcpVisits: 1 }, source: sick.source },
    { key: 'urgent', label: 'Urgent care visit', kind: 'rate', value: UNSOURCED.urgent[ageBand], usage: { urgentCareVisits: 1 }, source: { kind: 'default', note: `${DEFAULT_NOTE} (the survey has no urgent-care setting)` } },
    {
      key: 'er',
      label: 'Injury or illness: ER visit, not admitted',
      kind: 'rate',
      value: er.value,
      usage: { emergencyRoomVisits: 1 },
      source: er.source,
    },
    {
      key: 'hospital',
      // The two specialist visits are follow-up visits after the stay (priced as specialist visits).
      label: `Unplanned hospital stay (${nights} night${nights === 1 ? '' : 's'}) with 2 follow-up visits`,
      kind: 'rate',
      value: hospital.value,
      usage: { hospitalStays: 1, hospitalDaysPerStay: nights, specialistVisits: 2 },
      source: hospital.source,
    },
  ];
  if (ageBand === 'adult') {
    const surgery = pick('shareWithOutpatientSurgery', UNSOURCED.surgeryAdult, 100, 3);
    events.push({
      key: 'surgery',
      label: 'Outpatient surgery with follow-ups',
      kind: 'chance',
      value: surgery.value,
      usage: { outpatientSurgeries: 1, specialistVisits: 2 },
      source: surgery.source,
    });
  }
  return events;
}

// ---------------------------------------------------------------------------
// Catalog of care-pattern blocks (all odds are unsourced defaults, editable per person)
// ---------------------------------------------------------------------------

const ADULT_CHILD: AgeBand[] = ['adult', 'child'];
const ALL_AGES: AgeBand[] = ['adult', 'child', 'infant'];

export const RISK_BLOCKS: readonly RiskBlock[] = [
  {
    id: 'specialist-followups',
    label: 'Regular specialist follow-ups',
    description: 'Sees a specialist a few times a year, with lab work.',
    appliesTo: ADULT_CHILD,
    planned: { specialistVisits: 3, labXrayCount: 4 },
    events: [],
  },
  {
    id: 'lab-monitoring',
    label: 'Frequent lab monitoring',
    description: 'Blood work or other lab tests every other month.',
    appliesTo: ADULT_CHILD,
    planned: { labXrayCount: 6 },
    events: [],
  },
  {
    id: 'monthly-generic',
    label: 'Monthly generic prescription',
    description: 'One generic drug filled every month.',
    appliesTo: ADULT_CHILD,
    planned: { genericRxPerMonth: 1 },
    events: [],
  },
  {
    id: 'monthly-brand',
    label: 'Monthly brand-name prescription',
    description: 'One preferred brand-name drug filled every month.',
    appliesTo: ADULT_CHILD,
    planned: { preferredRxPerMonth: 1 },
    events: [],
  },
  {
    id: 'might-start-specialty',
    label: 'Might start a specialty drug',
    description: 'A chance of starting a high-cost specialty drug that would be filled every month for the rest of the year.',
    appliesTo: ADULT_CHILD,
    // Not with "On a specialty drug now": that one wins (`EXCLUSIVE_BLOCKS`).
    events: [
      {
        key: 'start',
        label: 'Starts a specialty drug this year',
        kind: 'chance',
        value: 10,
        // Start month spread evenly over the year: 12 down to 1 monthly fills, 6.5 on average.
        usage: { specialtyRxPerMonth: 1, specialistVisits: 3 },
        startsDuringYear: true,
      },
    ],
  },
  {
    id: 'on-specialty-now',
    label: 'On a specialty drug now',
    description: 'Fills a high-cost specialty drug every month, with specialist visits and labs.',
    appliesTo: ADULT_CHILD,
    planned: { specialtyRxPerMonth: 1, specialistVisits: 4, labXrayCount: 4 },
    events: [],
  },
  {
    id: 'recurring-er',
    label: 'Recurring ER visits for flare-ups or fevers',
    description: 'Sudden episodes that have sent this person to the emergency room more than once in a year.',
    appliesTo: ALL_AGES,
    events: [{ key: 'visits', label: 'ER visit for a flare-up or fever', kind: 'rate', value: 2, usage: { emergencyRoomVisits: 1 } }],
  },
  {
    id: 'hospital-admission',
    label: 'Higher chance of a hospital admission',
    description: 'A real chance of a short hospital stay this year (3 days).',
    appliesTo: ALL_AGES,
    events: [
      {
        key: 'admission',
        label: 'Admitted to the hospital for 3 days',
        kind: 'chance',
        value: 15,
        usage: { hospitalStays: 1, hospitalDaysPerStay: 3, specialistVisits: 1 },
      },
    ],
  },
  {
    id: 'planned-surgery',
    label: 'Planned outpatient surgery',
    description: 'A same-day procedure already scheduled this year, with follow-up visits.',
    appliesTo: ADULT_CHILD,
    planned: { outpatientSurgeries: 1, specialistVisits: 2 },
    events: [],
  },
  {
    id: 'planned-hospital-stay',
    label: 'Planned hospital stay',
    description: 'One overnight stay (3 days) already expected this year.',
    appliesTo: ALL_AGES,
    planned: { hospitalStays: 1, hospitalDaysPerStay: 3 },
    events: [],
  },
  {
    id: 'weekly-therapy',
    label: 'Weekly therapy',
    description: 'A therapy or counseling session every week (48 a year).',
    appliesTo: ADULT_CHILD,
    planned: { mentalHealthVisits: 48 },
    events: [],
  },
  {
    id: 'pt-course',
    label: 'Physical therapy course',
    description: 'A course of 12 physical therapy visits.',
    appliesTo: ADULT_CHILD,
    planned: { physicalTherapyVisits: 12 },
    events: [],
  },
  {
    id: 'diagnostic-test',
    label: 'One-off diagnostic test this year (ultrasound/echo)',
    description: 'A chance of one ultrasound or echocardiogram.',
    appliesTo: ALL_AGES,
    events: [{ key: 'test', label: 'Ultrasound or echo this year', kind: 'chance', value: 25, usage: { echoCount: 1 } }],
  },
  {
    id: 'mri-ct',
    label: 'MRI or CT likely',
    description: 'Decent odds of an MRI or CT scan this year.',
    appliesTo: ADULT_CHILD,
    events: [{ key: 'scan', label: 'MRI or CT scan', kind: 'chance', value: 50, usage: { imagingCount: 1 } }],
  },
  {
    id: 'frequent-sick',
    label: 'Many extra sick visits',
    description: 'Frequent trips to the doctor for colds, infections and the like, on top of the everyday ones.',
    appliesTo: ALL_AGES,
    events: [{ key: 'visits', label: 'Extra sick visit to the doctor', kind: 'rate', value: 3, usage: { pcpVisits: 1 } }],
  },
];

export const blockById = (id: string): RiskBlock | undefined => RISK_BLOCKS.find((b) => b.id === id);

export const blocksForAge = (ageBand: AgeBand): RiskBlock[] => RISK_BLOCKS.filter((b) => b.appliesTo.includes(ageBand));

/**
 * Blocks that cannot apply together: key = the block that wins, values = the blocks it replaces.
 * Someone already on a specialty drug cannot also "start" one (that would count 24 fills a year).
 */
export const EXCLUSIVE_BLOCKS: Readonly<Record<string, readonly string[]>> = {
  'on-specialty-now': ['might-start-specialty'],
};

/** The blocks that cannot be selected together with `blockId` (either direction). */
export function conflictingBlocks(blockId: string): string[] {
  const out = new Set<string>(EXCLUSIVE_BLOCKS[blockId] ?? []);
  for (const [winner, losers] of Object.entries(EXCLUSIVE_BLOCKS)) if (losers.includes(blockId)) out.add(winner);
  return Array.from(out);
}

/** A person's block selection with `blockId` ticked or unticked; ticking one unticks the blocks it cannot go with. */
export function toggleBlockSelection(blocks: readonly PersonBlock[], blockId: string, on: boolean): PersonBlock[] {
  if (!on) return blocks.filter((b) => b.blockId !== blockId);
  const conflicts = conflictingBlocks(blockId);
  const kept = blocks.filter((b) => !conflicts.includes(b.blockId));
  return kept.some((b) => b.blockId === blockId) ? kept : [...kept, { blockId }];
}

/**
 * The person's selected blocks that exist and apply to their age band, once each, in selection
 * order. A block replaced by another selected, applicable block (`EXCLUSIVE_BLOCKS`) is left out.
 */
export function activeBlocks(person: Person): { block: RiskBlock; odds: Record<string, number> }[] {
  const seen = new Set<string>();
  const out: { block: RiskBlock; odds: Record<string, number> }[] = [];
  const applicable = new Set((person.blocks ?? []).filter((s) => blockById(s.blockId)?.appliesTo.includes(person.ageBand)).map((s) => s.blockId));
  const replaced = new Set(Array.from(applicable).flatMap((id) => EXCLUSIVE_BLOCKS[id] ?? []));
  for (const sel of person.blocks ?? []) {
    const block = blockById(sel.blockId);
    if (!block || seen.has(block.id) || !block.appliesTo.includes(person.ageBand) || replaced.has(block.id)) continue;
    seen.add(block.id);
    out.push({ block, odds: sel.odds ?? {} });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Building the events and planned care for people
// ---------------------------------------------------------------------------

/** Stable id of an event: `${personId}:${blockId or "base"}:${eventKey}`. */
export const eventId = (personId: string, blockId: string | 'base', key: string): string => `${personId}:${blockId}:${key}`;

/** One event in effect for a person, with where it came from (for display and editing). */
export interface PersonEvent {
  event: RiskEvent;
  source: 'baseline' | 'block';
  blockId?: string;
  /** Key used in `Person.baselineOdds` / a block's `odds`. */
  key: string;
  /** The template's default odds, before level scaling or overrides. */
  defaultValue: number;
  overridden: boolean;
  /** Baseline events: where the default odds come from. */
  oddsSource?: OddsSource;
}

/** Every baseline and block event in effect for one person. */
export function personEvents(person: Person): PersonEvent[] {
  const level: RiskLevel = person.riskLevel ?? 'typical';
  const out: PersonEvent[] = [];
  for (const t of baselineEvents(person.ageBand)) {
    const override = person.baselineOdds?.[t.key];
    const value = override !== undefined ? override : scaleOdds(t.kind, t.value, level);
    out.push({
      event: { id: eventId(person.id, 'base', t.key), personId: person.id, label: t.label, kind: t.kind, value, usage: t.usage },
      source: 'baseline',
      key: t.key,
      defaultValue: t.value,
      overridden: override !== undefined,
      oddsSource: t.source,
    });
  }
  for (const { block, odds } of activeBlocks(person)) {
    for (const t of block.events) {
      const override = odds[t.key];
      out.push({
        event: {
          id: eventId(person.id, block.id, t.key),
          personId: person.id,
          label: t.label,
          kind: t.kind,
          value: override !== undefined ? override : t.value,
          usage: t.usage,
          ...(t.startsDuringYear ? { startsDuringYear: true } : {}),
        },
        source: 'block',
        blockId: block.id,
        key: t.key,
        defaultValue: t.value,
        overridden: override !== undefined,
      });
    }
  }
  return out;
}

/** Baseline (scaled by risk level) plus selected blocks' events for every covered person. */
export function buildRisks(household: Household): RiskEvent[] {
  return household.people.flatMap((p) => personEvents(p).map((e) => e.event));
}

/**
 * Add `extra` onto a base usage: counts add, pregnancy ORs, hospital stays keep their own lengths
 * (`addStays`: the in-memory per-stay list, the average in `hospitalDaysPerStay`). Returns a new object.
 */
export function mergeUsage(base: CalcUsage, extra: Partial<CalcUsage>): CalcUsage {
  const out: CalcUsage = { ...base };
  addStays(out, extra);
  for (const [key, value] of Object.entries(extra) as [keyof PersonUsage, PersonUsage[keyof PersonUsage]][]) {
    if (key === 'pregnancy') {
      if (value === true) out.pregnancy = true;
    } else if (key === 'hospitalDaysPerStay' || key === 'hospitalStays') {
      // Handled by `addStays`.
    } else if (typeof value === 'number') {
      (out[key] as number) += value;
    }
  }
  return out;
}

/** Certain care from the person's selected blocks, summed across blocks (never touches `person.usage`). */
export function plannedFromBlocks(person: Person): Partial<CalcUsage> {
  const total: Partial<CalcUsage> = {};
  for (const { block } of activeBlocks(person)) {
    const planned = block.planned ?? {};
    for (const [key, value] of Object.entries(planned) as [keyof PersonUsage, number | boolean][]) {
      if (typeof value !== 'number' || key === 'hospitalDaysPerStay' || key === 'hospitalStays') continue;
      (total[key] as number) = ((total[key] as number | undefined) ?? 0) + value;
    }
    if ((planned.hospitalStays ?? 0) > 0) {
      // Each block's stays keep their own length (`addStays`).
      // `addStays` reads only the stay fields.
      const stays = { hospitalStays: total.hospitalStays ?? 0, hospitalDaysPerStay: total.hospitalDaysPerStay ?? 0, ...(total.stayNights ? { stayNights: total.stayNights } : {}) } as CalcUsage;
      addStays(stays, planned);
      total.hospitalStays = stays.hospitalStays;
      total.hospitalDaysPerStay = stays.hospitalDaysPerStay;
      if (stays.stayNights) total.stayNights = stays.stayNights;
      else delete total.stayNights;
    }
  }
  return total;
}

/** People with their blocks' planned care merged on top of their own inputs (copies; the stored usage is untouched). */
export function effectivePeople(household: Household): Person[] {
  return household.people.map((p) => ({ ...p, usage: mergeUsage(p.usage, plannedFromBlocks(p)) }));
}

/** All risk events the simulation uses: generated ones plus the workspace's custom extras. */
export function allRisks(ws: Pick<Workspace, 'household' | 'risks'>): RiskEvent[] {
  return [...buildRisks(ws.household), ...ws.risks];
}

// ---------------------------------------------------------------------------
// Display helpers
// ---------------------------------------------------------------------------

const PLANNED_LABELS: Partial<Record<keyof PersonUsage, [string, string]>> = {
  pcpVisits: ['primary care visit', 'primary care visits'],
  specialistVisits: ['specialist visit', 'specialist visits'],
  telehealthVisits: ['telehealth visit', 'telehealth visits'],
  urgentCareVisits: ['urgent care visit', 'urgent care visits'],
  emergencyRoomVisits: ['ER visit', 'ER visits'],
  hospitalStays: ['hospital stay', 'hospital stays'],
  outpatientSurgeries: ['outpatient surgery', 'outpatient surgeries'],
  mentalHealthVisits: ['therapy visit', 'therapy visits'],
  physicalTherapyVisits: ['physical therapy visit', 'physical therapy visits'],
  chiroAcupunctureVisits: ['chiropractic/acupuncture visit', 'chiropractic/acupuncture visits'],
  labXrayCount: ['lab test or X-ray', 'lab tests or X-rays'],
  echoCount: ['ultrasound/echo', 'ultrasounds/echos'],
  imagingCount: ['MRI/CT scan', 'MRI/CT scans'],
  genericRxPerMonth: ['generic fill a month', 'generic fills a month'],
  preferredRxPerMonth: ['brand fill a month', 'brand fills a month'],
  nonPreferredRxPerMonth: ['non-preferred brand fill a month', 'non-preferred brand fills a month'],
  specialtyRxPerMonth: ['specialty fill a month', 'specialty fills a month'],
};

/** "3 specialist visits, 4 lab tests or X-rays" */
export function describeUsage(usage: Partial<PersonUsage>): string {
  const parts: string[] = [];
  for (const [key, labels] of Object.entries(PLANNED_LABELS) as [keyof PersonUsage, [string, string]][]) {
    const n = usage[key];
    if (typeof n === 'number' && n > 0) parts.push(`${n} ${n === 1 ? labels[0] : labels[1]}`);
  }
  return parts.join(', ');
}
