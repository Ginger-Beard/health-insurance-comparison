'use client';

// Answer first: the plain-language verdict (lib/verdict.ts; in population terms for the population
// estimate), then the simulated figures per plan, then, in the detailed estimate only, one click
// away, the deterministic table for the care you told us to expect.

import { useMemo } from 'react';
import { formatCurrency } from '@/lib/format';
import { buildPopulationVerdict, buildVerdict } from '@/lib/verdict';
import type { PriceLevel } from '@/lib/schema';
import { useComparison, useWorkspaceStore } from '@/lib/workspaceStore';
import { useSimulation } from './SimulationProvider';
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
  const comparison = useComparison();
  const { sim, byLevel, level, meta, stale, population } = useSimulation();
  const otherLevel: PriceLevel = level === 'typical' ? 'high' : 'typical';

  const simRows = useMemo(
    () =>
      comparison
        .filter((r) => sim.stats[r.plan.id])
        .map((r) => ({ ...r, s: sim.stats[r.plan.id], short: meta.name[r.plan.id] ?? r.plan.name, color: meta.color[r.plan.id] }))
        .sort((a, b) => a.s.mean - b.s.mean),
    [comparison, sim, meta]
  );

  const verdict = useMemo(() => {
    const lead = simRows[0];
    const vplans = simRows.map((r) => ({ id: r.plan.id, name: r.short, hsaEligible: r.plan.hsaEligible, mean: r.s.mean, p50: r.s.p50, p90: r.s.p90, winShare: r.s.winShare }));
    const hsa = taxOn && lead ? { contribution: ws.tax.hsaContribution, rate: lead.tax.hsaRate } : undefined;
    if (population) return buildPopulationVerdict({ runs: sim.runs, plans: vplans, cheapestBySlice: population.cheapestBySlice, hsa });
    return buildVerdict({
      runs: sim.runs,
      plans: simRows.map((r) => ({ id: r.plan.id, name: r.short, hsaEligible: r.plan.hsaEligible, mean: r.s.mean, p50: r.s.p50, p90: r.s.p90, winShare: r.s.winShare })),
      hsa: taxOn && lead ? { contribution: ws.tax.hsaContribution, rate: lead.tax.hsaRate } : undefined,
      level,
      other: {
        level: otherLevel,
        plans: simRows.filter((r) => byLevel[otherLevel].stats[r.plan.id]).map((r) => ({ id: r.plan.id, name: r.short, mean: byLevel[otherLevel].stats[r.plan.id].mean })),
      },
    });
  }, [simRows, sim.runs, taxOn, ws.tax.hsaContribution, level, otherLevel, byLevel, population]);

  const planned = [...comparison].sort((a, b) => a.total - b.total);
  const leader = simRows[0];

  return (
    <section aria-labelledby="summary-title" className="card overflow-hidden" data-testid="comparison-summary">
      <h2 id="summary-title" className="sr-only">
        Comparison summary
      </h2>

      {/* Verdict */}
      <div className="relative border-b border-line bg-white px-5 pb-5 pt-6 sm:px-7 sm:pt-7" data-testid="verdict">
        {leader && <span className="absolute inset-y-0 left-0 w-1.5" style={{ background: leader.color }} aria-hidden="true" />}
        <p className="font-display text-2xl leading-snug text-ink sm:text-[1.85rem]" data-testid="verdict-headline" aria-live="polite">
          {verdict.headline}
        </p>
        {verdict.details.length > 0 && (
          <p className="mt-3 max-w-prose text-base text-gray-700" data-testid="verdict-details">
            {verdict.details.join(' ')}
          </p>
        )}
        {verdict.robustness && (
          <p className="mt-2 max-w-prose text-sm text-gray-700" data-testid="verdict-robustness">
            {verdict.robustness}
          </p>
        )}
        {verdict.flips.length > 0 && (
          <div className="mt-4 max-w-prose" data-testid="verdict-flips">
            <p className="text-sm font-semibold text-ink">What could change the answer</p>
            <ul className="mt-1 space-y-1 text-sm text-gray-700">
              {verdict.flips.map((f) => (
                <li key={f} className="flex gap-2">
                  <svg viewBox="0 0 16 16" width="16" height="16" className="mt-0.5 shrink-0 text-caution-600" aria-hidden="true">
                    <path d="M3 5h8l-2-2M13 11H5l2 2" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <span>{f}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <p className="mt-4 text-xs text-gray-600">
          {population
            ? `From ${sim.runs.toLocaleString('en-US')} simulated years for households like yours, each replaying real people’s years from the ${population.dataYear} national survey: premiums plus your share of care, minus any employer HSA money${taxOn ? ', after tax savings' : ''}.`
            : `From ${sim.runs.toLocaleString('en-US')} simulated years for your household: premiums plus your share of care, minus any employer HSA money${taxOn ? ', after tax savings' : ''}.`}
          {stale && (
            <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-gray-100 px-2 py-0.5 font-medium text-gray-700" role="status">
              Updating…
            </span>
          )}
        </p>
      </div>

      {/* Simulated figures per plan */}
      <div className="px-2 pb-2 pt-3 sm:px-4">
        {!population && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2 sm:px-3">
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
        <table className="w-full text-sm tnum" data-testid="sim-table">
          <caption className="sr-only">Simulated yearly cost of each plan, lowest average first</caption>
          <thead>
            <tr className="text-left text-xs text-gray-600">
              <th scope="col" className="px-2 py-3 font-medium sm:px-3">
                Plan
              </th>
              <th scope="col" className="px-2 py-3 text-right font-medium">
                Average year
              </th>
              <th scope="col" className="hidden px-2 py-3 text-right font-medium sm:table-cell">
                Typical year
              </th>
              <th scope="col" className="px-2 py-3 text-right font-medium">
                Bad year <span className="block font-normal sm:inline">(1 in 10)</span>
              </th>
              <th scope="col" className="px-2 py-3 text-right font-medium sm:px-3">
                Cheapest in
              </th>
            </tr>
          </thead>
          <tbody>
            {simRows.map((r, idx) => (
              <tr key={r.plan.id} className={`border-t border-line ${idx === 0 && simRows.length > 1 ? 'bg-accent-50/60' : ''}`}>
                <th scope="row" className="px-2 py-3 text-left font-medium text-ink sm:px-3">
                  <span className="flex min-w-0 items-start gap-2">
                    <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: r.color }} aria-hidden="true" />
                    <span className="min-w-0 break-words">
                      {r.plan.name}
                      {idx === 0 && simRows.length > 1 && (
                        <span className="ml-1.5 inline-block rounded-full bg-accent-600 px-2 py-0.5 align-middle text-[11px] font-semibold text-white">Lowest</span>
                      )}
                    </span>
                  </span>
                </th>
                <td className="px-2 py-3 text-right font-semibold text-ink">{formatCurrency(r.s.mean)}</td>
                <td className="hidden px-2 py-3 text-right text-gray-700 sm:table-cell">{formatCurrency(r.s.p50)}</td>
                <td className="px-2 py-3 text-right text-gray-700">{formatCurrency(r.s.p90)}</td>
                <td className="px-2 py-3 text-right text-gray-700 sm:px-3">{pct(r.s.winShare)}</td>
              </tr>
            ))}
          </tbody>
        </table>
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
