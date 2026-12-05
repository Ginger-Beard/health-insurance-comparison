// Plain-language verdict for the top of the results. Pure: numbers in, sentences out.
//
// Leads with the simulation (average simulated year), because a "planned care only" total
// leaves out everything that might happen. The simulation runs at two price levels (typical and
// high bills); the verdict leads with the level shown and adds one robustness sentence about the
// other level. Sentences are only produced when the numbers support them; anything else is
// omitted rather than hedged.
//
// Precision: the simulation's own noise is small, but the estimate's structural error (assumed
// prices, survey years standing in for yours, plan rules simplified) is roughly ESTIMATE_MARGIN a
// year. So: a gap under the tie threshold is a tie; a gap under the margin is "slightly ahead ...
// treat these two as close"; dollar figures in sentences are rounded to the nearest $100 (exact
// plan rules such as an employer's HSA minimum are quoted exactly) and shares are said as "about
// N in 10" or rounded percentages.
import { missingInputsSentence } from './planInputs';
import type { MissingInput } from './planInputs';

/**
 * Structural modelling error of this estimate, in dollars a year: roughly ±$500 (prices assumed
 * from a survey, other people's years standing in for yours, plan rules simplified). Two plans
 * whose averages differ by less than this are reported as close, not as a clear winner.
 */
export const ESTIMATE_MARGIN = 500;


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
  /** Whether the plan pays for non-emergency out-of-network care (for the network note); omit to leave the plan out of it. */
  hasOutOfNetworkCoverage?: boolean;
  /**
   * HSA plans whose employer money depends on the employer's minimum own contribution: the
   * employer's HSA money for the tier as offered (credited only at or above `hsa.minimum`).
   */
  employerHsa?: number;
}

export type VerdictLevel = 'typical' | 'high';

export interface VerdictHsa {
  /** Your own yearly HSA contribution as priced. */
  contribution: number;
  /** Effective rate (0-1) saved on each HSA dollar for the leading plan (saving / contribution). */
  rate: number;
  /** The employer's required own contribution, when it sets one. */
  minimum?: { perPaycheck: number; annual: number };
}

export interface VerdictInput {
  /** Simulated figures at the level shown (default 'typical'). */
  plans: VerdictPlan[];
  level?: VerdictLevel;
  /** The same plans' average simulated year at the other price level (same simulated years). */
  other?: { level: VerdictLevel; plans: { id: string; name: string; mean: number }[] };
  runs: number;
  /** Tax settings needed for the HSA sentence; omit to skip it. */
  hsa?: VerdictHsa;
  /** Names of plans whose premium for the tier has not been entered (see `plansMissingPremium`). Non-empty: no verdict. */
  missingPremiums?: string[];
  /** Every plan with inputs still to enter (premium, deductible, out-of-pocket maximum; see `missingInputsFor`). Non-empty: no verdict. */
  missingInputs?: MissingInput[];
}

/** 'tie': gap under the tie threshold; 'close': under ESTIMATE_MARGIN; 'clear': otherwise. */
export type Closeness = 'tie' | 'close' | 'clear';

export interface Verdict {
  /** 'incomplete': inputs are missing (see `missingPremiums`); no plan is ranked. */
  status: 'ok' | 'incomplete';
  /** Plans named in an incomplete verdict for a missing premium (empty when ok). */
  missingPremiums: string[];
  /** Every plan with inputs still to enter, and which (empty when ok). */
  missingInputs: MissingInput[];
  /** Plan id of the leader (lowest average simulated year), or null with no plans or incomplete inputs. */
  leaderId: string | null;
  /** True when the top two are close enough to call a tie. */
  tie: boolean;
  /** How far apart the top two are (with fewer than two plans: 'clear'). */
  closeness: Closeness;
  headline: string;
  /** Supporting sentences, most important first. */
  details: string[];
  /** "What would change it" sentences (0-2). */
  flips: string[];
  /** One sentence on whether the answer holds at the other price level; null when not given or under two plans. */
  robustness: string | null;
  /** One sentence naming the plans with no out-of-network coverage when the plans compared differ on it; null otherwise. */
  networkNote: string | null;
}

const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
/** Exact amount with cents only when there are any ($20, $20.50). */
const exact = (n: number) =>
  Number.isInteger(Math.round(n * 100) / 100) ? money(n) : `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** Rounded to the nearest $100, for estimates in prose. */
export const about = (n: number) => money(Math.round(n / 100) * 100);

/** A share (0-1) in words: "virtually all", "more than 9 in 10", "about 6 in 10", "fewer than 1 in 20", "none". */
export function shareWords(share: number): string {
  if (!(share > 0)) return 'none';
  if (share >= 0.995) return 'virtually all';
  if (share > 0.95) return 'more than 9 in 10';
  if (share < 0.05) return 'fewer than 1 in 20';
  return `about ${Math.min(9, Math.max(1, Math.round(share * 10)))} in 10`;
}

/** Two plans whose averages differ by less than this are a tie: max($100, 1% of the lower one). */
export function tieThreshold(lowerMean: number): number {
  return Math.max(100, Math.abs(lowerMean) * 0.01);
}

/** How close two averages are (see `Closeness`). */
export function closenessOf(gap: number, lowerMean: number): Closeness {
  if (gap < tieThreshold(lowerMean)) return 'tie';
  if (gap < ESTIMATE_MARGIN) return 'close';
  return 'clear';
}

const MARGIN_CLAUSE = `within this estimate’s margin of roughly ±${money(ESTIMATE_MARGIN)}, so treat these two as close`;

function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * The verdict when inputs are missing: names the plans, ranks nothing. Only premiums missing:
 * "Enter the premium for A and B to compare the plans."; otherwise the general prompt naming each
 * plan and field (`missingInputsSentence`).
 */
export function incompleteVerdict(missingPremiums: readonly string[], missingInputs: readonly MissingInput[] = []): Verdict {
  const names = [...missingPremiums];
  const inputs = missingInputs.length ? [...missingInputs] : names.map((name) => ({ planId: name, name, fields: ['premium' as const] }));
  const premiumsOnly = inputs.every((i) => i.fields.length === 1 && i.fields[0] === 'premium');
  return {
    status: 'incomplete',
    missingPremiums: premiumsOnly ? inputs.map((i) => i.name) : names,
    missingInputs: inputs,
    leaderId: null,
    tie: false,
    closeness: 'clear',
    headline: premiumsOnly ? `Enter the premium for ${joinNames(inputs.map((i) => i.name))} to compare the plans.` : missingInputsSentence(inputs),
    details: [
      premiumsOnly
        ? `The plans are not ranked yet: a premium that has not been entered would count as $0.`
        : `The plans are not ranked yet: a figure that has not been entered would count as $0 and make that plan look cheaper than it is.`,
    ],
    flips: [],
    robustness: null,
    networkNote: null,
  };
}

function empty(): Verdict {
  return { status: 'ok', missingPremiums: [], missingInputs: [], leaderId: null, tie: false, closeness: 'clear', headline: 'Add a plan to see an estimate.', details: [], flips: [], robustness: null, networkNote: null };
}

/**
 * "{Plan} covers no out-of-network care except emergencies; check that your doctors are in its
 * network." for the plans without out-of-network coverage, when the plans compared differ on it.
 */
export function networkNote(plans: readonly Pick<VerdictPlan, 'name' | 'hasOutOfNetworkCoverage'>[]): string | null {
  const known = plans.filter((p) => typeof p.hasOutOfNetworkCoverage === 'boolean');
  const without = known.filter((p) => !p.hasOutOfNetworkCoverage).map((p) => p.name);
  if (without.length === 0 || without.length === known.length) return null;
  return without.length === 1
    ? `${without[0]} covers no out-of-network care except emergencies; check that your doctors are in its network.`
    : `${joinNames(without)} cover no out-of-network care except emergencies; check that your doctors are in their networks.`;
}

/** Each plan's average if your own HSA contribution were `target` instead of `hsa.contribution` (same simulated years). */
function meansAtContribution(plans: readonly VerdictPlan[], hsa: VerdictHsa, target: number): Map<string, number> {
  const min = hsa.minimum?.annual ?? 0;
  const credited = (own: number, e: number) => (min <= 0 || own + 0.005 >= min ? e : 0);
  const out = new Map<string, number>();
  for (const p of plans) {
    if (!p.hsaEligible) {
      out.set(p.id, p.mean);
      continue;
    }
    const e = p.employerHsa ?? 0;
    out.set(p.id, p.mean + (hsa.contribution - target) * hsa.rate + credited(hsa.contribution, e) - credited(target, e));
  }
  return out;
}

function cheapestOf(means: Map<string, number>, plans: readonly VerdictPlan[]): VerdictPlan {
  return [...plans].sort((a, b) => (means.get(a.id) ?? a.mean) - (means.get(b.id) ?? b.mean))[0];
}

/**
 * The HSA "what would change it" sentence (0 or 1): how far your own contribution can drop before
 * the leader changes, aware of the employer's minimum (below it the employer's HSA money is lost).
 *  - Lead is an HSA plan, runner-up is not: the linear threshold C - gap / rate. When an employer
 *    minimum M is met now and the threshold is at or below M, the cliff decides instead: if
 *    dropping just below M (losing the employer money) changes the leader, say so with M per
 *    paycheck and per year.
 *  - Your contribution is below the minimum now: if reaching it (gaining an HSA plan's employer
 *    money) changes the leader, say so.
 */
function hsaFlip(plans: readonly VerdictPlan[], lead: VerdictPlan, next: VerdictPlan, gap: number, hsa: VerdictHsa | undefined): string | null {
  if (!hsa) return null;
  const C = Math.max(0, hsa.contribution);
  const min = hsa.minimum && hsa.minimum.annual > 0 ? hsa.minimum : null;
  const minText = min ? `${exact(min.annual)} a year (${exact(min.perPaycheck)} a paycheck)` : '';
  if (min && C + 0.005 < min.annual) {
    const at = meansAtContribution(plans, hsa, min.annual);
    const winner = cheapestOf(at, plans);
    if (winner.id !== lead.id && winner.hsaEligible && (winner.employerHsa ?? 0) > 0) {
      return `If you put at least ${minText} into the HSA, you would get ${winner.name}’s ${exact(winner.employerHsa!)} employer HSA money and ${winner.name} would come out ahead.`;
    }
    return null;
  }
  if (!lead.hsaEligible || C <= 0) return null;
  const linear = !next.hsaEligible && hsa.rate > 0 ? C - gap / hsa.rate : -Infinity;
  if (min && (lead.employerHsa ?? 0) > 0 && linear <= min.annual) {
    const below = meansAtContribution(plans, hsa, Math.max(0, min.annual - 0.01));
    const winner = cheapestOf(below, plans);
    if (winner.id !== lead.id) {
      return `If you put less than ${minText} into the HSA, ${lead.name} loses its ${exact(lead.employerHsa!)} employer HSA money and ${winner.name} would come out ahead.`;
    }
    return null;
  }
  if (linear > 0) return `If you put less than ${about(linear)} a year into the HSA, ${next.name} would come out ahead.`;
  return null;
}

export function buildVerdict(input: VerdictInput): Verdict {
  if ((input.missingPremiums?.length ?? 0) > 0 || (input.missingInputs?.length ?? 0) > 0) return incompleteVerdict(input.missingPremiums ?? [], input.missingInputs ?? []);
  const plans = [...input.plans].sort((a, b) => a.mean - b.mean);
  if (plans.length === 0) return empty();
  const lead = plans[0];
  const network = networkNote(plans);
  if (plans.length === 1) {
    return {
      ...empty(),
      leaderId: lead.id,
      headline: `${lead.name} would cost about ${about(lead.mean)} in an average year.`,
      details: ['Only one plan is loaded; add another to compare.'],
    };
  }

  const next = plans[1];
  const gap = next.mean - lead.mean;
  const closeness = closenessOf(gap, lead.mean);
  const tie = closeness === 'tie';
  const details: string[] = [];
  const flips: string[] = [];

  const headline =
    closeness === 'tie'
      ? `${lead.name} and ${next.name} are effectively tied: about ${about(lead.mean)} and ${about(next.mean)} in an average year.`
      : closeness === 'close'
        ? `${lead.name} is slightly ahead of ${next.name}: about ${about(lead.mean)} in an average year, ${about(gap)} less, ${MARGIN_CLAUSE}.`
        : `${lead.name} is likely to cost the least: about ${about(lead.mean)} in an average year, ${about(gap)} less than ${next.name}.`;

  // How often it wins, and whether another plan wins more often.
  const mostOften = [...plans].sort((a, b) => b.winShare - a.winShare)[0];
  if (mostOften.id === lead.id) {
    details.push(`It was the cheapest plan in ${shareWords(lead.winShare)} simulated years.`);
  } else {
    details.push(
      `${mostOften.name} was cheapest more often (${shareWords(mostOften.winShare)} simulated years against ${shareWords(lead.winShare)}), but its expensive years cost more, so it loses on average.`
    );
  }

  // Bad year: a different plan is cheaper in the 1-in-10 year.
  const safest = [...plans].sort((a, b) => a.p90 - b.p90)[0];
  if (safest.id !== lead.id && lead.p90 - safest.p90 >= tieThreshold(safest.p90)) {
    flips.push(`In a bad year (1 in 10), ${safest.name} would cost less: about ${about(safest.p90)} against ${about(lead.p90)}.`);
  }

  // HSA: the leader's lead depends on the tax saved on your own HSA money and the employer's minimum.
  if (!tie) {
    const f = hsaFlip(plans, lead, next, gap, input.hsa);
    if (f) flips.push(f);
  }

  return {
    status: 'ok',
    missingPremiums: [], missingInputs: [],
    leaderId: lead.id,
    tie,
    closeness,
    headline,
    details,
    flips: flips.slice(0, 2),
    robustness: robustnessSentence(lead.id, input.other),
    networkNote: network,
  };
}

/**
 * "The answer is the same if your bills run high." or "If your bills run high, X comes out ahead
 * by about $Y." (worded for typical bills when the high level is shown; "slightly ahead" when the
 * gap is within ESTIMATE_MARGIN). A different leader whose lead is within the tie threshold counts
 * as the same answer.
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
  if (gap < ESTIMATE_MARGIN) return `${condCap}, ${top.name} comes out slightly ahead, by about ${about(gap)}, which is within this estimate’s margin.`;
  return `${condCap}, ${top.name} comes out ahead by about ${about(gap)}.`;
}

// ---------------------------------------------------------------------------
// Population estimate: the verdict in terms of households like yours
// ---------------------------------------------------------------------------

export interface PopulationVerdictInput {
  /** Simulated figures per plan (after tax when tax savings are on); `winShare` is the true share of households. */
  plans: VerdictPlan[];
  runs: number;
  /**
   * Per plan id, how many simulated households it was cheapest for in each third of the households
   * ordered by spending (`PopulationResult.winsByThird`). Omitted: no crossover sentences.
   */
  winsByThird?: Readonly<Record<string, readonly [number, number, number]>>;
  hsa?: VerdictHsa;
  /** Names of plans whose premium for the tier has not been entered. Non-empty: no verdict. */
  missingPremiums?: string[];
  /** Every plan with inputs still to enter. Non-empty: no verdict. */
  missingInputs?: MissingInput[];
}

/** Where along the households ordered by spending a plan's winning households mostly are. */
export type CrossoverPosition = 'lightest' | 'moderate' | 'heaviest' | 'lightestOrHeaviest' | 'lightToModerate' | 'moderateToHeavy' | 'spread';

export interface Crossover {
  /** The other plan that is cheapest for some households. */
  planId: string;
  /** Share of all simulated households (0-100) for whom that plan is cheapest: its win share. */
  share: number;
  /** Number of households it is cheapest for. */
  wins: number;
  /** Where its winning households mostly are (the thirds of the range holding at least 3/4 of them). */
  position: CrossoverPosition;
}

/** Plans cheapest for fewer than this share (percent) of households get no sentence. */
export const MIN_CROSSOVER_SHARE = 0.5;

/** "roughly the top X%": nearest 5 from 10 up, nearest 1 below (at least 1). */
export function roundShare(share: number): number {
  return share >= 10 ? Math.round(share / 5) * 5 : Math.max(1, Math.round(share));
}

const POSITION_BY_THIRDS: Record<string, CrossoverPosition> = {
  '0': 'lightest',
  '1': 'moderate',
  '2': 'heaviest',
  '0,2': 'lightestOrHeaviest',
  '0,1': 'lightToModerate',
  '1,2': 'moderateToHeavy',
  '0,1,2': 'spread',
};

export const CROSSOVER_WORDS: Record<CrossoverPosition, string> = {
  lightest: 'mostly those with the lightest care',
  moderate: 'mostly those with moderate care',
  heaviest: 'mostly those with the heaviest care',
  lightestOrHeaviest: 'mostly those with the lightest or the heaviest care',
  lightToModerate: 'mostly those with light to moderate care',
  moderateToHeavy: 'mostly those with moderate to heavy care',
  spread: 'spread across the range of care',
};

/** Where wins counted by thirds mostly lie: the fewest thirds (largest first) holding at least 3/4 of them. */
export function positionOf(thirds: readonly [number, number, number]): CrossoverPosition {
  const total = thirds[0] + thirds[1] + thirds[2];
  const order = [0, 1, 2].filter((t) => thirds[t] > 0).sort((a, b) => thirds[b] - thirds[a] || a - b);
  const chosen: number[] = [];
  let sum = 0;
  for (const t of order) {
    if (sum >= 0.75 * total) break;
    chosen.push(t);
    sum += thirds[t];
  }
  return POSITION_BY_THIRDS[chosen.sort((a, b) => a - b).join(',')] ?? 'spread';
}

/**
 * Every other plan that is cheapest for some simulated households, with its true share of
 * households (its win share, so the sentences add up with the headline's share for `planId`) and
 * where its winning households mostly are. Largest share first; plans under MIN_CROSSOVER_SHARE are
 * left out; empty when `planId` is cheapest for (virtually) every household.
 */
export function crossoversFor(planId: string, winsByThird: Readonly<Record<string, readonly [number, number, number]>>): Crossover[] {
  const all = Object.values(winsByThird).reduce((s, t) => s + t[0] + t[1] + t[2], 0);
  if (!(all > 0)) return [];
  const out: Crossover[] = [];
  for (const [id, t] of Object.entries(winsByThird)) {
    if (id === planId) continue;
    const wins = t[0] + t[1] + t[2];
    const share = (wins * 100) / all;
    if (wins === 0 || share < MIN_CROSSOVER_SHARE) continue;
    out.push({ planId: id, share, wins, position: positionOf(t) });
  }
  return out.sort((a, b) => b.wins - a.wins || a.planId.localeCompare(b.planId));
}

/** The other plan cheapest for the most households, or null when `planId` is cheapest for (virtually) all. */
export function crossoverFor(planId: string, winsByThird: Readonly<Record<string, readonly [number, number, number]>>): Crossover | null {
  return crossoversFor(planId, winsByThird)[0] ?? null;
}

/** "{Other} comes out ahead for about 40% of households like yours, mostly those with moderate care." (its true share of households) */
export function crossoverSentence(otherName: string, c: Pick<Crossover, 'share' | 'position'>): string {
  const x = roundShare(c.share);
  if (x >= 100) return `${otherName} comes out ahead for virtually every household like yours.`;
  return `${otherName} comes out ahead for about ${x}% of households like yours, ${CROSSOVER_WORDS[c.position]}.`;
}

/**
 * The population verdict: "{Plan} is cheapest for about N in 10 households like yours. {Other}
 * comes out ahead for about X% of households like yours, mostly those with ... care." plus the
 * bad-year and HSA lines when the numbers support them. The plan named first is the one cheapest
 * most often when it also has the lowest average; otherwise the headline says both.
 */
export function buildPopulationVerdict(input: PopulationVerdictInput): Verdict {
  if ((input.missingPremiums?.length ?? 0) > 0 || (input.missingInputs?.length ?? 0) > 0) return incompleteVerdict(input.missingPremiums ?? [], input.missingInputs ?? []);
  const plans = [...input.plans].sort((a, b) => a.mean - b.mean);
  if (plans.length === 0) return empty();
  const lead = plans[0];
  const network = networkNote(plans);
  if (plans.length === 1) {
    return {
      ...empty(),
      leaderId: lead.id,
      headline: `${lead.name} would cost about ${about(lead.mean)} in an average year for households like yours.`,
      details: ['Only one plan is loaded; add another to compare.'],
    };
  }
  const next = plans[1];
  const gap = next.mean - lead.mean;
  const closeness = closenessOf(gap, lead.mean);
  const tie = closeness === 'tie';
  const name = (id: string) => input.plans.find((p) => p.id === id)?.name ?? id;
  const mostOften = [...plans].sort((a, b) => b.winShare - a.winShare)[0];
  const details: string[] = [];
  const flips: string[] = [];
  let headline: string;
  let named: VerdictPlan;

  if (closeness === 'tie') {
    named = mostOften.id === next.id ? next : lead;
    const other = named.id === lead.id ? next : lead;
    headline = `${named.name} and ${other.name} are effectively tied for households like yours: about ${about(named.mean)} and ${about(other.mean)} in an average year.`;
    details.push(`${named.name} is cheapest for ${shareWords(named.winShare)} households like yours, ${other.name} for ${shareWords(other.winShare)}.`);
  } else if (closeness === 'close') {
    named = lead;
    headline = `${lead.name} is slightly ahead of ${next.name} for households like yours: about ${about(gap)} a year less on average, ${MARGIN_CLAUSE}.`;
    details.push(`${lead.name} is cheapest for ${shareWords(lead.winShare)} households like yours, ${next.name} for ${shareWords(next.winShare)}.`);
  } else if (mostOften.id === lead.id) {
    named = lead;
    headline = lead.winShare >= 0.995 ? `${lead.name} is cheapest for virtually every household like yours.` : `${lead.name} is cheapest for ${shareWords(lead.winShare)} households like yours.`;
    details.push(`Its average year is about ${about(lead.mean)}, ${about(gap)} less than ${next.name}.`);
  } else {
    named = mostOften;
    headline = `${mostOften.name} is cheapest for ${shareWords(mostOften.winShare)} households like yours, but ${lead.name} costs less on average.`;
    details.push(`Average year: ${lead.name} about ${about(lead.mean)}, ${mostOften.name} about ${about(mostOften.mean)}, because ${mostOften.name}’s heavy years cost more.`);
  }

  // Where along the range other plans come out ahead (ends and middle), largest share first.
  const crossings = input.winsByThird ? crossoversFor(named.id, input.winsByThird).slice(0, 2) : [];
  details.unshift(...crossings.map((c) => crossoverSentence(name(c.planId), c)));

  // Bad year: a different plan is cheaper in the 1-in-10 year.
  const safest = [...plans].sort((a, b) => a.p90 - b.p90)[0];
  if (safest.id !== lead.id && lead.p90 - safest.p90 >= tieThreshold(safest.p90)) {
    flips.push(`In a bad year (1 in 10), ${safest.name} would cost less: about ${about(safest.p90)} against ${about(lead.p90)}.`);
  }
  // HSA: the leader's lead depends on the tax saved on your own HSA money and the employer's minimum.
  if (!tie) {
    const f = hsaFlip(plans, lead, next, gap, input.hsa);
    if (f) flips.push(f);
  }
  return { status: 'ok', missingPremiums: [], missingInputs: [], leaderId: lead.id, tie, closeness, headline, details, flips: flips.slice(0, 2), robustness: null, networkNote: network };
}
