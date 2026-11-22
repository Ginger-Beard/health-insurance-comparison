// Pure helpers that turn a workspace into engine inputs and results.

import { applyTaxes, calculatePlanCost, CalcOptions, PlanResult, TaxResult } from './calculator';
import { hsaLimitFor } from './defaults';
import { resolvePrices } from './priceBasis';
import { effectivePeople } from './riskBlocks';
import type { CoverageTier, PlanDoc, PriceLevel, Workspace } from './schema';

export function calcOptionsFor(ws: Workspace): CalcOptions {
  return { ...ws.options, tier: ws.household.tier, paychecksPerYear: ws.planSet.paychecksPerYear };
}

export interface PlanComparison {
  plan: PlanDoc;
  /** Position in the plan set (drives the plan's chart colour). */
  index: number;
  result: PlanResult;
  tax: TaxResult;
  /** After-tax net cost when tax savings are on, otherwise plain net cost. */
  total: number;
}

/** Every plan priced on the planned care, at a price level (default: the level the user picked). */
export function comparePlans(ws: Workspace, level: PriceLevel = ws.priceLevel): PlanComparison[] {
  const options = calcOptionsFor(ws);
  const prices = resolvePrices(ws, level);
  // Certain care from each person's selected care patterns is priced on top of their own inputs.
  const people = effectivePeople(ws.household);
  return ws.planSet.plans.map((plan, index) => {
    const result = calculatePlanCost(plan, people, prices, options);
    const tax = applyTaxes(plan, result, ws.tax, ws.planSet.planYear);
    return { plan, index, result, tax, total: ws.tax.enabled ? tax.afterTaxNetCost : result.netCost };
  });
}

/** Largest employer HSA contribution among HSA-eligible plans for a tier (0 when none). */
export function maxEmployerHSA(plans: readonly PlanDoc[], tier: CoverageTier): number {
  return plans.filter((p) => p.hsaEligible).reduce((m, p) => Math.max(m, p.employerHSA[tier] || 0), 0);
}

/** Most you can put in your own HSA this tier: IRS limit minus the employer's contribution. */
export function maxOwnHSA(plans: readonly PlanDoc[], tier: CoverageTier, planYear?: number): number {
  return Math.max(0, hsaLimitFor(tier, planYear) - maxEmployerHSA(plans, tier));
}
