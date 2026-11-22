// Registry of the bundled tax data, one file per tax year (data/tax/<year>.json).
//
// To add a year: drop `<year>.json` in this folder, add one import line below and one entry to
// TAX_DATA. Nothing else needs to change; `taxDataFor` picks the right file for a plan year.
// See docs/DATA_REFRESH.md for the yearly procedure.

import type { TaxData } from '../../lib/tax';
import y2027 from './2027.json';

/** Every bundled tax file, keyed by tax year. */
export const TAX_DATA: Readonly<Record<number, TaxData>> = {
  2027: y2027 as unknown as TaxData,
};

/** Years with a bundled file, ascending. */
export const TAX_YEARS: readonly number[] = Object.keys(TAX_DATA)
  .map(Number)
  .sort((a, b) => a - b);

export interface TaxDataChoice {
  data: TaxData;
  /** True when the file's tax year is exactly the plan year asked for. */
  exact: boolean;
  /** The tax year of the file that was chosen. */
  usedYear: number;
}

/**
 * The tax file for a plan year: the matching year, else the latest year before it, else (plan year
 * earlier than anything bundled) the earliest available.
 */
export function taxDataFor(planYear: number): TaxDataChoice {
  const year = Number.isFinite(planYear) ? Math.round(planYear) : TAX_YEARS[TAX_YEARS.length - 1];
  let usedYear = TAX_YEARS.find((y) => y === year);
  if (usedYear === undefined) {
    const earlier = TAX_YEARS.filter((y) => y < year);
    usedYear = earlier.length ? earlier[earlier.length - 1] : TAX_YEARS[0];
  }
  return { data: TAX_DATA[usedYear], exact: usedYear === year, usedYear };
}

/** The newest bundled file, used where no plan year is known. */
export const LATEST_TAX_DATA: TaxData = TAX_DATA[TAX_YEARS[TAX_YEARS.length - 1]];
