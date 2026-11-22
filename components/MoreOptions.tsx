'use client';

// Optional plan-rule toggles that apply to both estimates: Tier 1 doctors and 90-day mail order.

import { useWorkspace } from '@/lib/workspaceStore';
import OptionsPanel from './OptionsPanel';
import Disclosure from './ui/Disclosure';

export default function MoreOptions() {
  const { options, planSet } = useWorkspace();
  const anyTier1 = planSet.plans.some((p) => p.tier1);
  const summary =
    [options.mailOrder ? '90-day mail order' : 'Prescriptions filled monthly at a pharmacy', ...(anyTier1 ? [options.tier1Providers ? 'Tier 1 doctors' : 'standard office copays'] : [])].join('; ') + '.';
  return (
    <Disclosure title="Doctors and prescriptions (optional)" summary={summary} hint="Lower copays at preferred doctors and cheaper 90-day fills can favour one plan." testId="refine-options">
      <OptionsPanel />
    </Disclosure>
  );
}
