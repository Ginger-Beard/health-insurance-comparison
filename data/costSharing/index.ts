// The ACA maximum annual limitation on cost sharing per plan year (data/costSharing/limits.json),
// the one source of truth for these figures. A small table of its own rather than a tax-file block,
// because the tax files fall back to the earliest file for earlier plan years, and these limits
// differ every year. Add a year: one entry in limits.json (with its source and read date), and a
// source entry in data/sources.json.

import limits from './limits.json';

export interface CostSharingYear {
  selfOnly: number;
  otherThanSelfOnly: number;
  source: string;
  verified: boolean;
  note: string;
}

export const COST_SHARING_LIMITS: Readonly<Record<number, CostSharingYear>> = Object.fromEntries(
  Object.entries(limits.years).map(([y, v]) => [Number(y), v as CostSharingYear])
);

/** Plan years with a bundled figure, ascending. */
export const COST_SHARING_YEARS: readonly number[] = Object.keys(COST_SHARING_LIMITS)
  .map(Number)
  .sort((a, b) => a - b);
