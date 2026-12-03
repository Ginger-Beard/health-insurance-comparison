// Which estimate a workspace uses, and the migration rule for documents saved before the
// population estimate existed. Pure.
//
// Rule: a document that states `estimateMode` keeps it. A document without it (schema version 1
// or 2) loads in 'detailed' when it holds any detailed input, so nobody's numbers change
// silently; otherwise it loads in 'population'. Detailed inputs are: any planned care count or
// pregnancy, any care pattern, any custom risk event, any per-person odds override (everyday or
// care-pattern odds), any price override and the anchor visit cost. The expected-care level is
// shared by both estimates and does not count.
//
// Availability (owner decision 2026-12-03): the detailed estimate is hidden from users for now;
// its code and tests stay. `detailedEstimateAvailable()` is false unless enabled at runtime with
// the URL query `?detailed=1` or the localStorage key DETAILED_FLAG_KEY set to "1". While it is
// unavailable every document opens in 'population'; its detailed inputs are kept untouched.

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

/** localStorage key that enables the detailed estimate when set to "1". */
export const DETAILED_FLAG_KEY = 'health-plan-compare.detailed';

/** Pure: whether a URL query string and a stored flag value enable the detailed estimate. */
export function detailedFlagFrom(search: string | null | undefined, stored: string | null | undefined): boolean {
  try {
    const q = new URLSearchParams(search ?? '').get('detailed');
    if (q === '1' || q === 'true') return true;
    if (q === '0' || q === 'false') return false;
  } catch {
    // Malformed query: fall through to the stored flag.
  }
  return stored === '1' || stored === 'true';
}

let availabilityOverride: boolean | null = null;

/** Tests (and nothing else): force availability on or off; null goes back to the runtime check. */
export function setDetailedEstimateAvailable(value: boolean | null): void {
  availabilityOverride = value;
}

/** The browser check: the current URL and localStorage. False outside a browser or on any error. */
function detailedFlagFromBrowser(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem(DETAILED_FLAG_KEY);
    } catch {
      stored = null;
    }
    return detailedFlagFrom(window.location.search, stored);
  } catch {
    return false;
  }
}

/** The single switch: is the detailed estimate offered? False by default. */
export function detailedEstimateAvailable(): boolean {
  return availabilityOverride ?? detailedFlagFromBrowser();
}

/**
 * The mode a loaded document gets. With the detailed estimate unavailable: always 'population'.
 * Otherwise its own when stated, else by the migration rule.
 */
export function migratedEstimateMode(stated: EstimateMode | undefined, ws: DetailedParts, available: boolean = detailedEstimateAvailable()): EstimateMode {
  if (!available) return 'population';
  if (stated) return stated;
  return hasDetailedInputs(ws) ? 'detailed' : 'population';
}

/** The mode to use for a mode someone asks for: 'population' while the detailed estimate is unavailable. */
export function allowedEstimateMode(mode: EstimateMode, available: boolean = detailedEstimateAvailable()): EstimateMode {
  return available ? mode : 'population';
}
