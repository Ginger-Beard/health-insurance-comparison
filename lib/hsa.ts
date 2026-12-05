// Your own HSA contribution and the employer's HSA money: one pure resolver used by every
// calculation (deterministic comparison, both simulations, the verdict helpers and the UI).
//
// Rules:
//  - The account holder is the employee. The household does not mark who the employee is, so the
//    first person covered as an adult (the first "Adult" slot, which `syncPeople` keeps first) is
//    taken as the employee. The age-55 catch-up applies when that person is 55 or older.
//  - Legal limit for the tier = IRS limit (self-only for 'employee', family otherwise) + catch-up.
//    Employee and employer money together may not exceed it, so employer money above the limit is
//    not credited (`employerOverLimit`; validation warns about it).
//  - Some employers pay their HSA money only when the employee contributes at least a minimum per
//    paycheck: the plan's own `PlanDoc.employerHsaMinPerPaycheck` for the tier, else the
//    workspace's `TaxOptions.employerHsaMinPerPaycheck`. Below it, the employer money is not
//    credited ("forfeited"); `employerCredited` is what the engine subtracts from the cost.
//  - Medicare (`TaxOptions.onMedicare`, asked only when the holder is 65 or older): no HSA
//    contributions at all, the employer's included, on any HSA plan.
//  - The contribution priced is clamped to [0, legal limit - credited employer money], whatever a
//    document says, so an imported file cannot produce a negative total.
//  - Plans that are not HSA-eligible: no own contribution, and their employer money (an HRA, only
//    reachable from an imported file) is not counted: an HRA only reimburses care, it is not cash.

import { hsaLimitFor } from './defaults';
import { coveredAsOf, personAge } from './household';
import { taxLimitsFor } from './tax';
import type { CoverageTier, HsaChoice, Person, PlanDoc, TaxOptions } from './schema';

/** Age from which the catch-up contribution is allowed. */
export const HSA_CATCH_UP_AGE = 55;

/** Half a cent: amounts this close to the minimum count as meeting it (floating-point products). */
const CENT_TOLERANCE = 0.005;

/** What the resolver needs besides the plan and the tax options. */
export interface HsaContext {
  tier: CoverageTier;
  paychecksPerYear: number;
  planYear?: number;
  /** The account holder's age (the employee); undefined = no catch-up. */
  holderAge?: number;
}

/** The HSA settings the engine carries (see `CalcOptions.hsa`). */
export type HsaSettings = Pick<TaxOptions, 'hsaChoice' | 'hsaContribution' | 'employerHsaMinPerPaycheck' | 'onMedicare'>;

export interface HsaResolution {
  /** The choice that was resolved ('custom' when the document had none). */
  choice: HsaChoice;
  /** Your own annual contribution that is priced (after the legal cap). 0 on plans that are not HSA-eligible. */
  ownAnnual: number;
  /** What the choice asked for before the cap (the typed amount for 'custom'). */
  requestedAnnual: number;
  /** True when the request was above the legal maximum and was lowered. */
  clamped: boolean;
  /** The plan's employer HSA money for the tier, as offered. */
  employerNominal: number;
  /** The employer money actually credited (0 when the minimum is not met, on Medicare, or on a plan that is not HSA-eligible). */
  employerCredited: number;
  /** Employer money lost because the minimum own contribution is not met, or because of Medicare. */
  employerForfeited: number;
  /** Employer money above the legal limit (HSA plans), or all of it on a plan that is not HSA-eligible: never counted. */
  employerOverLimit: number;
  /** The holder is on Medicare (and 65 or older): no HSA contributions on this plan. */
  medicare: boolean;
  /** The employer's required own contribution: per paycheck and per year (0 = no minimum). */
  minimumPerPaycheck: number;
  minimumAnnual: number;
  /** IRS limit for the tier (without catch-up), the catch-up that applies, and their sum. */
  baseLimit: number;
  catchUp: number;
  legalLimit: number;
  /** Most you may put in yourself: legalLimit - employerCredited (never negative). */
  maxOwn: number;
}

/** The account holder: the first person covered as an adult (see the file comment). */
export function hsaHolder(people: readonly Pick<Person, 'coveredAs' | 'ageBand' | 'age'>[]): Pick<Person, 'coveredAs' | 'ageBand' | 'age'> | undefined {
  return people.find((p) => coveredAsOf(p) === 'adult') ?? people[0];
}

/** The account holder's age, or undefined with no people. */
export function hsaHolderAge(people: readonly Pick<Person, 'coveredAs' | 'ageBand' | 'age'>[]): number | undefined {
  const h = hsaHolder(people);
  return h ? personAge(h) : undefined;
}

/** IRS limit for a tier plus the catch-up when the holder is 55 or older. */
export function hsaLegalLimit(tier: CoverageTier, planYear?: number, holderAge?: number): { base: number; catchUp: number; total: number } {
  const base = hsaLimitFor(tier, planYear);
  const catchUp = holderAge !== undefined && holderAge >= HSA_CATCH_UP_AGE ? taxLimitsFor(planYear).hsaCatchUp55 : 0;
  return { base, catchUp, total: base + catchUp };
}

/**
 * The employer's required own contribution for a tier, per paycheck and per year (0 = none): the
 * plan's own minimum when it sets one for the tier, else the workspace's.
 */
export function employerMinimum(
  tax: Pick<TaxOptions, 'employerHsaMinPerPaycheck'>,
  tier: CoverageTier,
  paychecksPerYear: number,
  plan?: Pick<PlanDoc, 'employerHsaMinPerPaycheck'>
): { perPaycheck: number; annual: number } {
  const own = plan?.employerHsaMinPerPaycheck?.[tier];
  const per = Math.max(0, (own !== undefined && Number.isFinite(own) ? own : tax.employerHsaMinPerPaycheck?.[tier]) || 0);
  return { perPaycheck: per, annual: per * Math.max(0, paychecksPerYear || 0) };
}

/** Whether a plan sets its own minimum for a tier (not the workspace's). */
export function hasOwnMinimum(plan: Pick<PlanDoc, 'employerHsaMinPerPaycheck'>, tier: CoverageTier): boolean {
  const v = plan.employerHsaMinPerPaycheck?.[tier];
  return v !== undefined && Number.isFinite(v);
}

/** Age from which the Medicare question is asked (and a "yes" applies). */
export const MEDICARE_AGE = 65;

/** The choice a new workspace (and the sample) starts with: 'minimum' when the tier has a minimum, else 'none'. */
export function defaultHsaChoice(tax: Pick<TaxOptions, 'employerHsaMinPerPaycheck'>, tier: CoverageTier, plans: readonly Pick<PlanDoc, 'hsaEligible' | 'employerHsaMinPerPaycheck'>[] = []): HsaChoice {
  const anyPlanMin = plans.some((p) => p.hsaEligible && (p.employerHsaMinPerPaycheck?.[tier] || 0) > 0);
  return anyPlanMin || (tax.employerHsaMinPerPaycheck?.[tier] || 0) > 0 ? 'minimum' : 'none';
}

/**
 * Resolve your own annual HSA contribution and the employer money credited, for one plan, tier
 * and year. The one function every calculation uses (see the file comment for the rules).
 */
export function resolveHsa(plan: Pick<PlanDoc, 'hsaEligible' | 'employerHSA' | 'employerHsaMinPerPaycheck'>, tax: HsaSettings, ctx: HsaContext): HsaResolution {
  const choice: HsaChoice = tax.hsaChoice ?? 'custom';
  const employerNominal = Math.max(0, plan.employerHSA?.[ctx.tier] || 0);
  const min = employerMinimum(tax, ctx.tier, ctx.paychecksPerYear, plan);
  const limit = hsaLegalLimit(ctx.tier, ctx.planYear, ctx.holderAge);
  const base = {
    choice,
    employerNominal,
    minimumPerPaycheck: min.perPaycheck,
    minimumAnnual: min.annual,
    baseLimit: limit.base,
    catchUp: limit.catchUp,
    legalLimit: limit.total,
  };
  if (!plan.hsaEligible) {
    return { ...base, ownAnnual: 0, requestedAnnual: 0, clamped: false, employerCredited: 0, employerForfeited: 0, employerOverLimit: employerNominal, medicare: false, maxOwn: 0 };
  }
  // Employer money counts only up to the legal limit (employee and employer money together).
  const employerAllowed = Math.min(employerNominal, limit.total);
  const employerOverLimit = employerNominal - employerAllowed;
  const medicare = !!tax.onMedicare && (ctx.holderAge === undefined || ctx.holderAge >= MEDICARE_AGE);
  if (medicare) {
    const requested = choice === 'custom' ? (Number.isFinite(tax.hsaContribution) ? Math.max(0, tax.hsaContribution) : 0) : 0;
    return { ...base, ownAnnual: 0, requestedAnnual: requested, clamped: false, employerCredited: 0, employerForfeited: employerAllowed, employerOverLimit, medicare: true, maxOwn: 0 };
  }
  const meets = (own: number) => min.annual <= 0 || own + CENT_TOLERANCE >= min.annual;
  let requested: number;
  switch (choice) {
    case 'none':
      requested = 0;
      break;
    case 'minimum':
      requested = min.annual;
      break;
    case 'max':
      // Room left once the employer's money is in; if that room is below the minimum (so the
      // employer money would not come anyway), the whole limit.
      requested = Math.max(0, limit.total - employerAllowed);
      if (!meets(requested)) requested = limit.total;
      break;
    case 'custom':
    default:
      requested = Number.isFinite(tax.hsaContribution) ? Math.max(0, tax.hsaContribution) : 0;
  }
  let credited = meets(requested) ? employerAllowed : 0;
  let maxOwn = Math.max(0, limit.total - credited);
  let own = Math.min(requested, maxOwn);
  // The cap can push the contribution below the minimum; then the employer money is not credited
  // and the whole limit is yours.
  if (credited > 0 && !meets(own)) {
    credited = 0;
    maxOwn = limit.total;
    own = Math.min(requested, maxOwn);
  }
  return {
    ...base,
    ownAnnual: own,
    requestedAnnual: requested,
    clamped: requested > maxOwn + CENT_TOLERANCE,
    employerCredited: credited,
    employerForfeited: employerAllowed - credited,
    employerOverLimit,
    medicare: false,
    maxOwn,
  };
}
