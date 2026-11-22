// Which estimate a workspace uses, and the migration rule for documents saved before the
// population estimate existed. Pure.
//
// Rule: a document that states `estimateMode` keeps it. A document without it (schema version 1
// or 2) loads in 'detailed' when it holds any detailed input, so nobody's numbers change
// silently; otherwise it loads in 'population'. Detailed inputs are: any planned care count or
// pregnancy, any care pattern, any custom risk event, any per-person odds override (everyday or
// care-pattern odds), any price override and the anchor visit cost. The expected-care level is
// shared by both estimates and does not count.

import { hasUsage } from './household';
import type { EstimateMode, Workspace } from './schema';

type DetailedParts = Pick<Workspace, 'household' | 'risks' | 'priceBasis'>;

/** The detailed inputs a workspace holds, in plain words (empty when none). */
export function detailedInputs(ws: DetailedParts): string[] {
  const out: string[] = [];
  const people = ws.household.people;
  if (people.some((p) => hasUsage(p.usage))) out.push('planned visits or prescriptions');
  if (people.some((p) => p.blocks.length > 0)) out.push('care patterns');
  if (ws.risks.length > 0) out.push('custom events');
  if (people.some((p) => (p.baselineOdds && Object.keys(p.baselineOdds).length > 0) || p.blocks.some((b) => b.odds && Object.keys(b.odds).length > 0)))
    out.push('odds you changed');
  if (Object.keys(ws.priceBasis.overrides).length > 0) out.push('prices you entered');
  if (ws.priceBasis.anchorVisit !== undefined) out.push('your doctor-visit cost');
  return out;
}

export function hasDetailedInputs(ws: DetailedParts): boolean {
  return detailedInputs(ws).length > 0;
}

/** The mode a loaded document gets: its own when stated, else by the migration rule. */
export function migratedEstimateMode(stated: EstimateMode | undefined, ws: DetailedParts): EstimateMode {
  if (stated) return stated;
  return hasDetailedInputs(ws) ? 'detailed' : 'population';
}
