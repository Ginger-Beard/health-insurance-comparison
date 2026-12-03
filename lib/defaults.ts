// Default values for the parts of a workspace that are not plan data.

import { taxData, taxLimitsFor } from './tax';
import type { CoverageTier, PersonUsage, TaxOptions, WorkspaceOptions } from './schema';

export function emptyUsage(): PersonUsage {
  return {
    pcpVisits: 0,
    specialistVisits: 0,
    telehealthVisits: 0,
    urgentCareVisits: 0,
    emergencyRoomVisits: 0,
    hospitalStays: 0,
    hospitalDaysPerStay: 3,
    outpatientSurgeries: 0,
    mentalHealthVisits: 0,
    physicalTherapyVisits: 0,
    chiroAcupunctureVisits: 0,
    labXrayCount: 0,
    echoCount: 0,
    imagingCount: 0,
    genericRxPerMonth: 0,
    preferredRxPerMonth: 0,
    nonPreferredRxPerMonth: 0,
    specialtyRxPerMonth: 0,
    pregnancy: false,
  };
}

// Assumed prices are no longer a flat default list: they come from the bundled survey tables, with
// labelled unsourced defaults only where the survey cannot answer (lib/priceBasis.ts).

/** Pregnancy bundle added on top of a person's own inputs when `pregnancy` is checked. */
export const pregnancyBundle = {
  specialistVisits: 1, // prenatal care is usually billed globally: one office copay
  labXrayCount: 10, // labs and ultrasounds
  deliveryDays: 2,
};

export const defaultOptions: WorkspaceOptions = {
  tier1Providers: false,
  mailOrder: false,
};

/** IRS HSA contribution limits (employee + employer combined), from the bundled tax data. */
export const hsaLimit: Record<CoverageTier, number> = {
  employee: taxData.hsaLimitSelfOnly,
  employeeSpouse: taxData.hsaLimitFamily,
  employeeChildren: taxData.hsaLimitFamily,
  family: taxData.hsaLimitFamily,
};

/** The HSA limit for a coverage tier under the tax file chosen for a plan year (newest file when omitted). */
export function hsaLimitFor(tier: CoverageTier, planYear?: number): number {
  const l = taxLimitsFor(planYear);
  return tier === 'employee' ? l.hsaLimitSelfOnly : l.hsaLimitFamily;
}

/** IRS healthcare FSA maximum, from the bundled tax data. Not available alongside an HSA. */
export const HEALTHCARE_FSA_MAX = taxData.healthFsaLimit;

/** Defaults: 22% federal bracket, no state tax, 7.65% Social Security + Medicare. */
export const defaultTaxOptions: TaxOptions = {
  enabled: true,
  mode: 'estimate',
  income: 100000,
  filingStatus: 'marriedJoint',
  state: null,
  federalRate: 22,
  stateRate: 0,
  payrollRate: 7.65,
  localRate: 0,
  useEnteredStateRate: false,
  // 'minimum' when the tier has an employer minimum, else 'none' (`defaultHsaChoice` in lib/hsa.ts);
  // no minimum is set here, so 'none'.
  hsaChoice: 'none',
  hsaContribution: 0,
  fsaContribution: 0,
  employerHsaMinPerPaycheck: { employee: 0, employeeSpouse: 0, employeeChildren: 0, family: 0 },
};

// ---------------------------------------------------------------------------
// Expecting a baby (population estimate): three UNSOURCED DEFAULTS
// ---------------------------------------------------------------------------

/** One labelled figure the survey cannot give (origin 'default', shown as such in "About this estimate"). */
export interface LabelledDefault {
  value: number;
  origin: 'default';
  /** Plain words for the About text. */
  label: string;
}

/**
 * When an adult is marked "Expecting a baby this plan year", the population estimate adds the baby
 * as a covered person of their own (own deductible and out-of-pocket accumulators on an embedded
 * plan). The survey gives the mother's year (`specialBands.birthMother`) and the year of babies
 * born during the survey year (`specialBands.newborn`), but not these three, so they are defaults,
 * labelled as such wherever they are shown:
 */
export const NEWBORN_DEFAULTS = {
  /**
   * Share of the childbirth stay's bill that is billed for the baby (newborn nursery care and the
   * newborn exam) and so counts toward the baby's own deductible. NOT FROM THE SURVEY: MEPS records
   * a routine birth stay on the mother, so it cannot split the bill. 15% is a round assumption
   * (routine newborn care is a small part of an uncomplicated birth's bill). The part is moved from
   * the mother's stay to the baby; the total bill is unchanged.
   */
  birthBillShare: { value: 0.15, origin: 'default', label: "share of the birth stay's bill billed for the baby" } as LabelledDefault,
  /**
   * Chance that the baby has a hospital stay of their own beyond the birth stay (for example a stay
   * in special or intensive newborn care). NOT FROM THE SURVEY: too few surveyed babies had one to
   * give a reliable rate. 10% is a round assumption of the order of how often newborns are admitted
   * to newborn intensive care. When it happens, the stay's price and length are the average of the
   * stays the surveyed babies did have (survey figures).
   */
  separateStayChance: { value: 0.1, origin: 'default', label: 'chance the baby has a hospital stay of their own' } as LabelledDefault,
  /**
   * Sick visits (primary care visits that are not check-ups) in the year of birth. NOT FROM THE
   * SURVEY: babies born during the survey year were covered for only part of it, so their visit
   * counts are not a full year's. 2 is a round assumption. Priced at the surveyed babies' own
   * average primary-care visit payment; well-baby check-ups and shots come from the survey.
   */
  sickVisits: { value: 2, origin: 'default', label: "baby's sick visits in the first year" } as LabelledDefault,
} as const;
