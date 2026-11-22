// How current the bundled tax data is for a plan year. Pure and offline: it only reads the bundled
// files and compares dates. Used by the Tax panel footer and the "About this estimate" section.

import { taxDataFor } from '../data/tax';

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
  const unconfirmed = states.filter((s) => Object.values(s.confidence).includes('unconfirmed')).length;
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

/** The notices as one line for the "About this estimate" section. */
export function freshnessLine(planYear: number, today: Date | string = new Date()): string {
  const notices = dataFreshness(planYear, today);
  return notices.length ? `Tax data: ${notices.join(' ')}` : 'Tax data: current for this plan year.';
}

