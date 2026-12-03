// Whether a plan's premium has been entered. $0 is a valid premium (some employers offer a free
// plan), so "not entered yet" is its own state (`PlanDoc.premiumEntered`, schema version 6), not
// a zero. Pure.

import type { CoverageTier, PlanDoc, PlanSet } from './schema';

/** Whether the premium for a tier counts as entered: the plan's flag, else (no flag) a premium above 0. */
export function premiumEnteredFor(plan: Pick<PlanDoc, 'premiumEntered' | 'premiumPerPaycheck'>, tier: CoverageTier): boolean {
  const flag = plan.premiumEntered?.[tier];
  return typeof flag === 'boolean' ? flag : (plan.premiumPerPaycheck[tier] ?? 0) > 0;
}

/** The plans whose premium for the tier has not been entered, in plan-set order. */
export function plansMissingPremium(planSet: Pick<PlanSet, 'plans'>, tier: CoverageTier): PlanDoc[] {
  return planSet.plans.filter((p) => !premiumEnteredFor(p, tier));
}

/** A typed premium is usable when it is a finite number of at least 0 (negative or non-numbers are rejected, never stored as $0). */
export function validPremium(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}
