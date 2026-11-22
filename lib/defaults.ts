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
  hsaContribution: 0,
  fsaContribution: 0,
  employerHsaMinPerPaycheck: { employee: 0, employeeSpouse: 0, employeeChildren: 0, family: 0 },
};
