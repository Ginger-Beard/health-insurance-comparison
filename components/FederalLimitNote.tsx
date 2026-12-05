'use client';

// The note shown when a plan's out-of-pocket maximum is above the plan year's federal limit, with
// the per-plan "grandfathered" checkbox that removes the cap (plan card and import review).

import { aboveFederalLimit, aboveFederalLimitSentence, GRANDFATHERED_LABEL } from '@/lib/oopLimits';
import type { PlanDoc } from '@/lib/schema';

export default function FederalLimitNote({
  plan,
  planYear,
  onGrandfathered,
}: {
  plan: Pick<PlanDoc, 'id' | 'oopMaxIndividual' | 'oopMaxFamily' | 'grandfathered'>;
  planYear: number;
  onGrandfathered: (value: boolean) => void;
}) {
  const above = aboveFederalLimit(plan, planYear);
  if (!above) return null;
  const id = `grandfathered-${plan.id}`;
  return (
    <div className="note-caution mt-3 text-sm" data-testid="federal-limit-note">
      <p>{aboveFederalLimitSentence(above, !!plan.grandfathered)}</p>
      <label htmlFor={id} className="mt-1.5 flex items-start gap-2">
        <input id={id} type="checkbox" className="mt-0.5" checked={!!plan.grandfathered} onChange={(e) => onGrandfathered(e.target.checked)} data-testid="grandfathered" />
        <span>{GRANDFATHERED_LABEL}</span>
      </label>
    </div>
  );
}
