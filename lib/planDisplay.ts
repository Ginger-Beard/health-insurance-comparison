// Display helpers that work for any number of plans: colours by index, short names, and
// per-plan cost-share summaries for tooltips.

import { describeShare } from './calculator';
import type { CostShare, PlanDoc, RxMailKey, ServiceKey } from './schema';

/**
 * One fixed colour per plan position, used across every chart. The first four are slots
 * 1, 2, 6 and 7 of the reference categorical palette; the rest are distinguishable additions.
 */
export const PLAN_PALETTE = ['#2a78d6', '#eb6834', '#008300', '#6250d6', '#c0267a', '#00838f', '#9a6a00', '#5b6472'] as const;

export const planColor = (index: number): string => PLAN_PALETTE[index % PLAN_PALETTE.length];

/**
 * Short labels for charts: drops leading words every plan name shares
 * ("Sample Copay EPO", "Sample Choice PPO" -> "Copay EPO", "Choice PPO").
 */
export function shortPlanNames(plans: readonly PlanDoc[]): Record<string, string> {
  const words = plans.map((p) => p.name.trim().split(/\s+/));
  let common = 0;
  if (plans.length > 1) {
    const min = Math.min(...words.map((w) => w.length));
    while (common < min - 1 && words.every((w) => w[common] === words[0][common])) common++;
  }
  return Object.fromEntries(plans.map((p, i) => [p.id, words[i].slice(common).join(' ') || p.name]));
}

const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

/** Compact form for a tier-1 or mail-order copay: "$10", "no charge", "not covered", or the full description. */
export function shortShare(share: CostShare): string {
  if (share.kind === 'copay') return share.amount === 0 ? 'no charge' : money(share.amount);
  if (share.kind === 'notCovered') return 'not covered';
  return describeShare(share);
}

/** describeShare plus any doctor-fee part that goes to the deductible (typed share, or the survey's). */
export function describeShareLong(share: CostShare): string {
  const base = describeShare(share);
  if (share.kind !== 'copay' && share.kind !== 'perDayCopay') return base;
  const after = share.doctorFees && share.doctorFees.rate > 0 ? `, then ${Math.round(share.doctorFees.rate * 100)}%` : '';
  if (share.deductibleShare) return `${base}, plus doctor fees (${Math.round(share.deductibleShare * 100)}% of the bill) toward the deductible${after}`;
  if (share.doctorFees) return `${base} (facility), plus doctor fees toward the deductible${after}`;
  return base;
}

/**
 * "Plan A: text · Plan B, Plan C: text". Plans with identical text are grouped, in the order
 * they first appear.
 */
export function joinByPlan(plans: readonly PlanDoc[], text: (plan: PlanDoc) => string): string {
  const groups: { names: string[]; text: string }[] = [];
  for (const plan of plans) {
    const t = text(plan);
    const g = groups.find((x) => x.text === t);
    if (g) g.names.push(plan.name);
    else groups.push({ names: [plan.name], text: t });
  }
  return groups.map((g) => `${g.names.join(', ')}: ${g.text}`).join(' · ');
}

/** How each plan charges for a service, e.g. "Sample Copay EPO: $30 copay · Sample Choice PPO: $20 copay ($5 Tier 1)". */
export function serviceSummary(plans: readonly PlanDoc[], service: ServiceKey): string {
  return joinByPlan(plans, (plan) => {
    const base = describeShareLong(plan.services[service]);
    if (plan.tier1 && (service === 'pcp' || service === 'specialist')) {
      return `${base} (${shortShare(plan.tier1[service])} Tier 1)`;
    }
    return base;
  });
}

export function tier1Summary(plans: readonly PlanDoc[]): string {
  return joinByPlan(
    plans.filter((p) => p.tier1),
    (p) => `PCP ${shortShare(p.tier1!.pcp)}, specialist ${shortShare(p.tier1!.specialist)}`
  );
}

export function mailOrderSummary(plans: readonly PlanDoc[]): string {
  const labels: Record<RxMailKey, string> = { rxGeneric: 'generic', rxPreferred: 'preferred', rxNonPreferred: 'non-preferred' };
  return joinByPlan(plans, (p) =>
    (Object.keys(labels) as RxMailKey[]).map((k) => `${labels[k]} ${shortShare(p.mailOrder[k])}`).join(', ')
  );
}
