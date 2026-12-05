// Plans whose entered out-of-pocket maximum is above the plan year's federal limit (the ACA
// maximum annual limitation on cost sharing, data/costSharing/limits.json). The engine caps such a
// plan at the federal limit (lib/calculator.ts `tierOopLimits`) unless the plan is marked
// grandfathered; this file says so in plain words for the plan card and the import review. Pure.

import type { PlanDoc } from './schema';
import { acaOopLimitsFor } from './tax';

export interface AboveFederalLimit {
  year: number;
  /** The federal limits used (self-only, other than self-only). */
  selfOnly: number;
  otherThanSelfOnly: number;
  /** Which of the plan's maximums are above them. */
  individual: boolean;
  family: boolean;
}

/**
 * Which of a plan's out-of-pocket maximums are above the federal limits for the plan year, or null
 * when neither is. Reported whether or not the plan is marked grandfathered, so the checkbox stays
 * visible once ticked.
 */
export function aboveFederalLimit(plan: Pick<PlanDoc, 'oopMaxIndividual' | 'oopMaxFamily'>, planYear?: number): AboveFederalLimit | null {
  const lim = acaOopLimitsFor(planYear);
  const individual = plan.oopMaxIndividual > lim.selfOnly;
  const family = plan.oopMaxFamily > lim.otherThanSelfOnly;
  if (!individual && !family) return null;
  return { year: lim.year, selfOnly: lim.selfOnly, otherThanSelfOnly: lim.otherThanSelfOnly, individual, family };
}

const dollars = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

/**
 * "This plan's individual out-of-pocket maximum is above the 2027 federal limit of $12,000; the
 * estimate uses $12,000. Grandfathered plans are exempt: if yours is, tick the box below." The
 * grandfathered variant says the plan's own maximum is used.
 */
export function aboveFederalLimitSentence(a: AboveFederalLimit, grandfathered: boolean): string {
  const what =
    a.individual && a.family
      ? `This plan's out-of-pocket maximums are above the ${a.year} federal limits of ${dollars(a.selfOnly)} for one person and ${dollars(a.otherThanSelfOnly)} for a family`
      : a.individual
        ? `This plan's individual out-of-pocket maximum is above the ${a.year} federal limit of ${dollars(a.selfOnly)}`
        : `This plan's family out-of-pocket maximum is above the ${a.year} federal limit of ${dollars(a.otherThanSelfOnly)}`;
  if (grandfathered) return `${what}. It is marked grandfathered (exempt), so the estimate uses the plan's own maximum.`;
  const uses = a.individual && a.family ? 'those limits' : a.individual ? dollars(a.selfOnly) : dollars(a.otherThanSelfOnly);
  return `${what}; the estimate uses ${uses}. Grandfathered plans are exempt: if yours is, tick the box below.`;
}

export const GRANDFATHERED_LABEL = 'This plan is grandfathered (exempt from the federal limit)';
