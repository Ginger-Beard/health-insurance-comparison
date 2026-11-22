// Generic household presets for the "Load a Sample Scenario" dropdown. Each preset sets the
// coverage tier and, per person, a risk level, care patterns (see lib/riskBlocks.ts) and a
// little planned care. People get generic names and slot ids ("adult-1", "child-1"). Presets
// describe care patterns only, never conditions.

import { coveredAsOf, householdFromUsage, personAge, withAge } from './household';
import type { CoverageTier, Household, Person, PersonUsage, RiskLevel } from './schema';

export interface PresetPerson {
  /** Planned care typed in directly. */
  usage?: Partial<PersonUsage>;
  /** Defaults to 'typical'. */
  riskLevel?: RiskLevel;
  /** Care pattern ids from `RISK_BLOCKS`. */
  blocks?: string[];
}

export interface HouseholdPreset {
  id: string;
  name: string;
  description: string;
  tier: CoverageTier;
  /** Ignored for tiers without children. */
  numChildren: number;
  /** Adults first, then children. */
  people: PresetPerson[];
}

export const householdPresets: HouseholdPreset[] = [
  {
    id: 'healthy-single',
    name: 'Healthy single adult',
    description: 'One adult who rarely needs care: light everyday odds and a single office visit.',
    tier: 'employee',
    numChildren: 1,
    people: [{ riskLevel: 'light', usage: { pcpVisits: 1 } }],
  },
  {
    id: 'family-light',
    name: 'Family, light use',
    description: 'Two adults and two kids who rarely need care beyond the odd sick visit.',
    tier: 'family',
    numChildren: 2,
    people: [
      { riskLevel: 'light', usage: { pcpVisits: 1 } },
      { riskLevel: 'light', usage: { pcpVisits: 1 } },
      { riskLevel: 'light', usage: { pcpVisits: 2 } },
      { riskLevel: 'light', usage: { pcpVisits: 2 } },
    ],
  },
  {
    id: 'family-regular-specialist',
    name: 'Family, one person with regular specialist care',
    description: 'Two adults and two kids; one adult sees a specialist a few times a year, has regular labs and fills a monthly generic.',
    tier: 'family',
    numChildren: 2,
    people: [
      { blocks: ['specialist-followups', 'lab-monitoring', 'monthly-generic'], usage: { pcpVisits: 2 } },
      { usage: { pcpVisits: 1 } },
      { usage: { pcpVisits: 2 } },
      { usage: { pcpVisits: 2 } },
    ],
  },
  {
    id: 'couple-specialty',
    name: 'Couple, one on a specialty drug',
    description: 'Two adults; one fills a specialty drug every month, with specialist visits and labs.',
    tier: 'employeeSpouse',
    numChildren: 1,
    people: [{ usage: { pcpVisits: 1 } }, { blocks: ['on-specialty-now'], usage: { pcpVisits: 2 } }],
  },
  {
    id: 'family-expecting',
    name: 'Family expecting a baby',
    description: 'Two adults and one child with a pregnancy and delivery this year, plus a little chance of a longer hospital stay.',
    tier: 'family',
    numChildren: 1,
    people: [{ usage: { pcpVisits: 1 } }, { usage: { pcpVisits: 2, pregnancy: true }, blocks: ['hospital-admission'] }, { usage: { pcpVisits: 2 } }],
  },
  {
    id: 'family-child-er',
    name: 'Family, child with recurring ER visits',
    description: 'Two adults and two kids; one child has had repeat ER visits for sudden episodes and gets sick often.',
    tier: 'family',
    numChildren: 2,
    people: [
      { usage: { pcpVisits: 1 } },
      { usage: { pcpVisits: 1 } },
      { riskLevel: 'heavy', blocks: ['recurring-er', 'frequent-sick'], usage: { pcpVisits: 2 } },
      { usage: { pcpVisits: 2 } },
    ],
  },
  {
    id: 'weekly-therapy',
    name: 'Weekly therapy',
    description: 'Single adult in weekly therapy (48 sessions) with a monthly generic prescription.',
    tier: 'employee',
    numChildren: 1,
    people: [{ blocks: ['weekly-therapy', 'monthly-generic'], usage: { pcpVisits: 1 } }],
  },
  {
    id: 'planned-surgery',
    name: 'Planned surgery this year',
    description: 'Single adult with a scheduled same-day surgery and a physical therapy course afterwards.',
    tier: 'employee',
    numChildren: 1,
    people: [{ blocks: ['planned-surgery', 'pt-course'], usage: { pcpVisits: 1 } }],
  },
  {
    id: 'no-care',
    name: 'No care at all',
    description: 'One adult and two children with no planned care and light everyday odds; premiums (and employer HSA money) dominate.',
    tier: 'employeeChildren',
    numChildren: 2,
    people: [{ riskLevel: 'light' }, { riskLevel: 'light' }, { riskLevel: 'light' }],
  },
];

/** The preset's household; people with the same id and slot in `keepAgesFrom` keep their age. */
export function presetHousehold(preset: HouseholdPreset, keepAgesFrom: readonly Person[] = []): Household {
  const base = householdFromUsage(
    preset.tier,
    preset.numChildren,
    preset.people.map((p) => p.usage ?? {})
  );
  return {
    ...base,
    people: base.people.map((person, i) => {
      const spec = preset.people[i];
      const prev = keepAgesFrom.find((p) => p.id === person.id && coveredAsOf(p) === coveredAsOf(person));
      return {
        ...(prev ? withAge(person, personAge(prev)) : person),
        riskLevel: spec?.riskLevel ?? 'typical',
        blocks: (spec?.blocks ?? []).map((blockId) => ({ blockId })),
      };
    }),
  };
}
