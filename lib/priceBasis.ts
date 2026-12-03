// Where every assumed price comes from. One file, one rule per price, so a reviewer can check each
// against the survey table it reads. Pure: no React, no I/O.
//
// Sources, in the order they win (highest first):
//   1. a plan's own network prices (lib/networkPrices/, applied per plan by `effectivePrices` in
//      lib/calculator.ts; not handled here);
//   2. the user's own figure for that price (`priceBasis.overrides`), the same at both levels;
//   3. the anchor question ("What did a regular doctor visit cost you before insurance?"):
//      primary care becomes that figure at both levels, and specialist, telehealth, mental health
//      and urgent care scale by anchor / typical primary-care figure; nothing else changes;
//   4. the bundled survey table (AHRQ MEPS, privately insured people under 65; data/prices/), for
//      the census region of the state chosen under Taxes, else national; a suppressed regional
//      cell falls back to national; scaled from the survey year to the plan year by the CMS
//      projected price growth for that type of service (`trendPriceBook`, lib/trend.ts, before
//      the anchor and the overrides);
//   5. a labelled unsourced default (`UNSOURCED_DEFAULT_PRICES`) where the survey cannot answer or
//      both cells are suppressed.
//
// Every price has two levels, because real bills for the same service vary a lot with where it
// is delivered (a hospital-owned site bills more than an independent office) and with what else
// happens at the visit. The rules per price:
//
//   pcp, specialist, telehealth, mentalHealth, physicalTherapy, chiroAcupuncture (visits):
//       typical = median payment for the visit; high = mean payment, which extra services and
//       hospital-owned practices pull up. Measures: pcpVisit (in-person problem visit to a
//       primary care doctor), specialistVisit (high: specialistVisitExclOncHem, the mean without
//       oncology and hematology visits, which include treatment and average about twice the other
//       specialties), telehealthVisit (telehealth other than counseling),
//       mentalHealthVisit (counseling, any provider), physicalTherapyVisit, chiropractorVisit
//       (the survey's acupuncture cell is too small, so chiropractic stands in for the shared key).
//   echo (ultrasound) and imaging (MRI/CT):
//       typical = median payment for an office-based visit where that test was the only service;
//       high = mean payment for a hospital outpatient department visit where it was the only
//       service (the more expensive setting, including its tail). Both include the visit itself.
//   emergencyRoom: typical = median, high = mean, ER visits that did not end in an admission
//       (facility + doctor).
//   outpatientSurgery: typical = median, high = mean, hospital outpatient visits with surgery.
//   inpatientPerDay: typical = median non-childbirth stay / median nights per stay, so a typical
//       3-night stay costs the median stay; high = average (mean) non-childbirth stay / median
//       nights, so a stay of the median length costs the average stay. (Stay cost barely follows
//       nights, so a per-night ratio of totals under-priced the default stay; see
//       docs/SURVEY_VERIFICATION.md.)
//   delivery: typical = median, high = mean childbirth stay (mother's record, which carries the
//       newborn's routine care).
//   rxGeneric: typical = median, high = mean of the cheapest 80% of all fills ranked by payment.
//   rxPreferred: typical = median, high = mean of fills between the 80th and 95th percentile.
//       The survey has no generic/brand/tier flag: these are cost bands, labelled as such.
//   urgentCare, labXray, rxNonPreferred, rxSpecialty: no survey figure (the survey has no
//       urgent-care setting, records lab work and X-rays only as part of a whole visit's bill,
//       and has no formulary tiers); the unsourced default is used at both levels.
//
// If a regional typical value ends up above the high value (one from the region, one from the
// national fallback), high is raised to typical so typical <= high always holds.
//
// Region labels: 'region' when every cell used is regional, 'national' when none is (saying
// whether the region was "not estimated" in the table or its cells were suppressed), 'mixed' when
// a price combines a regional and a national cell.

import censusRegions from '../data/research/scripts/census_regions.json';
import { priceTableFor } from '../data/prices';
import { PRICE_KEYS } from './schema';
import type { PriceAssumptions, PriceBasis, PriceLevel, Workspace } from './schema';
import { lookupCell } from './surveyTables';
import type { CellScope, CensusRegion, PriceCell, PriceMeasureKey, PriceTable } from './surveyTables';
import { taxData } from './tax';
import { priceTrendFactors } from './trend';

type PriceKey = keyof PriceAssumptions;

/**
 * The built-in prices of schema version 1 (round, unsourced). Still used as the labelled default
 * for prices the survey cannot answer, and by the migration of version-1 workspaces: a saved
 * price equal to its old default is dropped so the survey figure applies.
 */
export const UNSOURCED_DEFAULT_PRICES: PriceAssumptions = {
  pcp: 150,
  specialist: 250,
  telehealth: 80,
  urgentCare: 200,
  emergencyRoom: 2500,
  inpatientPerDay: 4000,
  outpatientSurgery: 8000,
  mentalHealth: 150,
  physicalTherapy: 120,
  chiroAcupuncture: 75,
  labXray: 100,
  echo: 1200,
  imaging: 1500,
  rxGeneric: 20,
  rxPreferred: 300,
  rxNonPreferred: 450,
  rxSpecialty: 5000,
  delivery: 10000,
};

/** Visit-type prices the anchor question scales (primary care itself is replaced). */
export const ANCHOR_SCALED_KEYS: readonly PriceKey[] = ['specialist', 'telehealth', 'mentalHealth', 'urgentCare'];

/** Why a price has no survey figure (shown next to the default). */
export const NO_SURVEY_REASON: Partial<Record<PriceKey, string>> = {
  urgentCare: 'the survey has no urgent-care setting',
  labXray: 'the survey records lab work and X-rays only inside a whole visit’s bill',
  rxNonPreferred: 'the survey has no formulary tiers',
  rxSpecialty: 'the survey has no specialty-drug flag',
};

// ---------------------------------------------------------------------------
// Per-key survey rules
// ---------------------------------------------------------------------------

export type PriceScope = CellScope | 'mixed';

export interface SurveyValue {
  typical: number;
  high: number;
  /** 'region' when every cell used came from the region, 'national' when none did, 'mixed' otherwise. */
  scope: PriceScope;
  /** With a region chosen and a national cell used: why the regional cell was not used. */
  regionMissing?: 'not estimated' | 'suppressed';
  /** Smallest event count behind the cells used. */
  n: number;
  /** Plain words for the two levels, e.g. "median visit" / "average visit". */
  typicalLabel: string;
  highLabel: string;
}

type Rule = (t: PriceTable, region: CensusRegion | null) => SurveyValue | null;

const cell = (t: PriceTable, m: PriceMeasureKey, region: CensusRegion | null) => lookupCell<PriceCell>(t.measures[m], region);
type FoundAny = { scope: CellScope; regionMissing?: 'not estimated' | 'suppressed' };
/** Combined scope of the cells a price uses, and why regional cells were missing (suppressed wins). */
function combine(...found: FoundAny[]): { scope: PriceScope; regionMissing?: 'not estimated' | 'suppressed' } {
  const scope: PriceScope = found.every((f) => f.scope === 'region') ? 'region' : found.every((f) => f.scope === 'national') ? 'national' : 'mixed';
  const missing = found.map((f) => f.regionMissing).filter(Boolean);
  const regionMissing = missing.includes('suppressed') ? 'suppressed' : missing.length ? 'not estimated' : undefined;
  return regionMissing ? { scope, regionMissing } : { scope };
}

/** typical = median, high = mean of one measure. */
const medianMean =
  (m: PriceMeasureKey, typicalLabel: string, highLabel: string): Rule =>
  (t, region) => {
    const c = cell(t, m, region);
    if (!c || c.cell.median === null) return null;
    return { typical: c.cell.median, high: c.cell.mean, ...combine(c), n: c.cell.n, typicalLabel, highLabel };
  };

/** typical = median of one measure, high = mean of another (specialist: high without oncology and hematology). */
const medianOfMeanOf =
  (typicalM: PriceMeasureKey, highM: PriceMeasureKey, typicalLabel: string, highLabel: string): Rule =>
  (t, region) => {
    const a = cell(t, typicalM, region);
    const b = cell(t, highM, region) ?? null;
    if (!a || a.cell.median === null) return null;
    if (!b) return { typical: a.cell.median, high: a.cell.mean, ...combine(a), n: a.cell.n, typicalLabel, highLabel: 'average visit' };
    return { typical: a.cell.median, high: b.cell.mean, ...combine(a, b), n: Math.min(a.cell.n, b.cell.n), typicalLabel, highLabel };
  };

/** typical = office median, high = hospital outpatient mean. */
const officeVsHospital =
  (office: PriceMeasureKey, hospital: PriceMeasureKey, what: string): Rule =>
  (t, region) => {
    const o = cell(t, office, region);
    const h = cell(t, hospital, region);
    if (!o || !h || o.cell.median === null) return null;
    return {
      typical: o.cell.median,
      high: h.cell.mean,
      ...combine(o, h),
      n: Math.min(o.cell.n, h.cell.n),
      typicalLabel: `median office visit with ${what}`,
      highLabel: `average hospital outpatient visit with ${what}`,
    };
  };

const perNight: Rule = (t, region) => {
  const stay = cell(t, 'inpatientStayNonChildbirth', region);
  // Nights per stay exist nationally only; asking for the region records "not estimated".
  const nights = cell(t, 'inpatientNightsPerStay', region);
  if (!stay || !nights || stay.cell.median === null || !nights.cell.median) return null;
  return {
    typical: Math.round(stay.cell.median / nights.cell.median),
    high: Math.round(stay.cell.mean / nights.cell.median),
    // The nights figure is national by design, so it does not make a regional stay price "mixed".
    ...combine(stay),
    n: stay.cell.n,
    typicalLabel: `median stay ÷ ${nights.cell.median} nights`,
    highLabel: `average stay ÷ ${nights.cell.median} nights`,
  };
};

export const SURVEY_RULES: Partial<Record<PriceKey, Rule>> = {
  pcp: medianMean('pcpVisit', 'median visit', 'average visit'),
  specialist: medianOfMeanOf('specialistVisit', 'specialistVisitExclOncHem', 'median visit', 'average visit excluding oncology and hematology'),
  telehealth: medianMean('telehealthVisit', 'median visit', 'average visit'),
  mentalHealth: medianMean('mentalHealthVisit', 'median visit', 'average visit'),
  physicalTherapy: medianMean('physicalTherapyVisit', 'median visit', 'average visit'),
  chiroAcupuncture: medianMean('chiropractorVisit', 'median chiropractic visit', 'average chiropractic visit'),
  echo: officeVsHospital('officeUltrasound', 'hospitalOutpatientUltrasound', 'an ultrasound'),
  imaging: officeVsHospital('officeMriCt', 'hospitalOutpatientMriCt', 'an MRI/CT'),
  emergencyRoom: medianMean('erVisitNotAdmitted', 'median ER visit', 'average ER visit'),
  outpatientSurgery: medianMean('outpatientSurgery', 'median surgery', 'average surgery'),
  inpatientPerDay: perNight,
  delivery: medianMean('deliveryStay', 'median childbirth stay', 'average childbirth stay'),
  rxGeneric: medianMean('rxFillLowCost', 'median of the cheapest 80% of fills', 'average of the cheapest 80% of fills'),
  rxPreferred: medianMean('rxFillMidCost', 'median of fills ranked 80th–95th by cost', 'average of fills ranked 80th–95th by cost'),
};

// ---------------------------------------------------------------------------
// Building the price book
// ---------------------------------------------------------------------------

export type PriceOrigin = 'survey' | 'anchor' | 'override' | 'default';

export interface PricePoint {
  typical: number;
  high: number;
  origin: PriceOrigin;
  /** Short provenance shown next to the price. */
  label: string;
  /** Survey details when the figure (or the figure the anchor scaled) came from the table. */
  survey?: SurveyValue;
  /** Primary care with an anchor: the typical figure the anchor replaced (the scaling base). */
  anchorBase?: number;
  /** Survey prices scaled to the plan year: the factor applied (absent when none was). */
  trend?: number;
}

export type PriceBook = Record<PriceKey, PricePoint>;

export const REGION_NOTE = (scope: PriceScope, region: CensusRegion | null, regionMissing?: 'not estimated' | 'suppressed'): string => {
  if (!region) return 'national';
  if (scope === 'region') return region;
  if (scope === 'mixed') return `mixed: partly ${region}, partly national (${regionMissing === 'not estimated' ? 'not estimated by region' : `too few or too uncertain ${region} cases`})`;
  return regionMissing === 'not estimated' ? 'national (not estimated by region)' : `national (too few or too uncertain ${region} cases)`;
};

/** Survey prices for a region (or national), with labelled defaults where the survey has none. */
export function surveyPriceBook(table: PriceTable, region: CensusRegion | null): PriceBook {
  const out = {} as PriceBook;
  for (const k of PRICE_KEYS) {
    const v = SURVEY_RULES[k]?.(table, region) ?? null;
    if (v) {
      const sv = { ...v, high: Math.max(v.high, v.typical) };
      out[k] = { typical: sv.typical, high: sv.high, origin: 'survey', survey: sv, label: `Survey, ${REGION_NOTE(sv.scope, region, sv.regionMissing)}: ${sv.typicalLabel} / ${sv.highLabel}` };
    } else {
      const d = UNSOURCED_DEFAULT_PRICES[k];
      const why = NO_SURVEY_REASON[k] ?? 'too few survey cases';
      out[k] = { typical: d, high: d, origin: 'default', label: `Unsourced default (${why})` };
    }
  }
  return out;
}

/**
 * Survey prices scaled from the survey year to the plan year by the CMS price index for their type
 * of service (lib/trend.ts, basis 'price'). Only survey-sourced points change; the labelled
 * unsourced defaults do not. No plan year (or one at or before the survey year): unchanged.
 */
export function trendPriceBook(book: PriceBook, surveyYear: number, planYear: number | undefined): PriceBook {
  if (planYear === undefined) return book;
  const f = priceTrendFactors(surveyYear, planYear);
  if (PRICE_KEYS.every((k) => f[k] === 1)) return book;
  const out: PriceBook = { ...book };
  for (const k of PRICE_KEYS) {
    const p = book[k];
    if (p.origin !== 'survey' || f[k] === 1) continue;
    out[k] = { ...p, typical: Math.round(p.typical * f[k]), high: Math.round(p.high * f[k]), trend: f[k] };
  }
  return out;
}

/** Valid anchor: a positive finite number. */
export const validAnchor = (a: unknown): a is number => typeof a === 'number' && Number.isFinite(a) && a > 0;

/** Apply the anchor visit cost: primary care = anchor at both levels; the visit-type keys scale. */
export function applyAnchor(book: PriceBook, anchor: number | undefined): PriceBook {
  if (!validAnchor(anchor) || !(book.pcp.typical > 0)) return book;
  const ratio = anchor / book.pcp.typical;
  const out: PriceBook = { ...book, pcp: { ...book.pcp, typical: anchor, high: anchor, origin: 'anchor', label: 'Your visit cost', anchorBase: book.pcp.typical } };
  for (const k of ANCHOR_SCALED_KEYS) {
    const p = book[k];
    out[k] = {
      ...p,
      typical: Math.round(p.typical * ratio),
      high: Math.round(p.high * ratio),
      origin: 'anchor',
      label: `Scaled from your visit cost (×${ratio.toFixed(2)} on ${p.origin === 'default' ? 'the unsourced default' : 'the survey figures'})`,
    };
  }
  return out;
}

/** Valid override: a finite number at least 0. */
export const validPrice = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** The user's own figures win at both levels. */
export function applyOverrides(book: PriceBook, overrides: Partial<PriceAssumptions>): PriceBook {
  const out: PriceBook = { ...book };
  for (const k of PRICE_KEYS) {
    const v = overrides[k];
    if (validPrice(v)) out[k] = { ...book[k], typical: v, high: v, origin: 'override', label: 'Your own figure' };
  }
  return out;
}

/**
 * The final price book: survey (or default) -> trend to the plan year -> anchor -> overrides.
 * Without a plan year the survey figures are not trended.
 */
export function priceBook(basis: PriceBasis, region: CensusRegion | null, table: PriceTable, planYear?: number): PriceBook {
  return applyOverrides(applyAnchor(trendPriceBook(surveyPriceBook(table, region), table.dataYear, planYear), basis.anchorVisit), basis.overrides);
}

/** The prices the engine uses at one level. */
export function pricesAt(book: PriceBook, level: PriceLevel): PriceAssumptions {
  const out = {} as PriceAssumptions;
  for (const k of PRICE_KEYS) out[k] = book[k][level];
  return out;
}

// ---------------------------------------------------------------------------
// Region from the state chosen under Taxes
// ---------------------------------------------------------------------------

const REGION_BY_NAME = new Map<string, CensusRegion>();
for (const [region, names] of Object.entries((censusRegions as { regions: Record<string, string[]> }).regions)) {
  for (const n of names) REGION_BY_NAME.set(n.toLowerCase(), region as CensusRegion);
}

/** Census region of a two-letter state/DC code (MEPS documentation's state lists); null when unknown. */
export function regionForState(code: string | null | undefined): CensusRegion | null {
  if (!code) return null;
  const name = taxData.states.find((s) => s.code === code)?.name;
  return name ? (REGION_BY_NAME.get(name.toLowerCase()) ?? null) : null;
}

export function workspaceRegion(ws: Pick<Workspace, 'tax'>): CensusRegion | null {
  return regionForState(ws.tax.state);
}

/** The full price book for a workspace (survey table chosen for its plan year). */
export function workspacePriceBook(ws: Pick<Workspace, 'tax' | 'priceBasis' | 'planSet'>): PriceBook {
  return priceBook(ws.priceBasis, workspaceRegion(ws), priceTableFor(ws.planSet.planYear), ws.planSet.planYear);
}

/** The prices the engine uses for a workspace at a level (default: the level the user picked). */
export function resolvePrices(ws: Pick<Workspace, 'tax' | 'priceBasis' | 'planSet' | 'priceLevel'>, level: PriceLevel = ws.priceLevel): PriceAssumptions {
  return pricesAt(workspacePriceBook(ws), level);
}

// ---------------------------------------------------------------------------
// Migration from schema version 1 (flat `prices`)
// ---------------------------------------------------------------------------

/**
 * Overrides from a version-1 `prices` object: a value equal to the old built-in default is
 * dropped (so the survey figure applies); any other valid value is kept as the user's own figure.
 */
export function migratePrices(old: Partial<Record<PriceKey, unknown>>): Partial<PriceAssumptions> {
  const out: Partial<PriceAssumptions> = {};
  for (const k of PRICE_KEYS) {
    const v = old[k];
    if (validPrice(v) && v !== UNSOURCED_DEFAULT_PRICES[k]) out[k] = v;
  }
  return out;
}

export const emptyPriceBasis = (): PriceBasis => ({ overrides: {} });
