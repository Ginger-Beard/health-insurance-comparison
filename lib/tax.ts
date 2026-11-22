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
// SIMPLIFICATIONS. The income is treated as ONE earner's wages under the chosen filing status. Tax
// credits, itemized deductions, other income, surtaxes, recaptures and the phase-out of state
// deductions and exemptions are ignored (each state's `note` says what it ignores). `estimateRates`
// gives the marginal rates at that income for display.

import { LATEST_TAX_DATA, taxDataFor } from '../data/tax';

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
  hsa: SourceBlock & { limitSelfOnly: number; limitFamily: number; hdhpMinDeductibleSelfOnly: number; hdhpMinDeductibleFamily: number };
  fsa: SourceBlock & { healthFsaLimit: number; dependentCareLimit: number };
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

/** True when the state taxes wages (so its flags matter and are shown). */
function taxesWages(s: StateEntry): boolean {
  return s.type === 'flat' || s.type === 'graduated';
}

const data = LATEST_TAX_DATA;

/** The tax data for a plan year (the newest file when no plan year is given). */
function dataFor(planYear?: number): TaxData {
  return planYear === undefined ? data : taxDataFor(planYear).data;
}

/** HSA and FSA limits for a plan year's data. */
export function taxLimitsFor(planYear?: number) {
  const d = dataFor(planYear);
  return { hsaLimitSelfOnly: d.hsa.limitSelfOnly, hsaLimitFamily: d.hsa.limitFamily, healthFsaLimit: d.fsa.healthFsaLimit };
}

/** The IRS minimum deductibles for an HSA-qualified high-deductible plan, from a plan year's data. */
export function hdhpMinimumsFor(planYear?: number): { selfOnly: number; family: number } {
  const d = dataFor(planYear);
  return { selfOnly: d.hsa.hdhpMinDeductibleSelfOnly, family: d.hsa.hdhpMinDeductibleFamily };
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

/** Rate (fraction) of the bracket the next dollar of `taxable` income falls in. */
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
export function estimateRates({ income, filingStatus, state, planYear, people, stateRateOverride }: EstimateInput): RateEstimate {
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
  const overBase = inc >= p.socialSecurityWageBase;
  const threshold = filingStatus === 'marriedJoint' ? p.additionalMedicareThreshold.marriedJoint : p.additionalMedicareThreshold.single;
  const addMedicare = inc > threshold;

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
  const ss = (w: number) => p.socialSecurityRate * Math.min(w, p.socialSecurityWageBase);
  add('socialSecurity', PRE_TAX_ITEMS, (e) => ss(inc) - ss(after(e)));
  const threshold = status === 'marriedJoint' ? p.additionalMedicareThreshold.marriedJoint : p.additionalMedicareThreshold.single;
  const med = (w: number) => p.medicareRate * w + p.additionalMedicareRate * Math.max(0, w - threshold);
  add('medicare', PRE_TAX_ITEMS, (e) => med(inc) - med(after(e)));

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

export function stateTreatment(state: string | null, planYear?: number): StateTreatment {
  const s = stateEntry(state, planYear);
  if (!s) {
    return {
      hsaDeductible: true, premiumsPreTax: true, fsaPreTax: true, hsaAssumed: false, premiumsAssumed: false, fsaAssumed: false,
      verified: true, unconfirmed: [], note: null, userNote: null, localNote: null, localIncomeTax: false, agencyUrl: null,
    };
  }
  const wages = taxesWages(s);
  const assumed = (flag: boolean | null, g: ConfidenceGroup) => wages && (flag === null || s.confidence[g] === 'unconfirmed');
  return {
    hsaDeductible: s.hsaContributionsDeductible !== false,
    premiumsPreTax: s.payrollDeductionsPreTax !== false,
    fsaPreTax: s.fsaPreTax !== false,
    hsaAssumed: assumed(s.hsaContributionsDeductible, 'hsa'),
    premiumsAssumed: assumed(s.payrollDeductionsPreTax, 'premiums'),
    fsaAssumed: assumed(s.fsaPreTax, 'fsa'),
    verified: s.verified,
    unconfirmed: CONFIDENCE_GROUPS.filter((g) => s.confidence[g] === 'unconfirmed'),
    note: s.note,
    userNote: s.userNote,
    localNote: s.localIncomeTaxNote,
    localIncomeTax: s.localIncomeTax,
    agencyUrl: s.agencyUrl,
  };
}

const joinAnd = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/**
 * What is not confirmed for a state, as a phrase ("tax rates", "HSA, premium and FSA treatment",
 * "head-of-household standard deduction and FSA treatment"), or null when everything is confirmed.
 */
export function unconfirmedWhat(state: string | null, planYear?: number): string | null {
  const s = stateEntry(state, planYear);
  if (!s) return null;
  const un = (g: ConfidenceGroup) => s.confidence[g] === 'unconfirmed';
  const parts: string[] = [];
  if (un('rates')) parts.push(s.confidenceDetail?.rates ?? 'tax rates');
  if (un('standardDeduction')) parts.push(s.confidenceDetail?.standardDeduction ?? (s.deductionKind === 'personalExemption' ? 'personal exemption' : 'standard deduction'));
  const flags = [...(un('hsa') ? ['HSA'] : []), ...(un('premiums') ? ['premium'] : []), ...(un('fsa') ? ['FSA'] : [])];
  if (flags.length) parts.push(`${joinAnd(flags)} treatment`);
  return parts.length ? joinAnd(parts) : null;
}
