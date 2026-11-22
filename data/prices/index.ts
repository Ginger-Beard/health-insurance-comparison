// Registry of the bundled survey price tables, one file per survey data year
// (data/prices/<year>.json, written by data/research/scripts/export_tables.py from MEPS files a
// maintainer downloaded by hand; see docs/DATA_REFRESH.md).
//
// To add a year: drop `<year>.json` in this folder, add one import line below and one entry to
// PRICE_TABLES. `priceTableFor` picks the right file for a plan year.

import type { PriceTable } from '../../lib/surveyTables';
import { pickYear } from '../../lib/surveyTables';
import y2024 from './2024.json';

/** Every bundled price table, keyed by survey data year. */
export const PRICE_TABLES: Readonly<Record<number, PriceTable>> = {
  2024: y2024 as unknown as PriceTable,
};

/** Data years with a bundled file, ascending. */
export const PRICE_TABLE_YEARS: readonly number[] = Object.keys(PRICE_TABLES)
  .map(Number)
  .sort((a, b) => a - b);

/** The newest table at or before the plan year (else the earliest). */
export function priceTableFor(planYear?: number): PriceTable {
  return PRICE_TABLES[pickYear(PRICE_TABLE_YEARS, planYear)];
}
