'use client';

// Answer first. One sentence naming the plan (lib/verdict.ts, worded by how close the plans are),
// then per plan the three figures used everywhere (typical year, bad year, worst case; see
// Figures.tsx), then one "What would change this" block (your HSA choice, where other plans come
// out ahead, a pointer to the expected-care control) and the network note. Averages, win shares
// and, in the detailed estimate, the planned-care table stay one click away.
//
// While a plan's premium has not been entered nothing is ranked: the card asks for it instead.

import { useMemo } from 'react';
import { formatCurrency } from '@/lib/format';
import { coveredAsOf } from '@/lib/household';
import { useComparison, useWorkspaceStore } from '@/lib/workspaceStore';
import { FigureLabel } from './Figures';
import { goToExpectedCare, goToMissingInputs } from './resultsNav';
import { useSimulation } from './SimulationProvider';
import { useResults } from './useResults';
import Disclosure from './ui/Disclosure';

const pct = (share: number) => {
  const v = share * 100;
  if (v === 0) return '0%';
  if (v < 1) return '<1%';
  return `${v < 10 ? v.toFixed(1) : Math.round(v)}%`;
};

export default function ComparisonSummary() {
  const { workspace: ws, dispatch } = useWorkspaceStore();
  const taxOn = ws.tax.enabled;
  const anyHsaPlan = ws.planSet.plans.some((p) => p.hsaEligible);
  const comparison = useComparison();
  const { sim, level, stale, population } = useSimulation();
  const { missing, premiumsOnly, prompt, verdict, plans, changes } = useResults();

  const planned = useMemo(() => [...comparison].sort((a, b) => a.total - b.total), [comparison]);
  const leader = plans.find((p) => p.id === verdict.leaderId);
  // The expected-care pointer: shown while any adult is at the default level ("about the same as most people their age").
  const careDefault = ws.household.people.some((p) => coveredAsOf(p) === 'adult' && p.riskLevel === 'typical');
  const otherDetails = verdict.details.filter((d) => !changes.includes(d));

  if (missing.length > 0) {
    return (
      <section aria-labelledby="summary-title" className="card overflow-hidden" data-testid="comparison-summary">
        <h2 id="summary-title" className="sr-only">
          Comparison summary
        </h2>
        <div className="border-b border-line bg-white px-5 pb-5 pt-6 sm:px-7 sm:pt-7" data-testid="verdict" data-status="incomplete">
          <p className="font-display text-2xl leading-snug text-ink sm:text-[1.85rem]" data-testid="verdict-headline" aria-live="polite">
            {prompt}
          </p>
          <p className="mt-3 max-w-prose text-base text-gray-700">
            {premiumsOnly
              ? 'The plans are not compared until every premium is in: a missing premium would count as $0 and make that plan look cheaper than it is. A free plan is fine: enter 0.'
              : 'The plans are not compared until these are in: a figure that was not entered (or could not be read from the plan’s summary) would count as $0 and make that plan look cheaper than it is. $0 is fine once you enter it.'}
          </p>
          <button type="button" className="btn-primary mt-4" onClick={goToMissingInputs} data-testid="go-to-premiums">
            {premiumsOnly ? `Enter the premium${missing.length === 1 ? '' : 's'}` : 'Enter the missing figures'}
          </button>
        </div>
      </section>
    );
  }

  return (
    <section aria-labelledby="summary-title" className="card overflow-hidden" data-testid="comparison-summary">
      <h2 id="summary-title" className="sr-only">
        Comparison summary
      </h2>

      {/* Verdict: one sentence, three figures per plan, what would change it */}
      <div className="relative bg-white px-5 pb-5 pt-6 sm:px-7 sm:pt-7" data-testid="verdict" data-status="ok">
        {leader && verdict.closeness !== 'tie' && <span className="absolute inset-y-0 left-0 w-1.5" style={{ background: leader.color }} aria-hidden="true" />}
        <p className="font-display text-2xl leading-snug text-ink sm:text-[1.85rem]" data-testid="verdict-headline" aria-live="polite">
          {verdict.headline}
        </p>

        {plans.length > 0 && (
          <table className="mt-5 w-full table-fixed text-sm tnum" data-testid="figures-table">
            <caption className="sr-only">Typical year, bad year and worst case for each plan</caption>
            <colgroup>
              <col />
              <col className="w-[22%] sm:w-[18%]" />
              <col className="w-[22%] sm:w-[18%]" />
              <col className="w-[22%] sm:w-[18%]" />
            </colgroup>
            <thead>
              <tr className="text-right align-bottom text-xs text-gray-600">
                <th scope="col" className="py-2 pr-2 text-left font-medium">
                  Plan
                </th>
                <th scope="col" className="px-1 py-2 font-medium">
                  <FigureLabel figure="typical" taxOn={taxOn} hsaPlan={anyHsaPlan} className="justify-end" />
                </th>
                <th scope="col" className="px-1 py-2 font-medium">
                  <FigureLabel figure="bad" taxOn={taxOn} hsaPlan={anyHsaPlan} className="justify-end" />
                </th>
                <th scope="col" className="py-2 pl-1 font-medium">
                  <FigureLabel figure="worst" taxOn={taxOn} hsaPlan={anyHsaPlan} align="end" className="justify-end" />
                </th>
              </tr>
            </thead>
            <tbody>
              {plans.map((p) => {
                const lead = p.id === verdict.leaderId && verdict.closeness !== 'tie' && plans.length > 1;
                return (
                  <tr key={p.id} className={`border-t border-line ${lead ? 'bg-accent-50/60' : ''}`} data-testid="figures-row">
                    <th scope="row" className="py-2.5 pr-2 text-left font-medium text-ink">
                      <span className="flex min-w-0 items-start gap-2">
                        <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: p.color }} aria-hidden="true" />
                        <span className="min-w-0 break-words">{p.short}</span>
                      </span>
                    </th>
                    <td className="px-1 py-2.5 text-right font-semibold text-ink" data-testid="figure-typical">
                      {formatCurrency(p.typical)}
                    </td>
                    <td className="px-1 py-2.5 text-right text-gray-800" data-testid="figure-bad">
                      {formatCurrency(p.bad)}
                    </td>
                    <td className="py-2.5 pl-1 text-right text-gray-800" data-testid="figure-worst">
                      {formatCurrency(p.worst)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}

        {(changes.length > 0 || careDefault) && plans.length > 1 && (
          <div className="mt-5 max-w-prose" data-testid="verdict-changes">
            <p className="text-sm font-semibold text-ink">What would change this</p>
            <ul className="mt-1 space-y-1.5 text-sm text-gray-700">
              {changes.map((f) => (
                <li key={f} className="flex gap-2" data-testid="verdict-change">
                  <svg viewBox="0 0 16 16" width="16" height="16" className="mt-0.5 shrink-0 text-caution-600" aria-hidden="true">
                    <path d="M3 5h8l-2-2M13 11H5l2 2" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <span>{f}</span>
                </li>
              ))}
              {careDefault && (
                <li className="flex gap-2" data-testid="verdict-care-pointer">
                  <svg viewBox="0 0 16 16" width="16" height="16" className="mt-0.5 shrink-0 text-caution-600" aria-hidden="true">
                    <path d="M3 5h8l-2-2M13 11H5l2 2" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <span>
                    This assumes everyone needs about as much care as most people their age. If someone expects more or less,{' '}
                    <button type="button" className="font-medium text-accent-700 underline underline-offset-2" onClick={goToExpectedCare}>
                      say so under Who&rsquo;s covered
                    </button>
                    .
                  </span>
                </li>
              )}
            </ul>
          </div>
        )}

        {verdict.networkNote && (
          <p className="note-caution mt-4 max-w-prose" data-testid="verdict-network">
            {verdict.networkNote}
          </p>
        )}

        {population?.drawn.expecting && (
          <p className={`mt-4 max-w-prose ${population.drawn.newbornIncluded ? 'text-xs text-gray-600' : 'note-caution'}`} data-testid="verdict-baby">
            {population.drawn.newbornIncluded
              ? 'Includes the expected baby as a covered person, and the birth.'
              : 'Includes the birth but not the baby: the coverage level chosen does not cover children. Switch it under “Who’s covered” to include the baby.'}
          </p>
        )}

        <p className="mt-4 text-xs text-gray-600">
          {population
            ? `From ${sim.runs.toLocaleString('en-US')} simulated years for households like yours, replaying real people’s years from the ${population.dataYear} national survey. Treat differences under about $500 a year as a tie: this is a rough guide to which way to go, not an exact bill.`
            : `From ${sim.runs.toLocaleString('en-US')} simulated years for your household. Treat differences under about $500 a year as a tie.`}
          {stale && (
            <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-gray-100 px-2 py-0.5 font-medium text-gray-700" role="status">
              Updating…
            </span>
          )}
        </p>
      </div>

      {/* Averages and win shares: available, collapsed */}
      <div className="border-t border-line px-4 sm:px-6">
        <Disclosure
          variant="inline"
          headingLevel={3}
          title="More detail: average year and how often each plan is cheapest"
          summary={leader ? `Lowest average: ${leader.short} at ${formatCurrency(leader.stats.mean)}.` : undefined}
          testId="sim-detail"
        >
          {!population && (
            <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
              <div className="inline-flex rounded-control border border-line-strong p-0.5 text-xs" role="group" aria-label="Price level" data-testid="price-level">
                {(['typical', 'high'] as const).map((l) => (
                  <button
                    key={l}
                    type="button"
                    aria-pressed={level === l}
                    onClick={() => dispatch({ type: 'setPriceLevel', level: l })}
                    className={`rounded-[0.3rem] px-2.5 py-1 font-medium transition-colors ${level === l ? 'bg-accent-600 text-white' : 'text-gray-700 hover:bg-gray-100'}`}
                  >
                    {l === 'typical' ? 'Typical bills' : 'High bills'}
                  </button>
                ))}
              </div>
              <span className="text-xs text-gray-600">{level === 'typical' ? 'Survey medians: what a usual bill looks like.' : 'Survey averages and hospital-based settings.'}</span>
            </div>
          )}
          {otherDetails.length > 0 && (
            <p className="mb-2 max-w-prose text-sm text-gray-700" data-testid="verdict-details">
              {otherDetails.join(' ')}
            </p>
          )}
          <table className="w-full text-sm tnum" data-testid="sim-table">
            <caption className="sr-only">Simulated yearly cost of each plan, lowest average first</caption>
            <thead>
              <tr className="text-left text-xs text-gray-600">
                <th scope="col" className="py-2 pr-2 font-medium">
                  Plan
                </th>
                <th scope="col" className="px-2 py-2 text-right font-medium">
                  Average year
                </th>
                <th scope="col" className="hidden px-2 py-2 text-right font-medium sm:table-cell">
                  Typical year
                </th>
                <th scope="col" className="px-2 py-2 text-right font-medium">
                  Bad year <span className="block font-normal sm:inline">(1 in 10)</span>
                </th>
                <th scope="col" className="py-2 pl-2 text-right font-medium">
                  Cheapest in
                </th>
              </tr>
            </thead>
            <tbody>
              {plans.map((r, idx) => (
                <tr key={r.id} className="border-t border-line">
                  <th scope="row" className="py-2 pr-2 text-left font-medium text-ink">
                    <span className="flex min-w-0 items-start gap-2">
                      <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: r.color }} aria-hidden="true" />
                      <span className="min-w-0 break-words">
                        {r.name}
                        {idx === 0 && plans.length > 1 && (
                          <span className="ml-1.5 inline-block rounded-full bg-accent-600 px-2 py-0.5 align-middle text-[11px] font-semibold text-white">Lowest</span>
                        )}
                      </span>
                    </span>
                  </th>
                  <td className="px-2 py-2 text-right font-semibold text-ink">{formatCurrency(r.stats.mean)}</td>
                  <td className="hidden px-2 py-2 text-right text-gray-700 sm:table-cell">{formatCurrency(r.typical)}</td>
                  <td className="px-2 py-2 text-right text-gray-700">{formatCurrency(r.bad)}</td>
                  <td className="py-2 pl-2 text-right text-gray-700">{pct(r.stats.winShare)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-gray-600">
            The average year counts rare expensive years in full, so it sits above the typical year. &ldquo;Cheapest in&rdquo; is the share of simulated years in which the plan cost the least.
          </p>
        </Disclosure>
      </div>

      {/* Deterministic, planned care only (detailed estimate) */}
      {!population && (
        <div className="border-t border-line px-4 sm:px-6">
          <Disclosure
            variant="inline"
            headingLevel={3}
            title="Care you told us to expect: breakdown by plan"
            summary={
              planned.length > 0
                ? `Premiums plus only the planned care, nothing unexpected. ${planned.length > 1 ? `Lowest: ${planned[0].plan.name} at ${formatCurrency(planned[0].total)}.` : `${formatCurrency(planned[0].total)}.`}`
                : undefined
            }
            testId="planned-breakdown"
          >
            <div className="overflow-x-auto">
              <table className="w-full min-w-[40rem] text-sm tnum" data-testid="planned-table">
                <thead>
                  <tr className="border-b border-line-strong text-left text-xs text-gray-600">
                    <th className="py-2 pr-3 font-medium">Plan</th>
                    <th className="px-2 py-2 text-right font-medium">{taxOn ? 'Total (after tax)' : 'Total'}</th>
                    <th className="px-2 py-2 text-right font-medium">Premiums</th>
                    <th className="px-2 py-2 text-right font-medium">Your medical costs</th>
                    <th className="px-2 py-2 text-right font-medium">HSA from employer</th>
                    {taxOn && <th className="px-2 py-2 text-right font-medium">Tax savings</th>}
                    <th className="px-2 py-2 text-right font-medium">If nobody needs care</th>
                    <th className="py-2 pl-2 text-right font-medium">Worst case (in-network)</th>
                  </tr>
                </thead>
                <tbody>
                  {planned.map(({ plan, result: r, tax: t, total }) => (
                    <tr key={plan.id} className="border-b border-line">
                      <td className="py-2 pr-3 font-medium text-ink">{plan.name}</td>
                      <td className="px-2 py-2 text-right font-semibold text-ink">{formatCurrency(total)}</td>
                      <td className="px-2 py-2 text-right">{formatCurrency(r.annualPremiums)}</td>
                      <td className="px-2 py-2 text-right">{formatCurrency(r.totalOutOfPocket)}</td>
                      <td className="px-2 py-2 text-right text-green-700">{r.employerHSAContribution > 0 ? `−${formatCurrency(r.employerHSAContribution)}` : '—'}</td>
                      {taxOn && <td className="px-2 py-2 text-right text-green-700">{t.totalTaxSavings > 0 ? `−${formatCurrency(t.totalTaxSavings)}` : '—'}</td>}
                      <td className="px-2 py-2 text-right text-gray-600">{formatCurrency(taxOn ? t.afterTaxBestCase : r.bestCase)}</td>
                      <td className="py-2 pl-2 text-right text-gray-600">{formatCurrency(taxOn ? t.afterTaxWorstCase : r.worstCase)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-xs text-gray-600">
              Each plan card below breaks these down line by line. &ldquo;Worst case&rdquo; is premiums plus the full in-network out-of-pocket max.
            </p>
          </Disclosure>
        </div>
      )}
    </section>
  );
}
