'use client';

import { mailOrderSummary, tier1Summary } from '@/lib/planDisplay';
import { useWorkspaceStore } from '@/lib/workspaceStore';
import CheckboxField from './ui/CheckboxField';

export default function OptionsPanel() {
  const { workspace, dispatch } = useWorkspaceStore();
  const { plans } = workspace.planSet;
  const { options } = workspace;
  const anyTier1 = plans.some((p) => p.tier1);

  return (
    <div className="space-y-3">
      {anyTier1 && (
        <CheckboxField
          label="Our doctors are Tier 1 providers"
          tooltip={`Some plans have lower office copays at preferred (Tier 1) providers. ${tier1Summary(plans)}. Check your insurer's provider directory for the designation. Leave unchecked if unsure.`}
          checked={options.tier1Providers}
          onChange={(v) => dispatch({ type: 'setOptions', patch: { tier1Providers: v } })}
        />
      )}
      <CheckboxField
        label="Use 90-day mail order for prescriptions"
        tooltip={`One mail-order fill covers 3 months, at each plan's mail-order copay per fill. ${mailOrderSummary(plans)}. Specialty drugs are always 30-day fills.`}
        checked={options.mailOrder}
        onChange={(v) => dispatch({ type: 'setOptions', patch: { mailOrder: v } })}
      />
    </div>
  );
}
