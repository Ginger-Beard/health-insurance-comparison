// Registry of the bundled survey utilization tables, one file per survey data year
// (data/utilization/<year>.json, written by data/research/scripts/export_tables.py from MEPS
// files a maintainer downloaded by hand; see docs/DATA_REFRESH.md).
//
// To add a year: drop `<year>.json` in this folder, add one import line below and one entry to
// UTILIZATION_TABLES.

import type { UtilizationTable } from '../../lib/surveyTables';
import { pickYear } from '../../lib/surveyTables';
import y2024 from './2024.json';

/** Every bundled utilization table, keyed by survey data year. */
export const UTILIZATION_TABLES: Readonly<Record<number, UtilizationTable>> = {
  2024: y2024 as unknown as UtilizationTable,
};

/** Data years with a bundled file, ascending. */
export const UTILIZATION_TABLE_YEARS: readonly number[] = Object.keys(UTILIZATION_TABLES)
  .map(Number)
  .sort((a, b) => a - b);

/** The newest table at or before the plan year (else the earliest). */
export function utilizationTableFor(planYear?: number): UtilizationTable {
  return UTILIZATION_TABLES[pickYear(UTILIZATION_TABLE_YEARS, planYear)];
}
