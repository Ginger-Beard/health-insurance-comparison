// Household helpers: who a coverage tier covers, and keeping people in sync with the tier.

import { emptyUsage } from './defaults';
import { AGE_LIMITS, SCHEMA_VERSION } from './schema';
import type { AgeBand, CoverageTier, CoveredAs, Household, Person, PersonUsage } from './schema';

export const MAX_CHILDREN = 8;

export const tierHasChildren = (tier: CoverageTier): boolean => tier === 'employeeChildren' || tier === 'family';

/** Number of adults a tier covers. */
export const adultsForTier = (tier: CoverageTier): number => (tier === 'employee' || tier === 'employeeChildren' ? 1 : 2);

/** Coarse age group for an age: infant under 2, child 2-17, adult 18 and over. */
export function ageBandForAge(age: number): AgeBand {
  return age < 2 ? 'infant' : age < 18 ? 'child' : 'adult';
}

/** Age assumed for a person with no age (older workspaces, fixtures): adult 40, child 9, infant 0. */
export const DEFAULT_AGE: Record<AgeBand, number> = { adult: 40, child: 9, infant: 0 };

/** Ages given to new people added for a tier (not flagged as assumed: the field is in plain view). */
export const NEW_PERSON_AGE: Record<CoveredAs, number> = { adult: 40, child: 9 };

/** A person's age (the band default when none is stored). */
export const personAge = (p: Pick<Person, 'age' | 'ageBand'>): number => p.age ?? DEFAULT_AGE[p.ageBand];

/** A person's tier slot (from the band when not stored). */
export const coveredAsOf = (p: Pick<Person, 'coveredAs' | 'ageBand'>): CoveredAs => p.coveredAs ?? (p.ageBand === 'adult' ? 'adult' : 'child');

/** An age kept to whole years inside the slot's limits. */
export function clampAge(age: number, coveredAs: CoveredAs): number {
  const { min, max } = AGE_LIMITS[coveredAs];
  return Math.min(max, Math.max(min, Math.round(Number.isFinite(age) ? age : min)));
}

/** The person with a new age: band re-derived, assumed flag cleared. */
export function withAge(p: Person, age: number): Person {
  const a = clampAge(age, coveredAsOf(p));
  const { ageAssumed: _dropped, ...rest } = p;
  return { ...rest, age: a, ageBand: ageBandForAge(a) };
}

export const isChild = (p: Person): boolean => coveredAsOf(p) === 'child';

export function childCount(household: Household): number {
  return household.people.filter(isChild).length;
}

/** Whether an adult of the household is marked as expecting a baby this plan year. */
export const expecting = (people: readonly Person[]): boolean => people.some((p) => p.expectingBaby && !isChild(p));

/** The tier that also covers children: the one a newborn usually moves you to (itself when it already does). */
export const tierWithChildren = (tier: CoverageTier): CoverageTier => (tier === 'employee' ? 'employeeChildren' : tier === 'employeeSpouse' ? 'family' : tier);

/** Describes what a tier requires, for validation messages. */
export function tierRuleText(tier: CoverageTier): string {
  const adults = adultsForTier(tier);
  return tierHasChildren(tier)
    ? `${adults} adult${adults === 1 ? '' : 's'} and 1-${MAX_CHILDREN} children`
    : `${adults} adult${adults === 1 ? '' : 's'} and no children`;
}

/** Returns a problem description, or null when the people fit the tier. */
export function checkTierConsistency(tier: CoverageTier, people: Person[]): string | null {
  const adults = people.filter((p) => !isChild(p)).length;
  const kids = people.length - adults;
  const wantAdults = adultsForTier(tier);
  // While an adult is expecting, a children tier may list no child yet (the baby is the child).
  const kidsOk = tierHasChildren(tier) ? kids >= (expecting(people) ? 0 : 1) && kids <= MAX_CHILDREN : kids === 0;
  if (adults === wantAdults && kidsOk) return null;
  return `tier "${tier}" covers ${tierRuleText(tier)}, but the household lists ${adults} adult${adults === 1 ? '' : 's'} and ${kids} child${kids === 1 ? '' : 'ren'}`;
}

function nextId(prefix: string, used: Set<string>): string {
  for (let i = 1; ; i++) {
    const id = `${prefix}-${i}`;
    if (!used.has(id)) {
      used.add(id);
      return id;
    }
  }
}

/** A new person in a slot, aged `age` (default: the slot's new-person age). */
export function makePerson(id: string, name: string, coveredAs: CoveredAs, usage: Partial<PersonUsage> = {}, age: number = NEW_PERSON_AGE[coveredAs]): Person {
  const a = clampAge(age, coveredAs);
  return { id, name, age: a, coveredAs, ageBand: ageBandForAge(a), usage: { ...emptyUsage(), ...usage }, riskLevel: 'typical', blocks: [] };
}

/**
 * Adjust the people to a tier and number of children, keeping existing people (and their
 * ids, names and care) where they still fit. Adults are kept in order, then children.
 * New people get generic names ("Adult 2", "Child 3") and slot ids ("adult-2", "child-3").
 */
export function syncPeople(people: Person[], tier: CoverageTier, numChildren: number): Person[] {
  const used = new Set(people.map((p) => p.id));
  const adults = people.filter((p) => !isChild(p));
  const kids = people.filter(isChild);
  const wantAdults = adultsForTier(tier);
  // While an adult (kept for this tier) is expecting, a children tier may have no child yet.
  const minKids = expecting(adults.slice(0, wantAdults)) ? 0 : 1;
  const wanted = Math.floor(numChildren);
  const wantKids = tierHasChildren(tier) ? Math.min(MAX_CHILDREN, Math.max(minKids, Number.isFinite(wanted) ? wanted : minKids)) : 0;

  const outAdults = adults.slice(0, wantAdults);
  while (outAdults.length < wantAdults) {
    outAdults.push(makePerson(nextId('adult', used), `Adult ${outAdults.length + 1}`, 'adult'));
  }
  const outKids = kids.slice(0, wantKids);
  while (outKids.length < wantKids) {
    outKids.push(makePerson(nextId('child', used), `Child ${outKids.length + 1}`, 'child'));
  }
  return [...outAdults, ...outKids];
}

/** A fresh household for a tier with generic people and no planned care. */
export function newHousehold(tier: CoverageTier, numChildren = 1): Household {
  return { schemaVersion: SCHEMA_VERSION, tier, people: syncPeople([], tier, numChildren) };
}

/** Build a household for a tier from per-person planned care, in adults-then-children order. */
export function householdFromUsage(tier: CoverageTier, numChildren: number, usage: Partial<PersonUsage>[]): Household {
  const base = newHousehold(tier, numChildren);
  return {
    ...base,
    people: base.people.map((p, i) => ({ ...p, usage: { ...emptyUsage(), ...(usage[i] ?? {}) } })),
  };
}

export function hasUsage(u: PersonUsage): boolean {
  return (
    u.pregnancy ||
    u.pcpVisits > 0 ||
    u.specialistVisits > 0 ||
    u.telehealthVisits > 0 ||
    u.urgentCareVisits > 0 ||
    u.emergencyRoomVisits > 0 ||
    u.hospitalStays > 0 ||
    u.outpatientSurgeries > 0 ||
    u.mentalHealthVisits > 0 ||
    u.physicalTherapyVisits > 0 ||
    u.chiroAcupunctureVisits > 0 ||
    u.labXrayCount > 0 ||
    u.echoCount > 0 ||
    u.imagingCount > 0 ||
    u.genericRxPerMonth > 0 ||
    u.preferredRxPerMonth > 0 ||
    u.nonPreferredRxPerMonth > 0 ||
    u.specialtyRxPerMonth > 0
  );
}
