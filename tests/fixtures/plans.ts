// Fictional plan fixtures for test-scenarios.ts. Cost-share rules match the bundled sample
// plan set (data/sample-workspace.json) and premiums/employer HSA use its invented amounts,
// but the fixtures are kept separate so the hand-derived expectations never move when the
// sample changes. Every number here is made up.

import { SCHEMA_VERSION } from '../../lib/schema';
import type { CostShare, CoverageTier, PlanDoc, PlanSet } from '../../lib/schema';

export type FixtureKey = 'epo' | 'choicePpo' | 'valuePpo' | 'hsa';

export const FIXTURE_PAYCHECKS = 26;

const tiers = (employee: number, employeeSpouse: number, employeeChildren: number, family: number): Record<CoverageTier, number> => ({
  employee,
  employeeSpouse,
  employeeChildren,
  family,
});
const copay = (amount: number, deductibleShare?: number): CostShare =>
  deductibleShare === undefined ? { kind: 'copay', amount } : { kind: 'copay', amount, deductibleShare };
const coins = (rate: number): CostShare => ({ kind: 'coinsurance', rate });
const copayAfterDed = (amount: number): CostShare => ({ kind: 'copayAfterDeductible', amount });
const none = tiers(0, 0, 0, 0);

/** Copay EPO: flat copays, per-day hospital copay (4 days a year), doctor fees toward the deductible. */
const epo: PlanDoc = {
  id: 'epo',
  name: 'Test Copay EPO',
  type: 'EPO',
  hsaEligible: false,
  hasOutOfNetworkCoverage: false,
  deductibleIndividual: 600,
  deductibleFamily: 1200,
  oopMaxIndividual: 3750,
  oopMaxFamily: 7500,
  familyAccumulation: 'embedded',
  premiumPerPaycheck: tiers(85, 245, 190, 345),
  employerHSA: none,
  services: {
    pcp: copay(30),
    specialist: copay(55),
    telehealth: copay(15),
    urgentCare: copay(65),
    emergencyRoom: copay(325),
    inpatient: { kind: 'perDayCopay', amount: 400, maxDays: 4, perYear: true, deductibleShare: 0.25 },
    outpatientSurgery: copay(400, 0.25),
    mentalHealth: copay(30),
    physicalTherapy: copay(40),
    chiroAcupuncture: copay(40),
    labXray: coins(0),
    echo: coins(0),
    imaging: coins(0.1),
    rxGeneric: copay(5),
    rxPreferred: copay(40),
    rxNonPreferred: copay(75),
    rxSpecialty: { kind: 'specialty', rate: 0.25, maxPerFill: 200, afterDeductible: false },
  },
  mailOrder: { rxGeneric: copay(10), rxPreferred: copay(100), rxNonPreferred: copay(180) },
  notes: [],
};

/** Choice PPO: lower deductible, 15% coinsurance, copay-plus-coinsurance ER, Tier 1 copays. */
const choicePpo: PlanDoc = {
  id: 'choicePpo',
  name: 'Test Choice PPO',
  type: 'PPO',
  hsaEligible: false,
  hasOutOfNetworkCoverage: true,
  deductibleIndividual: 1200,
  deductibleFamily: 2400,
  oopMaxIndividual: 4800,
  oopMaxFamily: 9600,
  familyAccumulation: 'embedded',
  premiumPerPaycheck: tiers(190, 430, 380, 590),
  employerHSA: none,
  services: {
    pcp: copay(20),
    specialist: copay(45),
    telehealth: copay(10),
    urgentCare: copay(50),
    emergencyRoom: { kind: 'copayPlusCoinsurance', copay: 200, rate: 0.15 },
    inpatient: coins(0.15),
    outpatientSurgery: coins(0.15),
    mentalHealth: copay(20),
    physicalTherapy: copay(35),
    chiroAcupuncture: copay(35),
    labXray: coins(0),
    echo: coins(0),
    imaging: coins(0.15),
    rxGeneric: copay(8),
    rxPreferred: copay(35),
    rxNonPreferred: copay(65),
    rxSpecialty: { kind: 'specialty', rate: 0.25, maxPerFill: 300, afterDeductible: false },
  },
  tier1: { pcp: copay(5), specialist: copay(25) },
  mailOrder: { rxGeneric: copay(16), rxPreferred: copay(90), rxNonPreferred: copay(160) },
  notes: [],
};

/** Value PPO: higher deductible, 25% coinsurance, copay-plus-coinsurance ER, Tier 1 copays. */
const valuePpo: PlanDoc = {
  id: 'valuePpo',
  name: 'Test Value PPO',
  type: 'PPO',
  hsaEligible: false,
  hasOutOfNetworkCoverage: true,
  deductibleIndividual: 2000,
  deductibleFamily: 4000,
  oopMaxIndividual: 7000,
  oopMaxFamily: 14000,
  familyAccumulation: 'embedded',
  premiumPerPaycheck: tiers(120, 330, 260, 450),
  employerHSA: none,
  services: {
    pcp: copay(15),
    specialist: copay(35),
    telehealth: copay(5),
    urgentCare: copay(40),
    emergencyRoom: { kind: 'copayPlusCoinsurance', copay: 275, rate: 0.25 },
    inpatient: coins(0.25),
    outpatientSurgery: coins(0.25),
    mentalHealth: copay(25),
    physicalTherapy: copay(45),
    chiroAcupuncture: copay(45),
    labXray: coins(0),
    echo: coins(0),
    imaging: coins(0.25),
    rxGeneric: copay(7),
    rxPreferred: copay(38),
    rxNonPreferred: copay(80),
    rxSpecialty: { kind: 'specialty', rate: 0.15, maxPerFill: 175, afterDeductible: false },
  },
  tier1: { pcp: copay(0), specialist: copay(20) },
  mailOrder: { rxGeneric: copay(14), rxPreferred: copay(95), rxNonPreferred: copay(200) },
  notes: [],
};

/**
 * HSA Saver: HSA-eligible, 10% after the deductible, copay-after-deductible prescriptions.
 * An ARITHMETIC fixture, not a qualified plan design: its embedded $3,000 individual deductible is
 * below the 2027 HDHP family minimum ($3,500), so it would not pass `hsaEligibleConfidently`. The
 * many hand-derived tests built on it are kept as they are; the bundled sample's HSA plan is the
 * qualified example (checked in test-scenarios.ts).
 */
const hsa: PlanDoc = {
  id: 'hsa',
  name: 'Test HSA Saver',
  type: 'HDHP',
  hsaEligible: true,
  hasOutOfNetworkCoverage: true,
  deductibleIndividual: 3000,
  deductibleFamily: 6000,
  oopMaxIndividual: 6400,
  oopMaxFamily: 12800,
  familyAccumulation: 'embedded',
  premiumPerPaycheck: tiers(40, 150, 110, 205),
  employerHSA: tiers(600, 1200, 1200, 1200),
  services: {
    pcp: coins(0.1),
    specialist: coins(0.1),
    telehealth: coins(0),
    urgentCare: coins(0.1),
    emergencyRoom: coins(0.1),
    inpatient: coins(0.1),
    outpatientSurgery: coins(0.1),
    mentalHealth: coins(0.1),
    physicalTherapy: coins(0.1),
    chiroAcupuncture: coins(0.1),
    labXray: coins(0.1),
    echo: coins(0.1),
    imaging: coins(0.1),
    rxGeneric: copayAfterDed(12),
    rxPreferred: copayAfterDed(50),
    rxNonPreferred: copayAfterDed(90),
    rxSpecialty: { kind: 'specialty', rate: 0.2, maxPerFill: 350, afterDeductible: true },
  },
  mailOrder: { rxGeneric: copayAfterDed(24), rxPreferred: copayAfterDed(125), rxNonPreferred: copayAfterDed(225) },
  notes: [],
};

export const fixturePlans: Record<FixtureKey, PlanDoc> = { epo, choicePpo, valuePpo, hsa };

export const fixtureOrder: FixtureKey[] = ['epo', 'choicePpo', 'valuePpo', 'hsa'];

export const fixturePlanSet: PlanSet = {
  schemaVersion: SCHEMA_VERSION,
  name: 'Test Plan Set',
  planYear: 2027,
  paychecksPerYear: FIXTURE_PAYCHECKS,
  plans: fixtureOrder.map((k) => fixturePlans[k]),
};
