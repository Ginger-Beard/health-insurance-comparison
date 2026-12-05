// Content of the "About this estimate" section, built from the loaded plans and settings.
// Pure functions only (no React), so every sentence can be unit-tested in test-scenarios.ts.
//
// Sources:
//  - each plan's own rules (familyAccumulation, hasOutOfNetworkCoverage, hsaEligible);
//  - `plan.sbc`, the informational block the SBC importer fills from the plan's Summary of
//    Benefits and Coverage (out-of-network terms, rows the calculator does not price,
//    exclusions, visit caps, coverage examples);
//  - the tax settings and the bundled tax data.
// Nothing here names an employer or insurer: plan names come from the data.

import { NEWBORN_DEFAULTS } from './defaults';
import { trendPercent } from './trend';
import type { TrendSummary } from './trend';
import { effectiveRatePercents } from './calculator';
import type { PriceBook } from './priceBasis';
import type { EstimateMode, PlanDoc, PriceAssumptions, PriceLevel, SbcExampleKey, SbcRow, ServiceKey, TaxOptions } from './schema';
import { populationNetworkKeys } from './populationSim';
import { priceTableFor } from '../data/prices';
import type { CensusRegion } from './surveyTables';
import { PRICE_KEYS, SERVICE_KEYS } from './schema';
import { asksOwnWages, socialSecurityWages, stateEntry, stateTreatment, taxData, taxDataFor } from './tax';

// ---------------------------------------------------------------------------
// Small text helpers
// ---------------------------------------------------------------------------

/** "A", "A and B", "A, B and C". */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** "a, b or c". */
const joinOr = (items: string[]): string => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}`);

const dollars = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

/** 22 -> "22%", 7.65 -> "7.65%", 4.4 -> "4.4%". */
export function pct(percent: number): string {
  return `${Number(percent.toFixed(2))}%`;
}

const capFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** Lower-case the first letter unless the word looks like an acronym ("MRI", "U.S."). */
const lowerFirst = (s: string) => (/^[A-Z][A-Z.]/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1));
const noEndStop = (s: string) => s.replace(/\.\s*$/, '');

/** Key for comparing list items worded slightly differently across documents. */
export function itemKey(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/\bcertain\s+/g, '')
    .replace(/\b(?:this|the) plan\b/g, 'plan')
    .replace(/\bbalance[- ]bill(?:ed|ing)\b/g, 'balance billing')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export const SERVICE_SHORT_LABELS: Record<ServiceKey, string> = {
  pcp: 'Primary care visits',
  specialist: 'Specialist visits',
  telehealth: 'Telehealth visits',
  urgentCare: 'Urgent care',
  emergencyRoom: 'Emergency room',
  inpatient: 'Hospital stays',
  outpatientSurgery: 'Outpatient surgery',
  mentalHealth: 'Mental health visits',
  physicalTherapy: 'Physical therapy and rehabilitation',
  chiroAcupuncture: 'Chiropractic / acupuncture',
  labXray: 'Lab work and X-rays',
  echo: 'Echocardiograms / ultrasounds',
  imaging: 'Imaging (CT/PET/MRI)',
  rxGeneric: 'Generic drugs',
  rxPreferred: 'Preferred brand drugs',
  rxNonPreferred: 'Non-preferred brand drugs',
  rxSpecialty: 'Specialty drugs',
};

export const SBC_EXAMPLE_LABELS: Record<SbcExampleKey, string> = {
  baby: 'Having a baby',
  diabetes: 'Managing diabetes',
  fracture: 'Simple fracture',
};

/** Plans with identical text grouped together, in first-seen order. */
function groupByText<T>(items: readonly T[], name: (t: T) => string, text: (t: T) => string): { names: string[]; text: string }[] {
  const out: { names: string[]; text: string }[] = [];
  for (const it of items) {
    const t = text(it);
    const g = out.find((x) => x.text === t);
    if (g) g.names.push(name(it));
    else out.push({ names: [name(it)], text: t });
  }
  return out;
}

/** "Every plan" when a line covers every loaded plan (and there is more than one), else the names. */
function whoLabel(names: readonly string[], allPlans: readonly PlanDoc[]): string {
  return allPlans.length > 1 && names.length === allPlans.length ? 'Every plan' : joinNames(names);
}

// ---------------------------------------------------------------------------
// Method notes
// ---------------------------------------------------------------------------

const EMBEDDED_WHY = 'each person has their own deductible and out-of-pocket limit inside the family ones';
const AGGREGATE_WHY = 'the whole family deductible must be met before the plan pays for anyone';

/**
 * One sentence on embedded vs aggregate family deductibles. With an aggregate plan and
 * `perPersonCap` (the ACA self-only limit, `taxLimitsFor(planYear).acaMaxOopSelfOnly`) a second
 * sentence says no one person pays more than it.
 */
export function familyStyleText(plans: readonly PlanDoc[], perPersonCap?: { amount: number; year: number } | null): string {
  if (!plans.length) return '';
  const base = familyStyleBase(plans);
  const anyAggregate = plans.some((p) => p.familyAccumulation === 'aggregate');
  return anyAggregate && perPersonCap
    ? `${base} Even then, no one person pays more than ${dollars(perPersonCap.amount)} a year, the federal limit for ${perPersonCap.year}.`
    : base;
}

function familyStyleBase(plans: readonly PlanDoc[]): string {
  const embedded = plans.filter((p) => p.familyAccumulation === 'embedded').map((p) => p.name);
  const aggregate = plans.filter((p) => p.familyAccumulation === 'aggregate').map((p) => p.name);
  if (!aggregate.length) {
    return plans.length === 1
      ? `Family coverage on ${embedded[0]} is embedded: ${EMBEDDED_WHY}.`
      : `Family coverage is embedded on every plan: ${EMBEDDED_WHY}.`;
  }
  if (!embedded.length) {
    return plans.length === 1
      ? `Family coverage on ${aggregate[0]} is aggregate: ${AGGREGATE_WHY}.`
      : `Family coverage is aggregate on every plan: ${AGGREGATE_WHY}.`;
  }
  return `Family coverage is embedded on ${joinNames(embedded)} (${EMBEDDED_WHY}) and aggregate on ${joinNames(aggregate)} (the whole family deductible must be met first).`;
}

const FILING_LABELS: Record<TaxOptions['filingStatus'], string> = {
  single: 'single',
  marriedJoint: 'married filing jointly',
  headOfHousehold: 'head of household',
};

/**
 * Sentences describing how taxes are counted, or null when tax savings are off. `ownHsaAnnual`: your
 * own HSA contribution as priced (`workspaceHsa(ws, plan).ownAnnual` in lib/comparison.ts, which
 * resolves the HSA choice); without it, 0 for the 'none' choice and the typed amount otherwise.
 */
export function taxText(tax: TaxOptions, plans: readonly PlanDoc[], planYear?: number, people?: number, ownHsaAnnual?: number): string[] | null {
  if (!tax.enabled) return null;
  const out: string[] = [];
  const hsaPlans = plans.filter((p) => p.hsaEligible).map((p) => p.name);
  const fsaPlans = plans.filter((p) => !p.hsaEligible).map((p) => p.name);
  const ownHsa = ownHsaAnnual ?? (tax.hsaChoice === 'none' ? 0 : Math.max(0, tax.hsaContribution));
  const hsa = hsaPlans.length > 0 && ownHsa > 0;
  const fsa = fsaPlans.length > 0 && tax.fsaContribution > 0;
  const what = joinNames(['premiums', ...(hsa ? ['your HSA contribution'] : []), ...(fsa ? ['your FSA election'] : [])]);
  const r = effectiveRatePercents(tax, planYear, people);
  const local = r.local > 0 ? `a ${pct(r.local)} local income tax as you entered it` : 'no local income tax';

  if (tax.mode === 'estimate') {
    const stateName = tax.state ? taxData.states.find((s) => s.code === tax.state)?.name ?? tax.state : null;
    const own = stateName && tax.useEnteredStateRate;
    out.push(
      `Tax savings on ${what} are worked out exactly for a ${dollars(tax.income)} household income (${FILING_LABELS[tax.filingStatus]}, ${
        stateName ?? 'no state selected'
      }): the tax on that income minus the tax on it less the pre-tax amounts, using the full federal ${own ? 'schedule' : stateName ? `and ${stateName} schedules` : 'schedule'}, so an amount that crosses a bracket edge is taxed at both rates. At that income the top rates are federal ${pct(r.federal)}, state ${pct(r.state)}, Social Security and Medicare ${pct(r.payroll)}.`
    );
    const base = (planYear === undefined ? taxData.raw : taxDataFor(planYear).data).payroll.socialSecurityWageBase;
    const ssWages = socialSecurityWages({ income: tax.income, filingStatus: tax.filingStatus, planYear, ownWages: tax.ownWages });
    const ownPay = tax.ownWages !== undefined && asksOwnWages(tax.filingStatus, tax.income, planYear);
    out.push(
      ownPay
        ? `Social Security tax is worked out on your own pay of ${dollars(ssWages)}, ${ssWages >= base ? `at or above the ${dollars(base)} wage base, so the deductions from your paycheck save no Social Security tax` : `below the ${dollars(base)} wage base, so the deductions from your paycheck also save Social Security tax (only on the part below the wage base when they cross it)`}; income tax and Medicare use the household income.`
        : tax.income >= base
        ? `Treated as one earner's wages, that income is at or above the ${dollars(base)} Social Security wage base, so only Medicare tax is saved on pre-tax deductions.`
        : `Treated as one earner's wages, that income is below the ${dollars(base)} Social Security wage base, so pre-tax deductions also save Social Security tax (only on the part below the wage base when they cross it).`
    );
    out.push(`Assumed: the income is one earner's wages; no tax credits or itemized deductions; phase-outs of state deductions and exemptions are ignored; ${local}.`);
    if (stateName) {
      const t = stateTreatment(tax.state, planYear, tax.filingStatus);
      if (own) out.push(`For ${stateName} the state part uses the ${pct(tax.stateRate)} rate you entered (flat), not the bundled figures.`);
      if (!t.hsaDeductible && hsaPlans.length) out.push(`${stateName} taxes HSA contributions, so the state part of the saving is not applied to them.`);
      if (!t.premiumsPreTax) out.push(`${stateName} doesn't treat payroll-deducted premiums as pre-tax, so the state part of the saving is not applied to premiums.`);
      if (!t.fsaPreTax && fsaPlans.length) out.push(`${stateName} taxes healthcare FSA elections, so the state part of the saving is not applied to them.`);
      const assumed = [
        ...(t.premiumsAssumed ? ['payroll-deducted premiums'] : []),
        ...(t.hsaAssumed && hsaPlans.length ? ['HSA contributions'] : []),
        ...(t.fsaAssumed && fsaPlans.length ? ['FSA elections'] : []),
      ];
      if (assumed.length) out.push(`${stateName}'s treatment of ${joinNames(assumed)} is assumed (not confirmed from the state).`);
      const figures = [...(t.unconfirmed.includes('rates') ? ['tax rates'] : []), ...(t.unconfirmed.includes('standardDeduction') ? ['deduction'] : [])];
      if (figures.length && !own) out.push(`${stateName}'s ${joinNames(figures)} ${figures.length > 1 || figures[0] === 'tax rates' ? 'are' : 'is'} not confirmed from the state's own publication.`);
      // Head-of-household filers where the data has no head-of-household figure (lib/tax.ts headOfHouseholdUnconfirmed).
      const hohFigures = [...(t.headOfHouseholdUnconfirmed.includes('rates') ? ['tax rates'] : []), ...(t.headOfHouseholdUnconfirmed.includes('standardDeduction') ? ['deduction'] : [])];
      if (hohFigures.length && !own) {
        const uses = stateEntry(tax.state, planYear)?.headOfHouseholdUses === 'marriedJoint' ? 'joint' : 'single-filer';
        out.push(`For head of household, ${stateName}'s ${uses} ${joinNames(hohFigures)} ${hohFigures.length > 1 || hohFigures[0] === 'tax rates' ? 'are' : 'is'} used; not confirmed from the state's own publication for head of household.`);
      }
    }
  } else {
    out.push(
      `Tax savings on ${what} use the rates you entered: federal ${pct(r.federal)}, state ${pct(r.state)}, payroll ${pct(r.payroll)}${r.local > 0 ? `, local ${pct(r.local)}` : ''}.`
    );
    out.push(`Payroll tax is whatever you entered; the Social Security wage base is not checked.`);
  }
  if (r.local > 0) out.push('The local rate is applied to premiums, HSA contributions and FSA elections alike; some local taxes do not exempt these amounts.');
  if (hsa) {
    out.push(
      `On ${joinNames(hsaPlans)}, your own ${dollars(ownHsa)} HSA contribution (assumed to go through payroll) is counted only for the tax it saves: the money stays yours, so it isn't a cost.`
    );
  }
  if (fsa) {
    out.push(`On ${joinNames(fsaPlans)}, your ${dollars(tax.fsaContribution)} FSA election saves tax too; any part not spent on care is counted as forfeited.`);
  }
  return out;
}

// ---------------------------------------------------------------------------
// "Not included in these totals"
// ---------------------------------------------------------------------------

export interface AboutItem {
  /** Bold lead-in, e.g. a service name. */
  label?: string;
  lines: string[];
}

export interface AboutGroup {
  id: 'outOfNetwork' | 'services' | 'oopLimit' | 'limits' | 'excluded' | 'otherCovered' | 'dentalVision' | 'noSbc';
  title: string;
  /** Number shown next to the collapsed title. */
  count: number;
  items: AboutItem[];
}

const pair = (ind: number, fam?: number) => (fam !== undefined ? `${dollars(ind)} individual / ${dollars(fam)} family` : `${dollars(ind)} individual`);

/** What a plan's SBC (or, without one, its own rules) says about out-of-network care. */
export function outOfNetworkText(plan: PlanDoc): string {
  const o = plan.sbc?.outOfNetwork;
  if (!o) {
    return plan.hasOutOfNetworkCoverage ? 'Covered at a higher cost share (no SBC details loaded)' : 'Not covered except emergencies';
  }
  if (!o.covered) return o.emergencyCovered === false ? 'Not covered' : 'Not covered except emergencies';
  let t = o.typicalCoinsurance !== undefined ? `Usually ${pct(o.typicalCoinsurance * 100)} coinsurance` : 'Covered at a higher cost share';
  if (o.deductibleIndividual !== undefined) t += ` after a separate ${pair(o.deductibleIndividual, o.deductibleFamily)} deductible`;
  if (o.oopMaxIndividual !== undefined) t += `; out-of-pocket limit ${pair(o.oopMaxIndividual, o.oopMaxFamily)}`;
  t += '.';
  if (o.emergencyCovered === false) t += ' Emergencies are not covered out-of-network.';
  if (o.note) t += ` ${o.note}`;
  return t;
}

const DENTAL_VISION = /^children's (?:eye exam|glasses|dental check-up)$/i;

/** Preferred order for unmodeled rows; anything else follows in the order first seen. */
const ROW_ORDER = [
  'Durable medical equipment',
  'Home health care',
  'Ambulance (emergency transportation)',
  'Skilled nursing care',
  'Hospice services',
  'Habilitation services',
];

const rowText = (r: SbcRow) => (r.limits ? `${r.inNetwork} (${lowerFirst(noEndStop(r.limits))})` : r.inNetwork);

/** Lines for one row label across the plans that have SBC details. */
function rowLines(label: string, sbcPlans: readonly PlanDoc[], allPlans: readonly PlanDoc[]): string[] {
  const entries = sbcPlans.map((p) => ({ p, row: p.sbc!.otherRows.find((r) => r.label === label) }));
  const groups = groupByText(
    entries,
    (e) => e.p.name,
    (e) => (e.row ? rowText(e.row) : 'Not listed on its SBC')
  );
  return groups.map((g) => `${whoLabel(g.names, allPlans)}: ${g.text}`);
}

/**
 * Items shared by every plan listed once, then what differs. `verb` is the singular verb
 * used for the differences ("excludes" -> "Plan A also excludes: ...", "Plans A and B also exclude: ...").
 */
function sharedAndDifferent(
  plans: readonly PlanDoc[],
  allPlans: readonly PlanDoc[],
  list: (p: PlanDoc) => string[] | undefined,
  verb: { one: string; many: string }
): { lines: string[]; distinct: number } {
  const withList = plans.filter((p) => list(p));
  if (!withList.length) return { lines: [], distinct: 0 };
  const display = new Map<string, string>();
  const keysOf = (p: PlanDoc) => {
    const keys: string[] = [];
    for (const item of list(p)!) {
      const k = itemKey(item);
      if (!k || keys.indexOf(k) >= 0) continue;
      keys.push(k);
      if (!display.has(k)) display.set(k, item);
    }
    return keys;
  };
  const perPlan = withList.map((p) => ({ p, keys: keysOf(p) }));
  const order = Array.from(display.keys());
  const shared = order.filter((k) => perPlan.every((x) => x.keys.indexOf(k) >= 0));
  const text = (keys: string[]) => keys.map((k) => lowerFirst(display.get(k)!)).join(', ');
  const lines: string[] = [];
  if (shared.length) lines.push(`${whoLabel(withList.map((p) => p.name), allPlans)}: ${text(shared)}`);
  // Group the remaining items by which plans list them.
  const bySig = new Map<string, { names: string[]; keys: string[] }>();
  for (const k of order) {
    if (shared.indexOf(k) >= 0) continue;
    const names = perPlan.filter((x) => x.keys.indexOf(k) >= 0).map((x) => x.p.name);
    const sig = names.join('\u0000');
    const g = bySig.get(sig);
    if (g) g.keys.push(k);
    else bySig.set(sig, { names, keys: [k] });
  }
  for (const g of Array.from(bySig.values())) {
    const v = g.names.length === 1 ? verb.one : verb.many;
    lines.push(`${joinNames(g.names)} ${shared.length ? 'also ' : ''}${v}: ${text(g.keys)}`);
  }
  return { lines, distinct: order.length };
}

/** The per-topic, per-plan "Not included in these totals" groups. */
export function notIncludedGroups(plans: readonly PlanDoc[]): AboutGroup[] {
  const groups: AboutGroup[] = [];
  const sbcPlans = plans.filter((p) => p.sbc);
  const noSbc = plans.filter((p) => !p.sbc);

  // Out-of-network care: every plan (plans without SBC details fall back to their own flag).
  const oon = groupByText(plans, (p) => p.name, outOfNetworkText);
  groups.push({
    id: 'outOfNetwork',
    title: 'Out-of-network care',
    count: plans.length,
    items: [{ lines: oon.map((g) => `${whoLabel(g.names, plans)}: ${g.text}`) }],
  });

  if (sbcPlans.length) {
    // Rows the calculator does not price.
    const labels: string[] = [];
    for (const p of sbcPlans) for (const r of p.sbc!.otherRows) if (!DENTAL_VISION.test(r.label) && labels.indexOf(r.label) < 0) labels.push(r.label);
    labels.sort((a, b) => {
      const ia = ROW_ORDER.indexOf(a);
      const ib = ROW_ORDER.indexOf(b);
      return (ia < 0 ? ROW_ORDER.length : ia) - (ib < 0 ? ROW_ORDER.length : ib);
    });
    if (labels.length) {
      groups.push({
        id: 'services',
        title: "Services the calculator doesn't price",
        count: labels.length,
        items: labels.map((label) => ({ label, lines: rowLines(label, sbcPlans, plans) })),
      });
    }

    // Not counted toward the out-of-pocket limit.
    const oop = sharedAndDifferent(sbcPlans, plans, (p) => p.sbc!.notInOopLimit, { one: 'leaves out', many: 'leave out' });
    if (oop.lines.length) groups.push({ id: 'oopLimit', title: "Doesn't count toward the out-of-pocket limit", count: oop.distinct, items: [{ lines: oop.lines }] });

    // Visit caps and penalties for services the calculator does price.
    const services = SERVICE_KEYS.filter((k) => sbcPlans.some((p) => (p.sbc!.limits ?? []).some((l) => l.service === k)));
    if (services.length) {
      groups.push({
        id: 'limits',
        title: 'Visit caps and penalties (not applied to the totals)',
        count: services.length,
        items: services.map((k) => {
          const entries = sbcPlans
            .map((p) => ({ p, text: (p.sbc!.limits ?? []).filter((l) => l.service === k).map((l) => l.text).join(' ') }))
            .filter((e) => e.text);
          return { label: SERVICE_SHORT_LABELS[k], lines: groupByText(entries, (e) => e.p.name, (e) => e.text).map((g) => `${whoLabel(g.names, plans)}: ${g.text}`) };
        }),
      });
    }

    // Exclusions and other covered services.
    const excl = sharedAndDifferent(sbcPlans, plans, (p) => p.sbc!.excludedServices, { one: 'excludes', many: 'exclude' });
    if (excl.lines.length) groups.push({ id: 'excluded', title: 'Not covered by the plan', count: excl.distinct, items: [{ lines: excl.lines }] });
    const other = sharedAndDifferent(sbcPlans, plans, (p) => p.sbc!.otherCoveredServices, { one: 'lists', many: 'list' });
    if (other.lines.length) {
      groups.push({ id: 'otherCovered', title: "Other covered services the calculator doesn't price", count: other.distinct, items: [{ lines: other.lines }] });
    }
  }

  // Dental and vision: children's rows from the SBCs, plus the fixed note about separate plans.
  const dvLabels: string[] = [];
  for (const p of sbcPlans) for (const r of p.sbc!.otherRows) if (DENTAL_VISION.test(r.label) && dvLabels.indexOf(r.label) < 0) dvLabels.push(r.label);
  const dvItems: AboutItem[] = [];
  const allNotCovered =
    dvLabels.length > 0 &&
    sbcPlans.every((p) => dvLabels.every((l) => /^not covered$/i.test(p.sbc!.otherRows.find((r) => r.label === l)?.inNetwork ?? 'not covered')));
  if (allNotCovered) {
    dvItems.push({ lines: [`${whoLabel(sbcPlans.map((p) => p.name), plans)}: children's ${joinNames(dvLabels.map((l) => l.replace(/^children's /i, '').replace(/exam$/, 'exams').replace(/check-up$/, 'check-ups')))} are not covered`] });
  } else {
    for (const label of dvLabels) dvItems.push({ label, lines: rowLines(label, sbcPlans, plans) });
  }
  dvItems.push({ lines: ['Separate dental and vision plans, and their premiums, are not included (they are usually the same whichever medical plan you pick).'] });
  groups.push({ id: 'dentalVision', title: 'Dental and vision', count: dvItems.length, items: dvItems });

  // Plans entered by hand: one fallback line plus the generic bullets, for those plans only.
  if (noSbc.length) {
    const names = joinNames(noSbc.map((p) => p.name));
    const one = noSbc.length === 1;
    groups.push({
      id: 'noSbc',
      title: one ? 'Plan without SBC details' : 'Plans without SBC details',
      count: noSbc.length,
      items: [
        {
          lines: [
            `${names}: no SBC details loaded. Import ${one ? 'its SBC' : 'their SBCs'} to see what ${one ? 'it says' : 'they say'} about out-of-network care, equipment, home health and exclusions.`,
            `For ${names}: durable medical equipment, home health care, ambulance rides and anything else the plan set doesn't describe are not included.`,
          ],
        },
      ],
    });
  }
  return groups;
}

// ---------------------------------------------------------------------------
// Plan card
// ---------------------------------------------------------------------------

/** Extra "Notes for this plan" lines from the SBC: its coverage examples and visit caps. */
export function planSbcNotes(plan: PlanDoc, opts: { limits?: boolean } = {}): string[] {
  const s = plan.sbc;
  if (!s) return [];
  const out: string[] = [];
  for (const e of s.examples ?? []) {
    out.push(`SBC coverage example, ${lowerFirst(SBC_EXAMPLE_LABELS[e.key])}: ${dollars(e.totalCost)} total cost, you pay ${dollars(e.youPay)}.`);
  }
  for (const l of s.limits ?? []) {
    if (opts.limits === false && isVisitCap(l.text)) continue;
    out.push(`SBC limit, ${lowerFirst(SERVICE_SHORT_LABELS[l.service])}: ${capFirst(l.text)}`);
  }
  return out;
}

/** Whether an SBC limit text is a cap on how much care is covered ("30 visits per year", "60 days"), not another condition. */
export function isVisitCap(text: string): boolean {
  return /\b\d+\s*(?:visits?|days?|sessions?|treatments?|stays?|admissions?|appointments?)\b/i.test(text);
}

/** The sentence shown under a plan's visit limits on its card. */
export const VISIT_LIMITS_SENTENCE = 'This estimate assumes you stay within these limits; visits beyond them are not covered and are not priced here.';

/**
 * A plan's visit and day caps from its SBC (`isVisitCap`), one line each ("Physical therapy and
 * rehabilitation: 30 visits per year."), for the plan card. Other SBC conditions (prior
 * authorization, penalties) stay in the plan's notes. Empty without SBC caps.
 */
export function planLimitLines(plan: PlanDoc): string[] {
  return (plan.sbc?.limits ?? []).filter((l) => isVisitCap(l.text)).map((l) => `${SERVICE_SHORT_LABELS[l.service]}: ${capFirst(noEndStop(l.text))}.`);
}

/**
 * The plan card's out-of-network line, or null when the plan covers out-of-network care: "No
 * out-of-network coverage except emergencies: check that your doctors are in this plan's network."
 */
export function noOutOfNetworkLine(plan: PlanDoc): string | null {
  const o = plan.sbc?.outOfNetwork;
  const covered = o ? o.covered : plan.hasOutOfNetworkCoverage;
  if (covered) return null;
  const emergencies = o?.emergencyCovered === false ? '' : ' except emergencies';
  return `No out-of-network coverage${emergencies}: check that your doctors are in this plan’s network.`;
}

// ---------------------------------------------------------------------------
// Network prices
// ---------------------------------------------------------------------------

const NETWORK_PRICE_LABELS: Partial<Record<keyof PriceAssumptions, string>> = {
  pcp: 'primary care visits',
  specialist: 'specialist visits',
  telehealth: 'telehealth',
  urgentCare: 'urgent care',
  emergencyRoom: 'the emergency room',
  inpatientPerDay: 'hospital stays',
  outpatientSurgery: 'outpatient surgery',
  mentalHealth: 'mental health visits',
  physicalTherapy: 'physical therapy',
  chiroAcupuncture: 'chiropractic / acupuncture',
  labXray: 'lab tests and X-rays',
  echo: 'echocardiograms / ultrasounds',
  imaging: 'MRI / CT scans',
  delivery: 'childbirth',
};

/**
 * Which of a plan's network prices the estimate uses. Detailed estimate: every value. Population
 * estimate: only the keys some survey category is rescaled by (`populationNetworkKeys`, the same
 * rule as `PopulationResult.scaling.networkCategories`); the rest (lab/X-ray, which has no survey
 * figure to scale against; urgent care and echo, which no survey category uses) are looked up but
 * not used by this estimate.
 */
export function networkUsage(plan: PlanDoc, mode: EstimateMode = 'detailed', planYear?: number): { used: (keyof PriceAssumptions)[]; lookedUpOnly: (keyof PriceAssumptions)[] } {
  const values = plan.networkPrices?.values ?? {};
  const keys = PRICE_KEYS.filter((k) => values[k] !== undefined);
  if (mode !== 'population') return { used: keys, lookedUpOnly: [] };
  const usedSet = populationNetworkKeys(plan, priceTableFor(planYear));
  return { used: keys.filter((k) => usedSet.has(k)), lookedUpOnly: keys.filter((k) => !usedSet.has(k)) };
}

/** The words for network prices looked up but not used by the estimate shown. */
export const LOOKED_UP_NOT_USED = 'looked up; not used by this estimate';

/**
 * Sentences for "About this estimate" on network prices, or null when no plan uses them:
 * which plans, the source, when it was fetched and built, the state and setting, what stays
 * an assumption, and the caveats.
 */
export function networkPricesText(plans: readonly PlanDoc[], mode: EstimateMode = 'detailed', planYear?: number): string[] | null {
  const using = plans.filter((p) => p.networkPrices && Object.keys(p.networkPrices.values).length > 0);
  if (using.length === 0) return null;
  const out: string[] = [];
  const stateName = (code: string) => taxData.states.find((s) => s.code === code)?.name ?? code;
  const describe = (p: PlanDoc) => {
    const s = p.networkPrices!.source;
    return `${p.name}: ${s.product} in ${stateName(s.state)}, tests and scans at ${s.setting === 'hospital' ? 'a hospital' : 'an independent lab or imaging centre'}, fetched ${s.fetchedAt.slice(0, 10)}${s.dataBuilt ? ` (the service's data built ${s.dataBuilt.slice(0, 10)})` : ''}`;
  };
  out.push(
    `${joinNames(using.map((p) => p.name))} ${using.length === 1 ? 'uses' : 'use'} network prices looked up by your browser from RateCommons (ratecommons.org), compiled from insurers' Transparency in Coverage files and hospitals' price files: ${using.map(describe).join('; ')}.`
  );
  for (const p of using) {
    const np = p.networkPrices!;
    const { used, lookedUpOnly } = networkUsage(p, mode, planYear);
    const kept = PRICE_KEYS.filter((k) => (np.values[k] === undefined || lookedUpOnly.includes(k)) && !k.startsWith('rx') && NETWORK_PRICE_LABELS[k]);
    const flagged = PRICE_KEYS.filter((k) => np.details[k]?.flagged);
    const usedText = used.length ? `${p.name} uses network prices for ${joinNames(used.map((k) => NETWORK_PRICE_LABELS[k] ?? k))}` : `${p.name} uses none of its network prices in this estimate`;
    out.push(
      `${usedText}; ${joinNames(kept.map((k) => NETWORK_PRICE_LABELS[k]!))} and all prescriptions remain assumptions${flagged.length ? ` (${joinNames(flagged.map((k) => NETWORK_PRICE_LABELS[k] ?? k))} failed a sanity check and kept the assumption)` : ''}.`
    );
    if (lookedUpOnly.length) {
      out.push(`${p.name}: ${joinNames(lookedUpOnly.map((k) => NETWORK_PRICE_LABELS[k] ?? k))} ${lookedUpOnly.length === 1 ? 'was' : 'were'} ${LOOKED_UP_NOT_USED} (the population estimate has no survey amount for ${lookedUpOnly.length === 1 ? 'it' : 'them'} to rescale).`);
    }
  }
  const others = plans.filter((p) => !using.includes(p));
  if (others.length) out.push(`${joinNames(others.map((p) => p.name))} ${others.length === 1 ? 'uses' : 'use'} the assumed prices.`);
  out.push(
    "Published rates are a typical range across providers in the state, not your own doctors' prices. Practices owned by hospitals can charge more. The rates are this year's and may change by the plan year."
  );
  return out;
}

// ---------------------------------------------------------------------------
// Survey prices and odds (lib/priceBasis.ts, lib/riskBlocks.ts)
// ---------------------------------------------------------------------------

const PRICE_WORDS: Record<keyof PriceAssumptions, string> = {
  pcp: 'primary care visits',
  specialist: 'specialist visits',
  telehealth: 'telehealth',
  urgentCare: 'urgent care',
  emergencyRoom: 'the emergency room',
  inpatientPerDay: 'hospital nights',
  outpatientSurgery: 'outpatient surgery',
  mentalHealth: 'mental health visits',
  physicalTherapy: 'physical therapy',
  chiroAcupuncture: 'chiropractic / acupuncture',
  labXray: 'lab tests and X-rays',
  echo: 'ultrasounds',
  imaging: 'MRI / CT scans',
  rxGeneric: 'generic drugs',
  rxPreferred: 'preferred brand drugs',
  rxNonPreferred: 'non-preferred brand drugs',
  rxSpecialty: 'specialty drugs',
  delivery: 'childbirth',
};

export interface SurveyTextInput {
  book: PriceBook;
  region: CensusRegion | null;
  level: PriceLevel;
  anchorVisit?: number;
  /** Survey data year of the price and utilization tables. */
  dataYear: number;
  planYear: number;
  /** The AHRQ citation carried by the table. */
  citation: string;
  /** Trend of survey prices to the plan year (`trendSummary(dataYear, planYear, 'price')`); absent: not trended. */
  trend?: TrendSummary | null;
}

/** "from 2024 to 2027" or, past the last projected year, "from 2024 to 2034, the last year CMS projects, held after that". */
function trendSpan(t: TrendSummary): string {
  return t.heldAtLastYear ? `from ${t.surveyYear} to ${t.usedYear}, the last year CMS projects, held after that` : `from ${t.surveyYear} to ${t.planYear}`;
}

/**
 * The one sentence on trend. Population: dollars per person grow like private-insurance spending
 * per person (price and use together). Detailed: unit prices grow like the price index only, since
 * the counts are the user's own.
 */
export function trendSentence(t: TrendSummary | null | undefined, kind: 'population' | 'detailed', dataYear: number): string {
  if (!t || !(t.factor > 1)) return `${kind === 'population' ? 'Bills are' : 'Survey prices are'} in ${dataYear} dollars.`;
  return kind === 'population'
    ? `Survey amounts are scaled to ${t.planYear} by CMS projected growth in private-insurance spending per person, by type of service (about ${trendPercent(t.factor)} ${trendSpan(t)}).`
    : `Survey prices are scaled to ${t.planYear} by CMS projected growth in health care prices, by type of service (about ${trendPercent(t.factor)} ${trendSpan(t)}); your own figures, network prices and unsourced defaults are not scaled.`;
}

/** Sentences for "About this estimate" on where prices and everyday odds come from. */
export function surveyText(input: SurveyTextInput): string[] {
  const { book, region, level, anchorVisit, dataYear } = input;
  const out: string[] = [];
  const regional = PRICE_KEYS.some((k) => book[k].survey?.scope === 'region');
  out.push(
    `Prices and everyday odds come from the ${dataYear} Medical Expenditure Panel Survey (MEPS) of privately insured people under 65${
      region ? (regional ? `, using ${region} figures for prices where the survey has enough cases (national otherwise)` : `; too few ${region} cases, so national figures are used`) : ', national figures (choose a state under Taxes for regional prices)'
    }. Everyday odds use national figures.`
  );
  out.push(
    `Each price has a typical and a high level because real bills for the same care vary with where it is delivered (hospital-owned sites bill more than independent offices) and with what else happens at the visit. The results show ${level} bills; switch with “Typical bills / High bills” above the results.`
  );
  const pcp = book.pcp;
  if (anchorVisit !== undefined && pcp.origin === 'anchor') {
    const base = pcp.anchorBase ?? null;
    out.push(
      `Your regular doctor visit cost (${dollars(anchorVisit)}) is used for primary care at both levels${base ? `, and specialist, telehealth, mental health and urgent care prices are scaled by ${(anchorVisit / base).toFixed(2)}× (your figure ÷ the typical ${dollars(base)})` : ''}; tests, hospital and drug prices are unchanged.`
    );
  }
  const own = PRICE_KEYS.filter((k) => book[k].origin === 'override');
  if (own.length) out.push(`Your own figure${own.length === 1 ? ' is' : 's are'} used for ${joinNames(own.map((k) => PRICE_WORDS[k]))} at both levels.`);
  const defaults = PRICE_KEYS.filter((k) => book[k].origin === 'default' || (book[k].origin === 'anchor' && !book[k].survey && k !== 'pcp'));
  out.push(
    `${defaults.length ? `Still unsourced defaults: prices for ${joinNames(defaults.map((k) => PRICE_WORDS[k]))}, and the odds of an urgent care visit` : 'Still an unsourced default: the odds of an urgent care visit'}. Care-pattern odds are also unsourced defaults.`
  );
  out.push(trendSentence(input.trend, 'detailed', dataYear));
  out.push(input.citation);
  return out;
}

// ---------------------------------------------------------------------------
// Population estimate
// ---------------------------------------------------------------------------

export interface PopulationTextInput {
  /** Survey data year of the profile table. */
  dataYear: number;
  planYear: number;
  region: CensusRegion | null;
  /** Categories actually rescaled for the region (empty: national). */
  regionalCategories: number;
  /** People whose expected care is not "typical", with their setting in plain words. */
  unusualCare: { name: string; words: string }[];
  /** People in the household. */
  people: number;
  /** Plans whose network prices rescaled some categories. */
  networkPlans: string[];
  minBinSize: number;
  /** The profile table's age bands, youngest first, with respondents and mean yearly spending. */
  bands: { label: string; group: 'infant' | 'child' | 'adult'; people: number; meanTotal: number }[];
  /** Each covered person's age and the band label drawn from (`beyond`: 65+, oldest band used). */
  persons: { name: string; age: number; band: string; beyond: boolean }[];
  citation: string;
  /** Trend of survey amounts to the plan year (`PopulationResult.trend`); absent: not trended. */
  trend?: TrendSummary | null;
  /** The family rank correlations used (Spearman); null or absent: drawn independently. */
  familyCorrelation?: { adultAdult: number; adultChild: number; childChild: number } | null;
  /** An adult marked as expecting a baby: their name, and whether the baby was priced (the tier covers children). */
  expecting?: { name: string; newbornIncluded: boolean } | null;
  /** Plans that pay listed preventive medicines before the deductible. */
  preventiveRxPlans?: string[];
  /** The preventive-medicine list's class labels (the profile table's `preventiveRx` groups). */
  preventiveRxClasses?: string[];
  /** Plans whose emergency, hospital or surgery doctor fees go to the deductible (survey share). */
  doctorFeePlans?: string[];
  /** Plans whose SBC prints its own pregnancy rows (`PlanDoc.maternity`). */
  maternityPlans?: string[];
  /** Plans with at least one service they do not cover (`notCovered`). */
  notCoveredPlans?: string[];
  /** The survey's doctor-fee share of an emergency visit (for the example in that sentence). */
  erDoctorShare?: number;
}

/** A band with fewer respondents than this gets a "less certain" line when someone is drawn from it. */
export const THIN_BAND_PEOPLE = 500;

const roundHundred = (n: number) => dollars(Math.round(n / 100) * 100);

/** Plain-words explanation of the population estimate for "About this estimate". */
export function populationText(input: PopulationTextInput): string[] {
  const { dataYear } = input;
  const out: string[] = [];
  out.push(
    `This estimate replays real people’s years. The ${dataYear} Medical Expenditure Panel Survey (MEPS, from the Agency for Healthcare Research and Quality) recorded the care that privately insured people under 65 used during the year and what was paid for it. Each simulated year draws one survey year for each person you cover, from people in the same age group (${joinOr(input.bands.map((b) => b.label))}), and prices that care on every plan with the plan’s own rules.`
  );
  const adults = input.bands.filter((b) => b.group === 'adult');
  const first = adults[0];
  const last = adults[adults.length - 1];
  const beyond = input.persons.filter((p) => p.beyond);
  out.push(
    `Ages matter because health spending rises with age${first && last && first !== last ? `: in the survey an average year cost about ${roundHundred(first.meanTotal)} for people ${first.label} and about ${roundHundred(last.meanTotal)} for people ${last.label}` : ''}. ${
      input.persons.length ? `Age groups used: ${input.persons.map((p) => `${p.name} (${p.age}): ${p.band}`).join('; ')}.` : ''
    }${beyond.length ? ` The survey covers people under 65 with employer coverage, so ${joinNames(beyond.map((p) => p.name))} ${beyond.length === 1 ? 'is' : 'are'} drawn from the ${last?.label ?? 'oldest'} group; costs at 65 and over are probably higher.` : ''}`
  );
  out.push(
    `The optional “expected care” setting narrows the draw: “less than most” uses the lighter half of people that age by spending, “more than most” the heavier half and “much more” the heaviest fifth. ${
      input.unusualCare.length ? `In use for ${joinNames(input.unusualCare.map((u) => `${u.name} (${u.words})`))}.` : 'Everyone is drawn from all people their age.'
    }`
  );
  if (input.people > 1) {
    const c = input.familyCorrelation;
    const r = (x: number) => x.toFixed(2);
    out.push(
      c
        ? `Family members’ years are linked as in the survey: in the same family, how heavy one person’s year is goes with how heavy the others’ are (rank correlation about ${r(c.adultAdult)} between two adults, ${r(c.adultChild)} between an adult and a child, ${r(c.childChild)} between two children). Each person’s own chances are unchanged; years in which several people need a lot of care come up about as often as in real families.`
        : 'Family members are drawn independently of each other. In real families health costs are somewhat linked, so years in which several people need a lot of care are probably a little more common than shown.'
    );
  }
  out.push(
    `To keep every survey record out of the app, people with similar spending are grouped in bins of at least ${input.minBinSize}. For each kind of care a bin keeps how many of its people had any and, for them, what they had in a few price bands (hospital stays by length), so a simulated year includes a kind of care or not, as a real year does, instead of a fraction of everything. Where fewer than 3 of a bin’s people had a kind of care, the bin carries a small averaged amount of it for everyone (which can be a fraction of a visit or stay), and that flattens deductible effects for that care. Within a bin, whether a person had one kind of care does not change the chance of another, so care that real people tend to have together is spread more evenly. The heaviest bins keep people with and without a hospital stay apart where there are enough of them.`
  );
  if (input.expecting) {
    const e = input.expecting;
    const pct = (x: number) => `${Math.round(x * 100)}%`;
    out.push(
      `${e.name} is marked as expecting a baby. ${e.name}’s year is drawn from the survey years of women who gave birth in a hospital that year (only a few bins of them, so the expected-care setting does not apply to ${e.name}). ${
        e.newbornIncluded
          ? `The baby is priced as a covered person of their own (their own deductible on a plan with per-person deductibles), from the survey years of babies born during the year. Three figures the survey cannot give are this calculator’s own defaults, not survey figures: ${pct(NEWBORN_DEFAULTS.birthBillShare.value)} of the birth stay’s bill is billed for the baby, a ${pct(NEWBORN_DEFAULTS.separateStayChance.value)} chance the baby has a hospital stay of their own, and ${NEWBORN_DEFAULTS.sickVisits.value} sick visits in the first year.`
          : 'The baby is not priced: the coverage level chosen does not cover children. Switch to a level with children to include the baby.'
      }`
    );
  }
  out.push(
    `Bills are what was paid in ${dataYear} by insurers and patients together. ${trendSentence(input.trend, 'population', dataYear)} ${
      input.region && input.regionalCategories > 0
        ? `Visit, emergency, surgery and hospital bills are scaled to ${input.region} price levels where the survey has enough ${input.region} cases; the rest are national.`
        : input.region
          ? `Too few ${input.region} cases to adjust prices, so national prices are used.`
          : 'National prices (choose a state under Taxes for regional price levels).'
    }${input.networkPlans.length ? ` ${joinNames(input.networkPlans)} ${input.networkPlans.length === 1 ? 'uses' : 'use'} looked-up network prices: those bills are scaled by the network price ÷ the survey’s typical price.` : ''}`
  );
  out.push(
    'Check-ups, well-child exams and shots are counted at no charge, and so are prenatal visits unless a plan’s SBC has its own pregnancy row (then prenatal visits follow that row). Prescriptions are grouped by cost: low, middle and high cost bands stand in for generic, preferred brand and specialty drugs, because the survey has no formulary tiers. Hospital outpatient visits other than surgery (clinic visits, infusions) are charged by each plan’s outpatient facility rule, the one it uses for outpatient surgery, but never more than the visit’s bill; other office visits are charged like a specialist visit.'
  );
  if (input.preventiveRxPlans?.length) {
    out.push(
      `${joinNames(input.preventiveRxPlans)} ${input.preventiveRxPlans.length === 1 ? 'pays' : 'pay'} listed preventive medicines before the deductible. The survey’s fills of the medicine classes on a standard federal list (IRS Notice 2019-45${input.preventiveRxClasses?.length ? `: ${input.preventiveRxClasses.join(', ').toLowerCase()}` : ''}) are priced at ${input.preventiveRxPlans.length === 1 ? 'that plan’s' : 'those plans’'} drug cost shares without the deductible; their share of all fills is measured from the survey. This is an assumption: plans’ own lists vary, and the GLP-1 class is left out.`
    );
  }
  if (input.maternityPlans?.length) {
    const one = input.maternityPlans.length === 1;
    out.push(
      `${joinNames(input.maternityPlans)} ${one ? 'prints its' : 'print their'} own pregnancy rows: prenatal visits follow ${one ? 'its' : 'their'} pregnancy office-visit row, and a childbirth stay is split into a facility part and a doctors’ part (the survey’s share of such bills paid to separately billing doctors), each priced by ${one ? 'its' : 'their'} childbirth rows instead of the hospital-stay rule.`
    );
  }
  if (input.notCoveredPlans?.length) {
    const one = input.notCoveredPlans.length === 1;
    out.push(
      `${joinNames(input.notCoveredPlans)} ${one ? 'does' : 'do'} not cover some of the care in these years. Those bills are counted in full, on top of everything else: they count toward neither the deductible nor the out-of-pocket maximum, so a year can cost more than the worst case.`
    );
  }
  if (input.doctorFeePlans?.length) {
    out.push(
      `${joinNames(input.doctorFeePlans)} ${input.doctorFeePlans.length === 1 ? 'charges' : 'charge'} a copay for the hospital or emergency room but ${input.doctorFeePlans.length === 1 ? 'sends' : 'send'} the doctors’ fees to the deductible. The doctor part of each bill is the survey’s share of what separately billing doctors were paid${input.erDoctorShare ? ` (for example about ${Math.round(input.erDoctorShare * 100)}% of an emergency visit)` : ''}; doctors employed by the hospital bill through it, so the real part can be larger.`
    );
  }
  for (const b of input.bands) {
    if (b.people >= THIN_BAND_PEOPLE || !input.persons.some((p) => p.band === b.label)) continue;
    out.push(
      b.group === 'infant'
        ? `Only ${b.people} infants ${b.label} were in the survey, so infant years are the least certain part of the estimate.`
        : `Only ${b.people} people aged ${b.label} were in the survey, so their years are less certain than those of the larger age groups.`
    );
  }
  out.push('Not included: dental, vision, home health, medical equipment and supplies, over-the-counter purchases and out-of-network care.');
  out.push(input.citation);
  return out;
}
