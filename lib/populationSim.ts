// The population estimate: replay real people's years from the survey instead of asking the user
// to describe their care. Pure and seeded: the same inputs always give the same picture.
//
// Each simulated year draws one year profile per covered person, independently, from the age band
// containing their age (`profileBandForAge`: e.g. 30-44; 65 and over use the oldest band, 55-64) in
// the bundled profile table (data/profiles/<year>.json: weighted-average years of bins of
// at least 11 surveyed people, built by data/research/scripts/build_profiles.py). Each profile is a
// list of bills by category; every plan prices the same draw with its own cost-share rules
// (`calculatePlanCostFromBills`), and taxes are applied exactly as in the detailed estimate.
//
// Expected care (one control per person, the same stored value as the detailed estimate's level)
// narrows the draw to a range of the band's spending percentiles:
//   light = bottom half (0-50th), typical = everyone, heavy = top half (50th-100th),
//   very heavy = top fifth (80th-100th).
// A bin that straddles an edge keeps the share of its weight inside the range.
//
// Prices: the profiles hold national 2024 payments. Where the price table (data/prices/<year>.json)
// has a regional and a national figure for the matching measure (both reliable: at least 60 cases
// and a relative standard error of at most 30%, which the export enforces), a category's amounts
// are scaled by regional mean / national mean for the state chosen under Taxes; otherwise they stay
// national. Where a plan has a looked-up network price for the category's price key, that plan's
// amounts are scaled instead by network price / the survey's national typical (median) price, and
// its line items say "network". No inflation adjustment: 2024 dollars.

import { applyTaxes, calculatePlanCostFromBills, networkPriceValues } from './calculator';
import type { Bill, BillService, BillsPerson, CalcOptions, Category, PlanResult, TaxResult } from './calculator';
import { priceTableFor } from '../data/prices';
import { profileTableFor } from '../data/profiles';
import { calcOptionsFor } from './comparison';
import { surveyPriceBook, workspaceRegion } from './priceBasis';
import { personAge } from './household';
import type { PlanDoc, PriceAssumptions, RiskLevel, TaxOptions, Workspace } from './schema';
import { lookupCell } from './surveyTables';
import type { CensusRegion, PriceCell, PriceMeasureKey, PriceTable, ProfileBandInfo, ProfileBin, ProfileCategory, ProfileTable } from './surveyTables';
import type { CurvePoint, PlanStats, SimulationResult } from './simulation';

// ---------------------------------------------------------------------------
// Category -> plan rule mapping (the one place; build_profiles.py documents the survey side)
// ---------------------------------------------------------------------------

export interface CategoryRule {
  /** Which cost-share rule prices it ('preventive' = no charge in-network). */
  service: BillService;
  category: Category;
  label: string;
  /** Price key whose network price (if a plan has one) rescales the category for that plan. */
  priceKey?: keyof PriceAssumptions;
  /** Price-table measure whose regional/national ratio rescales the category. */
  regionMeasure?: PriceMeasureKey;
}

/**
 * Approximations, in one place:
 *  - preventive and prenatal visits are priced at no charge (most in-network plans cover them in
 *    full; a check-up that also treats a problem may in fact be billed partly as a sick visit);
 *  - "other office visits" (providers other than primary care and specialist doctors) and other
 *    hospital outpatient visits (clinic visits, infusions) use the specialist rule; many plans
 *    charge a facility coinsurance for hospital outpatient care instead;
 *  - prescription cost bands stand in for formulary tiers (low -> generic, middle -> preferred
 *    brand, high -> specialty); the survey has no tier flag;
 *  - "tests" are office/outpatient events with no doctor seen whose only services were lab work,
 *    X-rays, ultrasound, mammogram or EKG; tests done during a doctor visit are inside that visit.
 */
export const CATEGORY_RULES: Record<ProfileCategory, CategoryRule> = {
  preventive: { service: 'preventive', category: 'visits', label: 'Check-ups, well-child exams and shots' },
  prenatal: { service: 'preventive', category: 'maternity', label: 'Prenatal visits' },
  pcp: { service: 'pcp', category: 'visits', label: 'Primary care visits', priceKey: 'pcp', regionMeasure: 'pcpVisit' },
  specialist: { service: 'specialist', category: 'visits', label: 'Specialist visits', priceKey: 'specialist', regionMeasure: 'specialistVisit' },
  otherOffice: { service: 'specialist', category: 'visits', label: 'Other office visits', regionMeasure: 'specialistVisit' },
  telehealth: { service: 'telehealth', category: 'visits', label: 'Telehealth visits', priceKey: 'telehealth', regionMeasure: 'telehealthVisit' },
  mentalHealth: { service: 'mentalHealth', category: 'visits', label: 'Counseling and mental health visits', priceKey: 'mentalHealth', regionMeasure: 'mentalHealthVisit' },
  physicalTherapy: { service: 'physicalTherapy', category: 'visits', label: 'Physical therapy visits', priceKey: 'physicalTherapy', regionMeasure: 'physicalTherapyVisit' },
  chiro: { service: 'chiroAcupuncture', category: 'visits', label: 'Chiropractic and acupuncture visits', priceKey: 'chiroAcupuncture', regionMeasure: 'chiropractorVisit' },
  imaging: { service: 'imaging', category: 'diagnostics', label: 'MRI and CT scans', priceKey: 'imaging', regionMeasure: 'hospitalOutpatientMriCt' },
  tests: { service: 'labXray', category: 'diagnostics', label: 'Lab tests, X-rays and other tests', priceKey: 'labXray' },
  er: { service: 'emergencyRoom', category: 'hospital', label: 'Emergency room visits (not admitted)', priceKey: 'emergencyRoom', regionMeasure: 'erVisitNotAdmitted' },
  inpatient: { service: 'inpatient', category: 'hospital', label: 'Hospital stays', priceKey: 'inpatientPerDay', regionMeasure: 'inpatientStayNonChildbirth' },
  delivery: { service: 'inpatient', category: 'maternity', label: 'Childbirth stays', priceKey: 'delivery', regionMeasure: 'deliveryStay' },
  opSurgery: { service: 'outpatientSurgery', category: 'hospital', label: 'Outpatient surgery', priceKey: 'outpatientSurgery', regionMeasure: 'outpatientSurgery' },
  opOther: { service: 'specialist', category: 'hospital', label: 'Other hospital outpatient visits' },
  rxGenericLike: { service: 'rxGeneric', category: 'prescriptions', label: 'Prescriptions, low-cost band', priceKey: 'rxGeneric' },
  rxBrandLike: { service: 'rxPreferred', category: 'prescriptions', label: 'Prescriptions, middle-cost band', priceKey: 'rxPreferred' },
  rxSpecialtyLike: { service: 'rxSpecialty', category: 'prescriptions', label: 'Prescriptions, high-cost band', priceKey: 'rxSpecialty' },
};

export const PROFILE_CATEGORIES = Object.keys(CATEGORY_RULES) as ProfileCategory[];

/** Expected care as a range of the age band's spending percentiles. */
export const CARE_RANGE: Record<RiskLevel, [number, number]> = {
  light: [0, 0.5],
  typical: [0, 1],
  heavy: [0.5, 1],
  veryHeavy: [0.8, 1],
};

export const CARE_LABELS: Record<RiskLevel, string> = { light: 'Less than most', typical: 'About the same', heavy: 'More than most', veryHeavy: 'Much more' };

export const CARE_HELP: Record<RiskLevel, string> = {
  light: 'Drawn from the lighter half of people this age (bottom 50% by spending).',
  typical: 'Drawn from everyone this age.',
  heavy: 'Drawn from the heavier half of people this age (top 50% by spending).',
  veryHeavy: 'Drawn from the heaviest fifth of people this age (top 20% by spending).',
};

// ---------------------------------------------------------------------------
// Age bands
// ---------------------------------------------------------------------------

/**
 * The profile band for an age: the band whose whole-year range holds it. Ages above the oldest
 * band (65+, outside the survey population) use the oldest band; fractions are floored; negative
 * or missing ages use the youngest.
 */
export function profileBandForAge(table: Pick<ProfileTable, 'ageBands'>, age: number): ProfileBandInfo {
  const bands = table.ageBands;
  const a = Number.isFinite(age) ? Math.max(0, Math.floor(age)) : 0;
  return bands.find((b) => a >= b.ageLo && a <= b.ageHi) ?? (a > bands[bands.length - 1].ageHi ? bands[bands.length - 1] : bands[0]);
}

/** Whether an age is above the survey population (the estimate then uses the oldest band). */
export const beyondSurveyAge = (table: Pick<ProfileTable, 'ageBands'>, age: number): boolean => age > table.ageBands[table.ageBands.length - 1].ageHi;

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------

/** A band's bins with their conditioned weights, as a cumulative distribution. */
export interface BandDraw {
  /** Indices into the band's bins with positive conditioned weight. */
  index: number[];
  /** Cumulative conditioned weight share, ending at 1. */
  cum: number[];
}

/** The conditioned distribution of a band's bins for a percentile range. */
export function bandDraw(bins: readonly ProfileBin[], range: readonly [number, number]): BandDraw {
  const [lo, hi] = range;
  const index: number[] = [];
  const w: number[] = [];
  bins.forEach((b, i) => {
    const width = b.pHi - b.pLo;
    const overlap = Math.max(0, Math.min(hi, b.pHi) - Math.max(lo, b.pLo));
    const share = width > 0 ? overlap / width : b.pLo >= lo && b.pHi <= hi ? 1 : 0;
    if (share > 0 && b.weight > 0) {
      index.push(i);
      w.push(b.weight * share);
    }
  });
  const total = w.reduce((a, b) => a + b, 0);
  let c = 0;
  const cum = w.map((x) => (c += x / total));
  if (cum.length) cum[cum.length - 1] = 1;
  return { index, cum };
}

function pick(d: BandDraw, u: number): number {
  let lo = 0;
  let hi = d.cum.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (u < d.cum[mid]) hi = mid;
    else lo = mid + 1;
  }
  return d.index[lo];
}

/** Small seeded generator (same as the detailed simulation's). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Price scaling
// ---------------------------------------------------------------------------

export interface CategoryScale {
  factor: number;
  source: 'national' | 'region' | 'network';
}

export type ScaleSet = Record<ProfileCategory, CategoryScale>;

/** Regional scaling per category: regional mean / national mean where both cells are reliable, else national (1). */
export function regionalScales(table: PriceTable, region: CensusRegion | null): ScaleSet {
  const out = {} as ScaleSet;
  for (const c of PROFILE_CATEGORIES) {
    const m = CATEGORY_RULES[c].regionMeasure;
    out[c] = { factor: 1, source: 'national' };
    if (!m || !region) continue;
    const measure = table.measures[m];
    const reg = lookupCell<PriceCell>(measure, region);
    const nat = lookupCell<PriceCell>(measure, null);
    if (reg && nat && reg.scope === 'region' && nat.cell.mean > 0) out[c] = { factor: reg.cell.mean / nat.cell.mean, source: 'region' };
  }
  return out;
}

/**
 * One plan's scaling: its network price / the survey's national typical (median) price where the
 * plan has a network price and the survey has a figure for that key; the regional scaling elsewhere.
 */
export function planScales(plan: PlanDoc, table: PriceTable, regional: ScaleSet): ScaleSet {
  const own = networkPriceValues(plan);
  if (Object.keys(own).length === 0) return regional;
  const book = surveyPriceBook(table, null);
  const out = { ...regional };
  for (const c of PROFILE_CATEGORIES) {
    const key = CATEGORY_RULES[c].priceKey;
    if (!key) continue;
    const network = own[key];
    const base = book[key];
    if (network === undefined || base.origin !== 'survey' || !(base.typical > 0)) continue;
    out[c] = { factor: network / base.typical, source: 'network' };
  }
  return out;
}

/** A bin's year as bills, scaled. */
export function binBills(bin: ProfileBin, scales: ScaleSet): Bill[] {
  const bills: Bill[] = [];
  for (const c of PROFILE_CATEGORIES) {
    const v = bin.values[c];
    if (!v) continue;
    const rule = CATEGORY_RULES[c];
    const s = scales[c];
    bills.push({
      service: rule.service,
      quantity: v[0],
      allowedTotal: v[1] * s.factor,
      ...(v.length > 2 ? { nights: v[2] } : {}),
      category: rule.category,
      label: rule.label,
      priceSource: s.source === 'network' ? 'network' : 'assumed',
    });
  }
  return bills;
}

const billTotal = (bills: readonly Bill[]) => bills.reduce((s, b) => s + b.allowedTotal, 0);

// ---------------------------------------------------------------------------
// Simulation
// ---------------------------------------------------------------------------

export interface PopulationPerson {
  id: string;
  name: string;
  /** Age in whole years; picks the profile band (`profileBandForAge`). */
  age: number;
  /** Expected care (default typical). */
  care?: RiskLevel;
}

export interface PopulationInput {
  plans: readonly PlanDoc[];
  people: readonly PopulationPerson[];
  options: CalcOptions;
  tax: TaxOptions;
  planYear?: number;
  profiles: ProfileTable;
  priceTable: PriceTable;
  region: CensusRegion | null;
  runs?: number;
  seed?: number;
  /** Slices for the cost-by-percentile curve (default 50). */
  slices?: number;
}

/** One plan's result for one example household year. */
export interface ExampleYear {
  result: PlanResult;
  tax: TaxResult;
  /** After-tax net cost when tax savings are on (otherwise plain net cost). */
  total: number;
}

export interface PopulationResult extends SimulationResult {
  /** Cheapest plan id in each of `slices` equal slices of households, lightest to heaviest. */
  cheapestBySlice: string[];
  /** The median and the 90th-percentile household year (by bills before insurance), priced on every plan. */
  examples: {
    typical: { percentile: 50; billed: number; plans: Record<string, ExampleYear> };
    heavy: { percentile: 90; billed: number; plans: Record<string, ExampleYear> };
  };
  /** Per category: how amounts were scaled ('region', 'national'), and per plan which categories used network prices. */
  scaling: { regional: ScaleSet; networkCategories: Record<string, ProfileCategory[]> };
  dataYear: number;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

export const DEFAULT_POPULATION_RUNS = 5000;
export const DEFAULT_POPULATION_SEED = 20240101;

export function simulatePopulation(input: PopulationInput): PopulationResult {
  const { plans, people, options, tax, planYear, profiles, priceTable, region } = input;
  const runs = input.runs ?? DEFAULT_POPULATION_RUNS;
  const slices = input.slices ?? 50;
  const rand = mulberry32(input.seed ?? DEFAULT_POPULATION_SEED);
  const planIds = plans.map((p) => p.id);
  const regional = regionalScales(priceTable, region);
  const scalesByPlan = plans.map((p) => planScales(p, priceTable, regional));

  // Per person: the conditioned draw, and the bills of each bin per plan (built lazily).
  const persons = people.map((p) => {
    const band = profileBandForAge(profiles, p.age).key;
    const bins = profiles.bands[band];
    return { p, band, bins, draw: bandDraw(bins, CARE_RANGE[p.care ?? 'typical']) };
  });
  const billCache = new Map<string, Bill[]>();
  const billsFor = (planIdx: number, band: string, bin: number): Bill[] => {
    const key = `${planIdx}|${band}|${bin}`;
    let b = billCache.get(key);
    if (!b) {
      b = binBills(profiles.bands[band][bin], planIdx < 0 ? regional : scalesByPlan[planIdx]);
      billCache.set(key, b);
    }
    return b;
  };

  const draws: Int32Array = new Int32Array(runs * Math.max(1, persons.length));
  const costs: number[][] = plans.map(() => new Array(runs));
  const wins = plans.map(() => 0);
  const regret = plans.map(() => 0);
  const billed: number[] = new Array(runs);

  const priceDraw = (run: number, planIdx: number): { result: PlanResult; tax: TaxResult } => {
    const year: BillsPerson[] = persons.map(({ p, band }, j) => ({ name: p.name, bills: billsFor(planIdx, band, draws[run * persons.length + j]) }));
    const result = calculatePlanCostFromBills(plans[planIdx], year, options);
    return { result, tax: applyTaxes(plans[planIdx], result, tax, planYear) };
  };

  for (let run = 0; run < runs; run++) {
    let total = 0;
    persons.forEach(({ band, draw }, j) => {
      const bin = pick(draw, rand());
      draws[run * persons.length + j] = bin;
      total += billTotal(billsFor(-1, band, bin));
    });
    billed[run] = total;
    let best = 0;
    let bestCost = Infinity;
    for (let i = 0; i < plans.length; i++) {
      const cost = priceDraw(run, i).tax.afterTaxNetCost;
      costs[i][run] = cost;
      if (cost < bestCost) {
        bestCost = cost;
        best = i;
      }
    }
    if (plans.length > 0) {
      wins[best] += 1;
      for (let i = 0; i < plans.length; i++) regret[i] += costs[i][run] - bestCost;
    }
  }

  const stats: Record<string, PlanStats> = {};
  plans.forEach((plan, i) => {
    const sorted = [...costs[i]].sort((a, b) => a - b);
    stats[plan.id] = {
      winShare: wins[i] / runs,
      mean: sorted.reduce((a, b) => a + b, 0) / runs,
      p10: percentile(sorted, 0.1),
      p50: percentile(sorted, 0.5),
      p90: percentile(sorted, 0.9),
      p99: percentile(sorted, 0.99),
      min: sorted[0],
      max: sorted[sorted.length - 1],
      meanRegret: regret[i] / runs,
    };
  });

  // Households from lightest to heaviest by bills before insurance; ties keep run order.
  const order = billed.map((_, i) => i).sort((a, b) => billed[a] - billed[b] || a - b);
  const curve: CurvePoint[] = [];
  const cheapestBySlice: string[] = [];
  if (plans.length > 0) {
    for (let s = 0; s < slices; s++) {
      const from = Math.floor((s * runs) / slices);
      const to = Math.floor(((s + 1) * runs) / slices);
      const count = Math.max(1, to - from);
      const point: CurvePoint = { percentile: ((s + 0.5) * 100) / slices, billed: 0, costs: Object.fromEntries(planIds.map((id) => [id, 0])) };
      for (let k = from; k < to; k++) {
        const run = order[k];
        point.billed += billed[run] / count;
        plans.forEach((plan, i) => (point.costs[plan.id] += costs[i][run] / count));
      }
      curve.push(point);
      cheapestBySlice.push(planIds.reduce((a, b) => (point.costs[b] < point.costs[a] ? b : a)));
    }
  }

  const example = (p: number) => {
    const run = order[Math.floor((runs - 1) * p)];
    const out: Record<string, ExampleYear> = {};
    plans.forEach((plan, i) => {
      const { result, tax: t } = priceDraw(run, i);
      out[plan.id] = { result, tax: t, total: tax.enabled ? t.afterTaxNetCost : result.netCost };
    });
    return { billed: billed[run] ?? 0, plans: out };
  };

  const networkCategories: Record<string, ProfileCategory[]> = {};
  plans.forEach((plan, i) => {
    networkCategories[plan.id] = PROFILE_CATEGORIES.filter((c) => scalesByPlan[i][c].source === 'network');
  });

  return {
    runs,
    planIds,
    stats,
    curve,
    medianBilled: percentile([...billed].sort((a, b) => a - b), 0.5),
    cheapestBySlice,
    examples: runs > 0 && persons.length > 0 ? { typical: { percentile: 50, ...example(0.5) }, heavy: { percentile: 90, ...example(0.9) } } : { typical: { percentile: 50, billed: 0, plans: {} }, heavy: { percentile: 90, billed: 0, plans: {} } },
    scaling: { regional, networkCategories },
    dataYear: profiles.dataYear,
  };
}

/** The population estimate for a workspace (profile and price tables chosen for its plan year). */
export function simulateWorkspacePopulation(ws: Workspace, runs?: number, seed?: number): PopulationResult {
  return simulatePopulation({
    plans: ws.planSet.plans,
    people: ws.household.people.map((p) => ({ id: p.id, name: p.name, age: personAge(p), care: p.riskLevel })),
    options: calcOptionsFor(ws),
    tax: ws.tax,
    planYear: ws.planSet.planYear,
    profiles: profileTableFor(ws.planSet.planYear),
    priceTable: priceTableFor(ws.planSet.planYear),
    region: workspaceRegion(ws),
    runs,
    seed,
  });
}
