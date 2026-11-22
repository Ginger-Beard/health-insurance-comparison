// Plain-language verdict for the top of the results. Pure: numbers in, sentences out.
//
// Leads with the simulation (average simulated year), because a "planned care only" total
// leaves out everything that might happen. The simulation runs at two price levels (typical and
// high bills); the verdict leads with the level shown and adds one robustness sentence about the
// other level. Sentences are only produced when the numbers
// support them; anything else is omitted rather than hedged.

export interface VerdictPlan {
  id: string;
  /** Short display name, e.g. "HSA Saver". */
  name: string;
  hsaEligible: boolean;
  /** Simulated figures (after tax when tax savings are on). */
  mean: number;
  p50: number;
  p90: number;
  /** Share of simulated years (0-1) in which this plan was cheapest. */
  winShare: number;
}

export type VerdictLevel = 'typical' | 'high';

export interface VerdictInput {
  /** Simulated figures at the level shown (default 'typical'). */
  plans: VerdictPlan[];
  level?: VerdictLevel;
  /** The same plans' average simulated year at the other price level (same simulated years). */
  other?: { level: VerdictLevel; plans: { id: string; name: string; mean: number }[] };
  runs: number;
  /** Tax settings needed for the HSA sentence; omit to skip it. */
  hsa?: {
    /** Your own yearly HSA contribution as entered. */
    contribution: number;
    /** Effective rate (0-1) saved on each HSA dollar for the leading plan (saving / contribution). */
    rate: number;
  };
}

export interface Verdict {
  /** Plan id of the leader (lowest average simulated year), or null with no plans. */
  leaderId: string | null;
  /** True when the top two are close enough to call a tie. */
  tie: boolean;
  headline: string;
  /** Supporting sentences, most important first. */
  details: string[];
  /** "What would change it" sentences (0-2). */
  flips: string[];
  /** One sentence on whether the answer holds at the other price level; null when not given or under two plans. */
  robustness: string | null;
}

const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
/** Rounded to the nearest $10 below $1,000 and to the nearest $50 above, for prose. */
const about = (n: number) => money(n < 1000 ? Math.round(n / 10) * 10 : Math.round(n / 50) * 50);
const pct = (share: number) => {
  const v = share * 100;
  if (v > 0 && v < 1) return 'less than 1%';
  if (v > 99 && v < 100) return 'more than 99%';
  return `${Math.round(v)}%`;
};

/** Two plans whose averages differ by less than this are a tie: max($100, 1% of the lower one). */
export function tieThreshold(lowerMean: number): number {
  return Math.max(100, Math.abs(lowerMean) * 0.01);
}

export function buildVerdict(input: VerdictInput): Verdict {
  const plans = [...input.plans].sort((a, b) => a.mean - b.mean);
  if (plans.length === 0) return { leaderId: null, tie: false, headline: 'Add a plan to see an estimate.', details: [], flips: [], robustness: null };
  const lead = plans[0];
  if (plans.length === 1) {
    return {
      leaderId: lead.id,
      tie: false,
      headline: `${lead.name} would cost about ${about(lead.mean)} in an average year.`,
      details: ['Only one plan is loaded; add another to compare.'],
      flips: [],
      robustness: null,
    };
  }

  const next = plans[1];
  const gap = next.mean - lead.mean;
  const tie = gap < tieThreshold(lead.mean);
  const details: string[] = [];
  const flips: string[] = [];

  const headline = tie
    ? `${lead.name} and ${next.name} are effectively tied: about ${about(lead.mean)} and ${about(next.mean)} in an average year.`
    : `${lead.name} is likely to cost the least: about ${about(lead.mean)} in an average year, ${about(gap)} less than ${next.name}.`;

  // How often it wins, and whether another plan wins more often.
  const mostOften = [...plans].sort((a, b) => b.winShare - a.winShare)[0];
  const runs = input.runs.toLocaleString('en-US');
  if (mostOften.id === lead.id) {
    details.push(
      lead.winShare >= 0.995
        ? `It was the cheapest plan in every one of ${runs} simulated years.`
        : `It was the cheapest plan in ${pct(lead.winShare)} of ${runs} simulated years.`
    );
  } else {
    details.push(
      `${mostOften.name} was cheapest more often (${pct(mostOften.winShare)} of ${runs} simulated years against ${pct(lead.winShare)}), but its expensive years cost more, so it loses on average.`
    );
  }

  // Bad year: a different plan is cheaper in the 1-in-10 year.
  const safest = [...plans].sort((a, b) => a.p90 - b.p90)[0];
  if (safest.id !== lead.id && lead.p90 - safest.p90 >= tieThreshold(safest.p90)) {
    flips.push(`In a bad year (1 in 10), ${safest.name} would cost less: about ${about(safest.p90)} against ${about(lead.p90)}.`);
  }

  // HSA: the leader's lead depends on the tax saved on your own HSA money.
  if (!tie && input.hsa && lead.hsaEligible && !next.hsaEligible && input.hsa.contribution > 0 && input.hsa.rate > 0) {
    const threshold = input.hsa.contribution - gap / input.hsa.rate;
    if (threshold > 0) {
      flips.push(`If you put less than ${about(threshold)} a year into the HSA, ${next.name} would come out ahead.`);
    }
  }

  return { leaderId: lead.id, tie, headline, details, flips: flips.slice(0, 2), robustness: robustnessSentence(lead.id, input.other) };
}

/**
 * "The answer is the same if your bills run high." or "If your bills run high, X comes out ahead
 * by about $Y." (worded for typical bills when the high level is shown). A different leader whose
 * lead is within the tie threshold counts as the same answer.
 */
export function robustnessSentence(leaderId: string, other: VerdictInput['other']): string | null {
  if (!other || other.plans.length < 2) return null;
  const sorted = [...other.plans].sort((a, b) => a.mean - b.mean);
  const top = sorted[0];
  const cond = other.level === 'high' ? 'if your bills run high' : 'with typical bills';
  const condCap = other.level === 'high' ? 'If your bills run high' : 'With typical bills';
  const mine = sorted.find((p) => p.id === leaderId);
  const gap = mine ? mine.mean - top.mean : 0;
  if (top.id === leaderId || !mine || gap < tieThreshold(top.mean)) return `The answer is the same ${cond}.`;
  return `${condCap}, ${top.name} comes out ahead by about ${about(gap)}.`;
}

// ---------------------------------------------------------------------------
// Population estimate: the verdict in terms of households like yours
// ---------------------------------------------------------------------------

export interface PopulationVerdictInput {
  /** Simulated figures per plan (after tax when tax savings are on). */
  plans: VerdictPlan[];
  runs: number;
  /** Cheapest plan id in each equal slice of simulated households, lightest to heaviest. */
  cheapestBySlice: string[];
  hsa?: VerdictInput['hsa'];
}

export interface Crossover {
  /** The plan that comes out ahead in that part of the range. */
  planId: string;
  /** 'top': households above the cut; 'bottom': below it. */
  side: 'top' | 'bottom';
  /** Share of households (0-100) on that side, as sliced. */
  share: number;
}

/** "roughly the top X%": nearest 5 from 10 up, nearest 1 below (at least 1). */
export function roundShare(share: number): number {
  return share >= 10 ? Math.round(share / 5) * 5 : Math.max(1, Math.round(share));
}

function mode(ids: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  let best = ids[0];
  counts.forEach((n, id) => {
    if (n > (counts.get(best) ?? 0)) best = id;
  });
  return best;
}

/**
 * Where another plan takes over from `planId` along the households ordered by spending: the
 * largest run of slices at the heavy end (else the light end) in which `planId` is never the
 * cheapest. Null when `planId` is cheapest at both ends or never cheapest.
 */
export function crossoverFor(planId: string, cheapest: readonly string[]): Crossover | null {
  const n = cheapest.length;
  if (n === 0 || !cheapest.includes(planId)) return null;
  if (cheapest[n - 1] !== planId) {
    let k = n;
    while (k > 0 && cheapest[k - 1] !== planId) k--;
    return { planId: mode(cheapest.slice(k)), side: 'top', share: ((n - k) * 100) / n };
  }
  if (cheapest[0] !== planId) {
    let k = 0;
    while (k < n && cheapest[k] !== planId) k++;
    return { planId: mode(cheapest.slice(0, k)), side: 'bottom', share: (k * 100) / n };
  }
  return null;
}

/**
 * The population verdict: "{Plan} is cheapest for about N% of households like yours. {Other}
 * comes out ahead if your care lands in roughly the top X%." plus the bad-year and HSA lines when
 * the numbers support them. The plan named first is the one cheapest most often when it also has
 * the lowest average; otherwise the headline says both.
 */
export function buildPopulationVerdict(input: PopulationVerdictInput): Verdict {
  const plans = [...input.plans].sort((a, b) => a.mean - b.mean);
  if (plans.length === 0) return { leaderId: null, tie: false, headline: 'Add a plan to see an estimate.', details: [], flips: [], robustness: null };
  const lead = plans[0];
  if (plans.length === 1) {
    return {
      leaderId: lead.id,
      tie: false,
      headline: `${lead.name} would cost about ${about(lead.mean)} in an average year for households like yours.`,
      details: ['Only one plan is loaded; add another to compare.'],
      flips: [],
      robustness: null,
    };
  }
  const next = plans[1];
  const gap = next.mean - lead.mean;
  const tie = gap < tieThreshold(lead.mean);
  const name = (id: string) => input.plans.find((p) => p.id === id)?.name ?? id;
  const mostOften = [...plans].sort((a, b) => b.winShare - a.winShare)[0];
  const details: string[] = [];
  const flips: string[] = [];
  let headline: string;
  let named: VerdictPlan;

  if (tie) {
    named = mostOften.id === next.id ? next : lead;
    const other = named.id === lead.id ? next : lead;
    headline = `${named.name} and ${other.name} are effectively tied for households like yours: about ${about(named.mean)} and ${about(other.mean)} in an average year.`;
    details.push(`${named.name} is cheapest for about ${pct(named.winShare)} of households like yours, ${other.name} for about ${pct(other.winShare)}.`);
  } else if (mostOften.id === lead.id) {
    named = lead;
    headline = lead.winShare >= 0.995 ? `${lead.name} is cheapest for virtually every household like yours.` : `${lead.name} is cheapest for about ${pct(lead.winShare)} of households like yours.`;
    details.push(`Its average year is about ${about(lead.mean)}, ${about(gap)} less than ${next.name}.`);
  } else {
    named = mostOften;
    headline = `${mostOften.name} is cheapest for about ${pct(mostOften.winShare)} of households like yours, but ${lead.name} costs less on average.`;
    details.push(`Average year: ${lead.name} about ${about(lead.mean)}, ${mostOften.name} about ${about(mostOften.mean)}, because ${mostOften.name}’s heavy years cost more.`);
  }

  const cross = crossoverFor(named.id, input.cheapestBySlice);
  if (cross && cross.planId !== named.id) {
    const x = roundShare(cross.share);
    details.unshift(
      x >= 100
        ? `${name(cross.planId)} comes out ahead in most of the range.`
        : `${name(cross.planId)} comes out ahead if your care lands in roughly the ${cross.side} ${x}%.`
    );
  }

  // Bad year: a different plan is cheaper in the 1-in-10 year.
  const safest = [...plans].sort((a, b) => a.p90 - b.p90)[0];
  if (safest.id !== lead.id && lead.p90 - safest.p90 >= tieThreshold(safest.p90)) {
    flips.push(`In a bad year (1 in 10), ${safest.name} would cost less: about ${about(safest.p90)} against ${about(lead.p90)}.`);
  }
  // HSA: the leader's lead depends on the tax saved on your own HSA money.
  if (!tie && input.hsa && lead.hsaEligible && !next.hsaEligible && input.hsa.contribution > 0 && input.hsa.rate > 0) {
    const threshold = input.hsa.contribution - gap / input.hsa.rate;
    if (threshold > 0) flips.push(`If you put less than ${about(threshold)} a year into the HSA, ${next.name} would come out ahead.`);
  }
  return { leaderId: lead.id, tie, headline, details, flips: flips.slice(0, 2), robustness: null };
}
