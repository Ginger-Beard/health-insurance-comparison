// Pure helpers used when a plan is imported from an SBC: a better default name, and whether HSA
// eligibility can be inferred confidently enough not to ask.

import type { PlanDoc } from './schema';

/** Words that make a name read like a provider network rather than a plan. */
const NETWORK_WORDS = /\b(network|open access|choice|plus|national|oap|options?)\b/i;

const norm = (s: string | undefined) => (s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

/** True when `name` looks like the plan's network name rather than a plan name. */
export function looksLikeNetworkName(name: string, network?: string): boolean {
  const n = norm(name);
  if (!n) return true;
  const net = norm(network);
  if (net && (n === net || n.includes(net) || net.includes(n))) return true;
  return !/\d/.test(n) && NETWORK_WORDS.test(n);
}

/** "HDHP 3200" from plan type and individual deductible; "EPO, no deductible" when it is zero. */
export function nameFromNumbers(plan: Pick<PlanDoc, 'type' | 'deductibleIndividual'>): string {
  const d = Math.round(plan.deductibleIndividual);
  return d > 0 ? `${plan.type} ${d}` : `${plan.type}, no deductible`;
}

function unique(name: string, taken: Set<string>): string {
  if (!taken.has(norm(name))) return name;
  let n = 2;
  while (taken.has(norm(`${name} (${n})`))) n += 1;
  return `${name} (${n})`;
}

export interface NameProposal {
  name: string;
  /** Why the parsed name was replaced, for the review note; undefined when it was kept. */
  reason?: string;
}

/**
 * The name to give an imported plan. Keeps the parsed name unless it looks like a network name or
 * duplicates a plan already loaded; then proposes "<type> <individual deductible>". Always unique.
 */
export function proposePlanName(
  parsed: string | undefined,
  plan: Pick<PlanDoc, 'type' | 'deductibleIndividual'>,
  existingNames: readonly string[],
  network?: string
): NameProposal {
  const taken = new Set(existingNames.map(norm));
  const original = (parsed ?? '').trim();
  let reason: string | undefined;
  if (!original) reason = 'The SBC does not name the plan.';
  else if (looksLikeNetworkName(original, network)) reason = `"${original}" looks like the network's name rather than the plan's.`;
  else if (taken.has(norm(original))) reason = `A plan called "${original}" is already loaded.`;
  if (!reason) return { name: original };
  return { name: unique(nameFromNumbers(plan), taken), reason };
}

/**
 * True when the plan can be taken as HSA-eligible without asking: a high-deductible plan type whose
 * deductibles meet the IRS minimums for the plan year and whose office visits are subject to the
 * deductible (no copay before it). Anything less certain stays flagged for review.
 */
export function hsaEligibleConfidently(
  plan: Pick<PlanDoc, 'type' | 'deductibleIndividual' | 'deductibleFamily' | 'services'>,
  minimums: { selfOnly: number; family: number }
): boolean {
  if (plan.type !== 'HDHP') return false;
  if (!(plan.deductibleIndividual >= minimums.selfOnly)) return false;
  if (plan.deductibleFamily > 0 && plan.deductibleFamily < minimums.family) return false;
  const afterDeductible = (k: 'pcp' | 'specialist') => {
    const s = plan.services[k];
    return s.kind === 'coinsurance' || s.kind === 'copayAfterDeductible';
  };
  return afterDeductible('pcp') && afterDeductible('specialist');
}
