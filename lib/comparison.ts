// Pure helpers that turn a workspace into engine inputs and results.

import { applyTaxes, calculatePlanCost, calculatePlanCostFromBills, CalcOptions, PlanResult, TaxResult } from './calculator';
import { hsaHolderAge, hsaLegalLimit, resolveHsa } from './hsa';
import type { HsaResolution } from './hsa';
import { resolvePrices, workspaceRegion } from './priceBasis';
import { priceTableFor } from '../data/prices';
import { doctorFeeShares } from './surveyTables';
import { effectivePeople } from './riskBlocks';
import { coveredAsOf, tierHasChildren } from './household';
import type { CoverageTier, HsaChoice, PlanDoc, PriceLevel, TaxOptions, Workspace } from './schema';

export function calcOptionsFor(ws: Workspace): CalcOptions {
  return {
    ...ws.options,
    tier: ws.household.tier,
    paychecksPerYear: ws.planSet.paychecksPerYear,
    hsa: {
      hsaChoice: ws.tax.hsaChoice,
      hsaContribution: ws.tax.hsaContribution,
      employerHsaMinPerPaycheck: ws.tax.employerHsaMinPerPaycheck,
      onMedicare: ws.tax.onMedicare,
      planYear: ws.planSet.planYear,
      holderAge: hsaHolderAge(ws.household.people),
    },
    // Doctor part of facility bills for the state's census region (national fallback).
    doctorFeeShares: doctorFeeShares(priceTableFor(ws.planSet.planYear), workspaceRegion(ws)),
  };
}

/** How your HSA contribution resolves for one plan of the workspace (its tier, year and account holder). */
export function workspaceHsa(ws: Workspace, plan: Pick<PlanDoc, 'hsaEligible' | 'employerHSA' | 'employerHsaMinPerPaycheck'>, tax: TaxOptions = ws.tax): HsaResolution {
  return resolveHsa(plan, tax, {
    tier: ws.household.tier,
    paychecksPerYear: ws.planSet.paychecksPerYear,
    planYear: ws.planSet.planYear,
    holderAge: hsaHolderAge(ws.household.people),
  });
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

/**
 * Most you can put in your own HSA this tier: the IRS limit plus the age-55 catch-up (when
 * `holderAge` is 55 or more). This is the bound a typed amount is clamped to; each plan then
 * lowers it by its own employer money (`resolveHsa`), so it is the same for every plan.
 */
export function maxOwnHSA(_plans: readonly PlanDoc[], tier: CoverageTier, planYear?: number, holderAge?: number): number {
  return hsaLegalLimit(tier, planYear, holderAge).total;
}

/**
 * The range of "the most allowed" across the HSA plans: the legal limit minus each plan's credited
 * employer money (at the 'max' choice). `low === high` when every HSA plan allows the same.
 */
export function maxOwnRange(ws: Workspace): { low: number; high: number } | null {
  const plans = ws.planSet.plans.filter((p) => p.hsaEligible);
  if (!plans.length) return null;
  const maxes = plans.map((p) => workspaceHsa(ws, p, { ...ws.tax, hsaChoice: 'max' }).ownAnnual);
  return { low: Math.min(...maxes), high: Math.max(...maxes) };
}

/**
 * The people the tax figures count (state per-dependent exemptions): every covered person, plus
 * the expected baby where the population estimate prices one (someone expecting on a tier that
 * covers children).
 */
export function taxPeopleCount(ws: Workspace): number {
  const people = ws.household.people;
  const baby = ws.estimateMode === 'population' && tierHasChildren(ws.household.tier) && people.some((p) => p.expectingBaby && coveredAsOf(p) === 'adult');
  return people.length + (baby ? 1 : 0);
}

/** A no-care year's people: the covered people (and the expected baby, see `taxPeopleCount`) with no bills. */
export function noCarePeople(ws: Workspace): { name: string; bills: [] }[] {
  const out = ws.household.people.map((p) => ({ name: p.name, bills: [] as [] }));
  if (taxPeopleCount(ws) > out.length) out.push({ name: 'Baby (born this plan year)', bills: [] });
  return out;
}

// ---------------------------------------------------------------------------
// How the HSA choice moves the leading HSA plan
// ---------------------------------------------------------------------------

export interface HsaChoiceOutcome {
  choice: Exclude<HsaChoice, 'custom'>;
  /** False for 'minimum' when the tier has no employer minimum (it would equal 'none'). */
  available: boolean;
  /** Your own contribution under this choice: per year and per paycheck. */
  annual: number;
  perPaycheck: number;
  /** Employer money credited under this choice. */
  employerCredited: number;
  /** The plan's average year under this choice (same basis as the `means` given). */
  mean: number;
  /** Cheapest other plan under this choice, and how far ahead this plan is (negative = behind). Null with one plan. */
  nextPlanId: string | null;
  lead: number | null;
}

export interface HsaChoiceEffects {
  /** The leading HSA plan (lowest average among HSA-eligible plans). */
  planId: string;
  /** The choice in the workspace now. */
  current: HsaChoice;
  /** The contribution priced now (per year). */
  currentAnnual: number;
  outcomes: HsaChoiceOutcome[];
}

/**
 * For the leading HSA plan: its average year and its lead over the cheapest other plan at
 * 'none', 'minimum' and 'max', from the averages the simulation produced (`means`, plan id ->
 * average year, after tax when tax savings are on, as in the results).
 *
 * Exact without re-simulating: your own contribution only changes the tax saved on it and whether
 * the employer's HSA money is credited. Neither depends on the simulated care (HSA plans have no
 * FSA), so every simulated year of an HSA plan moves by the same amount and its average moves by
 * that amount; plans that are not HSA-eligible do not move. The amount is the change in the plan's
 * no-care year (premiums - employer money credited - tax saved), worked out with the engine.
 * Null when no plan is HSA-eligible or a mean is missing.
 */
export function hsaChoiceEffects(ws: Workspace, means: Readonly<Record<string, number>>): HsaChoiceEffects | null {
  const plans = ws.planSet.plans;
  const hsaPlans = plans.filter((p) => p.hsaEligible && Number.isFinite(means[p.id]));
  if (hsaPlans.length === 0 || plans.some((p) => !Number.isFinite(means[p.id]))) return null;
  const leader = [...hsaPlans].sort((a, b) => means[a.id] - means[b.id])[0];
  const base = calcOptionsFor(ws);
  const noCareYear = (plan: PlanDoc, tax: TaxOptions): number => {
    const options: CalcOptions = { ...base, hsa: { ...base.hsa!, hsaChoice: tax.hsaChoice, hsaContribution: tax.hsaContribution, onMedicare: tax.onMedicare } };
    // Priced on the real household with no care, so the tax figures count the same people.
    const result = calculatePlanCostFromBills(plan, noCarePeople(ws), options);
    const t = applyTaxes(plan, result, tax, ws.planSet.planYear);
    return ws.tax.enabled ? t.afterTaxNetCost : result.netCost;
  };
  const choices: Exclude<HsaChoice, 'custom'>[] = ['none', 'minimum', 'max'];
  const outcomes = choices.map((choice): HsaChoiceOutcome => {
    const tax: TaxOptions = { ...ws.tax, hsaChoice: choice };
    const shifted: Record<string, number> = {};
    for (const p of plans) shifted[p.id] = p.hsaEligible ? means[p.id] + noCareYear(p, tax) - noCareYear(p, ws.tax) : means[p.id];
    const r = workspaceHsa(ws, leader, tax);
    const others = plans.filter((p) => p.id !== leader.id).sort((a, b) => shifted[a.id] - shifted[b.id]);
    const next = others[0];
    return {
      choice,
      available: choice !== 'minimum' || r.minimumAnnual > 0,
      annual: r.ownAnnual,
      perPaycheck: ws.planSet.paychecksPerYear > 0 ? r.ownAnnual / ws.planSet.paychecksPerYear : 0,
      employerCredited: r.employerCredited,
      mean: shifted[leader.id],
      nextPlanId: next ? next.id : null,
      lead: next ? shifted[next.id] - shifted[leader.id] : null,
    };
  });
  return { planId: leader.id, current: ws.tax.hsaChoice ?? 'custom', currentAnnual: workspaceHsa(ws, leader).ownAnnual, outcomes };
}
