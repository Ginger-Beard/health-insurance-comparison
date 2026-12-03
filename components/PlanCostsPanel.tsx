'use client';

import { useState } from 'react';
import { planColor } from '@/lib/planDisplay';
import { premiumEnteredFor } from '@/lib/premiums';
import { coverageTierLabels } from '@/lib/schema';
import { useWorkspaceStore } from '@/lib/workspaceStore';
import DecimalInput from './ui/DecimalInput';
import HelpTip from './ui/HelpTip';
import OptionalMoneyInput from './ui/OptionalMoneyInput';
import Step from './ui/Step';

const PAY_FREQUENCIES: [number, string][] = [
  [52, 'Weekly (52 a year)'],
  [26, 'Every two weeks (26 a year)'],
  [24, 'Twice a month, semi-monthly (24 a year)'],
  [12, 'Monthly (12 a year)'],
];

/**
 * Step 3: how often you are paid, then what you pay per paycheck on each plan at the chosen
 * coverage level, plus any employer HSA money and the employer's minimum for it. A premium counts
 * once it has been entered ($0 included); until every plan has one, nothing is ranked.
 */
export default function PlanCostsPanel() {
  const { workspace, dispatch } = useWorkspaceStore();
  const { planSet, tax } = workspace;
  const tier = workspace.household.tier;
  const anyHsa = planSet.plans.some((p) => p.hsaEligible);
  const missing = planSet.plans.filter((p) => !premiumEnteredFor(p, tier)).length;
  const freqKnown = PAY_FREQUENCIES.some(([n]) => n === planSet.paychecksPerYear);
  const cols = anyHsa ? 'grid-cols-[minmax(0,1fr)_6.5rem_6rem]' : 'grid-cols-[minmax(0,1fr)_7.5rem]';
  const [negative, setNegative] = useState<Record<string, boolean>>({});
  const minPerPaycheck = tax.employerHsaMinPerPaycheck[tier] || 0;

  return (
    <Step
      n={3}
      title="What you pay per paycheck"
      status={
        missing > 0
          ? `${missing} plan${missing === 1 ? ' has' : 's have'} no premium yet for ${coverageTierLabels[tier]}. Enter 0 for a free plan.`
          : `Your share for ${coverageTierLabels[tier]}, from your enrollment materials.`
      }
      id="step-premiums"
    >
      <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line pb-4">
        <label htmlFor="planset-freq" className="text-sm font-medium text-gray-700">
          How often you are paid
        </label>
        <select
          id="planset-freq"
          value={planSet.paychecksPerYear}
          onChange={(e) => dispatch({ type: 'setPlanSet', planSet: { ...planSet, paychecksPerYear: Number(e.target.value) } })}
          className="min-w-0 max-w-full border px-2.5 py-2 text-sm"
        >
          {!freqKnown && <option value={planSet.paychecksPerYear}>{planSet.paychecksPerYear} per year</option>}
          {PAY_FREQUENCIES.map(([n, label]) => (
            <option key={n} value={n}>
              {label}
            </option>
          ))}
        </select>
      </div>

      <div className="min-w-0 space-y-2">
        <div className={`grid ${cols} items-end gap-2 text-xs font-medium text-gray-600`}>
          <span>Plan</span>
          <span>Premium per paycheck</span>
          {anyHsa && (
            <span className="flex items-center gap-0.5">
              Employer HSA per year
              <HelpTip label="employer HSA" align="end">
                What your employer puts in your Health Savings Account each year on this plan. Your employer&apos;s benefits guide says how much, and whether you must put in a minimum yourself to get it.
              </HelpTip>
            </span>
          )}
        </div>
        {planSet.plans.map((plan, i) => {
          const entered = premiumEnteredFor(plan, tier);
          const errId = `premium-error-${plan.id}`;
          return (
            <div key={plan.id} className="min-w-0">
              <div className={`grid ${cols} items-center gap-2 min-w-0`}>
                <span className="flex min-w-0 items-center gap-2 text-sm text-ink">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: planColor(i) }} aria-hidden="true" />
                  <span className="min-w-0 break-words">{plan.name}</span>
                </span>
                <div className="relative min-w-0">
                  <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-gray-500">$</span>
                  <OptionalMoneyInput
                    value={entered ? plan.premiumPerPaycheck[tier] : null}
                    ariaLabel={`${plan.name} premium per paycheck`}
                    missing={!entered}
                    describedBy={negative[plan.id] ? errId : undefined}
                    onChange={(v) => dispatch({ type: 'setPlanTierValue', planId: plan.id, field: 'premiumPerPaycheck', tier, value: v })}
                    onInvalid={(bad) => setNegative((prev) => (prev[plan.id] === bad ? prev : { ...prev, [plan.id]: bad }))}
                    placeholder="Needed"
                    className="pl-6"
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
              {negative[plan.id] && (
                <p id={errId} role="alert" className="mt-1 text-xs text-red-700" data-testid="premium-negative">
                  A premium can&apos;t be negative. Enter what comes out of each paycheck, or 0 if the plan is free.
                </p>
              )}
            </div>
          );
        })}
      </div>

      {anyHsa && (
        <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-control bg-gray-50 px-3 py-2 text-sm text-gray-700" data-testid="employer-hsa-minimum">
          <label htmlFor="employer-hsa-min">Employer HSA money only if you put in at least</label>
          <div className="relative w-24">
            <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-gray-500">$</span>
            <DecimalInput
              id="employer-hsa-min"
              value={minPerPaycheck}
              ariaLabel="Minimum you must put in your HSA per paycheck to get the employer's money"
              onChange={(v) => dispatch({ type: 'setTax', patch: { employerHsaMinPerPaycheck: { ...tax.employerHsaMinPerPaycheck, [tier]: Math.max(0, v) } } })}
              placeholder="0"
              className="pl-6"
            />
          </div>
          <span>a paycheck</span>
          <span className="w-full text-xs text-gray-600">Optional: only if your employer&apos;s benefits guide sets a minimum. Leave empty if not.</span>
        </div>
      )}
      <p className="mt-2 text-xs text-gray-600">Premium per paycheck; employer HSA per year. Your edits are saved in this browser.</p>
    </Step>
  );
}
