// Registry of the bundled medical-trend tables, one file per CMS National Health Expenditure
// projections release (data/trend/<release>.json, written by data/research/scripts/trend.py from
// tables a maintainer downloaded by hand; see docs/DATA_REFRESH.md). Keyed by release year.
//
// To add a release: drop `<release>.json` in this folder, add one import line below and one entry
// to TREND_TABLES. `trendTableFor` picks the right release for a plan year.

import type { TrendTable } from '../../lib/trend';
import r2026 from './2026.json';

/** Every bundled release, keyed by release (publication) year. */
export const TREND_TABLES: Readonly<Record<number, TrendTable>> = {
  2026: r2026 as unknown as TrendTable,
};

/** Release years with a bundled file, ascending. */
export const TREND_RELEASES: readonly number[] = Object.keys(TREND_TABLES)
  .map(Number)
  .sort((a, b) => a - b);

/**
 * The release for a plan year: the release of that year exactly, else the latest earlier release,
 * else (plan year earlier than every release) the earliest. Undefined only with nothing bundled.
 */
export function trendTableFor(planYear?: number): TrendTable | undefined {
  if (TREND_RELEASES.length === 0) return undefined;
  const year = planYear !== undefined && Number.isFinite(planYear) ? Math.round(planYear) : TREND_RELEASES[TREND_RELEASES.length - 1];
  const earlier = TREND_RELEASES.filter((y) => y <= year);
  return TREND_TABLES[earlier.length ? earlier[earlier.length - 1] : TREND_RELEASES[0]];
}
