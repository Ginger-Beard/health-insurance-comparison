// How current the bundled tax data is for a plan year. Pure and offline: it only reads the bundled
// files and compares dates. Used by the Tax panel footer and the "About this estimate" section.

import { taxDataFor } from '../data/tax';
import { trendTableFor } from '../data/trend';
import { headOfHouseholdUnconfirmed } from './tax';

/** Whole months from `from` to `to` (calendar months, day of month considered). */
function monthsBetween(from: Date, to: Date): number {
  let m = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + (to.getUTCMonth() - from.getUTCMonth());
  if (to.getUTCDate() < from.getUTCDate()) m -= 1;
  return m;
}

/**
 * Plain-English notices about the tax data used for `planYear`, one per issue, most important first.
 * `today` is injectable for tests (default: now). Returns an empty list when nothing is stale.
 */
export function dataFreshness(planYear: number, today: Date | string = new Date()): string[] {
  const now = typeof today === 'string' ? new Date(today) : today;
  const { data, exact, usedYear } = taxDataFor(planYear);
  const out: string[] = [];

  if (!exact) out.push(`Using ${usedYear} tax figures for a ${planYear} plan year.`);

  const states = Object.values(data.states);
  const older = states.filter((s) => s.year < data.federal.year).length;
  // A head-of-household fallback not confirmed (lib/tax.ts) counts too: those figures are unconfirmed for some filers.
  const unconfirmed = states.filter((s) => Object.values(s.confidence).includes('unconfirmed') || headOfHouseholdUnconfirmed(s, 'headOfHousehold').length > 0).length;
  if (unconfirmed > 0) {
    out.push(
      `${unconfirmed} of ${states.length} state entries include figures not confirmed from the state's own publication (the tax step labels them when you pick that state).`
    );
  }
  if (older > 0) {
    out.push(
      `${older} of ${states.length} state entries are from an earlier year than the ${data.federal.year} federal figures (newer schedules were not published when the data was gathered).`
    );
  }

  const asOf = new Date(`${data.asOf}T00:00:00Z`);
  if (Number.isFinite(asOf.getTime()) && Number.isFinite(now.getTime()) && monthsBetween(asOf, now) >= 12) {
    const months = monthsBetween(asOf, now);
    out.push(`The tax data was gathered on ${data.asOf}, about ${months} months ago, and may be out of date.`);
  }
  return out;
}

/**
 * The notices a user needs, in plain words: the plan year falling back to another year's figures,
 * your state's figures being from an earlier year, and the data's age. Counts of state entries
 * (maintainer information) are left out. `state`: the chosen state code, or null.
 */
export function userFreshness(planYear: number, state: string | null = null, today: Date | string = new Date()): string[] {
  const now = typeof today === 'string' ? new Date(today) : today;
  const { data, exact, usedYear } = taxDataFor(planYear);
  const out: string[] = [];
  if (!exact) out.push(`Using ${usedYear} tax figures for a ${planYear} plan year.`);
  const entry = state ? data.states[state] : undefined;
  if (entry && entry.year < data.federal.year) out.push(`${entry.name ?? state}’s figures are from ${entry.year}, the newest the state had published.`);
  const asOf = new Date(`${data.asOf}T00:00:00Z`);
  if (Number.isFinite(asOf.getTime()) && Number.isFinite(now.getTime()) && monthsBetween(asOf, now) >= 12) {
    out.push(`The tax figures were gathered about ${monthsBetween(asOf, now)} months ago and may be out of date.`);
  }
  return out;
}

/** The notices as one line for the "About this estimate" section. */
export function freshnessLine(planYear: number, today: Date | string = new Date()): string {
  const notices = dataFreshness(planYear, today);
  return notices.length ? `Tax data: ${notices.join(' ')}` : 'Tax data: current for this plan year.';
}


/**
 * Notices about the medical-trend table used for `planYear` (data/trend/<release>.json): the plan
 * year being past the release's last projected year (its last level is held), and the release
 * being 18 months or more old (CMS publishes new projections each year, usually in June).
 * Empty when there is nothing to say.
 */
export function trendFreshness(planYear: number, today: Date | string = new Date()): string[] {
  const now = typeof today === 'string' ? new Date(today) : today;
  const t = trendTableFor(planYear);
  if (!t) return [];
  const out: string[] = [];
  if (Math.round(planYear) > t.lastProjectedYear) {
    out.push(`The ${t.release} CMS projections end in ${t.lastProjectedYear}, so medical costs are held at ${t.lastProjectedYear} levels for a ${planYear} plan year.`);
  }
  const released = new Date(`${t.released}-01T00:00:00Z`);
  if (Number.isFinite(released.getTime()) && Number.isFinite(now.getTime()) && monthsBetween(released, now) >= 18) {
    out.push(`The CMS projections used for medical cost growth were published in ${t.released}, about ${monthsBetween(released, now)} months ago; a newer release may be out.`);
  }
  return out;
}
