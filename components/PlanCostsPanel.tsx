'use client';

import { useState } from 'react';
import { planColor } from '@/lib/planDisplay';
import { premiumEnteredFor } from '@/lib/premiums';
import { missingLimits } from '@/lib/planInputs';
import { coverageTierLabels } from '@/lib/schema';
import type { LimitKey, PlanDoc } from '@/lib/schema';
import { employerMinimum } from '@/lib/hsa';
import { useWorkspaceStore } from '@/lib/workspaceStore';
import DecimalInput from './ui/DecimalInput';
import HelpTip from './ui/HelpTip';
import OptionalMoneyInput from './ui/OptionalMoneyInput';
import Step from './ui/Step';

const LIMIT_LABELS: Record<LimitKey, string> = {
  deductibleIndividual: 'Deductible (individual)',
  deductibleFamily: 'Deductible (family)',
  oopMaxIndividual: 'Out-of-pocket maximum (individual)',
  oopMaxFamily: 'Out-of-pocket maximum (family)',
};

/**
 * A missing deductible or maximum: kept locally while typed and saved when the field is left or
 * Enter is pressed (saving on every keystroke would close the field after the first digit).
 */
function LimitEntry({ ariaLabel, onCommit }: { ariaLabel: string; onCommit: (v: number) => void }) {
  const [value, setValue] = useState<number | null>(null);
  const commit = () => {
    if (value !== null) onCommit(value);
  };
  return (
    <span onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()}>
      <OptionalMoneyInput value={value} ariaLabel={ariaLabel} missing step="1" onChange={setValue} placeholder="Needed" className="pl-6" />
    </span>
  );
}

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
  const missingLimitPlans = planSet.plans.filter((p) => missingLimits(p, tier).length > 0).length;
  const freqKnown = PAY_FREQUENCIES.some(([n]) => n === planSet.paychecksPerYear);
  const cols = anyHsa ? 'grid-cols-[minmax(0,1fr)_6.5rem_6rem]' : 'grid-cols-[minmax(0,1fr)_7.5rem]';
  const [negative, setNegative] = useState<Record<string, boolean>>({});
  // The employer's minimum own HSA contribution, per plan: the plan's own for the tier, else the workspace's (older files).
  const minFor = (plan: PlanDoc) => employerMinimum(tax, tier, planSet.paychecksPerYear, plan).perPaycheck;

  return (
    <Step
      n={3}
      title="What you pay per paycheck"
      status={
        missing > 0
          ? `${missing} plan${missing === 1 ? ' has' : 's have'} no premium yet for ${coverageTierLabels[tier]}. Enter 0 for a free plan.`
          : missingLimitPlans > 0
            ? `${missingLimitPlans} plan${missingLimitPlans === 1 ? ' is' : 's are'} missing a deductible or out-of-pocket maximum.`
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
              {plan.hsaEligible && (plan.employerHSA[tier] || 0) > 0 && (
                <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-control bg-gray-50 px-3 py-2 text-sm text-gray-700" data-testid={`employer-hsa-minimum-${plan.id}`}>
                  <label htmlFor={`employer-hsa-min-${plan.id}`}>Its employer HSA money only if you put in at least</label>
                  <div className="relative w-24">
                    <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-gray-500">$</span>
                    <DecimalInput
                      id={`employer-hsa-min-${plan.id}`}
                      value={minFor(plan)}
                      ariaLabel={`${plan.name}: minimum you must put in your HSA per paycheck to get the employer's money`}
                      onChange={(v) => dispatch({ type: 'updatePlan', planId: plan.id, patch: { employerHsaMinPerPaycheck: { ...plan.employerHsaMinPerPaycheck, [tier]: Math.max(0, v) } } })}
                      placeholder="0"
                      className="pl-6"
                    />
                  </div>
                  <span>a paycheck</span>
                  <span className="w-full text-xs text-gray-600">Optional: only if your employer&apos;s benefits guide sets a minimum for this plan. Leave at 0 if not.</span>
                </div>
              )}
              {negative[plan.id] && (
                <p id={errId} role="alert" className="mt-1 text-xs text-red-700" data-testid="premium-negative">
                  A premium can&apos;t be negative. Enter what comes out of each paycheck, or 0 if the plan is free.
                </p>
              )}
              {missingLimits(plan, tier).length > 0 && (
                <div className="mt-1.5 rounded-control bg-caution-50 px-3 py-2 text-xs text-caution-900" data-testid="missing-limits">
                  <p>Not found in this plan&apos;s summary. Enter it from the SBC&apos;s first page (in-network amount):</p>
                  <div className="mt-1.5 grid grid-cols-2 gap-2">
                    {missingLimits(plan, tier).map((k) => (
                      <label key={k} className="min-w-0 text-gray-800">
                        <span className="mb-0.5 block">{LIMIT_LABELS[k]}</span>
                        <span className="relative block">
                          <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-gray-500">$</span>
                          <LimitEntry ariaLabel={`${plan.name} ${LIMIT_LABELS[k].toLowerCase()}`} onCommit={(v) => dispatch({ type: 'setPlanLimit', planId: plan.id, key: k, value: v })} />
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <label className="mt-3 flex items-start gap-2 text-sm text-gray-700" data-testid="premiums-after-tax">
        <input
          type="checkbox"
          className="mt-0.5 h-4 w-4 shrink-0 accent-accent-600"
          checked={!!tax.premiumsAfterTax}
          onChange={(e) => dispatch({ type: 'setTax', patch: { premiumsAfterTax: e.target.checked ? true : undefined } })}
        />
        <span>
          My employer takes premiums out after tax
          <span className="block text-xs text-gray-600">Most employers take them out before tax. Ticked, premiums save no tax; HSA and FSA money still does.</span>
        </span>
      </label>
      <p className="mt-2 text-xs text-gray-600">Premium per paycheck; employer HSA per year. Your edits are saved in this browser.</p>
    </Step>
  );
}
