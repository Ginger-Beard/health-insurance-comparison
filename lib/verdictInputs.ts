// Workspace -> verdict inputs that are not simulation figures: the HSA settings (your contribution
// as priced, the employer minimum and each HSA plan's employer money), the network flag and the
// plans whose premium has not been entered. Pure; the UI adds the simulated figures.

import { workspaceHsa } from './comparison';
import type { HsaChoiceEffects } from './comparison';
import { plansMissingPremium } from './premiums';
import { missingInputsFor } from './planInputs';
import type { MissingInput } from './planInputs';
import type { PlanDoc, Workspace } from './schema';
import { about, closenessOf } from './verdict';
import type { VerdictHsa, VerdictPlan } from './verdict';

/** The per-plan verdict fields that come from the plan and the workspace (not from the simulation). */
export function verdictPlanExtras(ws: Workspace, plan: PlanDoc): Pick<VerdictPlan, 'hasOutOfNetworkCoverage' | 'employerHsa'> {
  const r = workspaceHsa(ws, plan);
  return {
    hasOutOfNetworkCoverage: plan.hasOutOfNetworkCoverage,
    ...(plan.hsaEligible && r.minimumAnnual > 0 && r.employerNominal > 0 ? { employerHsa: Math.min(r.employerNominal, r.legalLimit) } : {}),
  };
}

/**
 * The verdict's HSA input: your own contribution as priced (resolved for the leading HSA plan, or
 * the first HSA plan), the effective tax rate saved on it for the leader (`leadHsaRate`, e.g.
 * `comparePlans(ws)[i].tax.hsaRate`; 0 when tax savings are off) and the employer minimum.
 * Undefined when no plan is HSA-eligible.
 */
export function verdictHsaFor(ws: Workspace, leaderId: string | null, leadHsaRate: number): VerdictHsa | undefined {
  const hsaPlans = ws.planSet.plans.filter((p) => p.hsaEligible);
  if (hsaPlans.length === 0) return undefined;
  const plan = hsaPlans.find((p) => p.id === leaderId) ?? hsaPlans[0];
  const r = workspaceHsa(ws, plan);
  return {
    contribution: r.ownAnnual,
    rate: ws.tax.enabled ? Math.max(0, leadHsaRate) : 0,
    ...(r.minimumAnnual > 0 ? { minimum: { perPaycheck: r.minimumPerPaycheck, annual: r.minimumAnnual } } : {}),
  };
}

/** Names of the plans whose premium for the workspace's tier has not been entered (`missingPremiums` for the verdict builders). */
export function missingPremiumNames(ws: Workspace, nameOf: (plan: PlanDoc) => string = (p) => p.name): string[] {
  return plansMissingPremium(ws.planSet, ws.household.tier).map(nameOf);
}

/**
 * Every plan with inputs still to enter for the workspace's tier: its premium, or a deductible or
 * out-of-pocket maximum that was never entered (`missingInputs` for the verdict builders). While
 * this is non-empty nothing is ranked or shown as a yearly cost.
 */
export function missingInputsOf(ws: Workspace, nameOf: (plan: PlanDoc) => string = (p) => p.name): MissingInput[] {
  return missingInputsFor(ws.planSet, ws.household.tier, nameOf);
}

// ---------------------------------------------------------------------------
// "What would change this": the HSA choice, in one sentence
// ---------------------------------------------------------------------------

const dollars = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
/** Exact amount with cents only when there are any ($20, $20.50). */
const exactDollars = (n: number) =>
  Number.isInteger(Math.round(n * 100) / 100) ? dollars(n) : `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * One sentence on how your HSA choice moves the leading HSA plan, from `hsaChoiceEffects`:
 * "Assumes you put $520 a year into the HSA ($20 a paycheck). With nothing: HSA Saver would cost
 * about $1,300 more a year (you’d miss the employer’s $1,200), and Copay EPO would come out ahead
 * by about $400; with the most allowed ($7,850 a year): HSA Saver would cost about $1,400 less a
 * year, ahead of Copay EPO by about $2,000."
 * Choices with the same yearly amount as the current one and an unavailable 'minimum' are left
 * out. Changes are rounded to $100 (`about`); the standing uses `closenessOf` (tie / slightly /
 * clear). `employerNominal`: the HSA plan's employer money for the tier as offered. Null when no
 * other choice differs.
 */
export function hsaChangeSentence(input: {
  effects: HsaChoiceEffects;
  /** Plan id -> average year, the same means given to `hsaChoiceEffects`. */
  means: Readonly<Record<string, number>>;
  name: (planId: string) => string;
  employerNominal: number;
  paychecksPerYear: number;
}): string | null {
  const { effects, means, name, employerNominal, paychecksPerYear } = input;
  const planName = name(effects.planId);
  const base = means[effects.planId];
  if (!Number.isFinite(base)) return null;
  const current = effects.currentAnnual;
  const seen = new Set<number>([Math.round(current)]);
  const parts: string[] = [];
  for (const o of effects.outcomes) {
    if (!o.available || o.choice === effects.current) continue;
    const key = Math.round(o.annual);
    if (seen.has(key)) continue;
    seen.add(key);
    const label =
      o.choice === 'none'
        ? 'with nothing'
        : o.choice === 'minimum'
          ? `with just the employer’s minimum (${exactDollars(o.perPaycheck)} a paycheck)`
          : `with the most allowed (${dollars(o.annual)} a year)`;
    const delta = o.mean - base;
    const change = Math.abs(delta) < 50 ? `${planName} would cost about the same` : `${planName} would cost about ${about(Math.abs(delta))} ${delta > 0 ? 'more' : 'less'} a year`;
    const forfeit = o.employerCredited + 0.5 < employerNominal ? ` (you’d miss the employer’s ${dollars(employerNominal)})` : '';
    let standing = '';
    if (o.lead !== null && o.nextPlanId) {
      const next = name(o.nextPlanId);
      const gap = Math.abs(o.lead);
      const c = closenessOf(gap, Math.min(o.mean, o.mean + o.lead));
      if (c === 'tie') standing = `, about even with ${next}`;
      else if (o.lead > 0) standing = c === 'close' ? `, slightly ahead of ${next}` : `, ahead of ${next} by about ${about(gap)}`;
      else standing = c === 'close' ? `, and ${next} would be slightly ahead` : `, and ${next} would come out ahead by about ${about(gap)}`;
    }
    parts.push(`${label}: ${change}${forfeit}${standing}`);
  }
  if (parts.length === 0) return null;
  const per = paychecksPerYear > 0 && current > 0 ? ` (${exactDollars(current / paychecksPerYear)} a paycheck)` : '';
  const lead = current > 0 ? `Assumes you put ${dollars(current)} a year into the HSA${per}.` : 'Assumes you put nothing into the HSA yourself.';
  const body = parts.join('; ');
  return `${lead} ${body.charAt(0).toUpperCase()}${body.slice(1)}.`;
}
