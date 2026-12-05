// Pure helpers used when a plan is imported from an SBC: a better default name, and whether HSA
// eligibility can be inferred confidently enough not to ask.

import type { CostShare, PlanDoc, ServiceKey } from './schema';
import type { HdhpLimits } from './tax';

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
 * Services an HSA-qualified plan may cover before the deductible besides preventive care: only
 * telehealth (the telehealth safe harbor). Prescriptions are not exempt here: some preventive drugs
 * may be, but the SBC cannot tell which, so a drug copay before the deductible stays flagged.
 */
const PRE_DEDUCTIBLE_ALLOWED: ReadonlySet<ServiceKey> = new Set<ServiceKey>(['telehealth']);

/** True when the cost share charges something other than the full price until the deductible is met. */
export function paidBeforeDeductible(share: CostShare): boolean {
  switch (share.kind) {
    case 'coinsurance':
    case 'copayAfterDeductible':
      return false;
    case 'specialty':
      return !share.afterDeductible;
    case 'copay':
    case 'copayPlusCoinsurance':
    case 'perDayCopay':
      // A copay (even "no charge") or a per-day copay is paid without meeting the deductible first.
      return true;
    case 'notCovered':
      // Not covered at all: the plan pays nothing before (or after) the deductible.
      return false;
  }
}

/**
 * True when the plan can be taken as HSA-eligible without asking. All of:
 *  - a high-deductible plan type;
 *  - deductibles at or above the IRS minimums for the plan year; with an embedded family
 *    deductible, the individual deductible inside family coverage must also reach the family
 *    minimum (`familyAccumulation` 'embedded');
 *  - out-of-pocket maximums at or below the IRS limits (skipped when the data has no limits);
 *  - no non-preventive service, prescriptions included, paid before the deductible (no plain
 *    copay), except telehealth; also checked for Tier 1 office visits and mail order.
 * Anything less certain stays flagged for review.
 */
export function hsaEligibleConfidently(
  plan: Pick<PlanDoc, 'type' | 'deductibleIndividual' | 'deductibleFamily' | 'services'> &
    Partial<Pick<PlanDoc, 'familyAccumulation' | 'oopMaxIndividual' | 'oopMaxFamily' | 'tier1' | 'mailOrder'>>,
  limits: HdhpLimits
): boolean {
  if (plan.type !== 'HDHP') return false;
  if (!(plan.deductibleIndividual >= limits.selfOnly)) return false;
  if (plan.deductibleFamily > 0 && plan.deductibleFamily < limits.family) return false;
  if (plan.familyAccumulation === 'embedded' && plan.deductibleIndividual < limits.family) return false;
  if (limits.maxOopSelfOnly !== undefined && plan.oopMaxIndividual !== undefined && plan.oopMaxIndividual > limits.maxOopSelfOnly) return false;
  if (limits.maxOopFamily !== undefined && plan.oopMaxFamily !== undefined && plan.oopMaxFamily > limits.maxOopFamily) return false;
  for (const [key, share] of Object.entries(plan.services) as [ServiceKey, CostShare][]) {
    if (!PRE_DEDUCTIBLE_ALLOWED.has(key) && paidBeforeDeductible(share)) return false;
  }
  if (plan.tier1 && (paidBeforeDeductible(plan.tier1.pcp) || paidBeforeDeductible(plan.tier1.specialist))) return false;
  if (plan.mailOrder && Object.values(plan.mailOrder).some(paidBeforeDeductible)) return false;
  return true;
}
