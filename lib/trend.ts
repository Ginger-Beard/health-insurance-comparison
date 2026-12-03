// Medical trend from the survey year to the plan year. Pure: no React, no I/O.
//
// The survey amounts (AHRQ MEPS) are payments in the survey year. Before they are compared with a
// later plan year's premiums and cost sharing, they are scaled by the growth CMS projects for that
// type of service (National Health Expenditure projections, data/trend/<release>.json, written by
// data/research/scripts/trend.py from tables a maintainer downloaded by hand). Two bases:
//   'perEnrollee': private health insurance spending per private-insurance enrollee (price, use
//       and intensity together). For the population estimate, whose survey years are dollars per
//       person: the counts stay the survey's, the dollars grow as spending per person does.
//   'price': the CMS price index for the service (Table 18, all payers, price only). For the
//       detailed estimate's unit prices, which multiply counts the user typed: adding growth in use
//       on top of the user's own counts would count it twice.
//
// Only survey-sourced amounts are trended. Never: the user's own figures, a plan's looked-up
// network prices (current negotiated rates) or the labelled unsourced defaults.
//
// Rules: a plan year at or before the survey year gives 1 (survey amounts are never deflated); a
// plan year after the release's last projected year holds the last projected level and says so.

import { TREND_RELEASES, trendTableFor } from '../data/trend';
import type { PriceAssumptions } from './schema';
import type { ProfileCategory } from './surveyTables';

export type TrendCategory = 'hospital' | 'physicianClinical' | 'otherProfessional' | 'prescriptionDrugs' | 'overall';
export type TrendBasis = 'perEnrollee' | 'price';

/** Year keys are strings in JSON ("2024"). */
type ByYear = Record<string, number>;

/** data/trend/<release>.json (see data/README.md). */
export interface TrendTable {
  /** Release label, e.g. "2026" (published June 2026, projections 2025-2034). */
  release: string;
  title: string;
  publisher: string;
  url: string;
  /** Month CMS published the release, YYYY-MM. */
  released: string;
  /** Date the maintainer downloaded the tables, YYYY-MM-DD. */
  accessed: string;
  attribution: string;
  measure: string;
  /** Historical estimates run through this year; later years are CMS projections. */
  lastActualYear: number;
  firstProjectedYear: number;
  lastProjectedYear: number;
  categories: Record<TrendCategory, { label: string; table: number | null; read: string }>;
  enrollment: { read: string; millions: ByYear };
  /** Figures as printed (private health insurance column, $ billions), for review against the source. */
  spendingBillions: Record<Exclude<TrendCategory, 'overall'>, ByYear>;
  /** Spending / enrollment, dollars per enrollee: the 'perEnrollee' levels. */
  perEnrollee: Record<TrendCategory, ByYear>;
  /** Table 18 price-index levels: the 'price' levels. */
  priceIndex: { read: string; levels: Record<TrendCategory, ByYear> };
  /** For review and tests: perEnrollee[y] / perEnrollee[baseYear], 4 decimals. */
  factorsFromBaseYear: { baseYear: number; factors: Record<TrendCategory, ByYear> };
}

export interface TrendResult {
  factor: number;
  /** Year whose level was used (the plan year, held at the last projected year); the survey year when factor is 1. */
  usedYear: number;
  /** usedYear is a CMS projection, not an actual. */
  projected: boolean;
  /** The plan year is after the last projected year; the last projected level is held. */
  heldAtLastYear: boolean;
  release: string;
}

// ---------------------------------------------------------------------------
// The one mapping: which CMS service group each survey category and price key grows with
// ---------------------------------------------------------------------------
//
//   hospital (Table 6, hospital care: facility bills, inpatient and outpatient department):
//       emergency room, hospital stays, childbirth stays, outpatient surgery, other hospital
//       outpatient visits, MRI/CT and ultrasound (mostly billed by hospital outpatient departments)
//   physicianClinical (Table 7, physician and clinical services: offices, clinics, labs):
//       check-ups, prenatal visits, primary care, specialist and other office visits, telehealth,
//       urgent care, lab tests and X-rays
//   otherProfessional (Table 9: therapists, chiropractors, counselors other than physicians):
//       physical therapy, chiropractic and acupuncture, mental health visits
//   prescriptionDrugs (Table 11: retail prescription drugs, net of manufacturer rebates):
//       every prescription band and tier
//
// urgentCare, labXray, rxNonPreferred and rxSpecialty have no survey figure today (they use the
// unsourced defaults, which are never trended); they are mapped so a future survey figure is.

export const TREND_CATEGORY_OF_PROFILE: Record<ProfileCategory, Exclude<TrendCategory, 'overall'>> = {
  er: 'hospital',
  inpatient: 'hospital',
  delivery: 'hospital',
  opSurgery: 'hospital',
  opOther: 'hospital',
  imaging: 'hospital',
  preventive: 'physicianClinical',
  prenatal: 'physicianClinical',
  pcp: 'physicianClinical',
  specialist: 'physicianClinical',
  otherOffice: 'physicianClinical',
  telehealth: 'physicianClinical',
  tests: 'physicianClinical',
  physicalTherapy: 'otherProfessional',
  chiro: 'otherProfessional',
  mentalHealth: 'otherProfessional',
  rxGenericLike: 'prescriptionDrugs',
  rxBrandLike: 'prescriptionDrugs',
  rxSpecialtyLike: 'prescriptionDrugs',
  rxGenericLikeListed: 'prescriptionDrugs',
  rxBrandLikeListed: 'prescriptionDrugs',
  rxSpecialtyLikeListed: 'prescriptionDrugs',
};

export const TREND_CATEGORY_OF_PRICE: Record<keyof PriceAssumptions, Exclude<TrendCategory, 'overall'>> = {
  pcp: 'physicianClinical',
  specialist: 'physicianClinical',
  telehealth: 'physicianClinical',
  urgentCare: 'physicianClinical',
  labXray: 'physicianClinical',
  emergencyRoom: 'hospital',
  inpatientPerDay: 'hospital',
  outpatientSurgery: 'hospital',
  delivery: 'hospital',
  imaging: 'hospital',
  echo: 'hospital',
  mentalHealth: 'otherProfessional',
  physicalTherapy: 'otherProfessional',
  chiroAcupuncture: 'otherProfessional',
  rxGeneric: 'prescriptionDrugs',
  rxPreferred: 'prescriptionDrugs',
  rxNonPreferred: 'prescriptionDrugs',
  rxSpecialty: 'prescriptionDrugs',
};

// ---------------------------------------------------------------------------
// Factors
// ---------------------------------------------------------------------------

/** The factor from one table (exposed for tests; the app uses `trendFactor`). */
export function trendFactorFrom(table: TrendTable, category: TrendCategory, surveyYear: number, planYear: number, basis: TrendBasis = 'perEnrollee'): TrendResult {
  const levels = basis === 'price' ? table.priceIndex.levels[category] : table.perEnrollee[category];
  const plan = Math.round(planYear);
  const used = Math.min(plan, table.lastProjectedYear);
  const base = levels?.[String(surveyYear)];
  const target = levels?.[String(used)];
  const ok = Number.isFinite(plan) && used > surveyYear && base > 0 && target > 0;
  return {
    factor: ok ? target / base : 1,
    usedYear: ok ? used : surveyYear,
    projected: ok && used > table.lastActualYear,
    heldAtLastYear: ok && plan > table.lastProjectedYear,
    release: table.release,
  };
}

/**
 * Growth for a CMS service group from the survey year to the plan year, from the release chosen
 * for the plan year (`trendTableFor`). With no release bundled the factor is 1.
 */
export function trendFactor(category: TrendCategory, surveyYear: number, planYear: number, basis: TrendBasis = 'perEnrollee'): TrendResult {
  const table = trendTableFor(planYear);
  if (!table) return { factor: 1, usedYear: surveyYear, projected: false, heldAtLastYear: false, release: '' };
  return trendFactorFrom(table, category, surveyYear, planYear, basis);
}

/** One factor per survey category (population estimate). Plan year undefined: no trend (all 1). */
export function profileTrendFactors(surveyYear: number, planYear: number | undefined): Record<ProfileCategory, number> {
  const out = {} as Record<ProfileCategory, number>;
  for (const c of Object.keys(TREND_CATEGORY_OF_PROFILE) as ProfileCategory[]) {
    out[c] = planYear === undefined ? 1 : trendFactor(TREND_CATEGORY_OF_PROFILE[c], surveyYear, planYear, 'perEnrollee').factor;
  }
  return out;
}

/** One factor per price key (detailed estimate's survey prices). Plan year undefined: no trend (all 1). */
export function priceTrendFactors(surveyYear: number, planYear: number | undefined): Record<keyof PriceAssumptions, number> {
  const out = {} as Record<keyof PriceAssumptions, number>;
  for (const k of Object.keys(TREND_CATEGORY_OF_PRICE) as (keyof PriceAssumptions)[]) {
    out[k] = planYear === undefined ? 1 : trendFactor(TREND_CATEGORY_OF_PRICE[k], surveyYear, planYear, 'price').factor;
  }
  return out;
}

/** What the "About this estimate" text and the price labels say about trend. */
export interface TrendSummary {
  /** Overall factor (sum of the four groups' levels) on the basis asked for. */
  factor: number;
  surveyYear: number;
  planYear: number;
  /** Year whose level was used (see TrendResult). */
  usedYear: number;
  heldAtLastYear: boolean;
  release: string;
  /** Last year CMS projects in the release used (null with no release). */
  lastProjectedYear: number | null;
  basis: TrendBasis;
}

export function trendSummary(surveyYear: number, planYear: number, basis: TrendBasis): TrendSummary {
  const r = trendFactor('overall', surveyYear, planYear, basis);
  return {
    factor: r.factor,
    surveyYear,
    planYear,
    usedYear: r.usedYear,
    heldAtLastYear: r.heldAtLastYear,
    release: r.release,
    lastProjectedYear: trendTableFor(planYear)?.lastProjectedYear ?? null,
    basis,
  };
}

/** "+20%" (rounded to a whole percent). */
export const trendPercent = (factor: number): string => `${factor >= 1 ? '+' : '−'}${Math.round(Math.abs(factor - 1) * 100)}%`;

export { TREND_RELEASES, trendTableFor };
