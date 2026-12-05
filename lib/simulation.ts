import { addStays, applyTaxes, calculatePlanCost, CalcOptions, CalcPerson, CalcUsage } from './calculator';
import type { PersonUsage, PlanDoc, PriceAssumptions, RiskEvent, TaxOptions } from './schema';

export type { RiskEvent } from './schema';

/** A covered person for the simulation: a `CalcPerson` with the id risk events point at. `Person` satisfies it. */
export interface SimPerson extends CalcPerson {
  id: string;
}

export interface PlanStats {
  /** Share of simulated years (0–1) in which this plan was the cheapest. */
  winShare: number;
  mean: number;
  p10: number;
  p50: number;
  p90: number;
  p99: number;
  min: number;
  max: number;
  /** Average amount by which this plan cost more than whichever plan was cheapest that year. */
  meanRegret: number;
}

export interface CurvePoint {
  /** Midpoint of this slice of years, 0 = healthiest simulated year, 100 = worst. */
  percentile: number;
  /** Average pre-insurance price of the care in this slice. */
  billed: number;
  /** Average cost per plan id. */
  costs: Record<string, number>;
}

export interface SimulationResult {
  runs: number;
  /** Plan ids in the order the plans were given. */
  planIds: string[];
  /** Stats per plan id. */
  stats: Record<string, PlanStats>;
  /** Years sorted from healthiest to worst by pre-insurance bills, averaged in equal slices. */
  curve: CurvePoint[];
  /** Median pre-insurance bills across all simulated years. */
  medianBilled: number;
}

/** Small seeded generator so the same inputs always give the same picture. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Largest mean drawn in one go (Knuth's method multiplies uniforms down to e^-mean). */
const POISSON_CHUNK = 30;

/**
 * Poisson draw. Means up to 30 use one Knuth draw (the random-number sequence of earlier versions);
 * larger means are the sum of equal chunks of at most 30 each, which is exact because a sum of
 * independent Poisson counts is Poisson with the summed mean. Exported for tests.
 */
export function poisson(mean: number, rand: () => number): number {
  if (!(mean > 0)) return 0;
  // Saved rates are at most 365 a year (`validate.ts`); this only guards against a runaway loop.
  const m = Math.min(mean, 10_000);
  const chunks = Math.ceil(m / POISSON_CHUNK);
  const part = m / chunks;
  const limit = Math.exp(-part);
  let k = 0;
  for (let c = 0; c < chunks; c++) {
    let p = rand();
    while (p > limit) {
      k += 1;
      p *= rand();
    }
  }
  return k;
}

/**
 * A risk event as the simulation takes it: the saved `RiskEvent`, plus a flag only generated
 * care-pattern events carry (never saved). `startsDuringYear` (chance events): the care starts in
 * a month spread evenly over the year, so its monthly fills (`*PerMonth` fields) count only for
 * the months left: 12 down to 1 fills of a monthly drug, 6.5 on average. Other care in the event
 * counts in full.
 */
export interface SimRiskEvent extends RiskEvent {
  startsDuringYear?: boolean;
}

/** Usage fields counted per month (a year is 12 of them). */
const PER_MONTH_KEYS: readonly (keyof PersonUsage)[] = ['genericRxPerMonth', 'preferredRxPerMonth', 'nonPreferredRxPerMonth', 'specialtyRxPerMonth'];

/** An event's usage with its monthly fills cut to the `months` left in the year (`startsDuringYear`). */
export function partYearUsage(usage: Partial<PersonUsage>, months: number): Partial<PersonUsage> {
  const out: Partial<PersonUsage> = { ...usage };
  for (const key of PER_MONTH_KEYS) {
    const v = out[key];
    if (typeof v === 'number') (out[key] as number) = (v * months) / 12;
  }
  return out;
}

/**
 * Add one risk event's care, `times` times, to a simulated year. Hospital stays keep their own
 * length (`addStays`: the in-memory per-stay list, the average in `hospitalDaysPerStay`), so a
 * short random stay is priced as short next to a long planned one, whatever the key order of the
 * event's usage. Exported for tests.
 */
export function addUsage(target: CalcUsage, usage: Partial<PersonUsage>, times: number): void {
  addStays(target, usage, times);
  for (const [key, value] of Object.entries(usage) as [keyof PersonUsage, PersonUsage[keyof PersonUsage]][]) {
    if (typeof value !== 'number' || key === 'pregnancy' || key === 'hospitalDaysPerStay' || key === 'hospitalStays') continue;
    (target[key] as number) += value * times;
  }
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

/**
 * Simulate many possible years. Each year starts from the planned care in `people`, then
 * rolls every risk event independently. Every plan is priced on the same simulated year,
 * so the comparison between them is like-for-like. Costs are after tax when tax savings are
 * enabled. Works for any number of plans; ties go to the plan listed first.
 */
export function simulate(
  plans: readonly PlanDoc[],
  people: readonly SimPerson[],
  risks: readonly SimRiskEvent[],
  prices: PriceAssumptions,
  options: CalcOptions,
  tax: TaxOptions,
  runs = 5000,
  slices = 20,
  seed = 20270101,
  planYear?: number
): SimulationResult {
  const rand = mulberry32(seed);
  // The employer HSA minimum and your contribution come from the tax options when the caller did
  // not put them in the calculation options.
  if (!options.hsa) options = { ...options, hsa: { hsaChoice: tax.hsaChoice, hsaContribution: tax.hsaContribution, employerHsaMinPerPaycheck: tax.employerHsaMinPerPaycheck, onMedicare: tax.onMedicare, planYear } };
  const planIds = plans.map((p) => p.id);
  const indexOf = new Map(people.map((p, i) => [p.id, i]));
  const active = risks
    .filter((r) => indexOf.has(r.personId) && r.value > 0)
    .map((r) => ({ risk: r, index: indexOf.get(r.personId)! }));
  const costs: number[][] = plans.map(() => []);
  const wins: number[] = plans.map(() => 0);
  const regret: number[] = plans.map(() => 0);
  const billed: number[] = [];

  for (let run = 0; run < runs; run++) {
    const year = people.map((p) => ({ name: p.name, usage: { ...p.usage } }));
    for (const { risk, index } of active) {
      if (risk.kind === 'chance') {
        const u = rand();
        const p = risk.value / 100;
        if (u >= p) continue;
        if (risk.startsDuringYear) {
          // Given that it happened, u / p is uniform on [0, 1): the start month (1-12) comes from
          // it without another random number, so every other draw of the year is unchanged.
          const startMonth = Math.min(12, Math.floor((u / p) * 12) + 1);
          addUsage(year[index].usage, partYearUsage(risk.usage, 13 - startMonth), 1);
        } else {
          addUsage(year[index].usage, risk.usage, 1);
        }
      } else {
        const times = poisson(risk.value, rand);
        if (times > 0) addUsage(year[index].usage, risk.usage, times);
      }
    }

    let best = 0;
    let bestCost = Infinity;
    plans.forEach((plan, i) => {
      const result = calculatePlanCost(plan, year, prices, options);
      const cost = applyTaxes(plan, result, tax, planYear).afterTaxNetCost;
      costs[i].push(cost);
      if (cost < bestCost) {
        bestCost = cost;
        best = i;
      }
      if (i === 0) {
        billed.push(result.people.reduce((sum, p) => sum + p.items.reduce((s, it) => s + it.allowedTotal, 0), 0));
      }
    });
    if (plans.length > 0) {
      wins[best] += 1;
      plans.forEach((_, i) => (regret[i] += costs[i][run] - bestCost));
    }
  }

  const stats: Record<string, PlanStats> = {};
  plans.forEach((plan, i) => {
    const sorted = [...costs[i]].sort((a, b) => a - b);
    stats[plan.id] = {
      winShare: wins[i] / runs,
      mean: sorted.reduce((a, b) => a + b, 0) / runs,
      p10: percentile(sorted, 0.1),
      p50: percentile(sorted, 0.5),
      p90: percentile(sorted, 0.9),
      p99: percentile(sorted, 0.99),
      min: sorted[0],
      max: sorted[sorted.length - 1],
      meanRegret: regret[i] / runs,
    };
  });

  // Healthiest -> worst year, by what the care would cost before insurance.
  const curve: CurvePoint[] = [];
  if (plans.length > 0) {
    const order = billed.map((_, i) => i).sort((a, b) => billed[a] - billed[b]);
    for (let s = 0; s < slices; s++) {
      const from = Math.floor((s * runs) / slices);
      const to = Math.floor(((s + 1) * runs) / slices);
      const count = Math.max(1, to - from);
      const point: CurvePoint = {
        percentile: ((s + 0.5) * 100) / slices,
        billed: 0,
        costs: Object.fromEntries(planIds.map((id) => [id, 0])),
      };
      for (let i = from; i < to; i++) {
        const run = order[i];
        point.billed += billed[run] / count;
        plans.forEach((plan, p) => (point.costs[plan.id] += costs[p][run] / count));
      }
      curve.push(point);
    }
  }

  return { runs, planIds, stats, curve, medianBilled: percentile([...billed].sort((a, b) => a - b), 0.5) };
}
