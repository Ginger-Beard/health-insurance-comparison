// Tax lookups and pre-tax savings over the bundled tax data (data/tax/<year>.json). Pure functions,
// no network.
//
// METHOD. `preTaxSavings` works out what pre-tax deductions (payroll-deducted premiums, your own HSA
// contributions, a healthcare FSA election) save as an exact difference for each income tax:
//   saving = tax(income) - tax(income - the amounts that tax excludes)
// using the full federal schedule and the state's own schedule (flat, graduated or none), so an
// amount that straddles a bracket edge is taxed at both rates. Social Security and Medicare are
// rate-based but handled the same with/without way, so the wage base and the additional-Medicare
// threshold are crossed exactly. An optional local rate is a flat rate on all three amounts.
//
// SIMPLIFICATIONS. The income is treated as ONE earner's wages under the chosen filing status,
// except for Social Security when a couple filing jointly above the wage base says how much of it
// is the employee's own pay (`ownWages`, see `socialSecurityWages`). Tax
// credits, itemized deductions, other income, surtaxes, recaptures and the phase-out of state
// deductions and exemptions are ignored (each state's `note` says what it ignores). `estimateRates`
// gives the marginal rates at that income for display.

import { LATEST_TAX_DATA, taxDataFor } from '../data/tax';
import { COST_SHARING_LIMITS, COST_SHARING_YEARS } from '../data/costSharing';

export { taxDataFor };
export type { TaxDataChoice } from '../data/tax';

export type FilingStatus = 'single' | 'marriedJoint' | 'headOfHousehold';

export interface Bracket {
  /** Top of the bracket in taxable dollars; null for the last bracket. */
  upTo: number | null;
  rate: number;
}

interface SourceBlock {
  year: number;
  source: string;
  verified: boolean;
  note: string;
}

type ByStatus<T> = { single: T; marriedJoint: T; headOfHousehold?: T };

/** Field groups that carry their own confidence. */
export const CONFIDENCE_GROUPS = ['rates', 'standardDeduction', 'hsa', 'premiums', 'fsa'] as const;
export type ConfidenceGroup = (typeof CONFIDENCE_GROUPS)[number];
/**
 * 'state': read from the state's own publication or statute. 'unconfirmed': not confirmed that way
 * (general knowledge, a prior year, or a researcher's believed value); shipped and labelled in the
 * app. 'n/a': does not apply (no tax on wages, or no deduction of that kind).
 */
export type Confidence = 'state' | 'unconfirmed' | 'n/a';

export interface PersonalExemption extends ByStatus<number> {
  /** Added once per covered person beyond the filer(s); null when not bundled. */
  perDependent: number | null;
  note: string;
}

export interface StateSource {
  url: string;
  publisher: string;
  what: string;
  accessed: string;
}

export interface TaxData {
  taxYear: number;
  asOf: string;
  /** When the state entries were last gathered (falls back to asOf). */
  statesAsOf?: string;
  federal: SourceBlock & {
    standardDeduction: Record<FilingStatus, number>;
    brackets: Record<FilingStatus, Bracket[]>;
  };
  payroll: SourceBlock & {
    socialSecurityRate: number;
    socialSecurityWageBase: number;
    medicareRate: number;
    additionalMedicareRate: number;
    additionalMedicareThreshold: { single: number; marriedJoint: number };
  };
  hsa: SourceBlock & {
    limitSelfOnly: number;
    limitFamily: number;
    /** Extra contribution allowed for an account holder aged 55 or older (statutory, not indexed). */
    catchUp55: number;
    hdhpMinDeductibleSelfOnly: number;
    hdhpMinDeductibleFamily: number;
    /** Most an HSA-qualified plan's in-network out-of-pocket maximum may be. */
    hdhpMaxOopSelfOnly: number;
    hdhpMaxOopFamily: number;
  };
  fsa: SourceBlock & { healthFsaLimit: number; dependentCareLimit: number };
  /** 401(k)/403(b) elective deferral limits (optional: used only to decide whether to ask for deferrals). */
  retirement?: SourceBlock & { electiveDeferralLimit: number; catchUp50: number; catchUp60to63: number };
  states: Record<string, StateEntry>;
}

export interface StateEntry extends SourceBlock {
  name: string;
  type: 'none' | 'flat' | 'graduated';
  flatRate: number | null;
  brackets: ByStatus<Bracket[]> | null;
  /** Which schedule head of household uses where a block has no headOfHousehold entry. */
  headOfHouseholdUses: 'single' | 'marriedJoint' | null;
  /**
   * 'standard': `standardDeduction` by filing status (plus `personalExemption` when present).
   * 'federal': the federal standard deduction for the year. 'personalExemption': no standard
   * deduction, only `personalExemption`. 'none': no deduction bundled.
   */
  deductionKind: 'standard' | 'federal' | 'personalExemption' | 'none';
  standardDeduction: ByStatus<number> | null;
  personalExemption: PersonalExemption | null;
  /** true/false: the state's treatment (see `confidence`). null only where the state has no tax on wages. */
  hsaContributionsDeductible: boolean | null;
  /** Payroll-deducted (Section 125) premiums excluded from state taxable wages. */
  payrollDeductionsPreTax: boolean | null;
  /** Healthcare FSA elections excluded from state taxable wages. */
  fsaPreTax: boolean | null;
  confidence: Record<ConfidenceGroup, Confidence>;
  /** Narrower wording for an unconfirmed group ("head-of-household standard deduction"). */
  confidenceDetail?: Partial<Record<ConfidenceGroup, string>>;
  /**
   * Head-of-household confidence, present exactly when head of household falls back to the
   * `headOfHouseholdUses` figures in some group (`headOfHouseholdFallbacks`; checked by
   * tests/data/run.ts). Per group: 'unconfirmed' (the fallback is not confirmed for head of
   * household), 'state' only when `sameForAllStatuses` names a source URL in `sources` saying every
   * filing status shares the figure, 'n/a' where the group does not fall back (its `confidence`
   * applies). `note` is shown to head-of-household filers.
   */
  headOfHouseholdConfidence?: HeadOfHouseholdConfidence;
  userNote: string;
  /** Some local governments in the state tax wages (opens the local-rate field). */
  localIncomeTax: boolean;
  localIncomeTaxNote: string | null;
  agencyUrl: string | null;
  authority: string;
  sources: StateSource[];
  disagreements: string | null;
  /** Phase-outs and surtaxes the research recorded; informational, never used by the estimate. */
  unmodeled: Record<string, unknown> | null;
}

/** The groups whose head-of-household figure can fall back to another status's figure. */
export type HeadOfHouseholdGroup = 'rates' | 'standardDeduction';

export interface HeadOfHouseholdConfidence {
  rates: Confidence;
  standardDeduction: Confidence;
  /** URL (one of the entry's `sources`) saying all filing statuses share the figure; null when none was read. */
  sameForAllStatuses: string | null;
  note: string;
}

/** True when the state taxes wages (so its flags matter and are shown). */
function taxesWages(s: StateEntry): boolean {
  return s.type === 'flat' || s.type === 'graduated';
}

/**
 * Groups where head of household uses another status's figure because the block has no
 * headOfHousehold entry: a graduated schedule, or a by-status standard deduction or personal
 * exemption (a flat rate is the same for every status and never counts).
 */
export function headOfHouseholdFallbacks(s: StateEntry): HeadOfHouseholdGroup[] {
  const out: HeadOfHouseholdGroup[] = [];
  if (s.type === 'graduated' && s.brackets && !s.brackets.headOfHousehold) out.push('rates');
  const std = s.deductionKind === 'standard' && !!s.standardDeduction && s.standardDeduction.headOfHousehold === undefined;
  const pe = s.deductionKind !== 'none' && !!s.personalExemption && s.personalExemption.headOfHousehold === undefined;
  if (s.type !== 'none' && (std || pe)) out.push('standardDeduction');
  return out;
}

/**
 * Groups not confirmed for a head-of-household filer beyond the entry's own `confidence`: the
 * fallbacks, unless `headOfHouseholdConfidence` records them as confirmed for every status. Empty for
 * other filing statuses, and for a group already unconfirmed for everyone.
 */
export function headOfHouseholdUnconfirmed(s: StateEntry, status: FilingStatus | undefined): HeadOfHouseholdGroup[] {
  if (status !== 'headOfHousehold') return [];
  const hoh = s.headOfHouseholdConfidence;
  return headOfHouseholdFallbacks(s).filter((g) => s.confidence[g] !== 'unconfirmed' && !(hoh?.[g] === 'state' && !!hoh.sameForAllStatuses));
}

const data = LATEST_TAX_DATA;

/** The tax data for a plan year (the newest file when no plan year is given). */
function dataFor(planYear?: number): TaxData {
  return planYear === undefined ? data : taxDataFor(planYear).data;
}

export interface AcaOopLimits {
  /** Most any one person pays in a year (self-only coverage, and each person on other coverage). */
  selfOnly: number;
  /** Most a household pays on other than self-only coverage. */
  otherThanSelfOnly: number;
  /** Plan year the figures are for (the bundled year used). */
  year: number;
  /** True when the plan year itself has a bundled figure (false: a neighbouring year's is used). */
  exact: boolean;
}

/**
 * The ACA maximum annual limitation on cost sharing for a plan year, from the one bundled table
 * (data/costSharing/limits.json). A plan year after the last bundled year uses the last year's
 * figures (the limit for a later year is not published yet, and it has only risen since 2025);
 * a plan year before the first bundled year uses the first year's (an approximation: the earlier
 * limits were lower, so such plans may be capped slightly too high). No plan year: the newest.
 */
export function acaOopLimitsFor(planYear?: number): AcaOopLimits {
  const years = COST_SHARING_YEARS;
  const target = planYear === undefined || !Number.isFinite(planYear) ? years[years.length - 1] : Math.round(planYear);
  let year = years.find((y) => y === target);
  if (year === undefined) {
    const earlier = years.filter((y) => y < target);
    year = earlier.length ? earlier[earlier.length - 1] : years[0];
  }
  const c = COST_SHARING_LIMITS[year];
  return { selfOnly: c.selfOnly, otherThanSelfOnly: c.otherThanSelfOnly, year, exact: year === target };
}

/**
 * HSA and FSA limits for a plan year's data. `hsaCatchUp55`: 0 when a file lacks it.
 * `acaMaxOopSelfOnly`: the ACA per-person cost-sharing limit (`acaOopLimitsFor`).
 */
export function taxLimitsFor(planYear?: number) {
  const d = dataFor(planYear);
  return {
    hsaLimitSelfOnly: d.hsa.limitSelfOnly,
    hsaLimitFamily: d.hsa.limitFamily,
    hsaCatchUp55: Number.isFinite(d.hsa.catchUp55) ? d.hsa.catchUp55 : 0,
    healthFsaLimit: d.fsa.healthFsaLimit,
    acaMaxOopSelfOnly: acaOopLimitsFor(planYear).selfOnly,
  };
}

export interface HdhpLimits {
  /** IRS minimum deductibles. */
  selfOnly: number;
  family: number;
  /** IRS maximum out-of-pocket limits (undefined when a data file lacks them: the check is skipped). */
  maxOopSelfOnly?: number;
  maxOopFamily?: number;
}

/** The IRS limits for an HSA-qualified high-deductible plan (minimum deductibles, maximum out-of-pocket), from a plan year's data. */
export function hdhpMinimumsFor(planYear?: number): HdhpLimits {
  const d = dataFor(planYear);
  const out: HdhpLimits = { selfOnly: d.hsa.hdhpMinDeductibleSelfOnly, family: d.hsa.hdhpMinDeductibleFamily };
  if (Number.isFinite(d.hsa.hdhpMaxOopSelfOnly)) out.maxOopSelfOnly = d.hsa.hdhpMaxOopSelfOnly;
  if (Number.isFinite(d.hsa.hdhpMaxOopFamily)) out.maxOopFamily = d.hsa.hdhpMaxOopFamily;
  return out;
}

export interface StateSummary {
  code: string;
  name: string;
  type: StateEntry['type'];
  verified: boolean;
  note: string;
}

export const taxData = {
  taxYear: data.taxYear,
  asOf: data.asOf,
  federalYear: data.federal.year,
  hsaLimitSelfOnly: data.hsa.limitSelfOnly,
  hsaLimitFamily: data.hsa.limitFamily,
  healthFsaLimit: data.fsa.healthFsaLimit,
  /** All states + DC, sorted by name. */
  states: Object.entries(data.states)
    .map(([code, s]): StateSummary => ({ code, name: s.name, type: s.type, verified: s.verified, note: s.note }))
    .sort((a, b) => a.name.localeCompare(b.name)),
  /** The raw data, for tests and anything not covered above. */
  raw: data,
};

/**
 * States that had no bundled figures before the 2026-12 merge (the app then asked for a state rate).
 * Used only to migrate saved workspaces that typed a rate for one of them; see lib/validate.ts.
 */
export const FORMERLY_UNAVAILABLE_STATES: readonly string[] = ['AK', 'AR', 'CO', 'CT', 'DE', 'FL', 'GA', 'KS', 'MA', 'MD', 'ME', 'MI', 'NE', 'NM', 'NV', 'OK'];

/**
 * Rate (fraction) of the bracket that holds `taxable` (a bracket includes its top, `upTo`). For a
 * pre-tax saving this is the right display rate even exactly at a bracket's top: the dollar being
 * excluded is the last dollar earned, which that bracket taxed.
 */
export function bracketRate(brackets: Bracket[], taxable: number): number {
  const t = Math.max(0, taxable);
  for (const b of brackets) {
    if (b.upTo === null || t <= b.upTo) return b.rate;
  }
  return brackets[brackets.length - 1]?.rate ?? 0;
}

/** Tax on `taxable` dollars under a progressive schedule. */
export function progressiveTax(brackets: Bracket[], taxable: number): number {
  let t = Math.max(0, Number.isFinite(taxable) ? taxable : 0);
  let lower = 0;
  let tax = 0;
  for (const b of brackets) {
    const top = b.upTo === null ? Infinity : b.upTo;
    if (t <= lower) break;
    const span = Math.min(t, top) - lower;
    if (span > 0) tax += span * b.rate;
    lower = top;
  }
  return tax;
}

/** The value for a filing status, using the state's head-of-household fallback when needed. */
function forStatus<T>(rec: ByStatus<T>, status: FilingStatus, hohUses: StateEntry['headOfHouseholdUses']): T {
  if (status !== 'headOfHousehold') return rec[status];
  return rec.headOfHousehold ?? rec[hohUses ?? 'single'];
}

/** The state's schedule for a filing status (flat rate as one bracket), or null for no tax on wages. */
export function stateSchedule(s: StateEntry, status: FilingStatus): Bracket[] | null {
  if (s.type === 'flat') return [{ upTo: null, rate: s.flatRate ?? 0 }];
  if (s.type === 'graduated' && s.brackets) return forStatus(s.brackets, status, s.headOfHouseholdUses);
  return null;
}

/**
 * What the state subtracts from wages before its schedule: the standard deduction (or the federal
 * one, per `deductionKind`) plus any personal exemption. Per-dependent exemptions count each covered
 * person beyond the filer(s) (two for married filing jointly). Phase-outs are ignored.
 */
export function stateDeduction(s: StateEntry, status: FilingStatus, people: number | undefined, planYear?: number): number {
  let ded = 0;
  if (s.deductionKind === 'standard' && s.standardDeduction) ded += forStatus(s.standardDeduction, status, s.headOfHouseholdUses);
  if (s.deductionKind === 'federal') ded += dataFor(planYear).federal.standardDeduction[status];
  if (s.personalExemption && s.deductionKind !== 'none') {
    const pe = s.personalExemption;
    ded += forStatus(pe, status, s.headOfHouseholdUses);
    const filers = status === 'marriedJoint' ? 2 : 1;
    const dependents = Math.max(0, Math.round(people ?? filers) - filers);
    ded += (pe.perDependent ?? 0) * dependents;
  }
  return ded;
}

export interface EstimateInput {
  income: number;
  filingStatus: FilingStatus;
  /** Two-letter state/DC code, or null for "not selected" (state rate 0). */
  state: string | null;
  /** Plan year: picks the tax file (see taxDataFor). Omitted means the newest file. */
  planYear?: number;
  /** Covered people (for per-dependent state exemptions). Omitted: the filer(s) only. */
  people?: number;
  /**
   * A flat state rate (fraction) the user typed in, used instead of the bundled schedule when given
   * (kept for workspaces saved while their state had no bundled figures). null/undefined: use the data.
   */
  stateRateOverride?: number | null;
  /**
   * The employee's own pay, for Social Security only (see `socialSecurityWages`). Used only when
   * filing jointly with income above the wage base; otherwise ignored.
   */
  ownWages?: number | null;
  /**
   * Yearly 401(k)/403(b) elective deferrals (`income` and `ownWages` are pay after them). Social
   * Security and Medicare tax still apply to them, so they are added back to the wages those two
   * taxes are worked out on; income tax is unchanged. Absent or invalid: 0.
   */
  retirementDeferrals?: number | null;
}

/** Retirement deferrals as a clean non-negative amount. */
export const cleanDeferrals = (d: number | null | undefined): number => (d === null || d === undefined || !Number.isFinite(d) ? 0 : Math.max(0, d));

/**
 * Whether the own-pay question can matter: married filing jointly with household income above the
 * plan year's Social Security wage base. Below it no earner can be over the base, so the household
 * income gives the same Social Security saving; other filing statuses have one earner.
 */
export function asksOwnWages(filingStatus: FilingStatus, income: number, planYear?: number, retirementDeferrals?: number | null): boolean {
  return filingStatus === 'marriedJoint' && cleanIncome(income) + cleanDeferrals(retirementDeferrals) > dataFor(planYear).payroll.socialSecurityWageBase;
}

/**
 * The wages Social Security is worked out on: the employee's own pay (clamped to the household
 * income) when `asksOwnWages` and an own-pay figure is given, else the household income. The
 * pre-tax deductions come out of the employee's own paycheck, and the wage base applies per earner,
 * so a two-earner couple above the base can still save Social Security tax. Income tax and the
 * additional Medicare tax (a household threshold for joint filers) keep the household income.
 */
export function socialSecurityWages(input: Pick<EstimateInput, 'income' | 'filingStatus' | 'planYear' | 'ownWages' | 'retirementDeferrals'>): number {
  const inc = cleanIncome(input.income);
  const defer = cleanDeferrals(input.retirementDeferrals);
  const own = input.ownWages;
  if (own === null || own === undefined || !Number.isFinite(own) || !asksOwnWages(input.filingStatus, inc, input.planYear, defer)) return inc + defer;
  return Math.max(0, Math.min(own, inc)) + defer;
}

/** The wages Medicare tax (and the additional Medicare tax) is worked out on: income plus retirement deferrals. */
export function medicareWages(input: Pick<EstimateInput, 'income' | 'retirementDeferrals'>): number {
  return cleanIncome(input.income) + cleanDeferrals(input.retirementDeferrals);
}

/** The largest 401(k)/403(b) deferral the law allows for the plan year at an age (with the catch-ups; age unknown: the largest). */
export function maxRetirementDeferral(planYear?: number, age?: number): number {
  const r = dataFor(planYear).retirement;
  if (!r) return 0;
  const catchUp = age === undefined ? Math.max(r.catchUp50, r.catchUp60to63) : age >= 60 && age <= 63 ? r.catchUp60to63 : age >= 50 ? r.catchUp50 : 0;
  return r.electiveDeferralLimit + catchUp;
}

/**
 * Whether the retirement-deferral question can change a result: for some deferral between 0 and the
 * legal maximum (`maxRetirementDeferral`), the Social Security wages could straddle the wage base or
 * the Medicare wages the additional-Medicare threshold, given the largest pre-tax amount among the
 * plans (`maxPreTax`). Below both lines (or with nothing pre-tax) every deferral gives the same
 * saving, so nothing is asked. Strictly: the line lies inside (wages - maxPreTax, wages + max deferral).
 */
export function asksRetirementDeferrals(
  input: Pick<EstimateInput, 'income' | 'filingStatus' | 'planYear' | 'ownWages'>,
  maxPreTax: number,
  holderAge?: number
): boolean {
  if (!(maxPreTax > 0)) return false;
  const d = dataFor(input.planYear);
  const dmax = maxRetirementDeferral(input.planYear, holderAge);
  if (!(dmax > 0)) return false;
  const straddles = (wages: number, line: number) => line > wages - maxPreTax && line < wages + dmax;
  // Social Security wages without deferrals; the own-pay figure counts when the deferral could make it apply.
  const ss = socialSecurityWages({ ...input, retirementDeferrals: dmax }) - dmax;
  const threshold = input.filingStatus === 'marriedJoint' ? d.payroll.additionalMedicareThreshold.marriedJoint : d.payroll.additionalMedicareThreshold.single;
  return straddles(ss, d.payroll.socialSecurityWageBase) || straddles(cleanIncome(input.income), threshold);
}

export interface RateEstimate {
  /** Marginal rates as fractions (0.22 = 22%). */
  federal: number;
  state: number;
  socialSecurity: number;
  medicare: number;
  details: {
    federalTaxableIncome: number;
    stateTaxableIncome: number | null;
    federalBracketTop: number | null;
    stateType: StateEntry['type'] | null;
    overSocialSecurityWageBase: boolean;
    additionalMedicareApplies: boolean;
  };
}

const cleanIncome = (income: number) => Math.max(0, Number.isFinite(income) ? income : 0);
const cleanOverride = (o: number | null | undefined): number | null => (o === null || o === undefined || !Number.isFinite(o) ? null : Math.max(0, Math.min(1, o)));

/** Marginal rates at an income (what the next pre-tax dollar would save), for display. */
export function estimateRates({ income, filingStatus, state, planYear, people, stateRateOverride, ownWages, retirementDeferrals }: EstimateInput): RateEstimate {
  const data = dataFor(planYear);
  const inc = cleanIncome(income);

  const fedTaxable = Math.max(0, inc - data.federal.standardDeduction[filingStatus]);
  const fedBrackets = data.federal.brackets[filingStatus];
  const federal = bracketRate(fedBrackets, fedTaxable);
  const fedTop = fedBrackets.find((b) => b.upTo === null || fedTaxable <= b.upTo)?.upTo ?? null;

  let stateRate = 0;
  let stateTaxable: number | null = null;
  let stateType: StateEntry['type'] | null = null;
  const s = state ? data.states[state] : undefined;
  const override = cleanOverride(stateRateOverride);
  if (s) {
    stateType = s.type;
    if (override !== null) {
      stateRate = override;
    } else {
      const sched = stateSchedule(s, filingStatus);
      if (sched) {
        stateTaxable = Math.max(0, inc - stateDeduction(s, filingStatus, people, planYear));
        stateRate = bracketRate(sched, stateTaxable);
      }
    }
  }

  const p = data.payroll;
  // At exactly the wage base a pre-tax dollar still lowers Social Security wages (to just under the
  // base), so it saves the full rate: over the base only strictly above it.
  const overBase = socialSecurityWages({ income, filingStatus, planYear, ownWages, retirementDeferrals }) > p.socialSecurityWageBase;
  const threshold = filingStatus === 'marriedJoint' ? p.additionalMedicareThreshold.marriedJoint : p.additionalMedicareThreshold.single;
  const addMedicare = medicareWages({ income, retirementDeferrals }) > threshold;

  return {
    federal,
    state: stateRate,
    socialSecurity: overBase ? 0 : p.socialSecurityRate,
    medicare: p.medicareRate + (addMedicare ? p.additionalMedicareRate : 0),
    details: {
      federalTaxableIncome: fedTaxable,
      stateTaxableIncome: stateTaxable,
      federalBracketTop: fedTop,
      stateType,
      overSocialSecurityWageBase: overBase,
      additionalMedicareApplies: addMedicare,
    },
  };
}

// ---------------------------------------------------------------------------
// Exact pre-tax savings
// ---------------------------------------------------------------------------

export interface PreTaxAmounts {
  /** Payroll-deducted premiums for the year. */
  premiums: number;
  /** Your own HSA contributions through payroll. */
  hsa: number;
  /** Healthcare FSA election. */
  fsa: number;
}
export type PreTaxItem = keyof PreTaxAmounts;
export const PRE_TAX_ITEMS: readonly PreTaxItem[] = ['premiums', 'hsa', 'fsa'];

export type TaxPart = 'federal' | 'state' | 'local' | 'socialSecurity' | 'medicare';
export const TAX_PARTS: readonly TaxPart[] = ['federal', 'state', 'local', 'socialSecurity', 'medicare'];

export interface TaxProfile extends EstimateInput {
  /** Local income tax rate as a fraction, flat on all three amounts. Default 0. */
  localRate?: number;
}

export interface PreTaxSavings {
  total: number;
  /** Saving attributed to each item (each tax's saving split pro rata among the items it excludes). */
  byItem: Record<PreTaxItem, number>;
  /** Saving from each tax. */
  byPart: Record<TaxPart, number>;
  /** byItem / amount (the effective saving rate); for a zero amount, the rate on its first dollar. */
  itemRate: Record<PreTaxItem, number>;
}

const zeroItems = (): Record<PreTaxItem, number> => ({ premiums: 0, hsa: 0, fsa: 0 });
const zeroParts = (): Record<TaxPart, number> => ({ federal: 0, state: 0, local: 0, socialSecurity: 0, medicare: 0 });

function savingsOnly(profile: TaxProfile, amounts: PreTaxAmounts): Omit<PreTaxSavings, 'itemRate'> {
  const d = dataFor(profile.planYear);
  const inc = cleanIncome(profile.income);
  const status = profile.filingStatus;
  const amt: PreTaxAmounts = {
    premiums: Math.max(0, amounts.premiums || 0),
    hsa: Math.max(0, amounts.hsa || 0),
    fsa: Math.max(0, amounts.fsa || 0),
  };
  const byItem = zeroItems();
  const byPart = zeroParts();
  // One tax: its saving on the items it excludes, split pro rata by amount.
  const add = (part: TaxPart, items: readonly PreTaxItem[], saving: (excluded: number) => number) => {
    const excluded = items.reduce((s, k) => s + amt[k], 0);
    if (excluded <= 0) return;
    const sv = Math.max(0, saving(excluded));
    byPart[part] += sv;
    for (const k of items) byItem[k] += (sv * amt[k]) / excluded;
  };
  const after = (excluded: number) => Math.max(0, inc - excluded);

  // Federal income tax: all three are excluded from federal taxable wages.
  const fedSched = d.federal.brackets[status];
  const fedTax = (wages: number) => progressiveTax(fedSched, wages - d.federal.standardDeduction[status]);
  add('federal', PRE_TAX_ITEMS, (e) => fedTax(inc) - fedTax(after(e)));

  // State income tax: only the items the state excludes (a null flag follows federal treatment).
  const s = profile.state ? d.states[profile.state] : undefined;
  if (s) {
    const items = PRE_TAX_ITEMS.filter((k) =>
      k === 'premiums' ? s.payrollDeductionsPreTax !== false : k === 'hsa' ? s.hsaContributionsDeductible !== false : s.fsaPreTax !== false
    );
    const override = cleanOverride(profile.stateRateOverride);
    if (override !== null) {
      add('state', items, (e) => override * (inc - after(e)));
    } else {
      const sched = stateSchedule(s, status);
      if (sched) {
        const ded = stateDeduction(s, status, profile.people, profile.planYear);
        const stTax = (wages: number) => progressiveTax(sched, wages - ded);
        add('state', items, (e) => stTax(inc) - stTax(after(e)));
      }
    }
  }

  // Local: a flat rate on all three amounts.
  const local = Math.max(0, Math.min(1, Number.isFinite(profile.localRate) ? (profile.localRate as number) : 0));
  if (local > 0) add('local', PRE_TAX_ITEMS, (e) => local * (inc - after(e)));

  // Payroll taxes (all three run through payroll): Social Security up to the wage base, Medicare,
  // and the additional Medicare tax above the threshold, each as a with/without difference.
  const p = d.payroll;
  // Social Security: on the employee's own pay when known (two earners filing jointly), else income;
  // either way plus retirement deferrals (they remain Social Security wages).
  const ssWages = socialSecurityWages(profile);
  const ss = (w: number) => p.socialSecurityRate * Math.min(w, p.socialSecurityWageBase);
  add('socialSecurity', PRE_TAX_ITEMS, (e) => ss(ssWages) - ss(Math.max(0, ssWages - e)));
  const threshold = status === 'marriedJoint' ? p.additionalMedicareThreshold.marriedJoint : p.additionalMedicareThreshold.single;
  const med = (w: number) => p.medicareRate * w + p.additionalMedicareRate * Math.max(0, w - threshold);
  // Medicare: on income plus retirement deferrals (they remain Medicare wages).
  const medWages = medicareWages(profile);
  add('medicare', PRE_TAX_ITEMS, (e) => med(medWages) - med(Math.max(0, medWages - e)));

  const total = TAX_PARTS.reduce((sum, k) => sum + byPart[k], 0);
  return { total, byItem, byPart };
}

/** Exact tax saved by pre-tax amounts at a given income, state and filing status. */
export function preTaxSavings(profile: TaxProfile, amounts: PreTaxAmounts): PreTaxSavings {
  const res = savingsOnly(profile, amounts);
  const itemRate = zeroItems();
  for (const k of PRE_TAX_ITEMS) {
    const a = Math.max(0, amounts[k] || 0);
    if (a > 0) itemRate[k] = res.byItem[k] / a;
    else itemRate[k] = savingsOnly(profile, { ...zeroItems(), [k]: 1 }).total;
  }
  return { ...res, itemRate };
}

// ---------------------------------------------------------------------------
// State treatment and confidence, for the UI and the "About this estimate" text
// ---------------------------------------------------------------------------

export interface StateTreatment {
  /** Does the state exclude HSA contributions from state taxable income? */
  hsaDeductible: boolean;
  /** Are payroll-deducted premiums (Section 125) pre-tax for state income tax? */
  premiumsPreTax: boolean;
  /** Is a healthcare FSA election pre-tax for state income tax? */
  fsaPreTax: boolean;
  /** HSA treatment not confirmed from a state publication (a state that taxes wages). */
  hsaAssumed: boolean;
  premiumsAssumed: boolean;
  fsaAssumed: boolean;
  /** Rates read from the state's own publication. */
  verified: boolean;
  /** Field groups not confirmed from the state's own publication. */
  unconfirmed: ConfidenceGroup[];
  /** Head-of-household filers only: fallback groups not confirmed (not already in `unconfirmed`). */
  headOfHouseholdUnconfirmed: HeadOfHouseholdGroup[];
  note: string | null;
  userNote: string | null;
  localNote: string | null;
  /** Some local governments in the state tax wages. */
  localIncomeTax: boolean;
  agencyUrl: string | null;
}

export function stateEntry(state: string | null, planYear?: number): StateEntry | undefined {
  return state ? dataFor(planYear).states[state] : undefined;
}

/**
 * The state's treatment and confidence. `filingStatus` (optional): for a head-of-household filer the
 * head-of-household fallbacks not confirmed (`headOfHouseholdUnconfirmed`) are listed and the entry's
 * head-of-household note is added to `userNote`.
 */
export function stateTreatment(state: string | null, planYear?: number, filingStatus?: FilingStatus): StateTreatment {
  const s = stateEntry(state, planYear);
  if (!s) {
    return {
      hsaDeductible: true, premiumsPreTax: true, fsaPreTax: true, hsaAssumed: false, premiumsAssumed: false, fsaAssumed: false,
      verified: true, unconfirmed: [], headOfHouseholdUnconfirmed: [], note: null, userNote: null, localNote: null, localIncomeTax: false, agencyUrl: null,
    };
  }
  const wages = taxesWages(s);
  const assumed = (flag: boolean | null, g: ConfidenceGroup) => wages && (flag === null || s.confidence[g] === 'unconfirmed');
  const hoh = headOfHouseholdUnconfirmed(s, filingStatus);
  const hohNote = hoh.length ? s.headOfHouseholdConfidence?.note ?? "Head-of-household filers: the single-filer figures are used; not confirmed from the state's own publication." : null;
  return {
    hsaDeductible: s.hsaContributionsDeductible !== false,
    premiumsPreTax: s.payrollDeductionsPreTax !== false,
    fsaPreTax: s.fsaPreTax !== false,
    hsaAssumed: assumed(s.hsaContributionsDeductible, 'hsa'),
    premiumsAssumed: assumed(s.payrollDeductionsPreTax, 'premiums'),
    fsaAssumed: assumed(s.fsaPreTax, 'fsa'),
    verified: s.verified,
    unconfirmed: CONFIDENCE_GROUPS.filter((g) => s.confidence[g] === 'unconfirmed'),
    headOfHouseholdUnconfirmed: hoh,
    note: s.note,
    userNote: hohNote ? `${s.userNote.replace(/\s+$/, '')} ${hohNote}` : s.userNote,
    localNote: s.localIncomeTaxNote,
    localIncomeTax: s.localIncomeTax,
    agencyUrl: s.agencyUrl,
  };
}

const joinAnd = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/**
 * What is not confirmed for a state, as a phrase ("tax rates", "HSA, premium and FSA treatment",
 * "head-of-household standard deduction and FSA treatment"), or null when everything is confirmed.
 * With `filingStatus` 'headOfHousehold' it also names the head-of-household fallbacks not confirmed
 * ("head-of-household tax rates"); without it (or for other statuses) they are not mentioned.
 */
export function unconfirmedWhat(state: string | null, planYear?: number, filingStatus?: FilingStatus): string | null {
  const s = stateEntry(state, planYear);
  if (!s) return null;
  const un = (g: ConfidenceGroup) => s.confidence[g] === 'unconfirmed';
  const dedName = s.deductionKind === 'personalExemption' ? 'personal exemption' : 'standard deduction';
  const hoh = headOfHouseholdUnconfirmed(s, filingStatus);
  const parts: string[] = [];
  if (un('rates')) parts.push(s.confidenceDetail?.rates ?? 'tax rates');
  else if (hoh.includes('rates')) parts.push('head-of-household tax rates');
  if (un('standardDeduction')) parts.push(s.confidenceDetail?.standardDeduction ?? dedName);
  else if (hoh.includes('standardDeduction')) parts.push(`head-of-household ${dedName}`);
  const flags = [...(un('hsa') ? ['HSA'] : []), ...(un('premiums') ? ['premium'] : []), ...(un('fsa') ? ['FSA'] : [])];
  if (flags.length) parts.push(`${joinAnd(flags)} treatment`);
  return parts.length ? joinAnd(parts) : null;
}
