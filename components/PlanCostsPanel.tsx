'use client';

import { planColor } from '@/lib/planDisplay';
import { coverageTierLabels } from '@/lib/schema';
import { useWorkspaceStore } from '@/lib/workspaceStore';
import DecimalInput from './ui/DecimalInput';
import HelpTip from './ui/HelpTip';
import Step from './ui/Step';

const PAY_FREQUENCIES: [number, string][] = [
  [52, 'Weekly (52)'],
  [26, 'Every two weeks (26)'],
  [24, 'Twice a month (24)'],
  [12, 'Monthly (12)'],
];

/** Step 3: what you pay per paycheck on each plan at the chosen coverage level, plus any employer HSA money. */
export default function PlanCostsPanel() {
  const { workspace, dispatch } = useWorkspaceStore();
  const { planSet } = workspace;
  const tier = workspace.household.tier;
  const anyHsa = planSet.plans.some((p) => p.hsaEligible);
  const missing = planSet.plans.filter((p) => !(p.premiumPerPaycheck[tier] > 0)).length;
  const freqKnown = PAY_FREQUENCIES.some(([n]) => n === planSet.paychecksPerYear);
  const cols = anyHsa ? 'grid-cols-[minmax(0,1fr)_6.5rem_6rem]' : 'grid-cols-[minmax(0,1fr)_7.5rem]';

  return (
    <Step
      n={3}
      title="What you pay per paycheck"
      status={missing > 0 ? `${missing} plan${missing === 1 ? ' has' : 's have'} no premium yet for ${coverageTierLabels[tier]}.` : `Your share for ${coverageTierLabels[tier]}, from your enrollment materials.`}
      id="step-premiums"
    >
      <div className="min-w-0 space-y-2">
        <div className={`grid ${cols} items-end gap-2 text-xs font-medium text-gray-600`}>
          <span>Plan</span>
          <span>Premium</span>
          {anyHsa && (
            <span className="flex items-center gap-0.5">
              Employer HSA
              <HelpTip label="employer HSA" align="end">
                What your employer puts in your Health Savings Account each year on this plan. Some employers require you to contribute a minimum per paycheck to receive it, and it may be pro-rated if you join mid-year.
              </HelpTip>
            </span>
          )}
        </div>
        {planSet.plans.map((plan, i) => (
          <div key={plan.id} className={`grid ${cols} items-center gap-2 min-w-0`}>
            <span className="flex min-w-0 items-center gap-2 text-sm text-ink">
              <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: planColor(i) }} aria-hidden="true" />
              <span className="min-w-0 break-words">{plan.name}</span>
            </span>
            <div className="relative min-w-0">
              <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-gray-500">$</span>
              <DecimalInput
                value={plan.premiumPerPaycheck[tier]}
                ariaLabel={`${plan.name} premium per paycheck`}
                onChange={(v) => dispatch({ type: 'setPlanTierValue', planId: plan.id, field: 'premiumPerPaycheck', tier, value: v })}
                placeholder="0.00"
                className={`pl-6 ${plan.premiumPerPaycheck[tier] > 0 ? '' : 'border-caution-300 bg-caution-50'}`}
              />
            </div>
            {anyHsa &&
              (plan.hsaEligible ? (
                <div className="relative min-w-0">
                  <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-gray-500">$</span>
                  <DecimalInput
                    value={plan.employerHSA[tier]}
                    step="1"
                    ariaLabel={`${plan.name} employer HSA per year`}
                    onChange={(v) => dispatch({ type: 'setPlanTierValue', planId: plan.id, field: 'employerHSA', tier, value: v })}
                    placeholder="0"
                    className="pl-6"
                  />
                </div>
              ) : (
                <span className="text-center text-xs text-gray-500">
                  <span aria-hidden="true">—</span>
                  <span className="sr-only">No HSA on this plan</span>
                </span>
              ))}
          </div>
        ))}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line pt-4">
        <label htmlFor="planset-freq" className="text-sm font-medium text-gray-700">
          How often you are paid
        </label>
        <select
          id="planset-freq"
          value={planSet.paychecksPerYear}
          onChange={(e) => dispatch({ type: 'setPlanSet', planSet: { ...planSet, paychecksPerYear: Number(e.target.value) } })}
          className="min-w-0 border px-2.5 py-2 text-sm"
        >
          {!freqKnown && <option value={planSet.paychecksPerYear}>{planSet.paychecksPerYear} per year</option>}
          {PAY_FREQUENCIES.map(([n, label]) => (
            <option key={n} value={n}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <p className="mt-2 text-xs text-gray-600">Premium per paycheck; employer HSA per year. Your edits are saved in this browser.</p>
    </Step>
  );
}
