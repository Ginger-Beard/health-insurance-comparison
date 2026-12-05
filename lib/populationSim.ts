// The population estimate: replay real people's years from the survey instead of asking the user
// to describe their care. Pure and seeded: the same inputs always give the same picture.
//
// Each simulated year draws one year profile per covered person from the age band containing
// their age (`profileBandForAge`: e.g. 30-44; 65 and over use the oldest band, 55-64) in the
// bundled profile table (data/profiles/<year>.json, shape v2, built by
// data/research/scripts/build_profiles.py from bins of at least 11 surveyed people). Every plan
// prices the same draw with its own cost-share rules (`calculatePlanCostFromBills`), and taxes are
// applied exactly as in the detailed estimate.
//
// A bin holds, per category of care, [share, items]: the share of the bin's people who had that
// care and, per such person, one item per price band (stays: per stay-length band). The draw keeps
// that spread: for each category with share < 1 one uniform decides whether the person had it this
// year (a per-person presence mask, kept with the bin so every plan is priced on the same draw),
// and each item of a present category becomes one bill. The mean is the bin's mean (share x
// items), so the table's person-level means are still reproduced; pricing a single averaged year
// instead charged deductibles and copays as if everyone in a bin had a little of everything, which
// overstated out-of-pocket costs (see data/research/scripts/bin_bias_harness.py, local only).
//
// Family members are not drawn independently: spending is correlated within a family (the
// survey's rank correlations of band spending positions, `familyCorrelation`: adult-adult,
// adult-child, child-child by the person's tier slot `coveredAs`). A normal copula draws z ~ N(0, R)
// with R[i][j] = 2 sin(pi x rho_s / 6), u = Phi(z), and each person's bin is the one at position u
// of their conditioned distribution with the bins ordered by spending (percentile midpoint, then
// mean total). Each person's own distribution is unchanged; only who is heavy together changes.
//
// Expected care (one control per person, the same stored value as the detailed estimate's level)
// narrows the draw to a range of the band's spending percentiles:
//   light = bottom half (0-50th), typical = everyone, heavy = top half (50th-100th),
//   very heavy = top fifth (80th-100th).
// A bin that straddles an edge keeps the share of its weight inside the range.
//
// Expecting a baby: an adult marked as expecting draws from the survey's birth-year bins
// (`specialBands.birthMother`, women with a childbirth stay) instead of their age band, and a
// newborn is added as a covered person of their own (`specialBands.newborn`) when the tier covers
// children, with three labelled defaults the survey cannot give (NEWBORN_DEFAULTS in
// lib/defaults.ts). Everyone else keeps drawing births at survey rates inside their age band.
//
// Prices: the profiles hold national 2024 payments. Where the price table (data/prices/<year>.json)
// has a regional and a national figure for the matching measure (both reliable: at least 60 cases
// and a relative standard error of at most 30%, which the export enforces), a category's amounts
// are scaled by regional mean / national mean for the state chosen under Taxes; otherwise they stay
// national. Where a plan has a looked-up network price for the category's price key, that plan's
// amounts are scaled instead by network price / the survey's national typical (median) price, and
// its line items say "network".
//
// Trend: survey-year dollars are scaled to the plan year by CMS projected growth in private
// insurance spending per enrollee for the category's type of service (lib/trend.ts, basis
// 'perEnrollee'; counts unchanged). The factor multiplies the regional/national scale only. A
// network-price scale (network price / the untrended survey median) is never trended: network
// prices are current negotiated rates, so dividing by the survey-year median already brings the
// category to network prices.

import { applyTaxes, calculatePlanCostFromBills, networkPriceValues } from './calculator';
import type { Bill, BillService, BillsPerson, CalcOptions, Category, PlanResult, TaxResult } from './calculator';
import { NEWBORN_DEFAULTS } from './defaults';
import { priceTableFor } from '../data/prices';
import { profileTableFor } from '../data/profiles';
import { calcOptionsFor } from './comparison';
import { surveyPriceBook, workspaceRegion } from './priceBasis';
import { coveredAsOf, personAge, tierHasChildren } from './household';
import { profileTrendFactors, trendSummary } from './trend';
import type { TrendSummary } from './trend';
import type { CoverageTier, CoveredAs, PlanDoc, PriceAssumptions, RiskLevel, TaxOptions, Workspace } from './schema';
import { lookupCell } from './surveyTables';
import type { CensusRegion, DoctorFeeMeasureKey, PriceCell, PriceMeasureKey, PriceTable, ProfileBandInfo, ProfileBin, ProfileCategory, ProfileItem, ProfileTable } from './surveyTables';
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
  /** The doctor-fee share measure for the category's facility bills (copay plans whose doctor fees go to the deductible). */
  doctorFeeKey?: DoctorFeeMeasureKey;
  /** Fills on the preventive-medicine list (priced before the deductible on plans that say so). */
  preventiveList?: boolean;
  /** Pregnancy care: priced by the plan's own pregnancy rows when it has them (`PlanDoc.maternity`, see `Bill.maternity`). */
  maternity?: 'prenatal' | 'delivery';
}

/**
 * Approximations, in one place:
 *  - preventive and prenatal visits are priced at no charge (most in-network plans cover them in
 *    full; a check-up that also treats a problem may in fact be billed partly as a sick visit);
 *    on a plan with its own pregnancy rows (`PlanDoc.maternity`, read from its SBC) prenatal
 *    visits follow its pregnancy office-visit row instead, and a childbirth stay is split into a
 *    facility part and a doctors' part priced by its childbirth rows (`splitDelivery`);
 *  - "other office visits" (providers other than primary care and specialist doctors) use the
 *    specialist rule;
 *  - other hospital outpatient visits (clinic visits, infusions, hospital-based therapy) use the
 *    plan's outpatient facility rule (its outpatient surgery cost share), as hospital outpatient
 *    care is billed by the facility; a facility copay larger than the visit's bill charges the
 *    bill (the engine never charges a copay above the bill). They are not rescaled by a network
 *    price (a surgery price says nothing about clinic visits) nor regionally;
 *  - prescription cost bands stand in for formulary tiers (low -> generic, middle -> preferred
 *    brand, high -> specialty); the survey has no tier flag;
 *  - "tests" are office/outpatient events with no doctor seen whose only services were lab work,
 *    X-rays, ultrasound, mammogram or EKG; tests done during a doctor visit are inside that visit;
 *  - "<band> (preventive-medicine list)": fills of the medicine classes in IRS Notice 2019-45's list
 *    (the table's `preventiveRx`, GLP-1 class left out). Priced like the band's other fills unless
 *    the plan says it pays listed preventive medicines before the deductible
 *    (`PlanDoc.preventiveRxBeforeDeductible`); the plan's own list may differ.
 */
export const CATEGORY_RULES: Record<ProfileCategory, CategoryRule> = {
  preventive: { service: 'preventive', category: 'visits', label: 'Check-ups, well-child exams and shots' },
  prenatal: { service: 'preventive', category: 'maternity', label: 'Prenatal visits', maternity: 'prenatal' },
  pcp: { service: 'pcp', category: 'visits', label: 'Primary care visits', priceKey: 'pcp', regionMeasure: 'pcpVisit' },
  specialist: { service: 'specialist', category: 'visits', label: 'Specialist visits', priceKey: 'specialist', regionMeasure: 'specialistVisit' },
  otherOffice: { service: 'specialist', category: 'visits', label: 'Other office visits', regionMeasure: 'specialistVisit' },
  telehealth: { service: 'telehealth', category: 'visits', label: 'Telehealth visits', priceKey: 'telehealth', regionMeasure: 'telehealthVisit' },
  mentalHealth: { service: 'mentalHealth', category: 'visits', label: 'Counseling and mental health visits', priceKey: 'mentalHealth', regionMeasure: 'mentalHealthVisit' },
  physicalTherapy: { service: 'physicalTherapy', category: 'visits', label: 'Physical therapy visits', priceKey: 'physicalTherapy', regionMeasure: 'physicalTherapyVisit' },
  chiro: { service: 'chiroAcupuncture', category: 'visits', label: 'Chiropractic and acupuncture visits', priceKey: 'chiroAcupuncture', regionMeasure: 'chiropractorVisit' },
  imaging: { service: 'imaging', category: 'diagnostics', label: 'MRI and CT scans', priceKey: 'imaging', regionMeasure: 'hospitalOutpatientMriCt' },
  tests: { service: 'labXray', category: 'diagnostics', label: 'Lab tests, X-rays and other tests', priceKey: 'labXray' },
  er: { service: 'emergencyRoom', category: 'hospital', label: 'Emergency room visits (not admitted)', priceKey: 'emergencyRoom', regionMeasure: 'erVisitNotAdmitted', doctorFeeKey: 'erVisitNotAdmitted' },
  inpatient: { service: 'inpatient', category: 'hospital', label: 'Hospital stays', priceKey: 'inpatientPerDay', regionMeasure: 'inpatientStayNonChildbirth', doctorFeeKey: 'inpatientStayNonChildbirth' },
  delivery: { service: 'inpatient', category: 'maternity', label: 'Childbirth stays', priceKey: 'delivery', regionMeasure: 'deliveryStay', doctorFeeKey: 'deliveryStay', maternity: 'delivery' },
  opSurgery: { service: 'outpatientSurgery', category: 'hospital', label: 'Outpatient surgery', priceKey: 'outpatientSurgery', regionMeasure: 'outpatientSurgery', doctorFeeKey: 'outpatientSurgery' },
  opOther: { service: 'outpatientSurgery', category: 'hospital', label: 'Other hospital outpatient visits', doctorFeeKey: 'hospitalOutpatientOther' },
  rxGenericLike: { service: 'rxGeneric', category: 'prescriptions', label: 'Prescriptions, low-cost band', priceKey: 'rxGeneric' },
  rxBrandLike: { service: 'rxPreferred', category: 'prescriptions', label: 'Prescriptions, middle-cost band', priceKey: 'rxPreferred' },
  rxSpecialtyLike: { service: 'rxSpecialty', category: 'prescriptions', label: 'Prescriptions, high-cost band', priceKey: 'rxSpecialty' },
  rxGenericLikeListed: { service: 'rxGeneric', category: 'prescriptions', label: 'Preventive-list medicines, low-cost band', priceKey: 'rxGeneric', preventiveList: true },
  rxBrandLikeListed: { service: 'rxPreferred', category: 'prescriptions', label: 'Preventive-list medicines, middle-cost band', priceKey: 'rxPreferred', preventiveList: true },
  rxSpecialtyLikeListed: { service: 'rxSpecialty', category: 'prescriptions', label: 'Preventive-list medicines, high-cost band', priceKey: 'rxSpecialty', preventiveList: true },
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

/** Mean dollars per person of a bin (share x items, every category). */
export function binMeanTotal(bin: ProfileBin): number {
  let t = 0;
  for (const v of Object.values(bin.values)) if (v) t += v[0] * v[1].reduce((a, it) => a + it[1], 0);
  return t;
}

/**
 * A band's bins in spending order: by percentile midpoint (pLo + pHi) / 2, then mean total (the
 * adult bands list the hospital-stay bins last, and their percentile ranges overlap the others').
 * The copula's position u means something only in this order.
 */
export function spendingOrder(bins: readonly ProfileBin[]): number[] {
  const mean = bins.map(binMeanTotal);
  return bins.map((_, i) => i).sort((x, y) => (bins[x].pLo + bins[x].pHi) / 2 - (bins[y].pLo + bins[y].pHi) / 2 || mean[x] - mean[y] || x - y);
}

/** A band's bins with their conditioned weights, as a cumulative distribution in spending order. */
export interface BandDraw {
  /** Indices into the band's bins with positive conditioned weight, in spending order. */
  index: number[];
  /** Cumulative conditioned weight share, ending at 1. */
  cum: number[];
}

/** The conditioned distribution of a band's bins for a percentile range, in spending order. */
export function bandDraw(bins: readonly ProfileBin[], range: readonly [number, number]): BandDraw {
  const [lo, hi] = range;
  const index: number[] = [];
  const w: number[] = [];
  for (const i of spendingOrder(bins)) {
    const b = bins[i];
    const width = b.pHi - b.pLo;
    const overlap = Math.max(0, Math.min(hi, b.pHi) - Math.max(lo, b.pLo));
    const share = width > 0 ? overlap / width : b.pLo >= lo && b.pHi <= hi ? 1 : 0;
    if (share > 0 && b.weight > 0) {
      index.push(i);
      w.push(b.weight * share);
    }
  }
  const total = w.reduce((a, b) => a + b, 0);
  let c = 0;
  const cum = w.map((x) => (c += x / total));
  if (cum.length) cum[cum.length - 1] = 1;
  return { index, cum };
}

/** The bin at position u (0-1) of a conditioned distribution. */
export function pickBin(d: BandDraw, u: number): number {
  let lo = 0;
  let hi = d.cum.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (u < d.cum[mid]) hi = mid;
    else lo = mid + 1;
  }
  return d.index[lo];
}

// ---------------------------------------------------------------------------
// Family correlation (normal copula)
// ---------------------------------------------------------------------------

/** Within-family rank correlations (Spearman) of band spending positions, by pair kind. */
export interface FamilyRankCorrelation {
  adultAdult: number;
  adultChild: number;
  childChild: number;
}

/** The published correlations of a profile table (its `familyCorrelation` Spearman figures). */
export const tableCorrelation = (t: Pick<ProfileTable, 'familyCorrelation'>): FamilyRankCorrelation => ({
  adultAdult: t.familyCorrelation.adultAdult.spearman,
  adultChild: t.familyCorrelation.adultChild.spearman,
  childChild: t.familyCorrelation.childChild.spearman,
});

/** The normal-copula correlation that gives a rank correlation: 2 sin(pi x rho_s / 6). */
export const copulaRho = (spearman: number): number => 2 * Math.sin((Math.PI * spearman) / 6);

/** The copula correlation matrix for people of these kinds (1 on the diagonal). */
export function copulaMatrix(kinds: readonly CoveredAs[], corr: FamilyRankCorrelation): number[][] {
  return kinds.map((a, i) =>
    kinds.map((b, j) => (i === j ? 1 : copulaRho(a === 'adult' && b === 'adult' ? corr.adultAdult : a === 'child' && b === 'child' ? corr.childChild : corr.adultChild)))
  );
}

/** Lower Cholesky factor of a symmetric matrix, or null when it is not positive definite. */
export function cholesky(m: readonly (readonly number[])[]): number[][] | null {
  const n = m.length;
  const L = m.map(() => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = m[i][j];
      for (let k = 0; k < j; k++) sum -= L[i][k] * L[j][k];
      if (i === j) {
        if (!(sum > 1e-12)) return null;
        L[i][i] = Math.sqrt(sum);
      } else L[i][j] = sum / L[j][j];
    }
  }
  return L;
}

/**
 * The copula factor for a household, or null for independent draws: one person, every correlation
 * zero, or a matrix that is not positive definite (then the draws fall back to independence, which
 * keeps every person's own distribution exactly).
 */
export function copulaFactor(kinds: readonly CoveredAs[], corr: FamilyRankCorrelation | null): number[][] | null {
  if (!corr || kinds.length < 2) return null;
  const R = copulaMatrix(kinds, corr);
  if (R.every((row, i) => row.every((x, j) => i === j || x === 0))) return null;
  return cholesky(R);
}

/** Standard normal distribution function (W. J. Cody's rational approximation of erfc, |error| < 1e-14). */
export function normalCdf(z: number): number {
  if (!Number.isFinite(z)) return z > 0 ? 1 : 0;
  const x = Math.abs(z) / Math.SQRT2;
  let erfc: number;
  if (x < 0.5) {
    const t = x * x;
    const top = (((0.185777706184603153 * t + 3.16112374387056560) * t + 113.864154151050156) * t + 377.485237685302021) * t + 3209.37758913846947;
    const bot = (((t + 23.6012909523441209) * t + 244.024637934444173) * t + 1282.61652607737228) * t + 2844.23683343917062;
    erfc = 1 - (x * top) / bot;
  } else if (x < 4) {
    const top =
      (((((((2.15311535474403846e-8 * x + 0.564188496988670089) * x + 8.88314979438837594) * x + 66.1191906371416295) * x + 298.635138197400131) * x + 881.952221241769090) * x + 1712.04761263407058) * x + 2051.07837782607147) * x + 1230.33935479799725;
    const bot = (((((((x + 15.7449261107098347) * x + 117.693950891312499) * x + 537.181101862009858) * x + 1621.38957456669019) * x + 3290.79923573345963) * x + 4362.61909014324716) * x + 3439.36767414372164) * x + 1230.33935480374942;
    erfc = (Math.exp(-x * x) * top) / bot;
  } else {
    const t = 1 / (x * x);
    const top = ((((0.0163153871373020978 * t + 0.305326634961232344) * t + 0.360344899949804439) * t + 0.125781726111229246) * t + 0.0160837851487422766) * t + 6.58749161529837803e-4;
    const bot = ((((t + 2.56852019228982242) * t + 1.87295284992346725) * t + 0.527905102951428412) * t + 0.0605183413124413191) * t + 0.00233520497626869185;
    erfc = (Math.exp(-x * x) / x) * (0.564189583547756287 - (t * top) / bot);
  }
  return z >= 0 ? 1 - erfc / 2 : erfc / 2;
}

/**
 * `runs` draws of every person's position (0-1) for a household of these kinds, as the simulation
 * makes them (same generator, no presence draws in between): for tests of the copula.
 */
export function familyPositions(kinds: readonly CoveredAs[], corr: FamilyRankCorrelation | null, runs: number, seed: number): Float64Array[] {
  const rand = mulberry32(seed);
  const L = copulaFactor(kinds, corr);
  const out = kinds.map(() => new Float64Array(runs));
  const u = new Float64Array(kinds.length);
  for (let r = 0; r < runs; r++) {
    positions(kinds.length, L, rand, u);
    kinds.forEach((_, j) => (out[j][r] = u[j]));
  }
  return out;
}

/** One position per person: correlated through the copula factor L, else independent uniforms. */
function positions(n: number, L: number[][] | null, rand: () => number, out: Float64Array): void {
  if (!L) {
    for (let j = 0; j < n; j++) out[j] = rand();
    return;
  }
  // Box-Muller normals, two per pair of uniforms.
  const z = new Array<number>(n);
  for (let j = 0; j < n; j += 2) {
    const r = Math.sqrt(-2 * Math.log(1 - rand()));
    const t = 2 * Math.PI * rand();
    z[j] = r * Math.cos(t);
    if (j + 1 < n) z[j + 1] = r * Math.sin(t);
  }
  for (let i = 0; i < n; i++) {
    let x = 0;
    for (let k = 0; k <= i; k++) x += L[i][k] * z[k];
    out[i] = normalCdf(x);
  }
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
 * The regional/national scales with the trend to the plan year multiplied in (one factor per
 * category). The source labels are unchanged. Apply before `planScales`, never to a network scale.
 */
export function trendScales(scales: ScaleSet, factors: Record<ProfileCategory, number>): ScaleSet {
  const out = {} as ScaleSet;
  for (const c of PROFILE_CATEGORIES) out[c] = { ...scales[c], factor: scales[c].factor * (factors[c] ?? 1) };
  return out;
}

/**
 * The survey's national median a network price for a key is divided by. MRI/CT follows the setting
 * the user picked for the lookup (`networkPrices.source.setting`): the hospital-outpatient median
 * for 'hospital', the office median (the price book's typical) for 'independent'. Other keys: the
 * price book's national typical (median). null when the survey has no figure (an unsourced default
 * such as lab/X-ray), so the network price cannot rescale survey amounts.
 */
export function networkScaleBase(key: keyof PriceAssumptions, plan: Pick<PlanDoc, 'networkPrices'>, table: PriceTable): number | null {
  if (key === 'imaging' && plan.networkPrices?.source?.setting === 'hospital') {
    const h = lookupCell<PriceCell>(table.measures.hospitalOutpatientMriCt, null);
    const med = h?.cell.median;
    return typeof med === 'number' && med > 0 ? med : null;
  }
  const base = surveyPriceBook(table, null)[key];
  return base.origin === 'survey' && base.typical > 0 ? base.typical : null;
}

/**
 * One plan's scaling: its network price / the survey's national median (`networkScaleBase`) where
 * the plan has a network price and the survey has a figure for that key; the regional scaling
 * elsewhere. Only these categories use a network price (`scaling.networkCategories`); a network
 * price for a key no category uses, or without a survey figure, is looked up but not used.
 */
export function planScales(plan: PlanDoc, table: PriceTable, regional: ScaleSet): ScaleSet {
  const own = networkPriceValues(plan);
  if (Object.keys(own).length === 0) return regional;
  const out = { ...regional };
  for (const c of PROFILE_CATEGORIES) {
    const key = CATEGORY_RULES[c].priceKey;
    if (!key) continue;
    const network = own[key];
    if (network === undefined) continue;
    const base = networkScaleBase(key, plan, table);
    if (base === null) continue;
    out[c] = { factor: network / base, source: 'network' };
  }
  return out;
}

/** The price keys a plan's network prices are used for in the population estimate (the rest are looked up only). */
export function populationNetworkKeys(plan: PlanDoc, table: PriceTable): Set<keyof PriceAssumptions> {
  const own = networkPriceValues(plan);
  const out = new Set<keyof PriceAssumptions>();
  for (const c of PROFILE_CATEGORIES) {
    const key = CATEGORY_RULES[c].priceKey;
    if (key && own[key] !== undefined && networkScaleBase(key, plan, table) !== null) out.add(key);
  }
  return out;
}

/** One category's items as bills, scaled. */
function itemBills(c: ProfileCategory, items: readonly ProfileItem[], s: CategoryScale, over: Partial<Bill> = {}): Bill[] {
  const rule = CATEGORY_RULES[c];
  return items.map((it) => ({
    service: rule.service,
    quantity: it[0],
    allowedTotal: it[1] * s.factor,
    ...(it.length > 2 ? { nights: it[2] } : {}),
    category: rule.category,
    label: rule.label,
    priceSource: s.source === 'network' ? ('network' as const) : ('assumed' as const),
    ...(rule.doctorFeeKey ? { doctorFeeKey: rule.doctorFeeKey } : {}),
    ...(rule.preventiveList ? { preventiveList: true } : {}),
    ...(rule.maternity ? { maternity: rule.maternity } : {}),
    ...over,
  }));
}

/**
 * A bin's categories split for the presence draw: `optional` lists the categories with share < 1,
 * in table order; bit k of a person's presence mask says whether optional[k] happened this year.
 */
export function optionalCategories(bin: ProfileBin): ProfileCategory[] {
  return PROFILE_CATEGORIES.filter((c) => {
    const v = bin.values[c];
    return !!v && v[0] < 1;
  });
}

/**
 * A bin's year as bills for one presence mask (bit k = optional category k present; categories with
 * share 1 are always present), scaled. `mask` omitted: every category present (the year of a person
 * who had all of the bin's kinds of care, not its average). `exclude`: categories left out.
 */
export function binBills(bin: ProfileBin, scales: ScaleSet, mask?: number, exclude?: ReadonlySet<ProfileCategory>): Bill[] {
  const bills: Bill[] = [];
  let k = 0;
  for (const c of PROFILE_CATEGORIES) {
    const v = bin.values[c];
    if (!v) continue;
    const optional = v[0] < 1;
    const present = !optional || mask === undefined || (mask & (1 << k)) !== 0;
    if (optional) k++;
    if (!present || exclude?.has(c)) continue;
    bills.push(...itemBills(c, v[1], scales[c]));
  }
  return bills;
}

/** A bin's mean year as bills (share x items: the average the presence draw reproduces). */
export function binMeanBills(bin: ProfileBin, scales: ScaleSet): Bill[] {
  const bills: Bill[] = [];
  for (const c of PROFILE_CATEGORIES) {
    const v = bin.values[c];
    if (!v) continue;
    bills.push(...itemBills(c, v[1].map((it) => it.map((x) => x * v[0]) as ProfileItem), scales[c]));
  }
  return bills;
}

const billTotal = (bills: readonly Bill[]) => bills.reduce((s, b) => s + b.allowedTotal, 0);

// ---------------------------------------------------------------------------
// Expecting a baby
// ---------------------------------------------------------------------------

/** The newborn's survey categories that defaults replace (see NEWBORN_DEFAULTS). */
const NEWBORN_REPLACED: ReadonlySet<ProfileCategory> = new Set<ProfileCategory>(['inpatient', 'pcp']);

/** Survey-based prices for the newborn's default care, from the newborn band. */
export interface NewbornPrices {
  /** Average stay of the surveyed babies who had one: dollars and nights per stay. */
  stay: { dollars: number; nights: number };
  /** Average primary-care visit payment of the surveyed babies. */
  visit: number;
}

export function newbornPrices(t: Pick<ProfileTable, 'specialBands'>): NewbornPrices {
  const band = t.specialBands.newborn;
  let stays = 0;
  let dollars = 0;
  let nights = 0;
  for (const b of band.bins) {
    const v = b.values.inpatient;
    if (!v) continue;
    for (const it of v[1]) {
      stays += b.weight * v[0] * it[0];
      dollars += b.weight * v[0] * it[1];
      nights += b.weight * v[0] * (it[2] ?? 0);
    }
  }
  const [visits, visitDollars] = band.check.means.pcp;
  return { stay: { dollars: stays > 0 ? dollars / stays : 0, nights: stays > 0 ? nights / stays : 0 }, visit: visits > 0 ? visitDollars / visits : 0 };
}

const BIRTH_CATEGORY: Category = 'birth';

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
  /** Tier slot, for the family correlation's pair kinds (default: from age, adult at 18). */
  coveredAs?: CoveredAs;
  /** Expecting a baby this plan year: drawn from the birth-year bins (adults only). */
  expectingBaby?: boolean;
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
  /** Within-family rank correlations; default the table's; null = independent draws. */
  correlation?: FamilyRankCorrelation | null;
  /**
   * Add the expected baby as a covered person (default: when someone is expecting and the tier in
   * `options` covers children). False prices the year without the baby (the UI says so).
   */
  includeNewborn?: boolean;
}

export interface ExampleYear {
  result: PlanResult;
  tax: TaxResult;
  /** After-tax net cost when tax savings are on (otherwise plain net cost). */
  total: number;
}

/** One plan's worst case: a year that reaches the out-of-pocket maximum for the tier. */
export interface PopulationWorstCase {
  /** Annual premiums + the tier's out-of-pocket maximum - employer HSA money actually credited. */
  worstCase: number;
  /** The same after tax savings (and any FSA forfeiture); equals `worstCase` when tax savings are off. */
  afterTaxWorstCase: number;
  /** The figure to show, on the same basis as the other population figures (`afterTaxWorstCase`, which equals the plain one when tax is off). */
  total: number;
}

/** One itemised household year, priced on every plan. */
export interface ExampleHouseholdYear<P extends number> {
  /** Position of the household among all simulated households ordered by bills before insurance (50 = the middle one). */
  percentile: P;
  /** That household's bills before insurance. */
  billed: number;
  plans: Record<string, ExampleYear>;
}

export interface PopulationResult extends SimulationResult {
  /**
   * The plan cheapest for the MOST households in each of `slices` equal slices of households,
   * lightest to heaviest by bills before insurance (the majority winner; a tie goes to the plan
   * with the lower average cost in the slice). For the chart only: a slice's winner is generally
   * not cheapest for every household in it, so never state a slice share as a household share.
   */
  cheapestBySlice: string[];
  /** Per slice (same order), how many households each plan was cheapest for (plan id -> count). */
  winsBySlice: Record<string, number>[];
  /**
   * Per plan id, how many simulated households it was cheapest for in each third of the
   * households ordered by bills before insurance (lightest, middle, heaviest third). The counts add
   * up to `stats[id].winShare x runs`; the verdict says where a plan's wins fall from them.
   */
  winsByThird: Record<string, [number, number, number]>;
  /**
   * THE "typical year" per plan id: the median of that plan's simulated yearly costs
   * (= `stats[id].p50`, after tax as every population figure). The one figure to call "typical".
   */
  typicalYear: Record<string, number>;
  /**
   * Itemised example years: ONE simulated household (the middle one, and the one heavier than 9 in
   * 10, by bills before insurance) priced on every plan, with line items. Its cost on a plan is
   * generally not the plan's typical year (the household with middling bills is not the one with
   * the median cost on every plan), so label it as an example household, not as "typical".
   */
  exampleYears: {
    middle: ExampleHouseholdYear<50>;
    heavy: ExampleHouseholdYear<90>;
  };
  /** Per plan id: the worst case for the tier (premiums + out-of-pocket maximum - employer HSA credited). */
  worstCase: Record<string, PopulationWorstCase>;
  /**
   * Per category: how amounts were scaled ('region', 'national'; factors without trend), the trend
   * factor to the plan year per category (all 1 without a plan year), and per plan which categories
   * used network prices (those are not trended).
   */
  scaling: { regional: ScaleSet; trend: Record<ProfileCategory, number>; networkCategories: Record<string, ProfileCategory[]> };
  /** The overall trend from the survey year to the plan year (null without a plan year). */
  trend: TrendSummary | null;
  dataYear: number;
  /**
   * Who was drawn: whether someone is expecting, whether the baby was priced (the tier must cover
   * children), how many people were priced, and whether the family correlation was applied.
   */
  drawn: { expecting: boolean; newbornIncluded: boolean; people: number; correlated: boolean };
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
  const { plans, tax, planYear, profiles, priceTable, region } = input;
  const runs = input.runs ?? DEFAULT_POPULATION_RUNS;
  const slices = input.slices ?? 50;
  const rand = mulberry32(input.seed ?? DEFAULT_POPULATION_SEED);
  // Without HSA settings in the options, take them from the tax options (employer minimum, your choice).
  const options: CalcOptions = input.options.hsa
    ? input.options
    : { ...input.options, hsa: { hsaChoice: tax.hsaChoice, hsaContribution: tax.hsaContribution, employerHsaMinPerPaycheck: tax.employerHsaMinPerPaycheck, onMedicare: tax.onMedicare, planYear } };
  const planIds = plans.map((p) => p.id);
  const regionalOnly = regionalScales(priceTable, region);
  // Trend to the plan year multiplies the regional/national scales; network scales replace them per plan (untrended).
  const trendFactors = profileTrendFactors(profiles.dataYear, planYear);
  const regional = trendScales(regionalOnly, trendFactors);
  const scalesByPlan = plans.map((p) => planScales(p, priceTable, regional));

  // Who is drawn: the people, an expecting adult from the birth-year bins, and the baby when the
  // tier covers children. The baby is not a household member, so the household's 10-person limit
  // does not apply to it (a full household of 10 plus the baby is priced as 11 people).
  const mother = input.people.find((p) => p.expectingBaby && (p.coveredAs ?? (p.age >= 18 ? 'adult' : 'child')) === 'adult');
  const withBaby = !!mother && (input.includeNewborn ?? tierHasChildren(options.tier));
  type Drawn = { name: string; key: string; bins: ProfileBin[]; draw: BandDraw; optional: ProfileCategory[][]; kind: CoveredAs; newborn: boolean; mother: boolean };
  const binSets: Record<string, ProfileBin[]> = { ...profiles.bands, '@birthMother': profiles.specialBands.birthMother.bins, '@newborn': profiles.specialBands.newborn.bins };
  const persons: Drawn[] = input.people.map((p) => {
    const isMother = p === mother;
    // The birth-year bins are only 5, so the expected-care level is not applied to them (a range of
    // percentiles would leave one or two bins); everyone else is conditioned as usual.
    const key = isMother ? '@birthMother' : profileBandForAge(profiles, p.age).key;
    const bins = binSets[key];
    return { name: p.name, key, bins, draw: bandDraw(bins, CARE_RANGE[isMother ? 'typical' : p.care ?? 'typical']), optional: bins.map(optionalCategories), kind: p.coveredAs ?? (p.age >= 18 ? 'adult' : 'child'), newborn: false, mother: isMother };
  });
  if (withBaby) {
    const bins = binSets['@newborn'];
    persons.push({ name: 'Baby (born this plan year)', key: '@newborn', bins, draw: bandDraw(bins, CARE_RANGE.typical), optional: bins.map(optionalCategories), kind: 'child', newborn: true, mother: false });
  }
  const motherIdx = withBaby ? persons.findIndex((x) => x.mother) : -1;
  const P = persons.length;
  const L = copulaFactor(persons.map((x) => x.kind), input.correlation === undefined ? tableCorrelation(profiles) : input.correlation);

  // With the baby: the newborn's share of the birth stay moves from the mother's bill to the baby's
  // (total unchanged), the baby's survey stays and primary-care visits are replaced by the defaults.
  const nbShare = NEWBORN_DEFAULTS.birthBillShare.value;
  const nbPrices = withBaby ? newbornPrices(profiles) : null;
  const relabelBirth = (bills: Bill[]): Bill[] => (withBaby ? bills.map((b) => (b.category === 'maternity' ? { ...b, category: BIRTH_CATEGORY } : b)) : bills);

  // Bills per (scale set, person, bin, mask), built lazily. Scale set -1 = regional (household bills before insurance).
  const cache = new Map<string, Bill[]>();
  const billsFor = (planIdx: number, j: number, bin: number, mask: number, motherBin: number): Bill[] => {
    const x = persons[j];
    const key = `${planIdx}|${j}|${bin}|${mask}|${x.newborn ? motherBin : ''}`;
    let out = cache.get(key);
    if (out) return out;
    const scales = planIdx < 0 ? regional : scalesByPlan[planIdx];
    const b = x.bins[bin];
    if (x.mother && withBaby) {
      out = relabelBirth(binBills(b, scales, mask).map((bill) => (bill.service === 'inpatient' && bill.category === 'maternity' ? { ...bill, allowedTotal: bill.allowedTotal * (1 - nbShare) } : bill)));
    } else if (x.newborn && nbPrices) {
      const mb = persons[motherIdx].bins[motherBin];
      const birth = mb.values.delivery;
      const stayOn = (mask & (1 << x.optional[bin].length)) !== 0;
      const own = binBills(b, scales, mask, NEWBORN_REPLACED).map((bill) => ({ ...bill, category: BIRTH_CATEGORY }));
      const extra: Bill[] = [];
      if (birth) {
        // The mother's birth-stay items (share 1 in every birth-year bin) carry the baby's part.
        for (const it of birth[1]) extra.push({ service: 'inpatient', quantity: it[0] * birth[0], allowedTotal: it[1] * birth[0] * nbShare * scales.delivery.factor, nights: (it[2] ?? 0) * birth[0], category: BIRTH_CATEGORY, label: 'Newborn care during the birth stay', priceSource: scales.delivery.source === 'network' ? 'network' : 'assumed', doctorFeeKey: 'deliveryStay', maternity: 'delivery' });
      }
      if (stayOn && nbPrices.stay.dollars > 0) {
        extra.push({ service: 'inpatient', quantity: 1, allowedTotal: nbPrices.stay.dollars * scales.inpatient.factor, nights: nbPrices.stay.nights, category: BIRTH_CATEGORY, label: "Baby's own hospital stay", priceSource: scales.inpatient.source === 'network' ? 'network' : 'assumed', doctorFeeKey: 'inpatientStayNonChildbirth' });
      }
      const visits = NEWBORN_DEFAULTS.sickVisits.value;
      if (visits > 0 && nbPrices.visit > 0) {
        extra.push({ service: 'pcp', quantity: visits, allowedTotal: visits * nbPrices.visit * scales.pcp.factor, category: BIRTH_CATEGORY, label: "Baby's sick visits", priceSource: scales.pcp.source === 'network' ? 'network' : 'assumed' });
      }
      out = [...own, ...extra];
    } else {
      out = relabelBirth(binBills(b, scales, mask));
    }
    cache.set(key, out);
    return out;
  };

  const binOf: Int32Array = new Int32Array(runs * Math.max(1, P));
  const maskOf: Int32Array = new Int32Array(runs * Math.max(1, P));
  const costs: number[][] = plans.map(() => new Array(runs));
  const wins = plans.map(() => 0);
  const winner = new Int32Array(runs);
  const regret = plans.map(() => 0);
  const billed: number[] = new Array(runs);
  const u = new Float64Array(Math.max(1, P));

  const yearOf = (run: number, planIdx: number): BillsPerson[] =>
    persons.map((x, j) => ({ name: x.name, bills: billsFor(planIdx, j, binOf[run * P + j], maskOf[run * P + j], motherIdx >= 0 ? binOf[run * P + motherIdx] : 0) }));
  const priceDraw = (run: number, planIdx: number): { result: PlanResult; tax: TaxResult } => {
    const result = calculatePlanCostFromBills(plans[planIdx], yearOf(run, planIdx), options);
    return { result, tax: applyTaxes(plans[planIdx], result, tax, planYear) };
  };

  for (let run = 0; run < runs; run++) {
    // Draw phase: each person's bin (positions through the copula), then one presence uniform per
    // optional category of that bin (the newborn: one more for the default separate stay).
    positions(P, L, rand, u);
    for (let j = 0; j < P; j++) {
      const x = persons[j];
      const bin = pickBin(x.draw, u[j]);
      let mask = 0;
      const opt = x.optional[bin];
      for (let k = 0; k < opt.length; k++) if (rand() < x.bins[bin].values[opt[k]]![0]) mask |= 1 << k;
      if (x.newborn && rand() < NEWBORN_DEFAULTS.separateStayChance.value) mask |= 1 << opt.length;
      binOf[run * P + j] = bin;
      maskOf[run * P + j] = mask;
    }
    let total = 0;
    for (const person of yearOf(run, -1)) total += billTotal(person.bills);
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
      winner[run] = best;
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
  const winsBySlice: Record<string, number>[] = [];
  const winsByThird: Record<string, [number, number, number]> = Object.fromEntries(planIds.map((id) => [id, [0, 0, 0] as [number, number, number]]));
  if (plans.length > 0) {
    // Where each plan's winning households are: thirds of the households by bills before insurance.
    for (let k = 0; k < runs; k++) winsByThird[planIds[winner[order[k]]]][Math.min(2, Math.floor((k * 3) / runs))] += 1;
    for (let s = 0; s < slices; s++) {
      const from = Math.floor((s * runs) / slices);
      const to = Math.floor(((s + 1) * runs) / slices);
      const count = Math.max(1, to - from);
      const point: CurvePoint = { percentile: ((s + 0.5) * 100) / slices, billed: 0, costs: Object.fromEntries(planIds.map((id) => [id, 0])) };
      const sliceWins: Record<string, number> = Object.fromEntries(planIds.map((id) => [id, 0]));
      for (let k = from; k < to; k++) {
        const run = order[k];
        point.billed += billed[run] / count;
        plans.forEach((plan, i) => (point.costs[plan.id] += costs[i][run] / count));
        sliceWins[planIds[winner[run]]] += 1;
      }
      curve.push(point);
      winsBySlice.push(sliceWins);
      // The majority winner: cheapest for the most households of the slice (ties: lower slice average).
      cheapestBySlice.push(planIds.reduce((a, b) => (sliceWins[b] > sliceWins[a] || (sliceWins[b] === sliceWins[a] && point.costs[b] < point.costs[a]) ? b : a)));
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

  const typicalYear: Record<string, number> = {};
  const worstCase: Record<string, PopulationWorstCase> = {};
  plans.forEach((plan) => {
    typicalYear[plan.id] = stats[plan.id].p50;
    // A no-care year carries the tier's premiums, out-of-pocket maximum and credited employer money.
    // Priced on the people drawn (the baby included), so the household limit and the tax figures
    // count the same people as the simulated years.
    const r = calculatePlanCostFromBills(plan, persons.map((x) => ({ name: x.name, bills: [] })), options);
    const t = applyTaxes(plan, r, tax, planYear);
    worstCase[plan.id] = { worstCase: r.worstCase, afterTaxWorstCase: t.afterTaxWorstCase, total: t.afterTaxWorstCase };
  });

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
    winsBySlice,
    winsByThird,
    typicalYear,
    exampleYears:
      runs > 0 && persons.length > 0
        ? { middle: { percentile: 50, ...example(0.5) }, heavy: { percentile: 90, ...example(0.9) } }
        : { middle: { percentile: 50, billed: 0, plans: {} }, heavy: { percentile: 90, billed: 0, plans: {} } },
    worstCase,
    scaling: { regional: regionalOnly, trend: trendFactors, networkCategories },
    trend: planYear === undefined ? null : trendSummary(profiles.dataYear, planYear, 'perEnrollee'),
    dataYear: profiles.dataYear,
    drawn: { expecting: !!mother, newbornIncluded: withBaby, people: P, correlated: L !== null },
  };
}

/** The population estimate for a workspace (profile and price tables chosen for its plan year). */
export function simulateWorkspacePopulation(ws: Workspace, runs?: number, seed?: number): PopulationResult {
  return simulatePopulation({
    plans: ws.planSet.plans,
    people: ws.household.people.map((p) => ({ id: p.id, name: p.name, age: personAge(p), care: p.riskLevel, coveredAs: coveredAsOf(p), ...(p.expectingBaby ? { expectingBaby: true } : {}) })),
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
