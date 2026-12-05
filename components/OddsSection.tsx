'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { MAX_RATE_PER_YEAR, personEvents, RISK_LEVEL_LABELS } from '@/lib/riskBlocks';
import { utilizationTableFor } from '@/data/utilization';
import type { simulate } from '@/lib/simulation';
import { missingInputsOf } from '@/lib/verdictInputs';
import { useWorkspaceStore } from '@/lib/workspaceStore';
import { useSimulation } from './SimulationProvider';
import type { PlanMeta as SimMeta } from './SimulationProvider';
import Disclosure from './ui/Disclosure';
import HelpTip from './ui/HelpTip';
import OddsInput from './ui/OddsInput';

type PlanMeta = SimMeta;

// Chart colours from the design tokens (tailwind.config.js): ink, secondary ink, muted, hairline.
const INK = '#17212b';
const INK2 = '#4b5760';
const MUTED = '#5f6b73';
const GRID = '#e3e8e6';
const SURFACE = '#ffffff';

const money = (n: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(Math.round(n));
const money100 = (n: number) => money(Math.round(n / 100) * 100);
/** Axis labels: "$12k", "$12.5k", "$800". */
const axisMoney = (n: number) => (Math.abs(n) >= 1000 ? `$${(n / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 })}k` : `$${Math.round(n)}`);
const pct = (share: number) => {
  const v = share * 100;
  if (v === 0) return '0%';
  if (v < 1) return '<1%';
  return `${v < 10 ? v.toFixed(1) : Math.round(v)}%`;
};
const ordinal = (n: number) => {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
};

function niceTicks(min: number, max: number, target = 5): number[] {
  if (!(max > min)) return [min];
  const raw = (max - min) / target;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
  const ticks: number[] = [];
  for (let t = Math.floor(min / step) * step; t <= Math.ceil(max / step) * step + 1e-9; t += step) ticks.push(t);
  return ticks;
}

function useWidth(initial = 640): [React.RefObject<HTMLDivElement>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(initial);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setWidth(Math.max(240, Math.floor(el.clientWidth)));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

export default function OddsSection() {
  const { workspace } = useWorkspaceStore();
  const { tax } = workspace;
  const { sim, meta: simMeta, stale, population } = useSimulation();
  // Only plans the (possibly deferred) simulation already covers.
  const meta: PlanMeta = useMemo(() => ({ ...simMeta, ids: simMeta.ids.filter((id) => sim.stats[id]) }), [simMeta, sim]);

  if (meta.ids.length === 0) return null;
  // No ranking while an input is missing: a $0 premium or maximum would put that plan's line too low.
  const missing = missingInputsOf(workspace);
  if (missing.length > 0) {
    return (
      <section aria-labelledby="odds-title" className="card card-pad" data-testid="odds">
        <h2 id="odds-title" className="section-title text-gray-600">
          Cost from the lightest to the heaviest year
        </h2>
        <p className="mt-1 text-sm text-gray-600" data-testid="odds-missing">
          {missing.every((m) => m.fields.length === 1 && m.fields[0] === 'premium') ? 'The chart appears once every plan has a premium.' : 'The chart appears once every plan has its premium, deductible and out-of-pocket maximum.'}
        </p>
      </section>
    );
  }

  const sortedByWin = [...meta.ids].sort((a, b) => sim.stats[b].winShare - sim.stats[a].winShare);

  const winBars = (
    <>
      {/* Chart A */}
      <h3 className="mb-3 mt-6 text-base font-semibold text-ink">How often each plan is the cheapest</h3>
      <div className="space-y-3" role="list">
        {sortedByWin.map((k) => {
          const s = sim.stats[k];
          return (
            <div key={k} role="listitem" className="min-w-0">
              <div className="flex items-baseline justify-between gap-2 text-sm">
                <span className="flex min-w-0 items-center gap-2 font-medium text-ink">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: meta.color[k] }} aria-hidden="true" />
                  <span className="min-w-0 break-words">{meta.name[k]}</span>
                </span>
                <span className="shrink-0 text-xs text-gray-600 tnum">average year {money(s.mean)}</span>
              </div>
              <div className="mt-1 flex items-center gap-3">
                <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-gray-100">
                  <div className="h-full rounded-full" style={{ width: `${Math.max(s.winShare * 100, s.winShare > 0 ? 1 : 0)}%`, background: meta.color[k] }} />
                </div>
                <span className="w-12 text-right text-sm font-semibold text-ink tnum">{pct(s.winShare)}</span>
              </div>
            </div>
          );
        })}
      </div>

    </>
  );
  const rangeChart = (
    <>
      {/* Chart C */}
      <h3 className="mb-1 mt-8 text-base font-semibold text-ink">Range of likely totals</h3>
      <p className="mb-3 text-xs text-gray-600">Bar: the middle 80% of years. Dark tick: a typical year. Dot: a 1-in-100 bad year.</p>
      <RangeChart sim={sim} meta={meta} />

    </>
  );
  const tableBlock = (
        <Disclosure variant="inline" title="All simulated figures (table)" summary="Average, typical, 1-in-10 and 1-in-100 years, and how much each plan costs beyond the cheapest." testId="odds-table">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] text-sm tnum">
              <thead>
                <tr className="border-b border-line-strong text-left text-xs text-gray-600">
                  <th className="py-2 pr-3 font-medium">Plan</th>
                  <th className="px-2 py-2 text-right font-medium">Cheapest in</th>
                  <th className="px-2 py-2 text-right font-medium">Average year</th>
                  <th className="px-2 py-2 text-right font-medium">Typical (median)</th>
                  <th className="px-2 py-2 text-right font-medium">Bad year (1 in 10)</th>
                  <th className="px-2 py-2 text-right font-medium">Very bad (1 in 100)</th>
                  <th className="py-2 pl-2 text-right font-medium">
                    <span className="inline-flex items-center justify-end gap-0.5">
                      Avg. extra vs best
                      <HelpTip label="average extra versus the best plan" align="end">
                        On average, how much more this plan costs than whichever plan turned out cheapest that year. Lower is better.
                      </HelpTip>
                    </span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {sortedByWin.map((k) => {
                  const s = sim.stats[k];
                  return (
                    <tr key={k} className="border-b border-line">
                      <td className="py-2 pr-3 font-medium text-ink">
                        <span className="mr-2 inline-block h-2.5 w-2.5 rounded-full align-middle" style={{ background: meta.color[k] }} />
                        {meta.name[k]}
                      </td>
                      <td className="px-2 py-2 text-right">{pct(s.winShare)}</td>
                      <td className="px-2 py-2 text-right">{money(s.mean)}</td>
                      <td className="px-2 py-2 text-right">{money(s.p50)}</td>
                      <td className="px-2 py-2 text-right">{money(s.p90)}</td>
                      <td className="px-2 py-2 text-right">{money(s.p99)}</td>
                      <td className="py-2 pl-2 text-right">{money(s.meanRegret)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Disclosure>

  );

  if (population) {
    return (
      <section aria-labelledby="odds-title" className={`card card-pad transition-opacity ${stale ? 'opacity-70' : ''}`} data-testid="odds">
        <h2 id="odds-title" className="section-title">
          Cost from the lightest to the heaviest year
        </h2>
        <p className="mt-1 max-w-prose text-sm text-gray-600">
          Each plan&rsquo;s yearly cost{tax.enabled ? ' after tax savings' : ''} across {sim.runs.toLocaleString('en-US')} simulated years for households like yours, from the lightest (left) to the heaviest (right). The shaded band is where most households fall (10th to 90th percentile). Tap or hover for the figures.
        </p>
        <div className="mt-4" data-testid="population-chart">
          <CurveChart sim={sim} meta={meta} population majority={population.cheapestBySlice} sliceWins={population.winsBySlice} />
        </div>
        <div className="mt-6 divide-y divide-line border-t border-line">
          <Disclosure variant="inline" title="More detail: how often each plan wins, ranges and all figures" summary="Win shares, the range of likely totals and the full table." testId="odds-detail">
            <div className="space-y-2">
              {winBars}
              {rangeChart}
              <div className="pt-4">{tableBlock}</div>
            </div>
          </Disclosure>
        </div>
      {tax.enabled && <p className="mt-3 text-xs text-gray-600">Plan order can flip with the tax settings; try leaving out tax savings under &ldquo;Taxes and HSA&rdquo;.</p>}
      </section>
    );
  }

  return (
    <section aria-labelledby="odds-title" className={`card card-pad transition-opacity ${stale ? 'opacity-70' : ''}`} data-testid="odds">
      <h2 id="odds-title" className="section-title">
        Odds for your household
      </h2>
      <p className="mt-1 max-w-prose text-sm text-gray-600">
        {sim.runs.toLocaleString('en-US')} possible versions of next year, built from each person&rsquo;s care level and care patterns. Every plan is priced on the same simulated years
        {tax.enabled ? ', after tax savings' : ''}.
      </p>

      {winBars}
      {/* Chart B */}
      <h3 className="mb-1 mt-8 text-base font-semibold text-ink">Cost by how the year goes</h3>
      <p className="mb-2 text-xs text-gray-600">Total yearly cost of each plan, from the healthiest simulated years (left) to the worst (right). Tap or hover for the figures.</p>
      <CurveChart sim={sim} meta={meta} />

      {rangeChart}

      <div className="mt-6 divide-y divide-line border-t border-line">
        {tableBlock}
      </div>

      {tax.enabled && <p className="mt-3 text-xs text-gray-600">Plan order can flip with the tax settings; try leaving out tax savings under &ldquo;Taxes and HSA&rdquo;.</p>}
    </section>
  );
}

/** Detailed estimate: every event that might happen next year, by person, with editable odds. */
export function OddsEditor() {
  const { workspace, dispatch } = useWorkspaceStore();
  const { household, risks } = workspace;
  const updateRisk = (id: string, value: number) => dispatch({ type: 'updateRisk', id, patch: { value } });
  const setBaselineOdds = (personId: string, key: string, value: number) => {
    const person = household.people.find((p) => p.id === personId);
    if (person) dispatch({ type: 'updatePerson', personId, patch: { baselineOdds: { ...person.baselineOdds, [key]: value } } });
  };
  const clearBaselineOdds = (personId: string, key: string) => {
    const person = household.people.find((p) => p.id === personId);
    if (!person?.baselineOdds) return;
    const { [key]: _removed, ...rest } = person.baselineOdds;
    dispatch({ type: 'updatePerson', personId, patch: { baselineOdds: Object.keys(rest).length > 0 ? rest : undefined } });
  };

  const personIds = new Set(household.people.map((p) => p.id));
  const groups = household.people.map((p) => ({
    person: p,
    events: personEvents(p),
    extras: risks.filter((r) => r.personId === p.id),
  }));
  const ignored = risks.filter((r) => !personIds.has(r.personId)).length;
  const eventCount = groups.reduce((n, g) => n + g.events.length + g.extras.length, 0);
  const oddsText = (kind: 'chance' | 'rate', value: number) =>
    kind === 'chance' ? `${Math.round(value * 10) / 10}% chance this year` : `${Math.round(value * 100) / 100} times a year`;

  return (
        <div data-testid="odds-events-body">
          <p className="mb-3 text-xs text-gray-600">
            Everything that might happen next year, by person. Everyday odds marked &ldquo;survey&rdquo; are national rates for privately insured people of that age from the {utilizationTableFor().dataYear}{' '}
            Medical Expenditure Panel Survey (AHRQ); &ldquo;default&rdquo; marks a rough unsourced guess. They are averages, not predictions for anyone. Everyday odds are scaled by each person&rsquo;s
            expected-care setting (in “Who’s covered”) and can be overridden here; care-pattern odds are edited under that person&rsquo;s care patterns in &ldquo;Each person&rsquo;s care&rdquo;.
          </p>
          <div className="space-y-5">
            {groups.map((g) => (
              <div key={g.person.id}>
                <h4 className="mb-2 border-b border-line pb-1 text-sm font-semibold text-ink">
                  {g.person.name} <span className="text-xs font-normal text-gray-600">({RISK_LEVEL_LABELS[g.person.riskLevel].toLowerCase()} use)</span>
                </h4>
                <div className="space-y-2">
                  {g.events.map((e) => (
                    <div key={e.event.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-gray-700" data-testid={`odds-row-${e.source === 'baseline' ? e.key : `${e.blockId}-${e.key}`}`}>
                      <span className="min-w-[10rem] flex-1">
                        {e.event.label}
                        {e.source === 'block' && <span className="text-xs text-gray-600"> (care pattern)</span>}
                        {e.oddsSource && (
                          <span
                            className={`ml-1.5 inline-block rounded-full px-1.5 py-px align-middle text-[10px] font-medium ${e.oddsSource.kind === 'survey' ? 'bg-accent-50 text-accent-800' : 'bg-caution-50 text-caution-900'}`}
                            title={e.oddsSource.note}
                            data-testid="odds-source"
                          >
                            {e.oddsSource.kind === 'survey' ? 'survey' : 'default'}
                            <span className="sr-only">: {e.oddsSource.note}</span>
                          </span>
                        )}
                      </span>
                      {e.source === 'baseline' ? (
                        <span className="flex items-center gap-2">
                          <OddsInput
                            value={Math.round(e.event.value * 1000) / 1000}
                            step={e.event.kind === 'chance' ? '1' : '0.1'}
                            max={e.event.kind === 'chance' ? 100 : MAX_RATE_PER_YEAR}
                            label={`${e.event.label} for ${g.person.name}`}
                            onChange={(v) => setBaselineOdds(g.person.id, e.key, v)}
                          />
                          <span className="w-36 text-xs text-gray-600">
                            {e.event.kind === 'chance' ? '% chance this year' : 'times a year on average'}
                            {e.overridden && (
                              <button onClick={() => clearBaselineOdds(g.person.id, e.key)} className="ml-1 text-accent-700 underline" title="Go back to the level-scaled odds">
                                undo
                              </button>
                            )}
                          </span>
                        </span>
                      ) : (
                        <span className="text-xs text-gray-600">{oddsText(e.event.kind, e.event.value)}</span>
                      )}
                    </div>
                  ))}
                  {g.extras.map((r) => (
                    <div key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-gray-700">
                      <span className="min-w-[10rem] flex-1">
                        {r.label} <span className="text-xs text-gray-600">(custom)</span>
                      </span>
                      <span className="flex items-center gap-2">
                        <OddsInput value={r.value} step={r.kind === 'chance' ? '1' : '0.1'} max={r.kind === 'chance' ? 100 : MAX_RATE_PER_YEAR} label={r.label} onChange={(v) => updateRisk(r.id, v)} />
                        <span className="w-36 text-xs text-gray-600">{r.kind === 'chance' ? '% chance this year' : 'times a year on average'}</span>
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
            {groups.length === 0 && <p className="text-sm italic text-gray-600">No people are covered.</p>}
          </div>
          <button onClick={() => dispatch({ type: 'resetOdds' })} className="btn-quiet btn-sm mt-4">
            Reset odds
          </button>
          {ignored > 0 && (
            <p className="note-caution mt-4">
              {ignored} event{ignored === 1 ? ' is' : 's are'} for people who aren&apos;t covered at this tier and {ignored === 1 ? 'is' : 'are'} ignored.
            </p>
          )}
        </div>
  );
}

/** One-line summary for the odds editor's disclosure. */
export function oddsSummary(people: number, events: number): string {
  return `${events} possible event${events === 1 ? '' : 's'} across ${people} ${people === 1 ? 'person' : 'people'}. Everyday odds from a national survey; editable.`;
}

type Sim = ReturnType<typeof simulate>;

/**
 * Population chart takeaway, from each slice's MAJORITY winner (the plan cheapest for the most
 * households in the slice), worded as such: a slice's lines are averages, and its households
 * disagree, so the sentence never calls a slice share a share of households.
 */
export function majorityTakeaway(majority: readonly string[], names: Record<string, string>, winShare: Record<string, number>): string {
  const n = majority.length;
  if (n === 0) return '';
  const segs: { key: string; count: number }[] = [];
  for (const k of majority) {
    const last = segs[segs.length - 1];
    if (last && last.key === k) last.count += 1;
    else segs.push({ key: k, count: 1 });
  }
  const share = (c: number) => Math.round((c / n) * 100);
  const strip = 'The strip under the chart shows, for each slice of households, the plan that is cheapest for most of them.';
  if (segs.length === 1) {
    const lead = segs[0].key;
    const others = Object.keys(winShare)
      .filter((k) => k !== lead && winShare[k] >= 0.005)
      .map((k) => `${names[k] ?? k} for ${Math.round(winShare[k] * 100)}%`);
    return others.length === 0
      ? `${names[lead] ?? lead} is cheapest for most households at every level of care. ${strip}`
      : `${names[lead] ?? lead} is cheapest for most households at every level of care, but not for all of them: counting individual households, ${others.join(' and ')} of them come out cheaper on another plan. ${strip}`;
  }
  const parts = segs.map((s, i) => {
    const who = names[s.key] ?? s.key;
    if (i === 0) return `${who} is cheapest for most households in roughly the lightest ${share(s.count)}%`;
    if (i === segs.length - 1) return `${who} for most in the heaviest ${share(s.count)}%`;
    return `${who} for most in the next ${share(s.count)}%`;
  });
  return `${parts.length === 2 ? parts.join('; ') : `${parts.slice(0, -1).join(', then ')}, and ${parts[parts.length - 1]}`}. ${strip}`;
}

function takeaway(sim: Sim, meta: PlanMeta, population = false): string {
  const w = population
    ? { light: 'lightest', heavy: 'heaviest', years: 'households', every: 'every simulated household, from the lightest year to the heaviest', level: 'at every level of care', individual: 'Counting individual households' }
    : { light: 'healthiest', heavy: 'worst', years: 'years', every: 'every simulated year, from the healthiest to the worst', level: 'at every level of care', individual: 'Counting individual years' };
  const shortName = meta.name;
  const planOrder = meta.ids;
  const n = sim.curve.length;
  if (n === 0) return '';
  const cheapest = sim.curve.map((pt) => planOrder.reduce((b, k) => (pt.costs[k] < pt.costs[b] ? k : b), planOrder[0]));
  const segs: { key: string; count: number }[] = [];
  for (const k of cheapest) {
    const last = segs[segs.length - 1];
    if (last && last.key === k) last.count += 1;
    else segs.push({ key: k, count: 1 });
  }
  const share = (c: number) => Math.round((c / n) * 100);
  if (segs.length === 1) {
    const lead = segs[0].key;
    const others = planOrder
      .filter((k) => k !== lead && sim.stats[k].winShare >= 0.005)
      .map((k) => `${shortName[k]} in ${Math.round(sim.stats[k].winShare * 100)}%`);
    return others.length === 0
      ? `${shortName[lead]} is cheapest in ${w.every}.`
      : `On average ${shortName[lead]} is cheapest ${w.level}, but each point here averages many ${w.years}. ${w.individual}, it still loses to ${others.join(' and ')} of them, ${w.years} where sizeable bills land on two or more people.`;
  }
  if (segs.length === 2) {
    const [a, b] = segs;
    return `${shortName[a.key]} is cheapest in roughly the ${w.light} ${share(a.count)}% of ${w.years}; ${shortName[b.key]} is cheaper in the rest.`;
  }
  const parts = segs.map((s, i) => {
    if (i === 0) return `${shortName[s.key]} is cheapest in roughly the ${w.light} ${share(s.count)}% of ${w.years}`;
    if (i === segs.length - 1) return `${shortName[s.key]} in the ${w.heavy} ${share(s.count)}%`;
    return `${shortName[s.key]} in the next ${share(s.count)}%`;
  });
  return `${parts.slice(0, -1).join(', then ')}, and ${parts[parts.length - 1]}.`;
}

function CurveChart({ sim, meta, population = false, majority, sliceWins }: { sim: Sim; meta: PlanMeta; population?: boolean; majority?: readonly string[]; sliceWins?: readonly Record<string, number>[] }) {
  const [wrapRef, width] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const planOrder = meta.ids;
  const planColor = meta.color;
  const shortName = meta.name;

  const H = width < 420 ? 260 : 300;
  const longest = Math.max(...planOrder.map((k) => shortName[k].length));
  const labelRoom = Math.min(width < 420 ? 118 : 170, Math.max(width < 420 ? 70 : 84, 30 + longest * 8.2));
  const strip = population && majority && majority.length === sim.curve.length;
  const m = { top: 12, right: labelRoom, bottom: strip ? 64 : 52, left: width < 420 ? 40 : 48 };
  const pw = width - m.left - m.right;
  const ph = H - m.top - m.bottom;

  let lo = Infinity;
  let hi = -Infinity;
  for (const pt of sim.curve) for (const k of planOrder) {
    lo = Math.min(lo, pt.costs[k]);
    hi = Math.max(hi, pt.costs[k]);
  }
  const ticks = niceTicks(lo, hi);
  const y0 = ticks[0];
  const y1 = ticks[ticks.length - 1] > y0 ? ticks[ticks.length - 1] : y0 + 1;
  const x = (p: number) => m.left + (p / 100) * pw;
  const y = (v: number) => m.top + ph - ((v - y0) / (y1 - y0)) * ph;

  const last = sim.curve[sim.curve.length - 1];
  // Direct labels at the right end, nudged apart so they never overlap.
  const labels = [...planOrder]
    .map((k) => ({ k, y: y(last.costs[k]) }))
    .sort((a, b) => a.y - b.y);
  for (let i = 1; i < labels.length; i++) if (labels[i].y - labels[i - 1].y < 14) labels[i].y = labels[i - 1].y + 14;

  const onMove = (e: React.PointerEvent<SVGRectElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const p = ((e.clientX - r.left) / r.width) * 100;
    let best = 0;
    sim.curve.forEach((pt, i) => {
      if (Math.abs(pt.percentile - p) < Math.abs(sim.curve[best].percentile - p)) best = i;
    });
    setHover(best);
  };

  // Touch: tapping anywhere outside the chart dismisses the tooltip.
  useEffect(() => {
    if (hover === null) return;
    const dismiss = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setHover(null);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [hover === null, wrapRef]); // eslint-disable-line react-hooks/exhaustive-deps

  const hp = hover !== null ? sim.curve[hover] : null;
  const hx = hp ? x(hp.percentile) : 0;
  const tipOnLeft = hp ? hx > m.left + pw * 0.55 : false;
  const hoverSorted = hp ? [...planOrder].sort((a, b) => hp.costs[a] - hp.costs[b]) : [];

  return (
    <div>
      <div ref={wrapRef} className="relative w-full" style={{ touchAction: 'pan-y' }}>
        <svg
          width={width}
          height={H}
          viewBox={`0 0 ${width} ${H}`}
          role="img"
          aria-label={
            population
              ? 'Line chart of total annual cost for each plan, from the lightest simulated household year to the heaviest, with a band marking the 10th to 90th percentile'
              : 'Line chart of total annual cost for each plan, from the healthiest simulated years to the worst'
          }
          className="block max-w-full"
        >
          {population && (
            <g data-testid="most-households-band">
              <rect x={x(10)} y={m.top} width={x(90) - x(10)} height={ph} fill="#2f6f5e" fillOpacity={0.07} />
              <text x={x(50)} y={m.top + 11} textAnchor="middle" fontSize={10} fill={MUTED}>
                most households
              </text>
            </g>
          )}
          {strip && (
            <g data-testid="majority-strip">
              {majority!.map((k, i) => {
                const n = majority!.length;
                const w = sliceWins?.[i];
                const total = w ? Object.values(w).reduce((a, b) => a + b, 0) : 0;
                const pctMost = w && total > 0 ? Math.round(((w[k] ?? 0) / total) * 100) : null;
                return (
                  <rect key={i} x={x((i * 100) / n)} y={m.top + ph + 22} width={Math.max(1, x(((i + 1) * 100) / n) - x((i * 100) / n))} height={6} fill={planColor[k]}>
                    <title>{`${shortName[k]} is cheapest for most households in this slice${pctMost !== null ? ` (${pctMost}% of them)` : ''}`}</title>
                  </rect>
                );
              })}
            </g>
          )}
          {ticks.map((t) => (
            <g key={t}>
              <line x1={m.left} x2={m.left + pw} y1={y(t)} y2={y(t)} stroke={GRID} strokeWidth={1} />
              <text x={m.left - 6} y={y(t)} textAnchor="end" dominantBaseline="middle" fontSize={11} fill={MUTED}>
                {axisMoney(t)}
              </text>
            </g>
          ))}
          {(pw < 260 ? [0, 50, 100] : [0, 25, 50, 75, 100]).map((p) => (
            <text key={p} x={x(p)} y={m.top + ph + 16} textAnchor={p === 0 ? 'start' : p === 100 ? 'end' : 'middle'} fontSize={11} fill={MUTED}>
              {p}%
            </text>
          ))}
          <text x={m.left + pw / 2} y={H - 8} textAnchor="middle" fontSize={11} fill={INK2}>
            {population
              ? width < 420
                ? 'Lightest ← households → Heaviest'
                : 'Lightest years ← share of simulated households → Heaviest years'
              : width < 420
                ? 'Healthiest ← share of years → Worst'
                : 'Healthiest years ← share of simulated years → Worst years'}
          </text>

          {planOrder.map((k) => (
            <polyline
              key={k}
              fill="none"
              stroke={planColor[k]}
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
              points={sim.curve.map((pt) => `${x(pt.percentile)},${y(pt.costs[k])}`).join(' ')}
            />
          ))}

          {labels.map(({ k, y: ly }) => (
            <g key={k}>
              <circle cx={m.left + pw + 10} cy={ly} r={3.5} fill={planColor[k]} />
              <text x={m.left + pw + 18} y={ly} dominantBaseline="middle" fontSize={12} fontWeight={600} fill={INK}>
                {shortName[k]}
              </text>
            </g>
          ))}

          {hp && (
            <g pointerEvents="none">
              <line x1={hx} x2={hx} y1={m.top} y2={m.top + ph} stroke={INK2} strokeWidth={1} strokeDasharray="3 3" />
              {planOrder.map((k) => (
                <circle key={k} cx={hx} cy={y(hp.costs[k])} r={4.5} fill={planColor[k]} stroke={SURFACE} strokeWidth={2} />
              ))}
            </g>
          )}

          <rect
            x={m.left}
            y={m.top}
            width={pw}
            height={ph}
            fill="transparent"
            onPointerMove={onMove}
            onPointerDown={onMove}
            // A finger lifting also fires pointerleave; only a mouse leaving should hide the tooltip.
            // On touch it stays until the next tap elsewhere (see the effect above).
            onPointerLeave={(e) => e.pointerType === 'mouse' && setHover(null)}
          />
        </svg>

        {hp && (
          <div
            className="absolute z-10 pointer-events-none bg-white border border-gray-300 rounded-md shadow-lg p-2 text-xs text-gray-800"
            style={{
              top: m.top,
              width: 190,
              ...(tipOnLeft ? { left: hx - 190 - 10 } : { left: hx + 10 }),
            }}
          >
            <div className="font-semibold mb-1">
              {population ? 'Household year' : 'Year'} at the {ordinal(Math.round(hp.percentile))} percentile — about {money100(hp.billed)} of care before insurance
            </div>
            {hoverSorted.map((k) => (
              <div key={k} className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5">
                  <span className="inline-block w-2.5 h-2.5 rounded-full" style={{ background: planColor[k] }} />
                  {shortName[k]}
                </span>
                <span className="font-medium tabular-nums">{money(hp.costs[k])}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <p className="mt-2 text-sm text-gray-700" data-testid="curve-takeaway">
        {strip ? majorityTakeaway(majority!, shortName, Object.fromEntries(planOrder.map((k) => [k, sim.stats[k]?.winShare ?? 0]))) : takeaway(sim, meta, population)}
      </p>
    </div>
  );
}

function RangeChart({ sim, meta }: { sim: Sim; meta: PlanMeta }) {
  const [wrapRef, width] = useWidth();
  const planOrder = meta.ids;
  const planColor = meta.color;
  const shortName = meta.name;
  const order = [...planOrder].sort((a, b) => sim.stats[a].p50 - sim.stats[b].p50);

  let lo = Infinity;
  let hi = -Infinity;
  for (const k of planOrder) {
    lo = Math.min(lo, sim.stats[k].p10);
    hi = Math.max(hi, sim.stats[k].p99);
  }
  const ticks = niceTicks(lo, hi, width < 420 ? 3 : 5);
  const d0 = ticks[0];
  const d1 = ticks[ticks.length - 1] > d0 ? ticks[ticks.length - 1] : d0 + 1;
  const padX = 24;
  const x = (v: number) => padX + ((v - d0) / (d1 - d0)) * (width - padX * 2);
  const rowH = 30;
  const grid = (h: number) =>
    ticks.map((t) => <line key={t} x1={x(t)} x2={x(t)} y1={0} y2={h} stroke={GRID} strokeWidth={1} />);

  return (
    <div ref={wrapRef} className="w-full">
      {order.map((k) => {
        const s = sim.stats[k];
        const markerLabelX = x(s.p99);
        const anchor = markerLabelX > width - 90 ? 'end' : 'start';
        return (
          <div key={k} className="mb-1">
            <div className="flex flex-wrap items-baseline gap-x-2 text-sm text-ink">
              <span className="flex items-center gap-2 font-semibold">
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: planColor[k] }} aria-hidden="true" />
                {shortName[k]}
              </span>
              <span className="text-xs text-gray-600 tnum">
                typical {money(s.p50)}; most years {money(s.p10)} to {money(s.p90)}
              </span>
            </div>
            <svg
              width={width}
              height={rowH}
              viewBox={`0 0 ${width} ${rowH}`}
              role="img"
              aria-label={`${shortName[k]}: typical ${money(s.p50)}, most years ${money(s.p10)} to ${money(s.p90)}, 1 in 100 bad year ${money(s.p99)}`}
              className="block max-w-full"
            >
              {grid(rowH)}
              <line x1={x(s.p90)} x2={x(s.p99)} y1={19} y2={19} stroke={planColor[k]} strokeWidth={1.5} />
              <rect x={x(s.p10)} y={13} width={Math.max(2, x(s.p90) - x(s.p10))} height={12} rx={4} fill={planColor[k]} fillOpacity={0.85} />
              <rect x={x(s.p50) - 1.5} y={9} width={3} height={20} rx={1.5} fill={INK} stroke={SURFACE} strokeWidth={1} />
              <circle cx={x(s.p99)} cy={19} r={5} fill={planColor[k]} stroke={SURFACE} strokeWidth={2} />
              <text x={markerLabelX} y={8} textAnchor={anchor} fontSize={10} fill={MUTED}>
                {money(s.p99)}
              </text>
            </svg>
          </div>
        );
      })}
      <svg width={width} height={22} viewBox={`0 0 ${width} 22`} aria-hidden="true" className="block max-w-full">
        {ticks.map((t) => (
          <text key={t} x={x(t)} y={14} textAnchor="middle" fontSize={11} fill={MUTED}>
            {axisMoney(t)}
          </text>
        ))}
      </svg>
    </div>
  );
}
