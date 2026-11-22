// Registry of the bundled year-profile tables, one file per survey data year
// (data/profiles/<year>.json, written by data/research/scripts/build_profiles.py from MEPS files a
// maintainer downloaded by hand; see docs/DATA_REFRESH.md). The population estimate replays these.
//
// To add a year: drop `<year>.json` in this folder, add one import line below and one entry to
// PROFILE_TABLES. `profileTableFor` picks the right file for a plan year.

import type { ProfileTable } from '../../lib/surveyTables';
import { pickYear } from '../../lib/surveyTables';
import y2024 from './2024.json';

/** Every bundled profile table, keyed by survey data year. */
export const PROFILE_TABLES: Readonly<Record<number, ProfileTable>> = {
  2024: y2024 as unknown as ProfileTable,
};

/** Data years with a bundled file, ascending. */
export const PROFILE_TABLE_YEARS: readonly number[] = Object.keys(PROFILE_TABLES)
  .map(Number)
  .sort((a, b) => a - b);

/** The newest table at or before the plan year (else the earliest). */
export function profileTableFor(planYear?: number): ProfileTable {
  return PROFILE_TABLES[pickYear(PROFILE_TABLE_YEARS, planYear)];
}
