// Inputs a plan must have before the plans can be compared: the premium for the tier (see
// lib/premiums.ts) and the deductible and out-of-pocket maximum the tier uses. A figure that was
// never entered (an SBC whose answer could not be read) is its own state (`PlanDoc.limitsEntered`,
// schema version 9), never a $0 that the engine would price as a real limit. Pure.

import type { CoverageTier, LimitKey, PlanDoc, PlanSet } from './schema';
import { LIMIT_KEYS } from './schema';
import { premiumEnteredFor } from './premiums';

/**
 * Whether a limit counts as entered: the plan's flag; without one (documents before version 9,
 * hand-built fixtures) a deductible always counts (a $0 deductible is common) and an out-of-pocket
 * maximum counts when it is above 0 (no plan has a $0 maximum; older importers wrote 0 for "could
 * not read it").
 */
export function limitEnteredFor(plan: Pick<PlanDoc, 'limitsEntered' | LimitKey>, key: LimitKey): boolean {
  const flag = plan.limitsEntered?.[key];
  if (typeof flag === 'boolean') return flag;
  const v = plan[key];
  if (key === 'oopMaxIndividual' || key === 'oopMaxFamily') return typeof v === 'number' && v > 0;
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

/** Which limits are entered, as a full record (the plan's flags, else `limitEnteredFor`'s rule). */
export function limitsEnteredRecord(plan: Pick<PlanDoc, 'limitsEntered' | LimitKey>): Record<LimitKey, boolean> {
  const out = {} as Record<LimitKey, boolean>;
  for (const k of LIMIT_KEYS) out[k] = limitEnteredFor(plan, k);
  return out;
}

/**
 * The limits the engine uses for a tier: the individual pair alone; on a multi-person tier the
 * family pair, plus the individual pair on an embedded plan (each person's own deductible and
 * maximum inside the family ones).
 */
export function limitsUsedFor(plan: Pick<PlanDoc, 'familyAccumulation'>, tier: CoverageTier): LimitKey[] {
  if (tier === 'employee') return ['deductibleIndividual', 'oopMaxIndividual'];
  return plan.familyAccumulation === 'embedded' ? [...LIMIT_KEYS] : ['deductibleFamily', 'oopMaxFamily'];
}

/** The limits the tier uses that have not been entered. */
export function missingLimits(plan: PlanDoc, tier: CoverageTier): LimitKey[] {
  return limitsUsedFor(plan, tier).filter((k) => !limitEnteredFor(plan, k));
}

/** What can be missing, in the words of the prompt. */
export type MissingField = 'premium' | 'deductible' | 'oopMax';

export const MISSING_FIELD_WORDS: Record<MissingField, string> = {
  premium: 'premium',
  deductible: 'deductible',
  oopMax: 'out-of-pocket maximum',
};

/** One plan with inputs still to enter (fields in the order premium, deductible, out-of-pocket maximum). */
export interface MissingInput {
  planId: string;
  name: string;
  fields: MissingField[];
}

/** The inputs a plan still needs for the tier. */
export function missingFieldsFor(plan: PlanDoc, tier: CoverageTier): MissingField[] {
  const out: MissingField[] = [];
  if (!premiumEnteredFor(plan, tier)) out.push('premium');
  const limits = missingLimits(plan, tier);
  if (limits.some((k) => k.startsWith('deductible'))) out.push('deductible');
  if (limits.some((k) => k.startsWith('oopMax'))) out.push('oopMax');
  return out;
}

/** Every plan with inputs still to enter for the tier, in plan-set order. */
export function missingInputsFor(planSet: Pick<PlanSet, 'plans'>, tier: CoverageTier, nameOf: (plan: PlanDoc) => string = (p) => p.name): MissingInput[] {
  const out: MissingInput[] = [];
  for (const plan of planSet.plans) {
    const fields = missingFieldsFor(plan, tier);
    if (fields.length) out.push({ planId: plan.id, name: nameOf(plan), fields });
  }
  return out;
}

function joinWords(words: readonly string[]): string {
  if (words.length <= 1) return words[0] ?? '';
  if (words.length === 2) return `${words[0]} and ${words[1]}`;
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/**
 * The prompt shown instead of a comparison: "Enter Coastal EPO's out-of-pocket maximum to see a
 * comparison.", "Enter Plan A's premium and deductible and Plan B's out-of-pocket maximum to see
 * a comparison."
 */
export function missingInputsSentence(items: readonly MissingInput[]): string {
  const parts = items.map((i) => `${i.name}'s ${joinWords(i.fields.map((f) => MISSING_FIELD_WORDS[f]))}`);
  return `Enter ${joinWords(parts)} to see a comparison.`;
}

/** True when the only thing missing is premiums (the original prompt and button apply). */
export function onlyPremiumsMissing(items: readonly MissingInput[]): boolean {
  return items.every((i) => i.fields.length === 1 && i.fields[0] === 'premium');
}

/** A typed limit is usable when it is a finite number of at least 0. */
export function validLimit(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}
