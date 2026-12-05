'use client';

import { useState } from 'react';
import type { ReactNode } from 'react';
import { noOutOfNetworkLine, planLimitLines, planSbcNotes, VISIT_LIMITS_SENTENCE } from '@/lib/aboutEstimate';
import { premiumEnteredFor } from '@/lib/premiums';
import { limitEnteredFor, missingFieldsFor, MISSING_FIELD_WORDS } from '@/lib/planInputs';
import { missingInputsOf } from '@/lib/verdictInputs';
import { FIGURE_LABELS, FigureLabel } from './Figures';
import { categoryLabels, Category, NOT_COVERED_RULE } from '@/lib/calculator';
import type { PlanResult, TaxResult } from '@/lib/calculator';
import type { PlanComparison } from '@/lib/comparison';
import { formatCents, formatCurrency } from '@/lib/format';
import { planColor } from '@/lib/planDisplay';
import { useComparison, useResolvedPrices, useWorkspace, useWorkspaceStore } from '@/lib/workspaceStore';
import FederalLimitNote from './FederalLimitNote';
import { PlanNetworkRow } from './NetworkPrices';
import { useSimulation } from './SimulationProvider';
import Chevron from './ui/Chevron';

const categoryOrder = Object.keys(categoryLabels) as Category[];

function PlanCardsLead() {
  const ws = useWorkspace();
  return (
    <p className="text-sm text-gray-600">
      {ws.estimateMode === 'population'
        ? 'The three figures on top; below them, an example household’s year, line by line.'
        : 'The three figures on top; below them, the care you told us to expect, line by line.'}
    </p>
  );
}

/** All plan cards, in plan-set order. */
export function PlanCards() {
  const rows = useComparison();
  const ws = useWorkspace();
  // While any input is missing no plan's yearly cost is shown (it would rank the plans on a $0 premium or maximum).
  const incomplete = missingInputsOf(ws).length > 0;
  return (
    <section aria-labelledby="plans-title" className="min-w-0">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4">
        <h2 id="plans-title" className="section-title">
          Plan by plan
        </h2>
        <PlanCardsLead />
      </div>
      <div className="grid min-w-0 gap-4 xl:grid-cols-2">
        {rows.map((row) => (
          <PlanCard key={row.plan.id} row={row} incomplete={incomplete} />
        ))}
      </div>
    </section>
  );
}

/** A row of the breakdown: label on the left, amount right-aligned in tabular figures. */
function Line({
  label,
  amount,
  open,
  onToggle,
  tone = 'plain',
  strong,
  children,
  sub,
}: {
  label: ReactNode;
  amount: string;
  open?: boolean;
  onToggle?: () => void;
  tone?: 'plain' | 'good' | 'bad' | 'maternity';
  strong?: boolean;
  children?: ReactNode;
  sub?: ReactNode;
}) {
  const color = tone === 'good' ? 'text-green-700' : tone === 'bad' ? 'text-red-700' : tone === 'maternity' ? 'text-pink-700' : 'text-ink';
  const inner = (
    <>
      <span className={`flex min-w-0 items-center gap-1.5 text-left ${strong ? 'font-semibold' : ''}`}>
        {onToggle ? <Chevron open={!!open} /> : <span className="w-4 shrink-0" aria-hidden="true" />}
        <span className="min-w-0 break-words">{label}</span>
      </span>
      <span className={`shrink-0 tnum ${strong ? 'font-semibold' : 'font-medium'}`}>{amount}</span>
    </>
  );
  return (
    <div className="min-w-0">
      {onToggle ? (
        <button type="button" onClick={onToggle} aria-expanded={!!open} className={`flex min-h-[2.5rem] w-full items-center justify-between gap-2 rounded-control px-1 py-1.5 hover:bg-gray-50 ${color}`}>
          {inner}
        </button>
      ) : (
        <div className={`flex min-h-[2.25rem] items-center justify-between gap-2 px-1 py-1.5 ${color}`}>{inner}</div>
      )}
      {sub && <div className="-mt-1 mb-1 pl-6 pr-1 text-xs text-gray-600">{sub}</div>}
      {open && children && <div className="mb-2 ml-6 mr-1 space-y-1.5 rounded-control bg-gray-50 px-3 py-2 text-xs text-gray-700">{children}</div>}
    </div>
  );
}

/** A small used-of-limit meter. */
function Meter({ label, used, limit, color }: { label: string; used: number; limit: number; color: string }) {
  const share = limit > 0 ? Math.min(1, used / limit) : 0;
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-2 text-xs text-gray-700">
        <span>{label}</span>
        <span className="tnum">
          {formatCurrency(used)} of {formatCurrency(limit)}
        </span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-gray-100" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={Math.max(limit, 0)} aria-valuenow={Math.min(used, limit)}>
        <div className="h-full rounded-full" style={{ width: `${share * 100}%`, background: color }} />
      </div>
    </div>
  );
}


/** Line-by-line breakdown of one plan result: premiums, care by category, caps, HSA money and tax savings. */
function Breakdown({ result: r, tax: t, testId }: { result: PlanResult; tax: TaxResult; testId: string }) {
  const ws = useWorkspace();
  const taxOn = ws.tax.enabled;
  const paychecks = ws.planSet.paychecksPerYear;
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const toggle = (field: string) => setOpen((prev) => ({ ...prev, [field]: !prev[field] }));
  const isOpen = (field: string) => !!open[field];
  const population = ws.estimateMode === 'population';
  // Population years also list no-charge care (check-ups, prenatal visits), so the bill is complete.
  const activeCats = categoryOrder.filter((c) => r.categoryTotals[c] > 0 || (population && r.people.some((p) => p.items.some((it) => it.category === c && !it.notCovered))));
  // Care the plan does not cover: its own line, the full bill, outside the deductible and every cap.
  const uncovered = r.people.flatMap((p) => p.items.filter((it) => it.notCovered).map((it) => ({ p, it })));
  return (
        <div className="divide-y divide-line text-sm" data-testid={testId}>
          <Line label="Annual premiums" amount={formatCurrency(r.annualPremiums)} open={isOpen('premiums')} onToggle={() => toggle('premiums')}>
            <p className="tnum">
              {formatCents(r.premiumPerPaycheck)} × {paychecks} paychecks
            </p>
          </Line>

          {activeCats.map((cat) => {
            const items = r.people.flatMap((p) => p.items.filter((it) => it.category === cat && !it.notCovered).map((it) => ({ p, it })));
            const deductibleIn = items.reduce((sum, x) => sum + x.it.deductiblePortion, 0);
            return (
              <Line
                key={cat}
                label={categoryLabels[cat]}
                amount={formatCurrency(r.categoryTotals[cat])}
                tone={cat === 'maternity' || cat === 'birth' ? 'maternity' : 'plain'}
                open={isOpen(cat)}
                onToggle={() => toggle(cat)}
                sub={deductibleIn > 0.5 ? `includes ${formatCurrency(deductibleIn)} toward deductible` : undefined}
              >
                {items.map(({ p, it }, i) => (
                  <div key={i} className="flex justify-between gap-3">
                    <span className="min-w-0 break-words">
                      {p.name}: {it.label} × {qty(it.quantity)}, {it.rule}{' '}
                      <span className={it.priceSource === 'network' ? 'text-green-700' : 'text-gray-600'} data-testid="price-source">
                        ({it.priceSource === 'network' ? 'network price' : population ? 'survey bills' : 'assumed price'} {formatCurrency(population ? it.allowedTotal : it.unitPrice)}{population ? ' in all' : ''})
                      </span>
                    </span>
                    <span className="shrink-0 font-medium text-ink tnum">{formatCurrency(it.cost)}</span>
                  </div>
                ))}
              </Line>
            );
          })}

          {uncovered.length > 0 && (
            <div data-testid="not-covered-line">
              <Line
                label={NOT_COVERED_RULE}
                amount={formatCurrency(r.notCoveredCost)}
                tone="bad"
                open={isOpen('notCovered')}
                onToggle={() => toggle('notCovered')}
                sub="Counts toward neither the deductible nor the out-of-pocket maximum."
              >
                {uncovered.map(({ p, it }, i) => (
                  <div key={i} className="flex justify-between gap-3">
                    <span className="min-w-0 break-words">
                      {p.name}: {it.label} × {qty(it.quantity)}
                    </span>
                    <span className="shrink-0 font-medium text-ink tnum">{formatCurrency(it.cost)}</span>
                  </div>
                ))}
              </Line>
            </div>
          )}

          {r.oopMaxSavings > 0.5 && <Line label="Out-of-pocket maximum reached" amount={`−${formatCurrency(r.oopMaxSavings)}`} tone="good" />}

          <Line label="Total medical out-of-pocket" amount={formatCurrency(r.totalOutOfPocket + r.notCoveredCost)} strong open={isOpen('total')} onToggle={() => toggle('total')}>
            {r.people.map((p, i) => (
              <div key={i} className="flex justify-between gap-3">
                <span className="min-w-0 break-words">
                  {p.name}
                  {p.hitIndividualOopMax && <span className="ml-1 text-green-700">(hit individual out-of-pocket max)</span>}
                </span>
                <span className="shrink-0 font-medium text-ink tnum">{formatCurrency(p.total + p.notCoveredCost)}</span>
              </div>
            ))}
          </Line>

          {r.employerHSAContribution > 0 && <Line label="Employer HSA contribution" amount={`−${formatCurrency(r.employerHSAContribution)}`} tone="good" />}

          {taxOn && t.totalTaxSavings > 0 && (
            <Line label="Tax savings" amount={`−${formatCurrency(t.totalTaxSavings)}`} tone="good" open={isOpen('tax')} onToggle={() => toggle('tax')}>
              {t.premiumTaxSavings > 0 && (
                <div className="flex justify-between gap-3">
                  <span>
                    Premiums: {formatCurrency(r.annualPremiums)} × {(t.premiumRate * 100).toFixed(2)}%
                  </span>
                  <span className="shrink-0 font-medium text-ink tnum">{formatCurrency(t.premiumTaxSavings)}</span>
                </div>
              )}
              {t.hsaTaxSavings > 0 && (
                <div className="flex justify-between gap-3">
                  <span>
                    Your HSA contributions: {formatCurrency(t.hsaAmount)} × {(t.hsaRate * 100).toFixed(2)}%
                  </span>
                  <span className="shrink-0 font-medium text-ink tnum">{formatCurrency(t.hsaTaxSavings)}</span>
                </div>
              )}
              {t.fsaTaxSavings > 0 && (
                <div className="flex justify-between gap-3">
                  <span>
                    FSA election: {formatCurrency(t.fsaAmount)} × {(t.fsaRate * 100).toFixed(2)}%
                  </span>
                  <span className="shrink-0 font-medium text-ink tnum">{formatCurrency(t.fsaTaxSavings)}</span>
                </div>
              )}
              {t.byTax && (
                <p className="mt-1 text-xs text-gray-600 tnum" data-testid="tax-by-part">
                  By tax: federal {formatCurrency(t.byTax.federal)}
                  {t.byTax.state > 0.005 && `, state ${formatCurrency(t.byTax.state)}`}
                  {t.byTax.local > 0.005 && `, local ${formatCurrency(t.byTax.local)}`}, Social Security {formatCurrency(t.byTax.socialSecurity)}, Medicare {formatCurrency(t.byTax.medicare)}. Worked out
                  exactly: tax on your income minus tax on it less these amounts, so a rate between two brackets means the amounts cross a bracket edge.
                </p>
              )}
            </Line>
          )}
          {taxOn && t.fsaForfeited > 0.5 && <Line label="Unused FSA money forfeited" amount={`+${formatCurrency(t.fsaForfeited)}`} tone="bad" />}
        </div>
  );
}

/** "× 3" for whole numbers, "× 0.37" for averaged ones. */
const qty = (q: number) => (Math.abs(q - Math.round(q)) < 1e-9 ? String(Math.round(q)) : q < 10 ? q.toFixed(2) : q.toFixed(1));

/**
 * Population estimate: the median and the 90th-percentile household year (by bills before
 * insurance, the same households for every plan), line by line, plus the simulated average.
 */
function PopulationYears({ planId, color, open, onToggle, average }: { planId: string; color: string; open: boolean; onToggle: () => void; average?: number }) {
  const ws = useWorkspace();
  const { population } = useSimulation();
  const taxOn = ws.tax.enabled;
  const middle = population?.exampleYears.middle.plans[planId];
  const heavy = population?.exampleYears.heavy.plans[planId];
  if (!population || !middle || !heavy) return null;
  // One simulated household each, itemised. Not the typical-year or bad-year figures above (the
  // household with middling bills is not the one with the median cost on every plan).
  // Bills before insurance as this plan priced them (its own line items, network prices included);
  // the household-wide regional total only orders the households.
  const billedOn = (r: PlanResult) => r.people.reduce((sum, p) => sum + p.items.reduce((a, it) => a + it.allowedTotal, 0), 0);
  const years = [
    { key: 'typical', title: 'An example household’s year (middle of the range)', ex: middle, billed: billedOn(middle.result) },
    { key: 'heavy', title: 'An example household’s year (a heavy year)', ex: heavy, billed: billedOn(heavy.result) },
  ] as const;
  return (
    <>
      <h4 className="mt-5">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="-mx-1 flex w-[calc(100%+0.5rem)] items-start justify-between gap-2 rounded-control px-1 py-1.5 text-left hover:bg-gray-50"
        >
          <span className="min-w-0">
            <span className="block text-sm font-semibold text-ink">Line by line: two example households on this plan</span>
            <span className="block text-xs font-normal text-gray-600 tnum">
              One household from the middle of the range ({formatCurrency(middle.total)}) and one with a heavy year ({formatCurrency(heavy.total)}){taxOn ? ', after tax' : ''}. Examples, not
              the figures above. {open ? '' : 'Show the breakdown.'}
            </span>
          </span>
          <span className="mt-0.5">
            <Chevron open={open} />
          </span>
        </button>
      </h4>
      {open && (
        <div className="space-y-4" data-testid="plan-years">
          {years.map(({ key, title, ex, billed }) => (
            <div key={key} className="min-w-0" data-testid={`plan-year-${key}`}>
              <p className="mb-1 text-sm font-semibold text-ink">{title}</p>
              <p className="mb-1 text-xs text-gray-600 tnum">About {formatCurrency(billed)} of care before insurance for the household at this plan’s prices, drawn from survey years.</p>
              <Breakdown result={ex.result} tax={ex.tax} testId={`plan-breakdown-${key}`} />
              <div className="mt-1 flex items-center justify-between gap-2 rounded-control bg-gray-50 px-3 py-2">
                <span className="text-sm font-medium text-ink">{taxOn ? 'This household’s total (after tax)' : 'This household’s total'}</span>
                <span className="font-semibold text-ink tnum">{formatCurrency(ex.total)}</span>
              </div>
            </div>
          ))}
          <div className="grid gap-2.5">
            <Meter label="Deductible met by the middle household" used={middle.result.deductiblePaid} limit={middle.result.deductibleLimit} color={color} />
            <Meter label="Out-of-pocket used by the middle household" used={middle.result.totalOutOfPocket} limit={middle.result.oopMaxLimit} color={color} />
          </div>
          {average !== undefined && (
            <div className="flex items-center justify-between gap-2 rounded-control border border-line px-3 py-2">
              <span className="text-sm text-gray-700">{taxOn ? 'Average of all simulated years (after tax)' : 'Average of all simulated years'}</span>
              <span className="font-semibold text-ink tnum">{formatCurrency(average)}</span>
            </div>
          )}
        </div>
      )}
    </>
  );
}

export default function PlanCard({ row, incomplete = false }: { row: PlanComparison; incomplete?: boolean }) {
  const ws = useWorkspace();
  const { dispatch } = useWorkspaceStore();
  const anyHsaPlan = ws.planSet.plans.some((p) => p.hsaEligible);
  const assumed = useResolvedPrices();
  const { sim, population: popResult } = useSimulation();
  const taxOn = ws.tax.enabled;
  const population = ws.estimateMode === 'population';
  const { plan, result: r, tax: t, index } = row;
  const color = planColor(index);
  const s = sim.stats[plan.id];
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const toggle = (field: string) => setOpen((prev) => ({ ...prev, [field]: !prev[field] }));
  const isOpen = (field: string) => !!open[field];
  const activeCats = categoryOrder.filter((c) => r.categoryTotals[c] > 0);
  // The plan's own notes, then the SBC's coverage examples (informational). Visit limits and the
  // out-of-network line are shown on the card itself.
  const notes = [...plan.notes, ...planSbcNotes(plan, { limits: false })];
  const limits = planLimitLines(plan);
  const noOon = noOutOfNetworkLine(plan);
  const worst = popResult?.worstCase[plan.id]?.total ?? (taxOn ? t.afterTaxWorstCase : r.worstCase);
  const typical = popResult?.typicalYear[plan.id] ?? s?.p50;
  const tier = ws.household.tier;
  const ownPremiumMissing = !premiumEnteredFor(plan, tier);
  const ownMissing = missingFieldsFor(plan, tier);
  const dedEntered = limitEnteredFor(plan, tier === 'employee' ? 'deductibleIndividual' : 'deductibleFamily');
  const oopEntered = limitEnteredFor(plan, tier === 'employee' ? 'oopMaxIndividual' : 'oopMaxFamily');
  const ownMissingWords = ownMissing.map((f) => MISSING_FIELD_WORDS[f]);
  const ownMissingText = ownMissingWords.length <= 1 ? ownMissingWords[0] ?? '' : `${ownMissingWords.slice(0, -1).join(', ')} and ${ownMissingWords[ownMissingWords.length - 1]}`;

  return (
    <article className="card overflow-hidden" data-testid="plan-card" aria-labelledby={`card-${plan.id}`}>
      <div className="h-1.5" style={{ background: color }} aria-hidden="true" />
      <div className="px-4 pb-4 pt-3 sm:px-5">
        <div className="flex items-start justify-between gap-3">
          <h3 id={`card-${plan.id}`} className="min-w-0 break-words text-lg font-semibold text-ink">
            {plan.name}
          </h3>
          <span className="mt-1 shrink-0 rounded bg-gray-100 px-1.5 py-0.5 text-[11px] font-medium text-gray-700">{plan.type}</span>
        </div>
        <dl className="mt-2 grid grid-cols-3 gap-2 text-xs" data-testid="plan-limits">
          <div className="min-w-0">
            <dt className="text-gray-600">Deductible</dt>
            <dd className={`font-medium tnum ${dedEntered ? 'text-ink' : 'text-caution-900'}`}>{dedEntered ? formatCurrency(r.deductibleLimit) : 'Not entered'}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-gray-600">Out-of-pocket max</dt>
            <dd className={`font-medium tnum ${oopEntered ? 'text-ink' : 'text-caution-900'}`} data-testid="plan-oop-max">{oopEntered ? formatCurrency(r.oopMaxLimit) : 'Not entered'}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-gray-600">Per paycheck</dt>
            <dd className={`font-medium tnum ${ownPremiumMissing ? 'text-caution-900' : 'text-ink'}`} data-testid="plan-premium">{ownPremiumMissing ? 'Not entered' : formatCents(r.premiumPerPaycheck)}</dd>
          </div>
        </dl>
        <FederalLimitNote plan={plan} planYear={ws.planSet.planYear} onGrandfathered={(v) => dispatch({ type: 'updatePlan', planId: plan.id, patch: { grandfathered: v } })} />

        {incomplete ? (
          <p className="mt-4 rounded-control bg-gray-50 px-3 py-2.5 text-sm text-gray-600" data-testid="plan-sim-missing">
            {ownMissing.length > 0
              ? `Enter this plan’s ${ownMissingText} in step 3 to see its yearly cost.`
              : 'Yearly costs appear once every plan has its premium, deductible and out-of-pocket maximum.'}
          </p>
        ) : (
          s &&
          typical !== undefined && (
            <div className="mt-4 rounded-control bg-gray-50 px-3 py-2.5" data-testid="plan-sim">
              <dl className="grid grid-cols-3 gap-2 tnum">
                <div className="min-w-0">
                  <dt className="text-xs text-gray-600">
                    <FigureLabel figure="typical" taxOn={taxOn} hsaPlan={anyHsaPlan} align="start" />
                  </dt>
                  <dd className="text-lg font-semibold text-ink" data-testid="plan-typical">
                    {formatCurrency(typical)}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-gray-600">
                    <FigureLabel figure="bad" taxOn={taxOn} hsaPlan={anyHsaPlan} />
                  </dt>
                  <dd className="text-base font-medium text-ink" data-testid="plan-bad">
                    {formatCurrency(s.p90)}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-gray-600">
                    <FigureLabel figure="worst" taxOn={taxOn} hsaPlan={anyHsaPlan} align="end" />
                  </dt>
                  <dd className="text-base font-medium text-ink" data-testid="plan-worst">
                    {formatCurrency(worst)}
                  </dd>
                </div>
              </dl>
              <span className="sr-only">
                {FIGURE_LABELS.typical} {formatCurrency(typical)}, {FIGURE_LABELS.bad.toLowerCase()} {formatCurrency(s.p90)}, {FIGURE_LABELS.worst.toLowerCase()} {formatCurrency(worst)}
              </span>
            </div>
          )
        )}

        {noOon && (
          <p className="mt-3 flex gap-2 text-sm text-caution-900" data-testid="plan-no-oon">
            <span aria-hidden="true">!</span>
            <span>{noOon}</span>
          </p>
        )}
        {limits.length > 0 && (
          <div className="mt-3 rounded-control border border-line px-3 py-2 text-sm text-gray-800" data-testid="plan-visit-limits">
            <p className="font-medium text-ink">Visit limits on this plan</p>
            <ul className="mt-1 ml-5 list-disc space-y-0.5">
              {limits.map((l) => (
                <li key={l} className="break-words">
                  {l}
                </li>
              ))}
            </ul>
            <p className="mt-1 text-xs text-gray-600">{VISIT_LIMITS_SENTENCE}</p>
          </div>
        )}

        {incomplete ? null : population ? (
          <PopulationYears planId={plan.id} color={color} open={isOpen('years')} onToggle={() => toggle('years')} average={s?.mean} />
        ) : (
          <>
        <h4 className="mt-5">
          <button
            type="button"
            onClick={() => toggle('breakdown')}
            aria-expanded={isOpen('breakdown')}
            className="-mx-1 flex w-[calc(100%+0.5rem)] items-start justify-between gap-2 rounded-control px-1 py-1.5 text-left hover:bg-gray-50"
          >
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-ink">Care you told us to expect</span>
              <span className="block text-xs font-normal text-gray-600">
                Premiums plus the planned care only (care patterns and any exact counts), with nothing unexpected. {isOpen('breakdown') ? '' : 'Show the line-by-line breakdown.'}
              </span>
            </span>
            <span className="mt-0.5">
              <Chevron open={isOpen('breakdown')} />
            </span>
          </button>
        </h4>

        {activeCats.length === 0 && r.notCoveredCost === 0 && (
          <p className="px-1 py-2 text-sm text-gray-600" data-testid="no-planned-care">
            No planned care entered, so this part is premiums only. The simulated year above shows what care is likely to add.
          </p>
        )}

        {isOpen('breakdown') && <Breakdown result={r} tax={t} testId="plan-breakdown" />}

        <div className="mt-2 flex items-center justify-between gap-2 rounded-control border border-line-strong px-3 py-2.5">
          <span className="text-sm font-semibold text-ink">{taxOn ? 'Total annual cost (after tax)' : 'Total annual cost'}</span>
          <span className="text-lg font-semibold text-ink tnum">{formatCurrency(row.total)}</span>
        </div>

        <div className="mt-4 grid gap-2.5">
          <Meter label="Deductible met" used={r.deductiblePaid} limit={r.deductibleLimit} color={color} />
          <Meter label="Out-of-pocket used" used={r.totalOutOfPocket} limit={r.oopMaxLimit} color={color} />
        </div>

          </>
        )}

        <div className="mt-4 space-y-2">
          <PlanNetworkRow plan={plan} assumed={assumed} />

          {notes.length > 0 && (
            <div className="rounded-control border border-caution-200 bg-caution-50 text-xs text-caution-900">
              <button onClick={() => toggle('notes')} aria-expanded={isOpen('notes')} className="flex min-h-[2.25rem] w-full items-center gap-1.5 rounded-control px-2 py-1.5 text-left hover:bg-caution-100">
                <Chevron open={isOpen('notes')} /> Notes for this plan ({notes.length})
              </button>
              {isOpen('notes') && (
                <ul className="ml-5 list-disc space-y-1 px-2 pb-2">
                  {notes.map((d, i) => (
                    <li key={i} className="break-words">
                      {d}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>
    </article>
  );
}
