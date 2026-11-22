'use client';

// Tax settings: income, filing status and state (the saving is worked out exactly from the bundled
// schedules) or typed rates, an optional local rate, plus the HSA contribution and FSA election.

import { useState } from 'react';
import { effectiveRatePercents, taxProfile } from '@/lib/calculator';
import { hsaLimitFor } from '@/lib/defaults';
import { maxEmployerHSA, maxOwnHSA } from '@/lib/comparison';
import { dataFreshness } from '@/lib/freshness';
import { formatCents, formatCurrency } from '@/lib/format';
import type { TaxOptions } from '@/lib/schema';
import { estimateRates, preTaxSavings, stateTreatment, taxData, taxDataFor, taxLimitsFor, unconfirmedWhat } from '@/lib/tax';
import { useWorkspaceStore } from '@/lib/workspaceStore';
import CheckboxField from './ui/CheckboxField';
import DecimalInput from './ui/DecimalInput';
import HelpTip from './ui/HelpTip';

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
  const employerHsa = maxEmployerHSA(plans, tier);
  const hsaMax = maxOwnHSA(plans, tier, planYear);
  const minPerPaycheck = tax.employerHsaMinPerPaycheck[tier] || 0;
  const estimating = tax.mode === 'estimate';
  const stateInfo = tax.state ? taxData.states.find((x) => x.code === tax.state) : undefined;
  const treatment = stateTreatment(tax.state, planYear);
  const people = workspace.household.people.length;
  const ownStateRate = estimating && !!stateInfo && !!tax.useEnteredStateRate;
  const est = estimateRates({ income: tax.income, filingStatus: tax.filingStatus, state: tax.state, planYear, people, stateRateOverride: ownStateRate ? tax.stateRate / 100 : null });
  const notices = dataFreshness(planYear);
  const fsaMax = taxLimitsFor(planYear).healthFsaLimit;
  const pct = (f: number) => `${(f * 100).toFixed(2).replace(/\.?0+$/, '')}%`;
  const eff = effectiveRatePercents(tax, planYear, people);
  const unconfirmed = estimating && stateInfo ? unconfirmedWhat(tax.state, planYear) : null;
  const localRate = tax.localRate ?? 0;
  const [localOpen, setLocalOpen] = useState(false);
  const localShown = localOpen || localRate > 0 || (!!stateInfo && treatment.localIncomeTax);

  // Saved per pre-tax dollar on each item. Estimate mode: the exact with/without saving divided by
  // the amount, per plan (a premium that crosses a bracket edge saves a blend of both rates), shown as
  // a range when plans differ. Manual mode: the typed rates added up.
  const combinedRows: { label: string; lo: number; hi: number }[] = [];
  if (estimating) {
    const profile = taxProfile(tax, planYear, people);
    const rows: Record<'premiums' | 'hsa' | 'fsa', number[]> = { premiums: [], hsa: [], fsa: [] };
    for (const p of plans) {
      const hsaAmt = p.hsaEligible ? Math.max(0, tax.hsaContribution) : 0;
      const fsaAmt = p.hsaEligible ? 0 : Math.max(0, Math.min(tax.fsaContribution, fsaMax));
      const sv = preTaxSavings(profile, { premiums: (p.premiumPerPaycheck[tier] || 0) * paychecks, hsa: hsaAmt, fsa: fsaAmt });
      rows.premiums.push(sv.itemRate.premiums * 100);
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

  return (
    <div className="min-w-0 space-y-4">
      {!compact && (
        <CheckboxField
          label="Include tax savings"
          tooltip="Premiums, HSA contributions made through payroll and FSA elections come out of your pay before federal, state and payroll taxes. Turn this off to compare raw dollars."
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
                "Your household's yearly wages before tax. Treated as one earner's wages: credits, itemized deductions, other income and state phase-outs are ignored.",
                undefined,
                '1000'
              )}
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
              {stateInfo && unconfirmed && !ownStateRate && (
                <p className="note bg-gray-100 text-gray-700" data-testid="state-unconfirmed">
                  {stateInfo.name}: {unconfirmed} not confirmed from the state&apos;s own publication — {(treatment.userNote ?? '').replace(/\.\s*$/, '')}. Know the right figure? See
                  CONTRIBUTING.md.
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

          {anyHsa && (
            <div className="min-w-0 border-t border-line pt-4">
              {money(
                'Your HSA contribution (HSA plans, per year)',
                'tax-hsa',
                tax.hsaContribution,
                (v) => set({ hsaContribution: Math.min(hsaMax, Math.max(0, v)) }),
                `Money you put in your own HSA. It stays yours, so it isn't counted as a cost — only the tax you save on it is counted.${
                  minPerPaycheck > 0 ? ` Your employer requires at least $${minPerPaycheck} per paycheck to pay its contribution.` : ''
                }`,
                'Your HSA contribution per year'
              )}
              <p className="mt-1 text-xs text-gray-600">
                Max {formatCurrency(hsaMax)} for this tier ({formatCurrency(hsaLimitFor(tier, planYear))} IRS limit minus {formatCurrency(employerHsa)} from your employer). That&apos;s{' '}
                {formatCents(tax.hsaContribution / paychecks)} per paycheck.
              </p>
              {minPerPaycheck > 0 && tax.hsaContribution < minPerPaycheck * paychecks && (
                <p className="note-caution mt-1">Below the ${minPerPaycheck}/paycheck minimum — you&apos;d forfeit your employer&apos;s HSA contribution.</p>
              )}
            </div>
          )}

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
              <p className="mt-1 text-xs text-gray-600">Max {formatCurrency(fsaMax)}. Use it or lose it: anything you elect beyond the year&apos;s medical costs is forfeited.</p>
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
                  Sources: federal figures from the Internal Revenue Service; state figures from each state&apos;s own publication. The full list is in the &ldquo;Data sources&rdquo; section of
                  the project&apos;s README (docs/STATE_TAX_SOURCES.md for states). Not affiliated with or endorsed by the IRS or any state.
                </p>
              </div>
            </details>
          )}
        </>
      )}
    </div>
  );
}
