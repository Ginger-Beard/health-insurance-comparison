'use client';

// Tax settings: income, filing status and state (the saving is worked out exactly from the bundled
// schedules) or typed rates, an optional local rate, plus the HSA contribution and FSA election.

import { useState } from 'react';
import { effectiveRatePercents, taxProfile } from '@/lib/calculator';
import { maxOwnRange, taxPeopleCount, workspaceHsa } from '@/lib/comparison';
import { userFreshness } from '@/lib/freshness';
import { formatCents, formatCurrency } from '@/lib/format';
import { coveredAsOf, personAge } from '@/lib/household';
import { HSA_CATCH_UP_AGE, MEDICARE_AGE, hsaHolderAge } from '@/lib/hsa';
import type { HsaChoice, TaxOptions } from '@/lib/schema';
import { asksOwnWages, asksRetirementDeferrals, estimateRates, preTaxSavings, stateTreatment, taxData, taxDataFor, taxLimitsFor, unconfirmedWhat } from '@/lib/tax';
import { useWorkspaceStore } from '@/lib/workspaceStore';
import CheckboxField from './ui/CheckboxField';
import DecimalInput from './ui/DecimalInput';
import OptionalMoneyInput from './ui/OptionalMoneyInput';
import HelpTip from './ui/HelpTip';
import CorrectionsLink from './CorrectionsLink';

/** `compact`: the visible step-4 layout: no mode switch up front, a small link for manual rates. */
export default function TaxPanel({ compact = false }: { compact?: boolean } = {}) {
  const { workspace, dispatch } = useWorkspaceStore();
  const { tax, planSet } = workspace;
  const tier = workspace.household.tier;
  const plans = planSet.plans;
  const planYear = planSet.planYear;
  const paychecks = planSet.paychecksPerYear;

  const anyHsa = plans.some((p) => p.hsaEligible);
  const anyFsa = plans.some((p) => !p.hsaEligible);
  const people = workspace.household.people;
  const holderAge = hsaHolderAge(people);
  const maxRange = maxOwnRange(workspace);
  const hsaPlans = plans.filter((p) => p.hsaEligible);
  // Your HSA contribution as priced on each HSA plan (lib/hsa.ts), and the plan that would lose the most employer money.
  const hsaRes = hsaPlans.map((p) => ({ plan: p, r: workspaceHsa(workspace, p) }));
  const shown = hsaRes[0]?.r;
  // The employer's minimum per paycheck: the plans' own (or the workspace's) for the tier; the largest when plans differ.
  const minPerPaycheck = hsaRes.reduce((m, x) => (x.r.employerNominal > 0 ? Math.max(m, x.r.minimumPerPaycheck) : m), 0);
  // The HSA choice still changes the ranking without tax savings when an HSA plan has employer money or a minimum.
  const hsaMatters = tax.enabled || hsaRes.some((x) => x.r.employerNominal > 0 || x.r.minimumAnnual > 0);
  // Medicare: asked only when the account holder is 65 or older and an HSA plan is compared.
  const asksMedicare = anyHsa && holderAge !== undefined && holderAge >= MEDICARE_AGE;
  const onMedicare = asksMedicare && !!tax.onMedicare;
  const forfeit = [...hsaRes].sort((a, b) => b.r.employerForfeited - a.r.employerForfeited)[0];
  const choice: HsaChoice = tax.hsaChoice ?? 'custom';
  const adultChild = people.some((p) => coveredAsOf(p) === 'child' && personAge(p) >= 19);
  const estimating = tax.mode === 'estimate';
  const stateInfo = tax.state ? taxData.states.find((x) => x.code === tax.state) : undefined;
  const treatment = stateTreatment(tax.state, planYear, tax.filingStatus);
  const peopleCount = taxPeopleCount(workspace);
  const ownStateRate = estimating && !!stateInfo && !!tax.useEnteredStateRate;
  const est = estimateRates({ income: tax.income, filingStatus: tax.filingStatus, state: tax.state, planYear, people: peopleCount, stateRateOverride: ownStateRate ? tax.stateRate / 100 : null, ownWages: tax.ownWages, retirementDeferrals: tax.retirementDeferrals });
  // Two earners filing jointly above the Social Security wage base: whose pay the deductions come out of matters.
  const askOwnWages = estimating && asksOwnWages(tax.filingStatus, tax.income, planYear, tax.retirementDeferrals);
  // The largest pre-tax amount among the plans (premiums unless taken after tax, your HSA money, the FSA election).
  const maxPreTax = Math.max(
    0,
    ...plans.map(
      (p) =>
        (tax.premiumsAfterTax ? 0 : (p.premiumPerPaycheck[tier] || 0) * paychecks) +
        (p.hsaEligible ? workspaceHsa(workspace, p).ownAnnual : Math.max(0, Math.min(tax.fsaContribution, taxLimitsFor(planYear).healthFsaLimit)))
    )
  );
  // Retirement deferrals change a result only near the Social Security wage base or the additional-Medicare threshold.
  const askDeferrals = estimating && (asksRetirementDeferrals({ income: tax.income, filingStatus: tax.filingStatus, planYear, ownWages: tax.ownWages }, maxPreTax, holderAge) || (tax.retirementDeferrals ?? 0) > 0);
  const notices = userFreshness(planYear, tax.state);
  const fsaMax = taxLimitsFor(planYear).healthFsaLimit;
  const pct = (f: number) => `${(f * 100).toFixed(2).replace(/\.?0+$/, '')}%`;
  const eff = effectiveRatePercents(tax, planYear, peopleCount);
  const unconfirmed = estimating && stateInfo ? unconfirmedWhat(tax.state, planYear, tax.filingStatus) : null;
  const localRate = tax.localRate ?? 0;
  const [localOpen, setLocalOpen] = useState(false);
  const localShown = localOpen || localRate > 0 || (!!stateInfo && treatment.localIncomeTax);

  // Saved per pre-tax dollar on each item. Estimate mode: the exact with/without saving divided by
  // the amount, per plan (a premium that crosses a bracket edge saves a blend of both rates), shown as
  // a range when plans differ. Manual mode: the typed rates added up.
  const combinedRows: { label: string; lo: number; hi: number }[] = [];
  if (estimating) {
    const profile = taxProfile(tax, planYear, peopleCount);
    const rows: Record<'premiums' | 'hsa' | 'fsa', number[]> = { premiums: [], hsa: [], fsa: [] };
    for (const p of plans) {
      const hsaAmt = p.hsaEligible ? workspaceHsa(workspace, p).ownAnnual : 0;
      const fsaAmt = p.hsaEligible ? 0 : Math.max(0, Math.min(tax.fsaContribution, fsaMax));
      const sv = preTaxSavings(profile, { premiums: tax.premiumsAfterTax ? 0 : (p.premiumPerPaycheck[tier] || 0) * paychecks, hsa: hsaAmt, fsa: fsaAmt });
      if (!tax.premiumsAfterTax) rows.premiums.push(sv.itemRate.premiums * 100);
      if (p.hsaEligible) rows.hsa.push(sv.itemRate.hsa * 100);
      else rows.fsa.push(sv.itemRate.fsa * 100);
    }
    const add = (label: string, xs: number[]) => xs.length && combinedRows.push({ label, lo: Math.min(...xs), hi: Math.max(...xs) });
    add('premiums', rows.premiums);
    add('HSA contributions', rows.hsa);
    add('FSA elections', rows.fsa);
  } else {
    const c = Math.max(0, Math.min(100, eff.federal + eff.state + eff.payroll + eff.local));
    combinedRows.push({ label: 'everything', lo: c, hi: c });
  }
  const allSame = combinedRows.every((r) => Math.abs(r.hi - combinedRows[0].hi) < 0.005 && Math.abs(r.lo - combinedRows[0].hi) < 0.005);
  const range = (r: { lo: number; hi: number }) => (Math.abs(r.hi - r.lo) < 0.005 ? `${r.hi.toFixed(2)}%` : `${r.lo.toFixed(2)}%–${r.hi.toFixed(2)}%`);
  const set = (patch: Partial<TaxOptions>) => dispatch({ type: 'setTax', patch });
  /** $20 or $20.50: cents only when there are any. */
  const perPaycheck = (n: number) => (Math.abs(n - Math.round(n)) < 0.005 ? formatCurrency(n) : formatCents(n));

  const money = (label: string, id: string, value: number, onChange: (v: number) => void, help?: React.ReactNode, ariaLabel?: string, step = '1') => (
    <div className="min-w-0">
      <div className="mb-1 flex items-center gap-0.5">
        <label htmlFor={id} className="text-xs font-medium text-gray-700">
          {label}
        </label>
        {help && <HelpTip label={label.toLowerCase()}>{help}</HelpTip>}
      </div>
      <div className="relative min-w-0">
        <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-gray-500">$</span>
        <DecimalInput id={id} value={value} step={step} ariaLabel={ariaLabel} onChange={onChange} className="pl-6" />
      </div>
    </div>
  );

  const hsaBlock = (
    <>
      {anyHsa && shown && hsaMatters && (
            <div className={`min-w-0 ${tax.enabled ? 'border-t border-line pt-4' : ''}`}>
            <fieldset className="min-w-0" data-testid="hsa-choice">
              <legend className="flex items-center gap-0.5 text-sm font-medium text-ink">
                How much will you put in the HSA yourself?
                <HelpTip label="your HSA contribution">
                  Money you put in your own HSA through payroll. It stays yours, so it is not counted as a cost: the HSA plans&apos; figures only go down by the tax it saves and by any
                  employer money it unlocks.
                </HelpTip>
              </legend>
              {asksMedicare && (
                <div className="mt-1 mb-2 min-w-0" data-testid="medicare-question">
                  <p className="text-sm text-gray-800">Will you be on Medicare (including Part A) during {planYear}?</p>
                  <div className="mt-1 flex gap-4 text-sm text-gray-800" role="radiogroup" aria-label={`On Medicare during ${planYear}`}>
                    {([['no', 'No', false], ['yes', 'Yes', true]] as const).map(([k, label, v]) => (
                      <label key={k} className="flex min-h-[2.25rem] cursor-pointer items-center gap-2">
                        <input type="radio" name="on-medicare" value={k} checked={!!tax.onMedicare === v} onChange={() => set({ onMedicare: v ? true : undefined })} className="h-4 w-4 accent-accent-600" />
                        {label}
                      </label>
                    ))}
                  </div>
                  {onMedicare && (
                    <p className="note-caution mt-1" data-testid="medicare-line">
                      On Medicare you can&apos;t put money in an HSA, and an employer can&apos;t either: the HSA plans are priced with no HSA money at all.
                    </p>
                  )}
                </div>
              )}
              {!onMedicare && (
              <>
              <div className="mt-1 space-y-1" role="radiogroup" aria-label="How much you put in the HSA">
                {(
                  [
                    ['none', 'Nothing'],
                    ...(minPerPaycheck > 0 ? ([['minimum', `Just enough to get the employer’s money (${perPaycheck(minPerPaycheck)} a paycheck)`]] as const) : []),
                    ['max', maxRange && maxRange.high - maxRange.low > 0.5 ? `The most allowed (up to ${formatCurrency(maxRange.high)}, depending on the plan)` : `The most allowed (${formatCurrency(maxRange?.high ?? shown.legalLimit)} a year)`],
                    ['custom', 'Another amount'],
                  ] as const
                ).map(([c, label]) => (
                  <label key={c} className="flex min-h-[2.25rem] cursor-pointer items-center gap-2 rounded-control px-1 text-sm text-gray-800 hover:bg-gray-50">
                    <input
                      type="radio"
                      name="hsa-choice"
                      value={c}
                      checked={choice === c || (c === 'none' && choice === 'minimum' && minPerPaycheck <= 0)}
                      onChange={() =>
                        set(c === 'custom' && choice !== 'custom' ? { hsaChoice: c, hsaContribution: Math.round(shown.ownAnnual) } : { hsaChoice: c as HsaChoice })
                      }
                      className="h-4 w-4 shrink-0 accent-accent-600"
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
              {choice === 'custom' && (
                <div className="mt-2 pl-7">
                  {money(
                    'Your HSA contribution (per year)',
                    'tax-hsa',
                    tax.hsaContribution,
                    (v) => set({ hsaContribution: Math.min(shown.legalLimit, Math.max(0, v)) }),
                    undefined,
                    'Your HSA contribution per year'
                  )}
                </div>
              )}
              <p className="mt-2 text-xs text-gray-600" data-testid="hsa-summary">
                Counted: {formatCurrency(shown.ownAnnual)} a year ({perPaycheck(shown.ownAnnual / paychecks)} a paycheck)
                {shown.clamped ? ', lowered to the most allowed' : ''}. Most allowed for {tier === 'employee' ? 'self-only' : 'family'} coverage: {formatCurrency(shown.legalLimit)}
                {shown.catchUp > 0 ? ` including the ${formatCurrency(shown.catchUp)} catch-up for age ${HSA_CATCH_UP_AGE} and over` : ''}, your money and the employer&apos;s together.
              </p>
              <p className="mt-1 text-xs text-gray-600" data-testid="hsa-effect">
                {tax.enabled
                  ? 'The money stays yours, so it is not a cost: only the tax it saves, and any employer money it unlocks, lowers the HSA plans’ figures.'
                  : 'The money stays yours, so it is not a cost. Tax savings are left out, but the employer money it unlocks still lowers the HSA plans’ figures.'}
              </p>
              {forfeit && forfeit.r.employerForfeited > 0.5 && (
                <p className="note-caution mt-2" data-testid="hsa-forfeit">
                  You&apos;d miss {hsaPlans.length > 1 ? `${forfeit.plan.name}’s` : 'the employer’s'} {formatCurrency(forfeit.r.employerForfeited)}
                  {hsaPlans.length > 1 ? ' employer money' : ''} because you&apos;d put in less than {perPaycheck(forfeit.r.minimumPerPaycheck)} a paycheck.
                </p>
              )}
              </>
              )}
              <ul className="mt-2 space-y-1 text-xs text-gray-600" data-testid="hsa-notes">
                <li data-testid="note-fsa-grace">
                  If you have a general-purpose health FSA this year with a grace period and money left in it on December 31, you can&apos;t contribute to an HSA until the grace period ends.
                </li>
                {adultChild && <li data-testid="note-adult-child">An adult child&apos;s bills can be paid from your HSA only if they are your tax dependent.</li>}
              </ul>
            </fieldset>
            </div>
          )}
    </>
  );

  return (
    <div className="min-w-0 space-y-4">
      {!compact && (
        <CheckboxField
          label="Include tax savings"
          tooltip="HSA contributions made through payroll, FSA elections and (at most employers) premiums come out of your pay before federal, state and payroll taxes. If your employer takes premiums out after tax, say so under the premiums in step 3. Turn this off to compare raw dollars."
          checked={tax.enabled}
          onChange={(v) => set({ enabled: v })}
        />
      )}
      {compact && !tax.enabled && (
        <p className="text-sm text-gray-700">
          Not counting tax savings.{' '}
          <button type="button" className="text-accent-700 underline underline-offset-2" onClick={() => set({ enabled: true })}>
            Count them
          </button>
        </p>
      )}
      {tax.enabled && (
        <>
          {!compact && (
          <div className="grid grid-cols-2 rounded-control border border-gray-300 p-0.5 text-sm" role="group" aria-label="How to set tax rates">
            {([['estimate', 'Estimate from income'], ['manual', 'Enter rates myself']] as const).map(([m, label]) => (
              <button
                key={m}
                type="button"
                aria-pressed={tax.mode === m}
                onClick={() => set({ mode: m })}
                className={`min-h-[2.25rem] rounded-[6px] px-2 py-1.5 font-medium ${tax.mode === m ? 'bg-accent-600 text-white' : 'text-gray-700 hover:bg-gray-100'}`}
              >
                {label}
              </button>
            ))}
          </div>
          )}

          {estimating ? (
            <div className="min-w-0 space-y-3">
              {money(
                'Household income (per year)',
                'tax-income',
                tax.income,
                (v) => set({ income: Math.max(0, v) }),
                "Your household's yearly taxable wages: pay after 401(k), 403(b) and other pre-tax retirement savings, but before health deductions (roughly box 1 of your W-2 plus what you pay for health coverage), not your gross salary. Treated as one earner's wages for income tax: credits, itemized deductions, other income and state phase-outs are ignored.",
                undefined,
                '1000'
              )}
              <p className="-mt-2 text-xs text-gray-600" data-testid="income-hint">
                Wages after 401(k)/403(b) savings, before health deductions: roughly W-2 box 1 plus what you pay for health coverage.
              </p>
              <div className="grid min-w-0 grid-cols-2 gap-3">
                <div className="min-w-0">
                  <label htmlFor="tax-filing" className="field-label">
                    Filing status
                  </label>
                  <select
                    id="tax-filing"
                    value={tax.filingStatus}
                    onChange={(e) => set({ filingStatus: e.target.value as TaxOptions['filingStatus'] })}
                    className="w-full min-w-0 border px-2 py-2 text-sm"
                  >
                    <option value="single">Single</option>
                    <option value="marriedJoint">Married filing jointly</option>
                    <option value="headOfHousehold">Head of household</option>
                  </select>
                </div>
                <div className="min-w-0">
                  <label htmlFor="tax-state" className="field-label">
                    State
                  </label>
                  <select id="tax-state" value={tax.state ?? ''} onChange={(e) => set({ state: e.target.value || null })} className="w-full min-w-0 border px-2 py-2 text-sm">
                    <option value="">Not selected</option>
                    {taxData.states.map((st) => (
                      <option key={st.code} value={st.code}>
                        {st.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {askOwnWages && (
                <div className="min-w-0" data-testid="own-wages">
                  <div className="mb-1 flex items-center gap-0.5">
                    <label htmlFor="tax-own-wages" className="text-xs font-medium text-gray-700">
                      About how much of that is your own pay?
                    </label>
                    <HelpTip label="your own pay">
                      Social Security tax stops at {formatCurrency(taxDataFor(planYear).data.payroll.socialSecurityWageBase)} of each person&apos;s pay, so whether the health deductions from your paycheck also save it depends on your own pay, not the household&apos;s.
                    </HelpTip>
                  </div>
                  <div className="relative min-w-0">
                    <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-gray-500">$</span>
                    <OptionalMoneyInput
                      id="tax-own-wages"
                      value={tax.ownWages ?? null}
                      step="1000"
                      placeholder="all of it"
                      ariaLabel="About how much of the household income is your own pay"
                      onChange={(v) => set({ ownWages: v === null ? undefined : Math.min(Math.max(0, v), tax.income) })}
                      className="pl-6 placeholder:text-gray-400"
                    />
                  </div>
                  <p className="mt-1 text-xs text-gray-600">Optional. Left empty, the whole household income is treated as your pay.</p>
                </div>
              )}
              {askDeferrals && (
                <div className="min-w-0" data-testid="retirement-deferrals">
                  <label htmlFor="tax-retirement" className="mb-1 block text-xs font-medium text-gray-700">
                    How much do you put in a 401(k), 403(b) or similar from your pay each year? Social Security and Medicare tax still apply to it.
                  </label>
                  <div className="relative min-w-0">
                    <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-gray-500">$</span>
                    <OptionalMoneyInput
                      id="tax-retirement"
                      value={tax.retirementDeferrals ?? null}
                      step="500"
                      placeholder="none"
                      ariaLabel="Yearly 401(k), 403(b) or similar contributions from your pay"
                      onChange={(v) => set({ retirementDeferrals: v === null || v <= 0 ? undefined : v })}
                      className="pl-6 placeholder:text-gray-400"
                    />
                  </div>
                  <p className="mt-1 text-xs text-gray-600">Optional. Asked because your pay is near a payroll-tax limit, where it changes the saving.</p>
                </div>
              )}
              {stateInfo && unconfirmed && !ownStateRate && (
                <p className="note bg-gray-100 text-gray-700" data-testid="state-unconfirmed">
                  {stateInfo.name}: {unconfirmed} not confirmed from the state&apos;s own publication — {(treatment.userNote ?? '').replace(/\.\s*$/, '')}.{' '}
                  <CorrectionsLink lead="Know the right figure?" />
                  {treatment.agencyUrl && (
                    <>
                      {' '}
                      <a href={treatment.agencyUrl} target="_blank" rel="noopener noreferrer" className="text-accent-700 underline underline-offset-2" data-testid="state-agency-link">
                        {stateInfo.name} tax agency<span className="sr-only"> (opens in a new tab)</span> ↗
                      </a>
                    </>
                  )}
                </p>
              )}
              {stateInfo && ownStateRate && (
                <div className="space-y-2" data-testid="state-own-rate">
                  <p className="note-caution">
                    Using your rate of {tax.stateRate}% for {stateInfo.name} — bundled figures are now available.{' '}
                    <button type="button" className="text-accent-700 underline underline-offset-2" onClick={() => set({ useEnteredStateRate: false })}>
                      Switch to the bundled figures
                    </button>
                  </p>
                  <div className="min-w-0">
                    <label htmlFor="tax-state-rate" className="mb-1 block text-xs font-medium text-gray-700">
                      Your {stateInfo.name} income tax rate (%)
                    </label>
                    <DecimalInput id="tax-state-rate" value={tax.stateRate} ariaLabel={`Your ${stateInfo.name} income tax rate (percent)`} onChange={(v) => set({ stateRate: Math.min(100, Math.max(0, v)) })} />
                  </div>
                </div>
              )}
              <ul className="grid grid-cols-1 gap-1 rounded-control bg-gray-50 px-3 py-2 text-xs text-gray-700 tnum">
                <li>Federal {pct(est.federal)}</li>
                <li>
                  State {pct(est.state)}
                  {!tax.state && ' (no state selected)'}
                  {ownStateRate && ' (your entry)'}
                </li>
                <li>Social Security + Medicare {pct(est.socialSecurity + est.medicare)}</li>
              </ul>
            </div>
          ) : (
            <div className="min-w-0 space-y-3">
            <div className="min-w-0">
              <label htmlFor="tax-state" className="field-label">
                State
              </label>
              <select id="tax-state" value={tax.state ?? ''} onChange={(e) => set({ state: e.target.value || null })} className="w-full min-w-0 border px-2 py-2 text-sm">
                <option value="">Not selected</option>
                {taxData.states.map((st) => (
                  <option key={st.code} value={st.code}>
                    {st.name}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-gray-600">Used for regional prices and the network price lookup. Your typed rates below are not changed by it.</p>
            </div>
            <div className="grid min-w-0 grid-cols-3 gap-2">
              {([
                ['federalRate', 'Federal %', 'Your marginal federal bracket. 22% for a married couple filing jointly with roughly $97k–$207k of taxable income.'],
                ['stateRate', 'State %', "Your state's marginal income tax rate on wages. Enter 0 if your state has no income tax."],
                ['payrollRate', 'Payroll %', 'Social Security 6.2% + Medicare 1.45%. Applies because these deductions run through payroll.'],
              ] as const).map(([field, label, tip]) => (
                <div key={field} className="min-w-0">
                  <div className="mb-1 flex items-center gap-0.5">
                    <label htmlFor={`tax-${field}`} className="text-xs font-medium text-gray-700">
                      {label}
                    </label>
                    <HelpTip label={label.replace(' %', ' rate').toLowerCase()} align={field === 'payrollRate' ? 'end' : field === 'federalRate' ? 'start' : 'auto'}>
                      {tip}
                    </HelpTip>
                  </div>
                  <DecimalInput id={`tax-${field}`} value={tax[field]} onChange={(v) => set({ [field]: Math.min(100, v) })} />
                </div>
              ))}
            </div>
            </div>
          )}
          <div className="min-w-0 space-y-2" data-testid="local-tax">
            {stateInfo && treatment.localNote && (
              <p className="text-xs text-gray-600" data-testid="local-tax-hint">
                {treatment.localNote}
              </p>
            )}
            {!localShown ? (
              <button type="button" aria-expanded={false} className="text-xs text-accent-700 underline underline-offset-2" onClick={() => setLocalOpen(true)}>
                My city or county has an income tax
              </button>
            ) : (
              <div className="min-w-0">
                <div className="mb-1 flex items-center gap-0.5">
                  <label htmlFor="tax-local-rate" className="text-xs font-medium text-gray-700">
                    Local income tax rate (%)
                  </label>
                  <HelpTip label="local income tax rate">
                    Optional: your city, county or school-district income tax rate on wages. It is applied as a flat rate to premiums, HSA contributions and FSA elections. Some local
                    taxes do not exempt these amounts; if yours doesn&apos;t, leave this at 0.
                  </HelpTip>
                </div>
                <DecimalInput id="tax-local-rate" value={localRate} ariaLabel="Local income tax rate (percent)" onChange={(v) => set({ localRate: Math.min(100, Math.max(0, v)) })} />
                <p className="mt-1 text-xs text-gray-600">Optional. Some local taxes do not exempt premiums, HSA contributions or FSA elections — leave it at 0 if yours doesn&apos;t.</p>
              </div>
            )}
          </div>
          {combinedRows.length > 0 && (
          <div className="text-xs text-gray-700 tnum" data-testid="combined-rates">
            {allSame ? (
              <p>Combined: {range(combinedRows[0])}</p>
            ) : (
              combinedRows.map((r) => (
                <p key={r.label}>
                  Combined on {r.label}: {range(r)}
                </p>
              ))
            )}
            {estimating && <p className="text-gray-600">Saved per pre-tax dollar, worked out exactly from your income: an amount that crosses a bracket edge is taxed at both rates.</p>}
          </div>
          )}
          {estimating && stateInfo && (
            <div className="space-y-1.5">
              {!treatment.hsaDeductible && anyHsa && <p className="note-caution">{stateInfo.name} taxes HSA contributions, so the state part of the saving doesn&apos;t apply to your HSA.</p>}
              {!treatment.premiumsPreTax && (
                <p className="note-caution">
                  {stateInfo.name} doesn&apos;t treat payroll-deducted premiums as pre-tax for state income tax, so the state part of the saving doesn&apos;t apply to premiums.
                </p>
              )}
              {!treatment.fsaPreTax && anyFsa && <p className="note-caution">{stateInfo.name} taxes healthcare FSA elections, so the state part of the saving doesn&apos;t apply to your FSA.</p>}
            </div>
          )}

          {hsaBlock}
          {anyFsa && (
            <div className="min-w-0 border-t border-line pt-4">
              {money(
                `Healthcare FSA election (${anyHsa ? 'non-HSA plans, ' : ''}per year)`,
                'tax-fsa',
                tax.fsaContribution,
                (v) => set({ fsaContribution: Math.min(fsaMax, Math.max(0, v)) }),
                "Only applies to plans that are not HSA-eligible — you can't have a general healthcare FSA alongside an HSA.",
                'Healthcare FSA election per year'
              )}
              <p className="mt-1 text-xs text-gray-600" data-testid="fsa-effect">
                Max {formatCurrency(fsaMax)}. It lowers the {anyHsa ? 'other' : ''} plans&apos; figures by the tax it saves, but anything not spent on care by the end of the year is lost and
                counted as a cost.
              </p>
            </div>
          )}

          {compact && (
            <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs" data-testid="tax-links">
              <button type="button" className="text-accent-700 underline underline-offset-2" onClick={() => set({ mode: estimating ? 'manual' : 'estimate' })}>
                {estimating ? 'Enter tax rates myself' : 'Estimate rates from income instead'}
              </button>
              <button type="button" className="text-accent-700 underline underline-offset-2" onClick={() => set({ enabled: false })}>
                Leave out tax savings
              </button>
            </p>
          )}

          {estimating && (
            <details className="text-xs text-gray-600">
              <summary className="cursor-pointer py-1 font-medium text-accent-700">
                Where the tax figures come from{notices.length > 0 ? ` (${notices.length} note${notices.length === 1 ? '' : 's'} about their age)` : ''}
              </summary>
              <div className="mt-1 space-y-1" data-testid="tax-freshness">
                <p>
                  Tax figures: {taxDataFor(planYear).data.federal.year} federal, state schedules as of {taxDataFor(planYear).data.statesAsOf ?? taxDataFor(planYear).data.asOf}.
                </p>
                {notices.map((n) => (
                  <p key={n}>{n}</p>
                ))}
                <p data-testid="tax-sources">
                  Federal figures come from the Internal Revenue Service and state figures from each state&apos;s own publication. Not affiliated with or endorsed by the IRS or any state.{' '}
                  <CorrectionsLink />
                </p>
              </div>
            </details>
          )}
        </>
      )}
      {!tax.enabled && hsaBlock}
    </div>
  );
}
