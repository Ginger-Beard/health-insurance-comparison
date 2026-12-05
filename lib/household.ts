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

/** At most this many people are kept in a household stash (2 adults + the most children, with room to spare). */
export const MAX_STASHED = 2 + MAX_CHILDREN;

/** People after a household change, plus the people set aside for this session (`stash`). */
export interface PeopleSync {
  people: Person[];
  stash: Person[];
}

/**
 * Adjust the people to a tier and number of children, keeping existing people (and their
 * ids, names and care) where they still fit. Adults are kept in order, then children.
 *
 * `stash` holds people removed earlier in the session (never saved: the store keeps it outside
 * the workspace document). An empty slot is filled from the stash first (most recently removed
 * first, same slot kind, id not already in use), so switching tier away and back, or removing a
 * child and adding one back, brings back the same person with their age, care and usage. People
 * removed now go to the front of the returned stash. Only then are new people made, with generic
 * names ("Adult 2", "Child 3") and slot ids ("adult-2", "child-3") that never reuse a stashed id.
 * At most one adult stays marked as expecting (a kept adult wins over a restored one).
 */
export function syncPeopleWithStash(people: Person[], tier: CoverageTier, numChildren: number, stash: readonly Person[] = []): PeopleSync {
  const present = new Set(people.map((p) => p.id));
  const pool = stash.filter((p) => !present.has(p.id));
  const used = new Set([...people, ...pool].map((p) => p.id));
  const restored = new Set<string>();
  const take = (child: boolean): Person | undefined => {
    const p = pool.find((q) => isChild(q) === child && !restored.has(q.id));
    if (p) restored.add(p.id);
    return p;
  };
  const adults = people.filter((p) => !isChild(p));
  const kids = people.filter(isChild);
  const wantAdults = adultsForTier(tier);

  const outAdults = adults.slice(0, wantAdults);
  const removed = adults.slice(wantAdults);
  while (outAdults.length < wantAdults) {
    outAdults.push(take(false) ?? makePerson(nextId('adult', used), `Adult ${outAdults.length + 1}`, 'adult'));
  }
  let expectingSeen = false;
  const adultsOut = outAdults.map((p) => {
    if (!p.expectingBaby) return p;
    if (!expectingSeen) {
      expectingSeen = true;
      return p;
    }
    const { expectingBaby: _dropped, ...rest } = p;
    return rest;
  });

  // While an adult (kept for this tier) is expecting, a children tier may have no child yet.
  const minKids = expecting(adultsOut) ? 0 : 1;
  const wanted = Math.floor(numChildren);
  const wantKids = tierHasChildren(tier) ? Math.min(MAX_CHILDREN, Math.max(minKids, Number.isFinite(wanted) ? wanted : minKids)) : 0;
  const outKids = kids.slice(0, wantKids);
  removed.push(...kids.slice(wantKids));
  while (outKids.length < wantKids) {
    outKids.push(take(true) ?? makePerson(nextId('child', used), `Child ${outKids.length + 1}`, 'child'));
  }
  return { people: [...adultsOut, ...outKids], stash: [...removed, ...pool.filter((p) => !restored.has(p.id))].slice(0, MAX_STASHED) };
}

/** `syncPeopleWithStash` without a stash: the people only. */
export function syncPeople(people: Person[], tier: CoverageTier, numChildren: number): Person[] {
  return syncPeopleWithStash(people, tier, numChildren).people;
}

/** Children a tier switch should list: the current ones, or (none listed) every stashed child. */
export function childrenForTierSwitch(people: readonly Person[], stash: readonly Person[]): number {
  const kids = people.filter(isChild).length;
  return kids > 0 ? kids : stash.filter(isChild).length;
}

/**
 * Mark one adult as expecting a baby (`personId`), or nobody (null). At most one adult is
 * expecting: everyone else's flag is cleared. Moving the flag between adults never adds or
 * removes anyone; clearing it on a children tier with no child listed brings one child back
 * (from the stash first). A child or unknown id leaves everything unchanged (returns null).
 */
export function setExpectingIn(people: Person[], tier: CoverageTier, personId: string | null, stash: readonly Person[] = []): PeopleSync | null {
  if (personId !== null && !people.some((p) => p.id === personId && !isChild(p))) return null;
  const flagged = people.map((p) => {
    if (p.id === personId) return p.expectingBaby ? p : { ...p, expectingBaby: true };
    if (!p.expectingBaby) return p;
    const { expectingBaby: _dropped, ...rest } = p;
    return rest;
  });
  return syncPeopleWithStash(flagged, tier, flagged.filter(isChild).length, stash);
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
