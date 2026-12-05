/**
 * Calculator checks against hand-derived expectations.
 *
 * Run: npm test   (or: npx tsx test-scenarios.ts)
 *
 * The plans are fictional fixtures (tests/fixtures/plans.ts) that exercise every cost-share
 * kind: an EPO with flat copays, per-day hospital copays and doctor fees toward the
 * deductible; two PPOs with Tier 1 copays and copay-plus-coinsurance ER; and an HSA-eligible
 * plan with copay-after-deductible prescriptions. Every expected value is worked out by hand
 * from those rules; the arithmetic is in the comments. Prices are fixed here (not read from
 * defaultPrices) so the expectations don't move if the UI defaults change.
 *
 * Fixture rules the expectations rely on:
 *  - EPO: labs/X-ray are "no charge after deductible" -> full price to the $600 deductible,
 *    then free; MRI/CT 10% after the deductible. Hospital facility $400/day for at most 4 days
 *    per person per year; doctor/surgeon fees are 25% of the bill, subject to the deductible,
 *    then free. Outpatient surgery facility copay $400 plus the same doctor-fee share. Mental
 *    health $30.
 *  - Choice PPO / Value PPO: labs/X-ray "no charge after deductible" -> full price to the
 *    deductible, then free. ER $200 + 15% (Choice) or $275 + 25% (Value), deductible does not
 *    apply.
 *  - Echocardiograms/ultrasounds are charged like lab tests / X-rays.
 *
 * Modeling rules the expectations rely on (documented in lib/calculator.ts):
 *  - Bills subject to the deductible are spread evenly through the year, so when several
 *    such services with different after-deductible rules are mixed, each one is split in the
 *    same before/after-deductible proportion. With a single after-deductible rate (e.g. all
 *    20% coinsurance) this gives the same answer as any claim order: D + rate x (S - D).
 *  - Family coverage follows each plan's `familyAccumulation`: embedded (each person also has
 *    the individual deductible/OOP max) or aggregate (family amounts only).
 */

import { CalcOptions, CalcPerson, CalcUsage, PlanResult, applyTaxes, calculatePlanCost, calculatePlanCostFromBills, combineStayLength } from './lib/calculator';
import { HEALTHCARE_FSA_MAX, defaultTaxOptions, emptyUsage, hsaLimit } from './lib/defaults';
import { defaultHsaChoice, employerMinimum, hsaHolderAge, hsaLegalLimit, resolveHsa } from './lib/hsa';
import { aboveFederalLimit, aboveFederalLimitSentence } from './lib/oopLimits';
import { plansMissingPremium, premiumEnteredFor } from './lib/premiums';
import { getSampleWorkspace } from './lib/sampleData';
import { MAX_RATE_PER_YEAR, RISK_BLOCKS, RISK_LEVEL_MULTIPLIER, activeBlocks, allRisks, blockById, baselineEvents, buildRisks, effectivePeople, mergeUsage, personEvents, plannedFromBlocks, scaleOdds, toggleBlockSelection } from './lib/riskBlocks';
import { UNSOURCED_DEFAULT_PRICES, applyAnchor, migratePrices, priceBook, pricesAt, regionForState, resolvePrices, surveyPriceBook, workspaceRegion } from './lib/priceBasis';
import type { PriceBook } from './lib/priceBasis';
import { priceTableFor } from './data/prices';
import { emptyUtilizationTable, fixturePriceTable, fixtureUtilizationTable } from './tests/fixtures/survey-fixture';
import { comparePlans, workspaceHsa } from './lib/comparison';
import { checkTierConsistency, makePerson } from './lib/household';
import { householdPresets, presetHousehold } from './lib/householdPresets';
import { PRICE_KEYS, SCHEMA_VERSION } from './lib/schema';
import type { CoverageTier, Household, Person, PersonUsage, PlanDoc, PriceAssumptions, TaxOptions } from './lib/schema';
import { RiskEvent, SimRiskEvent, addUsage, partYearUsage, poisson, simulate } from './lib/simulation';
import { asksOwnWages, asksRetirementDeferrals, maxRetirementDeferral, estimateRates, hdhpMinimumsFor, preTaxSavings, progressiveTax, stateDeduction, stateTreatment, taxData, unconfirmedWhat } from './lib/tax';
import { ESTIMATE_MARGIN, about, buildPopulationVerdict, buildVerdict, closenessOf, shareWords, tieThreshold } from './lib/verdict';
import { hsaChangeSentence, missingInputsOf, missingPremiumNames, verdictHsaFor, verdictPlanExtras } from './lib/verdictInputs';
import { limitEnteredFor, limitsUsedFor, missingInputsSentence } from './lib/planInputs';
import { friendlyImportLines, UPGRADED_LINE } from './lib/importMessages';
import { userFreshness } from './lib/freshness';
import { trendSummary } from './lib/trend';
import { holdsOnlySamplePlans, isSamplePlan } from './lib/sampleData';
import { hsaEligibleConfidently, looksLikeNetworkName, nameFromNumbers, proposePlanName } from './lib/planNaming';
import { validatePlanDoc, validateWorkspace } from './lib/validate';
import { familyStyleText, joinNames, noOutOfNetworkLine, notIncludedGroups, outOfNetworkText, planLimitLines, planSbcNotes, surveyText, taxText } from './lib/aboutEstimate';
import { storeReducer, workspaceReducer } from './lib/workspaceStore';
import type { StoreState, WorkspaceAction } from './lib/workspaceStore';
import { FIXTURE_PAYCHECKS, FixtureKey, fixtureOrder, fixturePlans } from './tests/fixtures/plans';

type PlanKey = FixtureKey;
const plans = fixturePlans;
const planOrder = fixtureOrder;

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

let passed = 0;
let failed = 0;
const EPS = 0.005;

function check(name: string, actual: number, expected: number, tol: number = EPS): void {
  const ok = Math.abs(actual - expected) <= tol;
  if (ok) {
    passed++;
    console.log(`PASS  ${name}  (${fmt(actual)})`);
  } else {
    failed++;
    console.log(`FAIL  ${name}  expected ${fmt(expected)}, got ${fmt(actual)}`);
  }
}

function checkTrue(name: string, ok: boolean, detail: string = ''): void {
  if (ok) {
    passed++;
    console.log(`PASS  ${name}`);
  } else {
    failed++;
    console.log(`FAIL  ${name}${detail ? '  ' + detail : ''}`);
  }
}

function fmt(n: number): string {
  return Number.isFinite(n) ? n.toFixed(2) : String(n);
}

function eqText(name: string, got: string, want: string): void {
  checkTrue(name, got === want, `\n      got  ${got}\n      want ${want}`);
}

function section(title: string): void {
  console.log(`\n=== ${title} ===`);
}

/** Fixed prices for every hand-derived check (same values as the shipped defaults). */
const P: PriceAssumptions = {
  pcp: 150,
  specialist: 250,
  telehealth: 80,
  urgentCare: 200,
  emergencyRoom: 2500,
  inpatientPerDay: 4000,
  outpatientSurgery: 8000,
  mentalHealth: 150,
  physicalTherapy: 120,
  chiroAcupuncture: 75,
  labXray: 100,
  echo: 1200,
  imaging: 1500,
  rxGeneric: 20,
  rxPreferred: 300,
  rxNonPreferred: 450,
  rxSpecialty: 5000,
  delivery: 10000,
};

/** A test person: id = name, so simulation risk events can point at them. */
interface TP extends CalcPerson {
  id: string;
}

function person(overrides: Partial<PersonUsage> = {}, name: string = 'Person'): TP {
  return { id: name, name, usage: { ...emptyUsage(), ...overrides } };
}

/** Same person with some usage changed. */
function withUsage(p: TP, patch: Partial<PersonUsage>): TP {
  return { ...p, usage: { ...p.usage, ...patch } };
}

function opts(tier: CoverageTier, extra: Partial<CalcOptions> = {}): CalcOptions {
  return { tier, tier1Providers: false, mailOrder: false, paychecksPerYear: FIXTURE_PAYCHECKS, ...extra };
}

const planOf = (key: PlanKey | PlanDoc): PlanDoc => (typeof key === 'string' ? plans[key] : key);

/** Plan variant with an aggregate family deductible / OOP max. */
const aggregateOf = (key: PlanKey): PlanDoc => ({ ...plans[key], id: `${key}-aggregate`, familyAccumulation: 'aggregate' });

function run(
  key: PlanKey | PlanDoc,
  people: TP[],
  tier: CoverageTier = 'employee',
  extra: Partial<CalcOptions> = {},
  prices: PriceAssumptions = P
): PlanResult {
  return calculatePlanCost(planOf(key), people, prices, opts(tier, extra));
}

function oop(key: PlanKey | PlanDoc, people: TP[], tier: CoverageTier = 'employee', extra: Partial<CalcOptions> = {}, prices: PriceAssumptions = P): number {
  return run(key, people, tier, extra, prices).totalOutOfPocket;
}

const tiers: CoverageTier[] = ['employee', 'employeeSpouse', 'employeeChildren', 'family'];

/** People list sized for a tier (children tiers get two kids). */
function peopleFor(tier: CoverageTier): TP[] {
  const n = tier === 'employee' ? 1 : tier === 'employeeSpouse' ? 2 : tier === 'employeeChildren' ? 3 : 4;
  return Array.from({ length: n }, (_, i) => person({}, `P${i + 1}`));
}

// ---------------------------------------------------------------------------
// 1. Fixture sanity
// ---------------------------------------------------------------------------
section('Fixture plan data');

checkTrue('fixture plan set: 26 paychecks a year', FIXTURE_PAYCHECKS === 26);

// [deductible ind, deductible fam, OOP ind, OOP fam]
const fixtureLimits: Record<PlanKey, [number, number, number, number]> = {
  epo: [600, 1200, 3750, 7500],
  choicePpo: [1200, 2400, 4800, 9600],
  valuePpo: [2000, 4000, 7000, 14000],
  hsa: [3000, 6000, 6400, 12800],
};
for (const key of planOrder) {
  const p = plans[key];
  const [di, df, oi, of] = fixtureLimits[key];
  checkTrue(
    `${p.name}: deductible ${di}/${df}, OOP max ${oi}/${of}`,
    p.deductibleIndividual === di && p.deductibleFamily === df && p.oopMaxIndividual === oi && p.oopMaxFamily === of
  );
}

checkTrue(
  'HSA Saver employer HSA 600 / 1200 / 1200 / 1200',
  plans.hsa.employerHSA.employee === 600 &&
    plans.hsa.employerHSA.employeeSpouse === 1200 &&
    plans.hsa.employerHSA.employeeChildren === 1200 &&
    plans.hsa.employerHSA.family === 1200
);
checkTrue(
  'No employer HSA on EPO / PPO plans',
  (['epo', 'choicePpo', 'valuePpo'] as PlanKey[]).every((k) => tiers.every((t) => plans[k].employerHSA[t] === 0))
);
checkTrue('Only the HSA Saver is HSA-eligible', planOrder.every((k) => plans[k].hsaEligible === (k === 'hsa')));
checkTrue('Every fixture uses embedded family accumulation', planOrder.every((k) => plans[k].familyAccumulation === 'embedded'));

// ---------------------------------------------------------------------------
// 1b. Fixture cost-share rules
// ---------------------------------------------------------------------------
section('Fixture cost-share rules');

const shareOf = (k: PlanKey, s: keyof typeof plans.epo.services) => JSON.stringify(plans[k].services[s]);
checkTrue('EPO mental health $30/office visit', shareOf('epo', 'mentalHealth') === JSON.stringify({ kind: 'copay', amount: 30 }));
checkTrue(
  'EPO inpatient $400/day, 4 days per year',
  (() => {
    const s = plans.epo.services.inpatient;
    return s.kind === 'perDayCopay' && s.amount === 400 && s.maxDays === 4 && s.perYear === true;
  })()
);
checkTrue('EPO outpatient surgery $400 facility copay', (() => {
  const s = plans.epo.services.outpatientSurgery;
  return s.kind === 'copay' && s.amount === 400;
})());
checkTrue('EPO/PPO labs: no charge after deductible',
  (['epo', 'choicePpo', 'valuePpo'] as PlanKey[]).every((k) => shareOf(k, 'labXray') === JSON.stringify({ kind: 'coinsurance', rate: 0 })));
checkTrue('Echo charged like labs/X-ray on every plan', planOrder.every((k) => shareOf(k, 'echo') === shareOf(k, 'labXray')));
checkTrue('Imaging after deductible: EPO 10%, Choice PPO 15%, Value PPO 25%, HSA Saver 10%',
  (['epo', 'choicePpo', 'valuePpo', 'hsa'] as PlanKey[]).every((k, i) => shareOf(k, 'imaging') === JSON.stringify({ kind: 'coinsurance', rate: [0.1, 0.15, 0.25, 0.1][i] })));
checkTrue('Physical therapy: EPO $40, Choice PPO $35, Value PPO $45',
  plans.epo.services.physicalTherapy.kind === 'copay' && (plans.epo.services.physicalTherapy as { amount: number }).amount === 40 &&
  (plans.choicePpo.services.physicalTherapy as { amount: number }).amount === 35 &&
  (plans.valuePpo.services.physicalTherapy as { amount: number }).amount === 45);

// ---------------------------------------------------------------------------
// 2. Premium annualization (per-paycheck x 26)
// ---------------------------------------------------------------------------
section('Premium annualization');

const expectedAnnualPremium: Record<PlanKey, Record<CoverageTier, number>> = {
  // EPO: 85x26=2210, 245x26=6370, 190x26=4940, 345x26=8970
  epo: { employee: 2210, employeeSpouse: 6370, employeeChildren: 4940, family: 8970 },
  // Choice PPO: 190x26=4940, 430x26=11180, 380x26=9880, 590x26=15340
  choicePpo: { employee: 4940, employeeSpouse: 11180, employeeChildren: 9880, family: 15340 },
  // Value PPO: 120x26=3120, 330x26=8580, 260x26=6760, 450x26=11700
  valuePpo: { employee: 3120, employeeSpouse: 8580, employeeChildren: 6760, family: 11700 },
  // HSA Saver: 40x26=1040, 150x26=3900, 110x26=2860, 205x26=5330
  hsa: { employee: 1040, employeeSpouse: 3900, employeeChildren: 2860, family: 5330 },
};
for (const key of planOrder) {
  for (const tier of tiers) {
    check(`${plans[key].name} ${tier} annual premium`, run(key, peopleFor(tier), tier).annualPremiums, expectedAnnualPremium[key][tier]);
  }
}

// ---------------------------------------------------------------------------
// 3. Zero usage: net = premiums - employer HSA, OOP = 0
// ---------------------------------------------------------------------------
section('Zero usage');

const hsa: Record<CoverageTier, number> = { employee: 600, employeeSpouse: 1200, employeeChildren: 1200, family: 1200 };
for (const key of planOrder) {
  for (const tier of tiers) {
    const r = run(key, peopleFor(tier), tier);
    const expectedNet = expectedAnnualPremium[key][tier] - (key === 'hsa' ? hsa[tier] : 0);
    // e.g. HSA Saver family: 5330 - 1200 = 4130; HSA Saver employee: 1040 - 600 = 440
    check(`${plans[key].name} ${tier} zero-usage net`, r.netCost, expectedNet);
    check(`${plans[key].name} ${tier} zero-usage OOP`, r.totalOutOfPocket, 0);
  }
}

// ---------------------------------------------------------------------------
// 4. Copay-only usage (employee only)
//    3 PCP, 2 specialist, 1 urgent care, 4 mental health office, 2 telehealth, 1 generic/month
// ---------------------------------------------------------------------------
section('Copay-only usage');

const copayUser = person({
  pcpVisits: 3,
  specialistVisits: 2,
  urgentCareVisits: 1,
  mentalHealthVisits: 4,
  telehealthVisits: 2,
  genericRxPerMonth: 1,
});
// EPO: 3x30 + 2x55 + 65 + 4x30 + 2x15 + 12x5
// = 90 + 110 + 65 + 120 + 30 + 60 = 475
check('EPO copay-only OOP', oop('epo', [copayUser]), 475);
// net = 2210 + 475 = 2685
check('EPO copay-only net', run('epo', [copayUser]).netCost, 2685);
// Choice PPO (non-Tier 1): 3x20 + 2x45 + 50 + 4x20 + 2x10 + 12x8 = 60 + 90 + 50 + 80 + 20 + 96 = 396
check('Choice PPO copay-only OOP', oop('choicePpo', [copayUser]), 396);
// Value PPO (non-Tier 1): 3x15 + 2x35 + 40 + 4x25 + 2x5 + 12x7 = 45 + 70 + 40 + 100 + 10 + 84 = 349
check('Value PPO copay-only OOP', oop('valuePpo', [copayUser]), 349);
// No deductible is touched on copay plans.
check('Choice PPO copay-only deductible paid', run('choicePpo', [copayUser]).deductiblePaid, 0);

// Choice PPO ER: $200 + 15% of (2500 - 200) = 200 + 345 = 545 per visit, no deductible
check('Choice PPO ER visit = 200 + 15% x 2300', oop('choicePpo', [person({ emergencyRoomVisits: 1 })]), 545);
// EPO inpatient: $400/day for 4 days per year (facility) + doctor fees (25% of the bill) subject
// to the $600 deductible, free after it.
// 5-day stay: bill 5 x 4000 = 20000. Copay 4 x 400 = 1600. Doctor part 0.25 x 20000 = 5000 -> pay 600.
// Total 1600 + 600 = 2200
check('EPO 5-day stay: 4 days of copay + deductible', oop('epo', [person({ hospitalStays: 1, hospitalDaysPerStay: 5 })]), 2200);
check('EPO 5-day stay: deductible paid 600', run('epo', [person({ hospitalStays: 1, hospitalDaysPerStay: 5 })]).deductiblePaid, 600);
// 2-day stay: copay 2 x 400 = 800; doctor part 0.25 x 8000 = 2000 -> 600. Total 1400
check('EPO 2-day stay', oop('epo', [person({ hospitalStays: 1, hospitalDaysPerStay: 2 })]), 1400);
// Outpatient surgery: facility copay 400; surgeon part 0.25 x 8000 = 2000 -> deductible 600.
// ER $325 (deductible does not apply). Total 400 + 600 + 325 = 1325
check('EPO outpatient surgery + ER', oop('epo', [person({ outpatientSurgeries: 1, emergencyRoomVisits: 1 })]), 1325);

// ---------------------------------------------------------------------------
// 5. HSA plan below / straddling / above the deductible (employee only, ded 3000, OOP 6400)
// ---------------------------------------------------------------------------
section('HSA plan deductible');

// Below: same visits as copayUser at full price:
// 3x150 + 2x250 + 200 + 4x150 + 2x80 + 12x20 = 450 + 500 + 200 + 600 + 160 + 240 = 2150 (< 3000)
check('HSA Saver below deductible pays full price', oop('hsa', [copayUser]), 2150);
check('HSA Saver below deductible: all of it is deductible', run('hsa', [copayUser]).deductiblePaid, 2150);
// net = 1040 + 2150 - 600 = 2590
check('HSA Saver below deductible net', run('hsa', [copayUser]).netCost, 2590);

// Straddling: one outpatient surgery at 8000 -> 3000 + 10% x (8000 - 3000) = 3000 + 500 = 3500
check('HSA Saver straddle: one $8,000 surgery', oop('hsa', [person({ outpatientSurgeries: 1 })]), 3500);

// Straddling with mixed rules: surgery 8000 + 12 generic fills at $20.
// Subject S = 8000 + 240 = 8240. After-deductible owed if all of it were past the deductible:
// 10% x 8000 + 12 x $12 = 800 + 144 = 944. Fraction past the deductible = (8240 - 3000)/8240.
// OOP = 3000 + 944 x 5240/8240 = 3000 + 600.3107 = 3600.31
check('HSA Saver straddle: surgery + generics (proportional split)',
  oop('hsa', [person({ outpatientSurgeries: 1, genericRxPerMonth: 1 })]), 3000 + (944 * 5240) / 8240);

// Above, below OOP max: surgery 8000 + 1 MRI 1500 = 9500 -> 3000 + 10% x 6500 = 3650
check('HSA Saver above deductible, below OOP max', oop('hsa', [person({ outpatientSurgeries: 1, imagingCount: 1 })]), 3650);

// Telehealth "No Charge After Deductible": 2 visits x 80 = 160 before deductible...
check('HSA Saver telehealth before deductible = full price', oop('hsa', [person({ telehealthVisits: 2 })]), 160);
// ...and with the deductible met by three 3-day stays (36000) + a surgery (8000) = 44000:
// adding 2 telehealth (rate 0) -> S = 44160, after-if-all = 4400 + 0,
// OOP = 3000 + 4400 x 41160/44160 = 3000 + 4101.09 = 7101.09 -> capped at 6400
check('HSA Saver heavy user capped at 6400 individual OOP max',
  oop('hsa', [person({ hospitalStays: 3, outpatientSurgeries: 1, telehealthVisits: 2 })]), 6400);

// ---------------------------------------------------------------------------
// 6. EPO labs/imaging against its $600 deductible (labs "No Charge After Deductible", MRI 10%)
// ---------------------------------------------------------------------------
section('EPO labs vs deductible');

check('EPO 3 labs ($300) all deductible', oop('epo', [person({ labXrayCount: 3 })]), 300);
check('EPO 10 labs ($1000) -> deductible $600 then no charge', oop('epo', [person({ labXrayCount: 10 })]), 600);
// 10 labs + 2 MRI: S = 1000 + 3000 = 4000; D = 600; after-if-all = 0 + 10% x 3000 = 300;
// fraction past the deductible 3400/4000 -> 300 x 0.85 = 255. Total 600 + 255 = 855
check('EPO 10 labs + 2 MRI -> 600 + 255', oop('epo', [person({ labXrayCount: 10, imagingCount: 2 })]), 855);
// Copays don't count toward the deductible: 2 PCP (60) + 10 labs (600) = 660
check('EPO 10 labs + 2 PCP copays = 660', oop('epo', [person({ labXrayCount: 10, pcpVisits: 2 })]), 660);
check('EPO deductible paid with copays = 600', run('epo', [person({ labXrayCount: 10, pcpVisits: 2 })]).deductiblePaid, 600);

// ---------------------------------------------------------------------------
// 7. PPO coinsurance after deductible
// ---------------------------------------------------------------------------
section('PPO coinsurance');

// Choice PPO, 2 MRIs = 3000 -> 1200 + 15% x 1800 = 1470
check('Choice PPO 2 MRIs', oop('choicePpo', [person({ imagingCount: 2 })]), 1470);
// Value PPO, 3-day inpatient = 12000 -> 2000 + 25% x 10000 = 4500
check('Value PPO 3-day inpatient stay', oop('valuePpo', [person({ hospitalStays: 1, hospitalDaysPerStay: 3 })]), 4500);
// Value PPO outpatient surgery 8000 -> 2000 + 25% x 6000 = 3500
check('Value PPO outpatient surgery', oop('valuePpo', [person({ outpatientSurgeries: 1 })]), 3500);
// Choice PPO one MRI 1500 -> 1200 + 15% x 300 = 1245
check('Choice PPO one MRI', oop('choicePpo', [person({ imagingCount: 1 })]), 1245);

// ---------------------------------------------------------------------------
// 8. Individual OOP max
// ---------------------------------------------------------------------------
section('Individual OOP max');

// Choice PPO: surgery 8000 + two 3-day stays 24000 = 32000 -> 1200 + 15% x 30800 = 5820; + 3 PCP 60
// = 5880 -> capped 4800
const ppoHeavy = person({ outpatientSurgeries: 1, hospitalStays: 2, hospitalDaysPerStay: 3, pcpVisits: 3 });
check('Choice PPO individual OOP max 4800', oop('choicePpo', [ppoHeavy]), 4800);
checkTrue('Choice PPO hitIndividualOopMax flag', run('choicePpo', [ppoHeavy]).people[0].hitIndividualOopMax);
// net = 4940 + 4800 = 9740; worst case = same
check('Choice PPO heavy net = worst case', run('choicePpo', [ppoHeavy]).netCost, 9740);
check('Choice PPO worst case', run('choicePpo', [ppoHeavy]).worstCase, 9740);
// EPO: three 3-day stays (9 days, copay only for 4 per year) = 1600; 3 surgeries 3 x 400 = 1200;
// doctor fees 0.25 x (36000 + 24000) = 15000 -> deductible 600. Total 3400 (under the 3750 max).
check('EPO 3 stays + 3 surgeries = 3400 (per-year day cap)', oop('epo', [person({ hospitalStays: 3, outpatientSurgeries: 3 })]), 3400);
// Add a $5,000 specialty drug monthly: 25% = 1250, capped at 200 a fill -> 12 x 200 = 2400. Fixed
// copays 1600 + 1200 + 2400 = 5200 are already past the 3750 max, so no deductible is credited;
// 5200 -> capped 3750.
check('EPO individual OOP max 3750', oop('epo', [person({ hospitalStays: 3, outpatientSurgeries: 3, specialtyRxPerMonth: 1 })]), 3750);
// Value PPO: two 3-day stays 24000 -> 2000 + 0.25 x 22000 = 7500 -> capped 7000
check('Value PPO individual OOP max 7000', oop('valuePpo', [person({ hospitalStays: 2 })]), 7000);
// HSA Saver: three stays 36000 + surgery 8000 = 44000 -> 3000 + 0.1 x 41000 = 7100 -> 6400;
// net 1040 + 6400 - 600 = 6840
check('HSA Saver individual OOP max net', run('hsa', [person({ hospitalStays: 3, outpatientSurgeries: 1 })]).netCost, 6840);

// ---------------------------------------------------------------------------
// 9. Family embedded deductible with the family cap binding
// ---------------------------------------------------------------------------
section('Family embedded deductible');

// Choice PPO family: 4 people each with one $8,000 surgery.
// Each person would owe the $1,200 individual deductible (4800 total) but the family deductible
// stops at $2,400. In claim order: two people pay 1200 + 15% x 6800 = 2220; the other two pay
// 15% x 8000 = 1200. Total = 2 x 2220 + 2 x 1200 = 6840 (< 9600). Deductible paid = 2400.
// (The engine spreads the family deductible evenly, 600 each: 4 x (600 + 15% x 7400) = 4 x 1710 =
// 6840, the same total because every bill has the same 15% rate.)
const fourSurgeries = [1, 2, 3, 4].map((i) => person({ outpatientSurgeries: 1 }, `P${i}`));
const famPpo = run('choicePpo', fourSurgeries, 'family');
check('Choice PPO family deductible capped at 2400', famPpo.deductiblePaid, 2400);
check('Choice PPO family 4 surgeries OOP', famPpo.totalOutOfPocket, 6840);
// net = 15340 + 6840 = 22180
check('Choice PPO family 4 surgeries net', famPpo.netCost, 22180);

// Two people (their two individual deductibles, 2 x 1200, exactly meet the family 2400): 2 x 2220 = 4440
const twoSurg = run('choicePpo', [person({ outpatientSurgeries: 1 }, 'A'), person({ outpatientSurgeries: 1 }, 'B'), person({}, 'C')], 'employeeChildren');
check('Choice PPO two surgeries, embedded deductible 2400', twoSurg.deductiblePaid, 2400);
check('Choice PPO two surgeries OOP 4440', twoSurg.totalOutOfPocket, 4440);

// EPO family: 3 people each 10 labs ($1000): individual ded 600 each = 1800 > family 1200.
// Labs are no charge after deductible, so the family pays exactly 1200.
check('EPO family deductible cap 1200', oop('epo', [1, 2, 3, 4].map((i) => person(i < 4 ? { labXrayCount: 10 } : {}, `P${i}`)), 'family'), 1200);

// HSA Saver embedded, 3 people each with one $8,000 surgery: individual deductibles 3 x 3000 = 9000
// exceed the $6,000 family deductible. Claim order: 3500 + 3500 + 10% x 8000 = 7800 (under the
// 12800 family OOP max).
check('HSA Saver family: family deductible binds',
  oop('hsa', [1, 2, 3, 4].map((i) => person(i < 4 ? { outpatientSurgeries: 1 } : {}, `P${i}`)), 'family'), 7800);

// ---------------------------------------------------------------------------
// 10. Family OOP max
// ---------------------------------------------------------------------------
section('Family OOP max');

// EPO family: 3 people each with three 3-day stays (copay 1600 for the year's 4 days) and a
// monthly $5,000 specialty drug (12 x 200 = 2400). Each: 4000 of copays -> individual cap 3750
// (no deductible credited, already past the max) -> 11250 -> family cap 7500.
const epoFam = run('epo', [1, 2, 3, 4].map((i) => person(i < 4 ? { hospitalStays: 3, specialtyRxPerMonth: 1 } : {}, `P${i}`)), 'family');
check('EPO family OOP max 7500', epoFam.totalOutOfPocket, 7500);
checkTrue('EPO family hitFamilyOopMax flag', epoFam.hitFamilyOopMax);
// net = 8970 + 7500 = 16470
check('EPO family OOP max net', epoFam.netCost, 16470);
// Choice PPO family: 4 people each two 3-day stays (24000). The $2,400 family deductible is shared
// (600 each): each owes 600 + 15% x 23400 = 4110 -> 16440 -> family cap 9600
check('Choice PPO family OOP max 9600', oop('choicePpo', [1, 2, 3, 4].map((i) => person({ hospitalStays: 2 }, `P${i}`)), 'family'), 9600);
// Employee + spouse on Value PPO, both two stays: each 2000 + 25% x 22000 = 7500 -> capped at 7000
// -> 14000 = family cap 14000
check('Value PPO E+S both at individual max = 14000', oop('valuePpo', [person({ hospitalStays: 2 }, 'E'), person({ hospitalStays: 2 }, 'S')], 'employeeSpouse'), 14000);

// ---------------------------------------------------------------------------
// 11. Aggregate vs embedded family accumulation (familyAccumulation on the plan)
// ---------------------------------------------------------------------------
section('Aggregate vs embedded family accumulation');

const hsaAgg = aggregateOf('hsa');
const oneHeavy = [person({ hospitalStays: 1, outpatientSurgeries: 1 }, 'E'), person({}, 'S'), person({}, 'C1'), person({}, 'C2')];
// Embedded: 20000 -> 3000 + 10% x 17000 = 4700 (under the 6400 individual cap)
check('HSA Saver embedded, one $20k user = 4700', oop('hsa', oneHeavy, 'family'), 4700);
// Aggregate: 6000 + 10% x 14000 = 7400; no individual cap; family cap 12800 not reached
check('HSA Saver aggregate, one $20k user = 7400', oop(hsaAgg, oneHeavy, 'family'), 7400);
// net: 5330 + 7400 - 1200 = 11530
check('HSA Saver aggregate net', run(hsaAgg, oneHeavy, 'family').netCost, 11530);
// Aggregate, 5 stays + 2 surgeries = 60000 + 16000 = 76000: 6000 + 10% x 70000 = 13000. No one
// person pays more than the ACA self-only limit ($12,000 for 2027, the newest bundled figure, used
// when no plan year is given), even on an aggregate plan -> 12000 (under the 12800 family cap).
const veryHeavy = [person({ hospitalStays: 5, outpatientSurgeries: 2 }, 'E'), person({}, 'S')];
check('HSA Saver aggregate, one heavy person capped at the ACA self-only limit 12000', oop(hsaAgg, veryHeavy, 'employeeSpouse'), 12000);
checkTrue('... and flagged as at their own cap', run(hsaAgg, veryHeavy, 'employeeSpouse').people[0].hitIndividualOopMax);
// Without the ACA cap (perPersonOopLimit: null) the old rule: 13000 -> family cap 12800
check('HSA Saver aggregate without the ACA cap -> family cap 12800', oop(hsaAgg, veryHeavy, 'employeeSpouse', { perPersonOopLimit: null }), 12800);
// The cap follows the plan year (data/costSharing/limits.json): 2027 12,000; 2024 9,450 (CMS
// guidance of 2022-12-12). 2024: E owes 13000 -> capped 9450; the household limit is
// min(family max 12800, 18900, 2 people x 9450 = 18900) = 12800, not reached -> 9450.
check('ACA cap looked up for plan year 2027 = 12000', oop(hsaAgg, veryHeavy, 'employeeSpouse', { hsa: { hsaChoice: 'custom', hsaContribution: 0, employerHsaMinPerPaycheck: { employee: 0, employeeSpouse: 0, employeeChildren: 0, family: 0 }, planYear: 2027 } }), 12000);
check('plan year 2024 uses the 2024 federal limit 9450', oop(hsaAgg, veryHeavy, 'employeeSpouse', { hsa: { hsaChoice: 'custom', hsaContribution: 0, employerHsaMinPerPaycheck: { employee: 0, employeeSpouse: 0, employeeChildren: 0, family: 0 }, planYear: 2024 } }), 9450);
// A plan year before every bundled figure (2020) uses the first bundled year's (2024): 9450 too.
check('plan year 2020 falls back to the first bundled year (9450)', oop(hsaAgg, veryHeavy, 'employeeSpouse', { hsa: { hsaChoice: 'custom', hsaContribution: 0, employerHsaMinPerPaycheck: { employee: 0, employeeSpouse: 0, employeeChildren: 0, family: 0 }, planYear: 2020 } }), 9450);
// Grandfathered plans are exempt: back to the plan's own rule, 13000 -> family cap 12800.
check('grandfathered plan: no federal cap -> family cap 12800', oop({ ...hsaAgg, grandfathered: true }, veryHeavy, 'employeeSpouse'), 12800);

// A wide aggregate plan (family deductible 6000, family OOP max 30000, 10% coinsurance) so the
// family maximum does not hide the per-person cap.
const wideAgg: PlanDoc = { ...hsaAgg, id: 'hsa-wide-aggregate', oopMaxIndividual: 15000, oopMaxFamily: 30000 };
const eightStays = (name: string) => person({ hospitalStays: 8 }, name); // 8 x 3 x 4000 = 96000
// One heavy member (96000) and one moderate (one stay + one surgery = 20000). Each person's share
// of the family deductible is pro rata to their deductible-eligible bills, but no more than the room
// below their own cap: E min(96000, 12000) = 12000, S min(20000, 12000) = 12000 -> 3000 each.
// E: 3000 + 10% x 93000 = 12300 -> capped 12000. S: 3000 + 10% x 17000 = 4700. Total 16700.
const oneHeavyWide = [eightStays('E'), person({ hospitalStays: 1, outpatientSurgeries: 1 }, 'S')];
check('Wide aggregate, one heavy member: 12000 + 4700 = 16700', oop(wideAgg, oneHeavyWide, 'employeeSpouse'), 16700);
check('Wide aggregate, one heavy member: heavy person pays 12000', run(wideAgg, oneHeavyWide, 'employeeSpouse').people[0].total, 12000);
check('Wide aggregate, one heavy member: deductible paid 6000', run(wideAgg, oneHeavyWide, 'employeeSpouse').deductiblePaid, 6000);
// Without the ACA cap: one uniform 10% rate, so 6000 + 10% x (116000 - 6000) = 17000.
check('Wide aggregate, one heavy member, no ACA cap = 17000', oop(wideAgg, oneHeavyWide, 'employeeSpouse', { perPersonOopLimit: null }), 17000);
// Two heavy members (96000 each): rooms 12000 + 12000 -> 3000 of the deductible each; each
// 3000 + 10% x 93000 = 12300 -> 12000. Total 24000: the 300 each would owe above their cap does not
// count toward the 30000 family maximum. (No ACA cap: 6000 + 10% x 186000 = 24600.)
const twoHeavyWide = [eightStays('E'), eightStays('S')];
check('Wide aggregate, two heavy members: 2 x 12000 = 24000', oop(wideAgg, twoHeavyWide, 'employeeSpouse'), 24000);
check('Wide aggregate, two heavy members, no ACA cap = 24600', oop(wideAgg, twoHeavyWide, 'employeeSpouse', { perPersonOopLimit: null }), 24600);
// The household limit is min(plan family max 30000, federal other-than-self-only 24000,
// 2 people x 12000 = 24000) = 24000: reached exactly.
check('Wide aggregate, two people: household limit min(30000, 24000, 2 x 12000) = 24000', run(wideAgg, twoHeavyWide, 'employeeSpouse').oopMaxLimit, 24000);
checkTrue('Wide aggregate, two heavy members: household limit reached', run(wideAgg, twoHeavyWide, 'employeeSpouse').hitFamilyOopMax);
// Three heavy members on a family tier: each capped at 12000 (36000 in all) but the household at
// the federal other-than-self-only limit, 24000 (the plan's 30000 family maximum is above it).
check('Wide aggregate, three heavy members: household capped at the federal 24000', oop(wideAgg, [eightStays('E'), eightStays('S'), eightStays('C1'), person({}, 'C2')], 'family'), 24000);
// Worst case uses the capped household limit: premiums 205 x 26 = 5330 + 24000 - employer 1200 = 28130.
check('Wide aggregate family worst case uses the federal limit: 5330 + 24000 - 1200', run(wideAgg, [eightStays('E'), person({}, 'S'), person({}, 'C1')], 'family').worstCase, 28130);
// A small household cannot reach a larger family maximum: one adult and one child on the family
// tier of the embedded plan (individual 15000 -> 12000 each): min(30000, 24000, 2 x 12000) = 24000;
// on the HSA fixture (individual 6400): min(12800, 24000, 2 x 6400) = 12800.
check('small household: limit min(family, 2 x per-person cap) = 12800', run('hsa', [person({}, 'E'), person({}, 'C1')], 'family').oopMaxLimit, 12800);
// Embedded plan whose individual maximum (15000) is above the ACA limit: each person stops at
// 12000. E: 3000 + 10% x 93000 = 12300 -> 12000; with the family deductible 6000 = 2 x 3000.
const wideEmb: PlanDoc = { ...wideAgg, id: 'hsa-wide-embedded', familyAccumulation: 'embedded' };
check('Wide embedded (individual max 15000), two heavy members: 2 x 12000', oop(wideEmb, twoHeavyWide, 'employeeSpouse'), 24000);
// Employee-only coverage: min(plan individual maximum 15000, federal self-only 12000) = 12000;
// 3000 + 10% x 93000 = 12300 -> 12000.
check('Employee-only: plan maximum 15000 above the federal 12000 -> 12000', oop(wideAgg, [eightStays('E')], 'employee'), 12000);
// Worst case: premiums 40 x 26 = 1040 + 12000 - employer 600 = 12440.
check('Employee-only worst case uses the federal limit: 1040 + 12000 - 600', run(wideAgg, [eightStays('E')], 'employee').worstCase, 12440);
check('Employee-only, grandfathered: the plan maximum applies, 12300', oop({ ...wideAgg, grandfathered: true }, [eightStays('E')], 'employee'), 12300);
// Light user (2150 of bills, all below either deductible) pays the same either way
const light = [copayUser, person({}, 'S')];
check('HSA Saver aggregate light user = embedded = 2150', oop(hsaAgg, light, 'employeeSpouse'), 2150);
// Two people each $5,000 of imaging-type bills: embedded -> each 3000 + 10% x 2000 = 3200, total 6400.
// Aggregate: 10000 total -> 6000 + 10% x 4000 = 6400 (same: uniform rate)
const twoMid = [person({ imagingCount: 2, outpatientSurgeries: 0, labXrayCount: 20 }, 'E'), person({ imagingCount: 2, labXrayCount: 20 }, 'S')];
// each: 2x1500 + 20x100 = 5000
check('HSA Saver two $5k users embedded = 6400', oop('hsa', twoMid, 'employeeSpouse'), 6400);
check('HSA Saver two $5k users aggregate = 6400', oop(hsaAgg, twoMid, 'employeeSpouse'), 6400);
// Aggregate has no effect on employee-only coverage
check('Aggregate ignored for employee-only', oop(hsaAgg, [oneHeavy[0]], 'employee'), 4700);

// Aggregate on a non-HSA plan (Choice PPO: deductible 1200/2400, OOP max 4800/9600).
const ppoAgg = aggregateOf('choicePpo');
// Embedded: 20000 -> 1200 + 15% x 18800 = 4020 (under the 4800 individual max)
check('Choice PPO embedded, one $20k user = 4020', oop('choicePpo', oneHeavy, 'family'), 4020);
// Aggregate: the whole $2,400 family deductible first: 2400 + 15% x 17600 = 5040; no individual
// cap, family cap 9600 not reached
check('Choice PPO aggregate, one $20k user = 5040', oop(ppoAgg, oneHeavy, 'family'), 5040);
check('Choice PPO aggregate deductible paid = 2400', run(ppoAgg, oneHeavy, 'family').deductiblePaid, 2400);
// Four $8,000 surgeries: the family deductible binds either way -> 2400 + 15% x 29600 = 6840
check('Choice PPO aggregate, four surgeries = embedded = 6840', oop(ppoAgg, [1, 2, 3, 4].map((i) => person({ outpatientSurgeries: 1 }, `P${i}`)), 'family'), 6840);
// Copays still ignore the deductible: 4 PCP visits x 20 = 80 on top
check('Choice PPO aggregate + 4 PCP copays = 5120',
  oop(ppoAgg, [withUsage(oneHeavy[0], { pcpVisits: 4 }), ...oneHeavy.slice(1)], 'family'), 5120);
// Employee-only: aggregate does nothing -> 4020
check('Choice PPO aggregate ignored for employee-only', oop(ppoAgg, [oneHeavy[0]], 'employee'), 4020);

// ---------------------------------------------------------------------------
// 12. Tier 1 provider toggle (4 PCP + 4 specialist visits)
// ---------------------------------------------------------------------------
section('Tier 1 providers');

const doc = person({ pcpVisits: 4, specialistVisits: 4 });
check('Choice PPO non-Tier 1: 4x20 + 4x45 = 260', oop('choicePpo', [doc]), 260);
check('Choice PPO Tier 1: 4x5 + 4x25 = 120', oop('choicePpo', [doc], 'employee', { tier1Providers: true }), 120);
check('Value PPO non-Tier 1: 4x15 + 4x35 = 200', oop('valuePpo', [doc]), 200);
check('Value PPO Tier 1: 4x0 + 4x20 = 80', oop('valuePpo', [doc], 'employee', { tier1Providers: true }), 80);
check('EPO ignores Tier 1: 4x30 + 4x55 = 340', oop('epo', [doc], 'employee', { tier1Providers: true }), 340);
check('HSA Saver ignores Tier 1: 4x150 + 4x250 = 1600', oop('hsa', [doc], 'employee', { tier1Providers: true }), 1600);

// ---------------------------------------------------------------------------
// 13. Mail order (4 x 90-day fills a year at the mail copay)
// ---------------------------------------------------------------------------
section('Mail order');

const threeRx = person({ genericRxPerMonth: 1, preferredRxPerMonth: 1, nonPreferredRxPerMonth: 1 });
check('EPO retail: 12 x (5+40+75) = 1440', oop('epo', [threeRx]), 1440);
check('EPO mail: 4 x (10+100+180) = 1160', oop('epo', [threeRx], 'employee', { mailOrder: true }), 1160);
check('Choice PPO retail: 12 x (8+35+65) = 1296', oop('choicePpo', [threeRx]), 1296);
check('Choice PPO mail: 4 x (16+90+160) = 1064', oop('choicePpo', [threeRx], 'employee', { mailOrder: true }), 1064);
check('Value PPO mail: 4 x (14+95+200) = 1236', oop('valuePpo', [threeRx], 'employee', { mailOrder: true }), 1236);
// Two generics a month by mail on EPO: 8 fills x $10 = 80
check('EPO mail 2 generics/month = 8 x 10', oop('epo', [person({ genericRxPerMonth: 2 })], 'employee', { mailOrder: true }), 80);
// HSA Saver mail, generic only: 4 fills x (3 x $20) = 240 of bills, below the deductible -> pay 240
check('HSA Saver mail generic below deductible = full price 240',
  oop('hsa', [person({ genericRxPerMonth: 1 })], 'employee', { mailOrder: true }), 240);
// HSA Saver mail preferred: 4 fills x 900 = 3600 (S). After-deductible: 4 x $125 = 500.
// OOP = 3000 + 500 x (600/3600) = 3083.33
check('HSA Saver mail preferred straddling deductible',
  oop('hsa', [person({ preferredRxPerMonth: 1 })], 'employee', { mailOrder: true }), 3000 + (500 * 600) / 3600);
// Same drug retail: 12 x 300 = 3600; after 12 x $50 = 600 -> 3000 + 600 x 600/3600 = 3100
check('HSA Saver retail preferred straddling deductible',
  oop('hsa', [person({ preferredRxPerMonth: 1 })]), 3000 + (600 * 600) / 3600);
// HSA Saver with deductible already exceeded by a surgery: surgery 8000 + mail preferred 3600 = 11600 S;
// after = 800 + 500 = 1300; OOP = 3000 + 1300 x 8600/11600 = 3000 + 963.79 = 3963.79
check('HSA Saver surgery + mail preferred',
  oop('hsa', [person({ outpatientSurgeries: 1, preferredRxPerMonth: 1 })], 'employee', { mailOrder: true }),
  3000 + (1300 * 8600) / 11600);
// Mail order doesn't touch specialty (30-day only): EPO 1 specialty/month -> 12 x 200 = 2400 either way
check('Mail order leaves specialty at 12 fills', oop('epo', [person({ specialtyRxPerMonth: 1 })], 'employee', { mailOrder: true }), 2400);

// ---------------------------------------------------------------------------
// 14. Specialty drug caps
// ---------------------------------------------------------------------------
section('Specialty drugs');

const spec = person({ specialtyRxPerMonth: 1 });
// EPO 25% ($200 max): $5000 fill -> 1250 capped to 200 -> 12 x 200 = 2400
check('EPO specialty $5000 fill: 12 x 200', oop('epo', [spec]), 2400);
// $600 fill -> 25% = 150 (< 200) -> 1800
check('EPO specialty $600 fill: 12 x 150', oop('epo', [spec], 'employee', {}, { ...P, rxSpecialty: 600 }), 1800);
// Choice PPO 25% ($300 max): $5000 -> 300 -> 3600; $500 -> 125 -> 1500
check('Choice PPO specialty $5000 fill: 12 x 300', oop('choicePpo', [spec]), 3600);
check('Choice PPO specialty $500 fill: 12 x 125', oop('choicePpo', [spec], 'employee', {}, { ...P, rxSpecialty: 500 }), 1500);
// Value PPO 15% ($175 max): $1000 -> 150 -> 1800
check('Value PPO specialty $1000 fill: 12 x 150', oop('valuePpo', [spec], 'employee', {}, { ...P, rxSpecialty: 1000 }), 1800);
// HSA Saver 20% after deductible ($350 max): $5000 x 12 = 60000 S; after 12 x 350 = 4200
// OOP = 3000 + 4200 x 57000/60000 = 6990 -> capped at 6400
check('HSA Saver specialty $5000 fill hits OOP max', oop('hsa', [spec]), 6400);
// HSA Saver $400 fill: S = 4800; per fill after = min(80, 350) = 80 -> 960
// OOP = 3000 + 960 x 1800/4800 = 3000 + 360 = 3360
check('HSA Saver specialty $400 fill', oop('hsa', [spec], 'employee', {}, { ...P, rxSpecialty: 400 }), 3360);

// ---------------------------------------------------------------------------
// 15. Pregnancy bundle (spouse pregnant, employee + spouse tier)
//     Bundle = 1 specialist visit + 10 labs + one 2-day delivery stay billed at $10,000.
// ---------------------------------------------------------------------------
section('Pregnancy bundle');

const preg = [person({}, 'Employee'), person({ pregnancy: true }, 'Spouse')];
// EPO: specialist 55; delivery facility 2 days x 400 = 800. Subject to the deductible: labs
// 10 x 100 = 1000 + delivery doctor fees 0.25 x 10000 = 2500 -> pay the 600 deductible.
// Total 55 + 800 + 600 = 1455
check('EPO pregnancy', oop('epo', preg, 'employeeSpouse'), 1455);
// Choice PPO: specialist 45 (no deductible). Subject S = labs 1000 (0% after) + delivery 10000 (15%
// after) = 11000; D = 1200. After-deductible owed if all were past it: 0 + 1500. Proportional
// split: 1500 x 9800/11000 = 1336.36. Total 45 + 1200 + 1336.36 = 2581.36
check('Choice PPO pregnancy', oop('choicePpo', preg, 'employeeSpouse'), 45 + 1200 + (1500 * 9800) / 11000);
check('Choice PPO pregnancy, Tier 1 (25 instead of 45)', oop('choicePpo', preg, 'employeeSpouse', { tier1Providers: true }), 25 + 1200 + (1500 * 9800) / 11000);
// Value PPO: 35 + 2000 + 2500 x 9000/11000 (= 2045.45) = 4080.45
check('Value PPO pregnancy', oop('valuePpo', preg, 'employeeSpouse'), 35 + 2000 + (2500 * 9000) / 11000);
// HSA Saver: S = 250 + 1000 + 10000 = 11250 -> 3000 + 10% x 8250 = 3825 (under the 6400 individual max)
check('HSA Saver pregnancy', oop('hsa', preg, 'employeeSpouse'), 3825);
// HSA Saver net = 3900 + 3825 - 1200 = 6525
check('HSA Saver pregnancy net', run('hsa', preg, 'employeeSpouse').netCost, 6525);
// Maternity category holds the bundle cost (EPO: 1455)
check('EPO pregnancy lands in maternity category', run('epo', preg, 'employeeSpouse').categoryTotals.maternity, 1455);

// ---------------------------------------------------------------------------
// 16. Regression: someone at the individual OOP max through copays must not shrink the
//     rest of the family's deductible.
// ---------------------------------------------------------------------------
section('Regression: capped person and family deductible');

// Choice PPO family. A, C, D: one MRI each (1500). Their individual deductibles (3 x 1200 = 3600)
// exceed the family 2400, so each is credited 800: 800 + 15% x 700 = 905 each = 2715.
// B: 9 ER visits x 545 = 4905 -> capped at 4800. Total = 2715 + 4800 = 7515.
// Giving B an MRI as well costs B nothing (already at the max) and B pays nothing toward the
// deductible, so A, C and D still owe their same deductible shares: total stays 7515.
const famBase = [
  person({ imagingCount: 1 }, 'A'),
  person({ emergencyRoomVisits: 9 }, 'B'),
  person({ imagingCount: 1 }, 'C'),
  person({ imagingCount: 1 }, 'D'),
];
const famMore = famBase.map((p) => (p.name === 'B' ? withUsage(p, { imagingCount: 1 }) : p));
check('Capped member, before extra MRI', oop('choicePpo', famBase, 'family'), 7515);
check('Capped member, after extra MRI (unchanged)', oop('choicePpo', famMore, 'family'), 7515);

// ---------------------------------------------------------------------------
// 16b. EPO hospital day cap per year, EPO professional-fee deductible,
//      PPO labs vs deductible, echocardiograms
// ---------------------------------------------------------------------------
section('EPO hospital stays: 4 copay days per year');

// One person, three 2-day stays in the year: 6 days, copay only for the first 4 -> 4 x 400 = 1600.
// (Per-admission reading would be 6 x 400 = 2400.) Doctor fees 0.25 x (3 x 8000) = 6000 -> 600.
// Total 1600 + 600 = 2200.
const threeStays = person({ hospitalStays: 3, hospitalDaysPerStay: 2 });
check('EPO 3 stays x 2 days, one person: copay capped at 4 days + deductible', oop('epo', [threeStays]), 2200);
check('EPO 3 stays x 2 days: deductible paid 600', run('epo', [threeStays]).deductiblePaid, 600);
// Two 3-day stays: 6 days, still 4 x 400 = 1600; doctor fees 0.25 x 24000 = 6000 -> 600. Total 2200.
check('EPO 2 stays x 3 days, one person = 2200', oop('epo', [person({ hospitalStays: 2, hospitalDaysPerStay: 3 })]), 2200);
// The cap is per person: employee + spouse, one 3-day stay each. Each 1200 + 600 = 1800; the two
// $600 deductibles together meet the $1,200 family deductible exactly. Total 3600.
check('EPO day cap is per person (E+S each one 3-day stay = 3600)',
  oop('epo', [person({ hospitalStays: 1 }, 'E'), person({ hospitalStays: 1 }, 'S')], 'employeeSpouse'), 3600);
// The cap is shared with a delivery by the same person (same "4 days per year" limit):
// 3-day stay uses 3 days (1200); the 2-day delivery gets only 1 more copay day (400).
// Specialist 55. Subject: stay doctor fees 3000 + labs 1000 + delivery doctor fees 2500 -> 600.
// Total 55 + 1200 + 400 + 600 = 2255.
check('EPO stay + delivery, same person: shared 4-day cap',
  oop('epo', [person({ hospitalStays: 1, hospitalDaysPerStay: 3, pregnancy: true })]), 2255);

section('EPO outpatient surgery: facility copay + surgeon fees after deductible');

// $8,000 surgery: facility copay 400 + surgeon part 0.25 x 8000 = 2000 -> deductible 600. Total 1000.
check('EPO one $8,000 surgery = 400 copay + 600 deductible', oop('epo', [person({ outpatientSurgeries: 1 })]), 1000);
// $2,000 surgery: copay 400 + surgeon part 0.25 x 2000 = 500 (all deductible). Total 900.
check('EPO one $2,000 surgery = 400 + 500', oop('epo', [person({ outpatientSurgeries: 1 })], 'employee', {}, { ...P, outpatientSurgery: 2000 }), 900);
// $400 procedure: facility part 0.75 x 400 = 300 < 400, so the copay is 300; surgeon part 100 -> 100.
// Total 400 = the whole bill (never more than the bill).
check('EPO $400 procedure never costs more than the bill', oop('epo', [person({ outpatientSurgeries: 1 })], 'employee', {}, { ...P, outpatientSurgery: 400 }), 400);
// Two $8,000 surgeries: copays 800; surgeon part 4000 -> 600. Total 1400.
check('EPO two surgeries = 800 copays + 600 deductible', oop('epo', [person({ outpatientSurgeries: 2 })]), 1400);
// Deductible already met by labs: 10 labs (1000) + surgery. Subject 1000 + 2000 = 3000 -> 600.
// Copay 400. Total 1000 (labs and surgeon fees free past the deductible).
check('EPO surgery + 10 labs share one $600 deductible', oop('epo', [person({ outpatientSurgeries: 1, labXrayCount: 10 })]), 1000);

section('PPO labs vs deductible');

// Choice PPO, 5 labs = 500 < 1200 deductible -> full price 500.
check('Choice PPO 5 labs below deductible = 500', oop('choicePpo', [person({ labXrayCount: 5 })]), 500);
check('Choice PPO 5 labs: all deductible', run('choicePpo', [person({ labXrayCount: 5 })]).deductiblePaid, 500);
// Choice PPO, 15 labs = 1500 -> 1200 deductible, rest no charge -> 1200.
check('Choice PPO 15 labs above deductible = 1200', oop('choicePpo', [person({ labXrayCount: 15 })]), 1200);
// Value PPO, 5 labs = 500 -> 500; 30 labs = 3000 -> 2000.
check('Value PPO 5 labs below deductible = 500', oop('valuePpo', [person({ labXrayCount: 5 })]), 500);
check('Value PPO 30 labs above deductible = 2000', oop('valuePpo', [person({ labXrayCount: 30 })]), 2000);
// Office copays don't touch the deductible. 4 PCP (4 x 20 = 80) + 5 labs (500) = 580.
check('Choice PPO 4 PCP + 5 labs = 80 + 500', oop('choicePpo', [person({ pcpVisits: 4, labXrayCount: 5 })]), 580);
// Mixed with an MRI: S = 1500 labs (0% after) + 1500 MRI (15% after) = 3000; D = 1200;
// after-if-all = 225; proportional split 225 x 1800/3000 = 135. Total 1335.
check('Choice PPO 15 labs + 1 MRI (proportional split) = 1335', oop('choicePpo', [person({ labXrayCount: 15, imagingCount: 1 })]), 1335);

section('Echocardiograms / ultrasounds (charged like a diagnostic test)');

const oneEcho = person({ echoCount: 1 });
const twoEcho = person({ echoCount: 2 });
const threeEcho = person({ echoCount: 3 });
// One echo at $1,200:
check('EPO 1 echo: 1200 -> 600 deductible, then free', oop('epo', [oneEcho]), 600);
check('Choice PPO 1 echo: 1200 = the 1200 deductible', oop('choicePpo', [oneEcho]), 1200);
check('Value PPO 1 echo: 1200 < 2000 -> full price', oop('valuePpo', [oneEcho]), 1200);
check('HSA Saver 1 echo: 1200 < 3000 -> full price', oop('hsa', [oneEcho]), 1200);
// Two echoes (2400): EPO 600, Choice PPO 1200, Value PPO 2000, HSA Saver 2400
check('EPO 2 echoes = 600', oop('epo', [twoEcho]), 600);
check('Choice PPO 2 echoes = 1200', oop('choicePpo', [twoEcho]), 1200);
check('Value PPO 2 echoes = 2000', oop('valuePpo', [twoEcho]), 2000);
check('HSA Saver 2 echoes = 2400', oop('hsa', [twoEcho]), 2400);
// Three echoes (3600): Value PPO -> 2000; HSA Saver -> 3000 + 10% x 600 = 3060
check('Value PPO 3 echoes = 2000', oop('valuePpo', [threeEcho]), 2000);
check('HSA Saver 3 echoes = 3000 + 60 = 3060', oop('hsa', [threeEcho]), 3060);
// Echo is not MRI/CT: Choice PPO with both at $1,500 -> echo 1200 + 0% = 1200, MRI 1200 + 15% x 300 = 1245
check('Choice PPO $1,500 echo = 1200 (vs MRI 1245)', oop('choicePpo', [oneEcho], 'employee', {}, { ...P, echo: 1500 }), 1200);
check('Echo lands in diagnostics category', run('epo', [oneEcho]).categoryTotals.diagnostics, 600);

// ---------------------------------------------------------------------------
// 16c. A standard simple-fracture coverage example (self-only), total cost $2,800:
//      ER care, an X-ray, crutches, and physical therapy.
//
// Prices chosen so the bill splits cleanly:
//   - ER bill 1200 (Choice PPO: 200 copay + 15% x 1000 = 350; Value PPO: 275 + 25% x 925 = 506.25)
//   - 5 PT visits at $134
//   - X-ray + crutches = 930, folded into one diagnostic item. The calculator has no DME input;
//     on every plan here DME and X-rays both go to the deductible first, so this changes nothing.
//   - total = 1200 + 930 + 5 x 134 = 2800
// ---------------------------------------------------------------------------
section('Coverage example: simple fracture');

const miaPrices: PriceAssumptions = { ...P, emergencyRoom: 1200, labXray: 930, physicalTherapy: 134 };
const mia = person({ emergencyRoomVisits: 1, labXrayCount: 1, physicalTherapyVisits: 5 }, 'Patient');
const miaRun = (k: PlanKey) => run(k, [mia], 'employee', {}, miaPrices);
// EPO: ER 325 + PT 5 x 40 = 525 copays; x-ray/DME 930 -> 600 deductible, rest no charge. Total 1125.
check('Fracture EPO total = 1125', miaRun('epo').totalOutOfPocket, 1125);
check('Fracture EPO deductible = 600', miaRun('epo').deductiblePaid, 600);
// Choice PPO: ER 200 + 15% x 1000 = 350; PT 5 x 35 = 175; deductible 930. Total 1455.
check('Fracture Choice PPO total = 1455', miaRun('choicePpo').totalOutOfPocket, 1455);
check('Fracture Choice PPO deductible = 930', miaRun('choicePpo').deductiblePaid, 930);
// Value PPO: ER 275 + 25% x 925 = 506.25; PT 5 x 45 = 225; deductible 930. Total 1661.25.
check('Fracture Value PPO total = 1661.25', miaRun('valuePpo').totalOutOfPocket, 1661.25);
check('Fracture Value PPO deductible = 930', miaRun('valuePpo').deductiblePaid, 930);
// HSA Saver: everything is under the 3000 deductible -> 2800.
check('Fracture HSA Saver total = 2800', miaRun('hsa').totalOutOfPocket, 2800);
check('Fracture HSA Saver deductible = 2800', miaRun('hsa').deductiblePaid, 2800);

// ---------------------------------------------------------------------------
// 16d. Care the plan does not cover (CostShare 'notCovered', schema 9): the full bill is yours,
//      outside the deductible and every out-of-pocket cap, and it never makes other care cheaper.
// ---------------------------------------------------------------------------
section('Care the plan does not cover');
{
  const NC = { kind: 'notCovered' as const };
  const epoNC: PlanDoc = { ...plans.epo, id: 'epo-nc', services: { ...plans.epo.services, chiroAcupuncture: NC } };
  const hsaNC: PlanDoc = { ...plans.hsa, id: 'hsa-nc', services: { ...plans.hsa.services, chiroAcupuncture: NC } };
  // EPO, 10 chiropractic visits at $75 = 750, all yours, none of it toward the deductible.
  const chiro = person({ chiroAcupunctureVisits: 10 });
  const r1 = run(epoNC, [chiro]);
  check('EPO not covered: 10 x 75 = 750 reported apart', r1.notCoveredCost, 750);
  check('... out-of-pocket (covered care) stays 0', r1.totalOutOfPocket, 0);
  check('... nothing toward the deductible', r1.deductiblePaid, 0);
  // net = premiums 85 x 26 = 2210 + 0 + 750 = 2960
  check('... net cost = 2210 + 750', r1.netCost, 2960);
  const line = r1.people[0].items.find((it) => it.service === 'chiroAcupuncture')!;
  checkTrue('... its line says so and costs the full bill', line.notCovered === true && line.rule === 'Not covered by this plan: you pay the full price' && Math.abs(line.cost - 750) < EPS && line.deductiblePortion === 0, JSON.stringify(line));
  check('... and is outside the category totals (they add up to covered care)', r1.categoryTotals.visits, 0);
  // With 10 labs ($1,000): the labs still pay the whole $600 deductible (750 of chiro did not count toward it).
  const both = person({ chiroAcupunctureVisits: 10, labXrayCount: 10 });
  check('EPO labs + not-covered chiro: out-of-pocket 600 (the labs alone)', oop(epoNC, [both]), 600);
  check('... same as the labs without chiro', oop(epoNC, [person({ labXrayCount: 10 })]), 600);
  check('... net 2210 + 600 + 750 = 3560', run(epoNC, [both]).netCost, 3560);
  // HSA Saver: a $20,000 uncovered bill (100 visits at $200) is not capped at the $6,400 maximum and
  // does not make a $1,500 MRI free: the MRI stays below the $3,000 deductible -> 1500.
  const big = person({ chiroAcupunctureVisits: 100, imagingCount: 1 });
  const bigPrices = { ...P, chiroAcupuncture: 200 };
  const r2 = run(hsaNC, [big], 'employee', {}, bigPrices);
  check('HSA not covered $20,000: reported in full', r2.notCoveredCost, 20000);
  check('... the MRI still costs its 1500 (not made free by the uncovered bill)', r2.totalOutOfPocket, 1500);
  // net = 1040 + 1500 + 20000 - 600 = 21940; worst case stays the contractual 1040 + 6400 - 600 = 6840.
  check('... net = 1040 + 1500 + 20000 - 600', r2.netCost, 21940);
  check('... worst case stays premiums + maximum - employer money', r2.worstCase, 6840);
  checkTrue('... net cost minus uncovered care stays within the worst case', r2.netCost - r2.notCoveredCost <= r2.worstCase + EPS);
  // Bills path (population estimate): the same.
  const billR = calculatePlanCostFromBills(hsaNC, [{ name: 'A', bills: [{ service: 'chiroAcupuncture', quantity: 100, allowedTotal: 20000 }, { service: 'imaging', quantity: 1, allowedTotal: 1500 }] }], opts('employee'));
  checkTrue('bills path: $20,000 uncovered + $1,500 MRI -> 1500 covered, 20000 not covered', Math.abs(billR.totalOutOfPocket - 1500) < EPS && Math.abs(billR.notCoveredCost - 20000) < EPS);
  // FSA: unspent money is what is left after covered and uncovered costs. Election 1,000, chiro 750 -> 250 forfeited.
  const noMin = { employee: 0, employeeSpouse: 0, employeeChildren: 0, family: 0 };
  const t = applyTaxes(epoNC, r1, { enabled: true, mode: 'manual', income: 100000, filingStatus: 'single', state: null, federalRate: 0, stateRate: 0, payrollRate: 0, hsaContribution: 0, fsaContribution: 1000, employerHsaMinPerPaycheck: noMin });
  check('FSA forfeited = 1000 - 750 (uncovered care is paid from the FSA too)', t.fsaForfeited, 250);
  // A family: one person's uncovered bill does not count toward the family maximum either.
  const fam = run({ ...plans.choicePpo, services: { ...plans.choicePpo.services, chiroAcupuncture: NC } }, [person({ chiroAcupunctureVisits: 400 }, 'E'), person({ hospitalStays: 2 }, 'S')], 'employeeSpouse');
  // S: two 3-day stays 24000 -> 1200 + 15% x 22800 = 4620 (under the 4800 individual max); E: 400 x 75 = 30000 uncovered.
  check('family: covered care unchanged by the uncovered bill (4620)', fam.totalOutOfPocket, 4620);
  check('family: uncovered 30000 on top', fam.notCoveredCost, 30000);
}

// ---------------------------------------------------------------------------
// 16e. The plan's own pregnancy rows (PlanDoc.maternity, schema 9). The doctor part of a childbirth
//      stay is the survey's `deliveryStay` share, fixed here at 30%.
// ---------------------------------------------------------------------------
section("The plan's own pregnancy rows");
{
  const shares = { doctorFeeShares: { deliveryStay: 0.3 } };
  const mat = { officeVisits: { kind: 'coinsurance' as const, rate: 0.1 }, deliveryFacility: { kind: 'copay' as const, amount: 500 }, deliveryProfessional: { kind: 'coinsurance' as const, rate: 0.2 } };
  const ppoM: PlanDoc = { ...plans.choicePpo, id: 'choice-m', maternity: mat };
  const mom = [person({ pregnancy: true }, 'Mom')];
  // Without the block: today's rule (specialist copay 45; delivery on the 15% hospital rule):
  // 45 + 1200 + 1500 x 9800/11000 = 2581.36, as in the pregnancy bundle section.
  check('no pregnancy rows: unchanged (Choice PPO 2581.36)', oop('choicePpo', mom, 'employee', shares), 45 + 1200 + (1500 * 9800) / 11000);
  // With them: prenatal visit $250 at 10% after the deductible; labs 10 x 100 (0% after); delivery
  // $10,000 -> facility 7,000 at a $500 copay (outside the deductible), doctors 3,000 at 20% after it.
  // Subject 250 + 1000 + 3000 = 4250, D = 1200, after-if-all 25 + 0 + 600 = 625, share past the
  // deductible 3050/4250 -> 448.53. Total 500 + 1200 + 448.53 = 2148.53.
  check('pregnancy rows: Choice PPO = 500 + 1200 + 625 x 3050/4250', oop(ppoM, mom, 'employee', shares), 500 + 1200 + (625 * 3050) / 4250);
  const items = run(ppoM, mom, 'employee', shares).people[0].items.filter((it) => it.service === 'inpatient');
  checkTrue('delivery split into facility (7,000) and doctors (3,000) lines', items.length === 2 && Math.abs(items[0].allowedTotal - 7000) < EPS && Math.abs(items[1].allowedTotal - 3000) < EPS, JSON.stringify(items.map((i) => [i.label, i.allowedTotal])));
  // Per-day facility copay: $300/day up to 5 days per stay, 2-day delivery -> 600.
  const ppoDay: PlanDoc = { ...ppoM, maternity: { ...mat, deliveryFacility: { kind: 'perDayCopay', amount: 300, maxDays: 5 } } };
  check('per-day facility copay: 600 + 1200 + 448.53', oop(ppoDay, mom, 'employee', shares), 600 + 1200 + (625 * 3050) / 4250);
  // EPO (hospital rule with a 25% doctor share to the deductible) with pregnancy rows whose facility
  // copay also says doctor fees go to the deductible: the split replaces both, never stacked.
  // Prenatal copay 0; labs 1000 + doctors 3000 to the $600 deductible (free after); facility copay 1000.
  // Total 0 + 1000 + 600 = 1600.
  const epoM: PlanDoc = { ...plans.epo, id: 'epo-m', maternity: { officeVisits: { kind: 'copay', amount: 0 }, deliveryFacility: { kind: 'copay', amount: 1000, doctorFees: { rate: 0 } }, deliveryProfessional: { kind: 'coinsurance', rate: 0 } } };
  const er = run(epoM, mom, 'employee', shares);
  check('EPO with pregnancy rows: 1000 + 600', er.totalOutOfPocket, 1600);
  checkTrue('... neither delivery line sends doctor fees to the deductible again', er.people[0].items.filter((it) => it.service === 'inpatient').every((it) => !/toward the deductible/.test(it.rule)));
  // Bills path (population): $1,000 of prenatal visits on an HSA plan whose pregnancy row is 10% after
  // the deductible -> 1000 (below the $3,000 deductible); free without the block.
  const hsaM: PlanDoc = { ...plans.hsa, id: 'hsa-m', maternity: { officeVisits: { kind: 'coinsurance', rate: 0.1 }, deliveryFacility: { kind: 'perDayCopay', amount: 250, maxDays: 5 }, deliveryProfessional: { kind: 'coinsurance', rate: 0.1 } } };
  const prenatal = { service: 'preventive' as const, quantity: 5, allowedTotal: 1000, category: 'maternity' as const, maternity: 'prenatal' as const };
  check('bills: $1,000 prenatal under the pregnancy row = 1000', calculatePlanCostFromBills(hsaM, [{ name: 'M', bills: [prenatal] }], opts('employee', shares)).totalOutOfPocket, 1000);
  check('bills: the same without the block = 0 (preventive)', calculatePlanCostFromBills(plans.hsa, [{ name: 'M', bills: [prenatal] }], opts('employee', shares)).totalOutOfPocket, 0);
  // Prenatal 1000 + delivery 10,000 (2 nights): facility 7,000 -> 2 days x 250 = 500 outside the
  // deductible; doctors 3,000 and prenatal 1,000 subject to it: S = 4000, D = 3000, after-if-all
  // 100 + 300 = 400, share past 1000/4000 -> 100. Total 500 + 3000 + 100 = 3600.
  const delivery = { service: 'inpatient' as const, quantity: 1, allowedTotal: 10000, nights: 2, category: 'maternity' as const, maternity: 'delivery' as const, doctorFeeKey: 'deliveryStay' as const };
  check('bills: prenatal + delivery on the pregnancy rows = 3600', calculatePlanCostFromBills(hsaM, [{ name: 'M', bills: [prenatal, delivery] }], opts('employee', shares)).totalOutOfPocket, 3600);
  // Without the block the delivery uses the hospital rule (10% after the deductible): 3000 + 10% x 7000 = 3700.
  check('bills: without the block, today’s path (3000 + 700)', calculatePlanCostFromBills(plans.hsa, [{ name: 'M', bills: [prenatal, delivery] }], opts('employee', shares)).totalOutOfPocket, 3700);
  // A newborn's own separate stay (no maternity tag) keeps the ordinary hospital-stay rule.
  const babyStay = { service: 'inpatient' as const, quantity: 1, allowedTotal: 5000, nights: 3, category: 'birth' as const, doctorFeeKey: 'inpatientStayNonChildbirth' as const };
  check('bills: the baby’s own stay uses the hospital rule (5000 -> 3000 + 200)', calculatePlanCostFromBills(hsaM, [{ name: 'B', bills: [babyStay] }], opts('employee', shares)).totalOutOfPocket, 3200);
}

// ---------------------------------------------------------------------------
// 17. Invariants over random inputs
// ---------------------------------------------------------------------------
section('Invariants (random sweep)');

// Deterministic PRNG (mulberry32) so failures are reproducible.
let seed = 20270101;
function rand(): number {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const randInt = (max: number) => Math.floor(rand() * (max + 1));
/** Mostly zero, sometimes small, occasionally large. */
const sparse = (small: number, large: number) => {
  const r = rand();
  return r < 0.55 ? 0 : r < 0.9 ? randInt(small) : randInt(large);
};

type NumericField = Exclude<keyof PersonUsage, 'pregnancy'>;
const numericFields: NumericField[] = [
  'pcpVisits',
  'specialistVisits',
  'telehealthVisits',
  'urgentCareVisits',
  'emergencyRoomVisits',
  'hospitalStays',
  'hospitalDaysPerStay',
  'outpatientSurgeries',
  'mentalHealthVisits',
  'physicalTherapyVisits',
  'chiroAcupunctureVisits',
  'labXrayCount',
  'echoCount',
  'imagingCount',
  'genericRxPerMonth',
  'preferredRxPerMonth',
  'nonPreferredRxPerMonth',
  'specialtyRxPerMonth',
];

function randomPerson(name: string): TP {
  return person({
    pcpVisits: sparse(6, 30),
    specialistVisits: sparse(6, 30),
    telehealthVisits: sparse(4, 20),
    urgentCareVisits: sparse(3, 12),
    emergencyRoomVisits: sparse(2, 10),
    hospitalStays: sparse(1, 4),
    hospitalDaysPerStay: 1 + randInt(6),
    outpatientSurgeries: sparse(1, 4),
    mentalHealthVisits: sparse(12, 60),
    physicalTherapyVisits: sparse(12, 40),
    chiroAcupunctureVisits: sparse(10, 30),
    labXrayCount: sparse(8, 40),
    echoCount: sparse(1, 4),
    imagingCount: sparse(2, 8),
    genericRxPerMonth: sparse(3, 8),
    preferredRxPerMonth: sparse(2, 5),
    nonPreferredRxPerMonth: sparse(1, 3),
    specialtyRxPerMonth: rand() < 0.1 ? 1 : 0,
    pregnancy: rand() < 0.08,
  }, name);
}

function randomPrices(): PriceAssumptions {
  if (rand() < 0.5) return P;
  const scaled = { ...P };
  (Object.keys(scaled) as (keyof PriceAssumptions)[]).forEach((k) => {
    scaled[k] = Math.round(P[k] * (0.1 + rand() * 3));
  });
  return scaled;
}

const counts = { scenarios: 0, monotone: 0 };
const violations: Record<string, number> = {};
const firstViolation: Record<string, string> = {};
function invariant(name: string, ok: boolean, detail: () => string): void {
  if (!(name in violations)) violations[name] = 0;
  if (!ok) {
    if (violations[name] === 0) firstViolation[name] = detail();
    violations[name]++;
  }
}

for (let iter = 0; iter < 1500; iter++) {
  const tier = tiers[randInt(3)];
  const kids = 1 + randInt(2);
  const n = tier === 'employee' ? 1 : tier === 'employeeSpouse' ? 2 : tier === 'employeeChildren' ? 1 + kids : 2 + kids;
  const people = Array.from({ length: n }, (_, i) => randomPerson(`P${i + 1}`));
  const prices = randomPrices();
  const o = opts(tier, { tier1Providers: rand() < 0.5, mailOrder: rand() < 0.5 });
  const aggregateHsa = rand() < 0.5;
  // Half the aggregate runs use the wide aggregate plan (family max 30000), where the ACA per-person cap binds often.
  const wideHsa = rand() < 0.5;

  // A third of the runs: some services not covered and the plan's own pregnancy rows (schema 9).
  const extras = rand() < 0.33;
  for (const key of planOrder) {
    counts.scenarios++;
    const base = key === 'hsa' && aggregateHsa ? (wideHsa ? wideAgg : hsaAgg) : plans[key];
    const plan: PlanDoc = extras
      ? {
          ...base,
          services: { ...base.services, chiroAcupuncture: { kind: 'notCovered' }, ...(rand() < 0.5 ? { imaging: { kind: 'notCovered' as const } } : {}) },
          maternity: { officeVisits: base.services.specialist, deliveryFacility: { kind: 'perDayCopay', amount: 300, maxDays: 3 }, deliveryProfessional: { kind: 'coinsurance', rate: 0.2 } },
        }
      : base;
    const r = calculatePlanCost(plan, people, prices, o);
    const ctx = () => `${key} ${tier} ${JSON.stringify(o)} people=${JSON.stringify(people)}`;
    const aggregate = plan.familyAccumulation === 'aggregate' && tier !== 'employee';
    const oopLimit = tier === 'employee' ? plan.oopMaxIndividual : plan.oopMaxFamily;
    const dedLimit = tier === 'employee' ? plan.deductibleIndividual : plan.deductibleFamily;

    invariant('OOP never exceeds the applicable OOP max', r.totalOutOfPocket <= oopLimit + EPS, () => `${r.totalOutOfPocket} > ${oopLimit}: ${ctx()}`);
    invariant(
      'No person exceeds the individual OOP max (embedded)',
      aggregate || r.people.every((p) => p.total <= plan.oopMaxIndividual + EPS),
      ctx
    );
    invariant(
      'No person exceeds the ACA self-only limit (12000, the 2027 figure) on any tier',
      r.people.every((p) => p.total <= 12000 + EPS),
      ctx
    );
    invariant(
      'The household never exceeds the federal other-than-self-only limit (24000) on a multi-person tier',
      tier === 'employee' || r.totalOutOfPocket <= 24000 + EPS,
      ctx
    );
    invariant(
      'The household limit is min(plan family max, 24000, people x per-person cap) and never above it',
      tier === 'employee' || (r.oopMaxLimit <= Math.min(plan.oopMaxFamily, 24000) + EPS && r.totalOutOfPocket <= r.oopMaxLimit + EPS),
      ctx
    );
    invariant('OOP is never negative', r.totalOutOfPocket >= -EPS, ctx);
    invariant(
      'netCost = premiums + OOP + not covered - HSA',
      Math.abs(r.netCost - (plan.premiumPerPaycheck[tier] * FIXTURE_PAYCHECKS + r.totalOutOfPocket + r.notCoveredCost - plan.employerHSA[tier])) <= EPS,
      ctx
    );
    invariant('bestCase <= netCost and netCost - not covered <= worstCase', r.bestCase - EPS <= r.netCost && r.netCost - r.notCoveredCost <= r.worstCase + EPS, ctx);
    invariant(
      'Not covered = the full bills of the not-covered lines',
      Math.abs(r.notCoveredCost - r.people.reduce((s, p) => s + p.items.reduce((t, it) => t + (it.notCovered ? it.allowedTotal : 0), 0), 0)) <= 0.01 && r.notCoveredCost >= 0,
      ctx
    );
    invariant('Deductible paid never exceeds the applicable deductible', r.deductiblePaid <= dedLimit + EPS, () => `${r.deductiblePaid}: ${ctx()}`);
    invariant(
      'Each person pays at most the individual deductible (embedded)',
      aggregate || r.people.every((p) => p.deductiblePaid <= plan.deductibleIndividual + EPS),
      ctx
    );
    const catSum = Object.values(r.categoryTotals).reduce((a, b) => a + b, 0);
    invariant('Category totals add up to the uncapped OOP', Math.abs(catSum - r.uncappedOutOfPocket) <= 0.01, ctx);
    invariant(
      'No line item costs more than its bill',
      r.people.every((p) => p.items.every((it) => it.cost <= it.allowedTotal + EPS)),
      () => `${JSON.stringify(r.people.flatMap((p) => p.items.filter((it) => it.cost > it.allowedTotal + EPS)))} prices=${JSON.stringify(prices)}`
    );
    invariant('oopMaxSavings = uncapped - total', Math.abs(r.oopMaxSavings - (r.uncappedOutOfPocket - r.totalOutOfPocket)) <= EPS, ctx);

    // Monotonicity: more care never lowers out-of-pocket cost.
    for (let m = 0; m < 4; m++) {
      const who = randInt(people.length - 1);
      const field = numericFields[randInt(numericFields.length - 1)];
      const bump = 1 + randInt(rand() < 0.7 ? 1 : 10);
      const more = people.map((p, i) => (i === who ? withUsage(p, { [field]: p.usage[field] + bump }) : p));
      const r2 = calculatePlanCost(plan, more, prices, o);
      counts.monotone++;
      invariant(
        'Cost is non-decreasing as usage increases',
        r2.totalOutOfPocket >= r.totalOutOfPocket - EPS && r2.notCoveredCost >= r.notCoveredCost - EPS,
        () => `${field}+${bump} for P${who + 1}: ${r.totalOutOfPocket} -> ${r2.totalOutOfPocket}; ${key} ${tier} ${JSON.stringify(o)} prices=${JSON.stringify(prices)} people=${JSON.stringify(people)}`
      );
      // Care the plan does not cover never changes what covered care costs.
      if (field === 'chiroAcupunctureVisits' && plan.services.chiroAcupuncture.kind === 'notCovered') {
        invariant('Uncovered care never makes covered care cheaper', Math.abs(r2.totalOutOfPocket - r.totalOutOfPocket) <= EPS, ctx);
      }
    }
    // Adding a pregnancy is also more care.
    const who = randInt(people.length - 1);
    if (!people[who].usage.pregnancy) {
      const more = people.map((p, i) => (i === who ? withUsage(p, { pregnancy: true }) : p));
      const r2 = calculatePlanCost(plan, more, prices, o);
      counts.monotone++;
      invariant('Cost is non-decreasing as usage increases', r2.totalOutOfPocket >= r.totalOutOfPocket - EPS, () => `pregnancy for P${who + 1}: ${ctx()}`);
    }
  }
}

for (const name of Object.keys(violations)) {
  const bad = violations[name];
  checkTrue(name, bad === 0, `${bad} violation(s); first: ${firstViolation[name]}`);
}
console.log(`(${counts.scenarios} plan scenarios, ${counts.monotone} monotonicity comparisons)`);

// ---------------------------------------------------------------------------
// Tax savings (applyTaxes)
// ---------------------------------------------------------------------------
section('Tax savings (applyTaxes)');
{
  const noMin = { employee: 0, employeeSpouse: 0, employeeChildren: 0, family: 0 };
  const taxOn: TaxOptions = { enabled: true, mode: 'manual', income: 100000, filingStatus: 'marriedJoint', state: null, federalRate: 22, stateRate: 4.25, payrollRate: 7.65, hsaContribution: 7500, fsaContribution: 0, employerHsaMinPerPaycheck: noMin };
  const RATE = 0.339; // 22% + 4.25% + 7.65% = 33.9%
  const famZero = peopleFor('family');

  // Disabled: every saving is 0 and after-tax equals plain figures.
  for (const key of planOrder) {
    const r = run(key, famZero, 'family');
    const t = applyTaxes(plans[key], r, { ...taxOn, enabled: false, fsaContribution: 2000 });
    check(`${plans[key].name}: disabled -> total savings 0`, t.totalTaxSavings, 0);
    check(`${plans[key].name}: disabled -> forfeited 0`, t.fsaForfeited, 0);
    check(`${plans[key].name}: disabled -> afterTaxNetCost = netCost`, t.afterTaxNetCost, r.netCost);
    check(`${plans[key].name}: disabled -> afterTaxBestCase = bestCase`, t.afterTaxBestCase, r.bestCase);
    check(`${plans[key].name}: disabled -> afterTaxWorstCase = worstCase`, t.afterTaxWorstCase, r.worstCase);
  }

  // HSA Saver family, zero usage. Premiums 205 x 26 = 5,330; employer HSA 1,200 -> net 4,130.
  // Premium savings 0.339 x 5,330 = 1,806.87. HSA savings 0.339 x 7,500 = 2,542.50.
  {
    const r = run('hsa', famZero, 'family');
    const t = applyTaxes(plans.hsa, r, { ...taxOn, fsaContribution: 3000 }); // FSA ignored on the HSA plan
    check('HSA Saver: combined rate 0.339', t.rate, RATE);
    check('HSA Saver: net cost 5,330 - 1,200', r.netCost, 4130);
    check('HSA Saver: premium tax savings = 0.339 x 5,330 = 1,806.87', t.premiumTaxSavings, 1806.87);
    check('HSA Saver: HSA tax savings = 0.339 x 7,500 = 2,542.50', t.hsaTaxSavings, 2542.5);
    check('HSA Saver: FSA ignored (savings 0)', t.fsaTaxSavings, 0);
    check('HSA Saver: FSA ignored (forfeited 0)', t.fsaForfeited, 0);
    check('HSA Saver: afterTaxNetCost = netCost - both savings', t.afterTaxNetCost, 4130 - 1806.87 - 2542.5);
    check('HSA Saver: afterTaxBestCase = bestCase - savings', t.afterTaxBestCase, r.bestCase - t.totalTaxSavings);
    check('HSA Saver: afterTaxWorstCase = worstCase - savings', t.afterTaxWorstCase, r.worstCase - t.totalTaxSavings);
  }

  // EPO family, zero usage. Premiums 345 x 26 = 8,970.
  {
    const r = run('epo', famZero, 'family');
    check('EPO: net cost = premiums 8,970', r.netCost, 8970);
    const noFsa = applyTaxes(plans.epo, r, { ...taxOn, hsaContribution: 7500, fsaContribution: 0 });
    check('EPO: ignores hsaContribution (HSA savings 0)', noFsa.hsaTaxSavings, 0);
    check('EPO: only premium savings 0.339 x 8,970 = 3,040.83', noFsa.totalTaxSavings, 3040.83);
    check('EPO: no FSA -> nothing forfeited', noFsa.fsaForfeited, 0);

    // FSA 2,000 with no usage: all 2,000 forfeited.
    // Savings = 0.339 x (8,970 + 2,000) = 0.339 x 10,970 = 3,718.83; after-tax net = 8,970 - 3,718.83 + 2,000 = 7,251.17.
    const t = applyTaxes(plans.epo, r, { ...taxOn, fsaContribution: 2000 });
    check('EPO: FSA 2,000 savings = 0.339 x 2,000 = 678', t.fsaTaxSavings, 678);
    check('EPO: FSA 2,000 unused -> forfeits 2,000', t.fsaForfeited, 2000);
    check('EPO: FSA 2,000 after-tax net', t.afterTaxNetCost, 7251.17);
    check('EPO: FSA 2,000 afterTaxBestCase forfeits 2,000', t.afterTaxBestCase, r.bestCase - t.totalTaxSavings + 2000);
    check('EPO: FSA 2,000 afterTaxWorstCase forfeits nothing (OOP max 7,500 > 2,000)', t.afterTaxWorstCase, r.worstCase - t.totalTaxSavings);

    // FSA above the max is clamped to 3,500: savings = 0.339 x 3,500 = 1,186.50, forfeits 3,500.
    const big = applyTaxes(plans.epo, r, { ...taxOn, fsaContribution: 10000 });
    check('EPO: FSA clamped to max (savings 0.339 x 3,500)', big.fsaTaxSavings, RATE * HEALTHCARE_FSA_MAX);
    check('EPO: FSA clamped to max (forfeits 3,500)', big.fsaForfeited, HEALTHCARE_FSA_MAX);
  }

  // FSA fully used: 20 PCP visits for one person (20 x 30 = 600); out-of-pocket >= 500 election -> no forfeiture.
  {
    const heavy = [person({ pcpVisits: 20 }, 'P1'), ...famZero.slice(1)];
    const r = run('epo', heavy, 'family');
    checkTrue('EPO heavy usage: out-of-pocket >= 500', r.totalOutOfPocket >= 500, `got ${fmt(r.totalOutOfPocket)}`);
    const t = applyTaxes(plans.epo, r, { ...taxOn, fsaContribution: 500 });
    check('EPO: FSA fully used -> no forfeiture', t.fsaForfeited, 0);
    check('EPO: FSA fully used -> after-tax net = net - 0.339 x (premiums + 500)', t.afterTaxNetCost, r.netCost - RATE * (r.annualPremiums + 500));
  }
}

// ---------------------------------------------------------------------------
// Simulation (lib/simulation.ts)
// ---------------------------------------------------------------------------
{
  section('Simulation');
  const noMin = { employee: 0, employeeSpouse: 0, employeeChildren: 0, family: 0 };
  const simTax: TaxOptions = { enabled: true, mode: 'manual', income: 100000, filingStatus: 'marriedJoint', state: null, federalRate: 22, stateRate: 4.25, payrollRate: 7.65, hsaContribution: 7500, fsaContribution: 0, employerHsaMinPerPaycheck: noMin };
  const simOpts = opts('family');
  const sample = getSampleWorkspace();
  const simPeople = sample.household.people;
  const simRisks = allRisks(sample);
  const fourPlans = planOrder.map((k) => plans[k]);

  // No risks: every run is the deterministic year.
  const flat = simulate(fourPlans, simPeople, [], P, simOpts, simTax, 200);
  for (const plan of fourPlans) {
    const det = applyTaxes(plan, calculatePlanCost(plan, simPeople, P, simOpts), simTax).afterTaxNetCost;
    check(`sim no risks: ${plan.id} mean = deterministic`, flat.stats[plan.id].mean, det);
    check(`sim no risks: ${plan.id} p10 = deterministic`, flat.stats[plan.id].p10, det);
    check(`sim no risks: ${plan.id} p90 = deterministic`, flat.stats[plan.id].p90, det);
  }
  const winners = planOrder.filter((k) => flat.stats[k].winShare === 1).length;
  checkTrue('sim no risks: exactly one plan has winShare 1', winners === 1, `got ${winners}`);
  checkTrue('sim: planIds follow plan order', JSON.stringify(flat.planIds) === JSON.stringify(planOrder));

  // Sample household + sample risks.
  const fam = simulate(fourPlans, simPeople, simRisks, P, simOpts, simTax, 1000);
  check('sim sample: winShares sum to 1', planOrder.reduce((s, k) => s + fam.stats[k].winShare, 0), 1, 1e-9);

  // Same seed -> identical result.
  const fam2 = simulate(fourPlans, simPeople, simRisks, P, simOpts, simTax, 1000);
  checkTrue('sim: same seed gives identical result', JSON.stringify(fam) === JSON.stringify(fam2));

  // Curve shape.
  check('sim curve: 20 points', fam.curve.length, 20);
  checkTrue('sim curve: billed non-decreasing', fam.curve.every((pt, i) => i === 0 || pt.billed >= fam.curve[i - 1].billed - 1e-9));

  // A certain hospital stay never lowers any plan's mean.
  const stay: RiskEvent = { id: 'x', personId: simPeople[0].id, label: 'Hospital', kind: 'chance', value: 100, usage: { hospitalStays: 1, hospitalDaysPerStay: 3 } };
  const withStay = simulate(fourPlans, simPeople, [...simRisks, stay], P, simOpts, simTax, 1000);
  for (const key of planOrder) {
    checkTrue(`sim: certain hospital stay does not lower ${key} mean`, withStay.stats[key].mean >= fam.stats[key].mean - 1e-6,
      `${fmt(withStay.stats[key].mean)} vs ${fmt(fam.stats[key].mean)}`);
  }

  // Risk events for people who aren't covered are ignored.
  const ghost: RiskEvent = { id: 'ghost', personId: 'nobody', label: 'Ghost', kind: 'chance', value: 100, usage: { hospitalStays: 5 } };
  const withGhost = simulate(fourPlans, simPeople, [...simRisks, ghost], P, simOpts, simTax, 1000);
  checkTrue('sim: events for unknown people are ignored', JSON.stringify(withGhost) === JSON.stringify(fam));
}

// ---------------------------------------------------------------------------
// Plan sets of other sizes, and paycheck counts
// ---------------------------------------------------------------------------
{
  section('Plan sets of 1 and 6 plans');
  const noMin = { employee: 0, employeeSpouse: 0, employeeChildren: 0, family: 0 };
  const simTax: TaxOptions = { enabled: true, mode: 'manual', income: 100000, filingStatus: 'marriedJoint', state: null, federalRate: 22, stateRate: 4.25, payrollRate: 7.65, hsaContribution: 7500, fsaContribution: 0, employerHsaMinPerPaycheck: noMin };
  const sample = getSampleWorkspace();
  const people = sample.household.people;
  const o = opts('family');

  // One plan: it always wins and its stats match a direct calculation when there are no risks.
  const single = [plans.valuePpo];
  const singleSim = simulate(single, people, allRisks(sample), P, o, simTax, 500);
  check('1 plan: winShare = 1', singleSim.stats.valuePpo.winShare, 1);
  check('1 plan: mean regret = 0', singleSim.stats.valuePpo.meanRegret, 0);
  checkTrue('1 plan: one stats entry', Object.keys(singleSim.stats).length === 1);
  check('1 plan: curve has 20 points', singleSim.curve.length, 20);
  const singleFlat = simulate(single, people, [], P, o, simTax, 50);
  check('1 plan: no-risk mean = calculatePlanCost + applyTaxes',
    singleFlat.stats.valuePpo.mean, applyTaxes(plans.valuePpo, calculatePlanCost(plans.valuePpo, people, P, o), simTax).afterTaxNetCost);

  // Six plans: the four fixtures plus two variants with distinct ids.
  const cheapEpo: PlanDoc = { ...plans.epo, id: 'epo-cheap', name: 'Test Copay EPO (cheaper)', premiumPerPaycheck: { employee: 40, employeeSpouse: 120, employeeChildren: 95, family: 170 } };
  const six = [...planOrder.map((k) => plans[k]), aggregateOf('choicePpo'), cheapEpo];
  const sixSim = simulate(six, people, allRisks(sample), P, o, simTax, 1000);
  checkTrue('6 plans: six stats entries in plan order', JSON.stringify(sixSim.planIds) === JSON.stringify(six.map((p) => p.id)) && Object.keys(sixSim.stats).length === 6);
  check('6 plans: winShares sum to 1', six.reduce((s, p) => s + sixSim.stats[p.id].winShare, 0), 1, 1e-9);
  checkTrue('6 plans: every curve point has six costs', sixSim.curve.every((pt) => Object.keys(pt.costs).length === 6));
  // cheapEpo has identical cost sharing and lower premiums, so it beats the plain EPO every year.
  checkTrue('6 plans: cheaper copy of the EPO never loses to it', sixSim.stats.epo.winShare === 0 && sixSim.stats['epo-cheap'].mean < sixSim.stats.epo.mean);
  // Each plan's result is independent of which other plans are in the set.
  const sixFlat = simulate(six, people, [], P, o, simTax, 50);
  for (const plan of six) {
    check(`6 plans: no-risk mean for ${plan.id} = direct calculation`,
      sixFlat.stats[plan.id].mean, applyTaxes(plan, calculatePlanCost(plan, people, P, o), simTax).afterTaxNetCost);
  }
  // cheapEpo family premium 170 x 26 = 4420 vs 8970; OOP identical
  check('6 plans: cheaper EPO saves (345 - 170) x 26 = 4550 before tax',
    calculatePlanCost(plans.epo, people, P, o).netCost - calculatePlanCost(cheapEpo, people, P, o).netCost, 4550);

  section('Paychecks per year');
  // Semi-monthly payroll: 24 paychecks. EPO employee 85 x 24 = 2040; HSA Saver family 205 x 24 = 4920, net 4920 - 1200 = 3720.
  const zero1 = [person({}, 'E')];
  check('24 paychecks: EPO employee annual premium = 85 x 24', calculatePlanCost(plans.epo, zero1, P, opts('employee', { paychecksPerYear: 24 })).annualPremiums, 2040);
  check('24 paychecks: HSA Saver family net = 205 x 24 - 1200',
    calculatePlanCost(plans.hsa, peopleFor('family'), P, opts('family', { paychecksPerYear: 24 })).netCost, 3720);
  // Monthly: 12 paychecks. Choice PPO employee + spouse 430 x 12 = 5160.
  check('12 paychecks: Choice PPO E+S annual premium = 430 x 12', calculatePlanCost(plans.choicePpo, peopleFor('employeeSpouse'), P, opts('employeeSpouse', { paychecksPerYear: 12 })).annualPremiums, 5160);
  // Worst case uses the same count: 85 x 24 + 3750 = 5790
  check('24 paychecks: EPO employee worst case = 2040 + 3750', calculatePlanCost(plans.epo, zero1, P, opts('employee', { paychecksPerYear: 24 })).worstCase, 5790);
}

// ---------------------------------------------------------------------------
// Workspace validation (lib/validate.ts)
// ---------------------------------------------------------------------------
{
  section('validateWorkspace');
  const sample = getSampleWorkspace();
  const ok = validateWorkspace(sample);
  checkTrue('accepts the bundled sample', ok.ok, ok.ok ? '' : ok.problems.join('; '));
  checkTrue('sample has four plans and four people',
    sample.planSet.plans.length === 4 && sample.household.people.length === 4 && sample.household.tier === 'family');
  checkTrue('round-trips through JSON unchanged', ok.ok && JSON.stringify(ok.workspace) === JSON.stringify(sample));

  const clone = () => JSON.parse(JSON.stringify(sample));
  const rejects = (name: string, doc: unknown, ...fragments: string[]) => {
    const r = validateWorkspace(doc);
    const text = r.ok ? '' : r.problems.join(' | ');
    checkTrue(`rejects ${name}`, !r.ok && fragments.every((f) => text.includes(f)), r.ok ? 'was accepted' : `problems: ${text}`);
  };

  rejects('a non-object', 'hello', 'must be a JSON object');
  rejects('a missing plan set', (() => { const d = clone(); delete d.planSet; return d; })(), 'planSet: missing');
  rejects('an unknown cost-share kind', (() => { const d = clone(); d.planSet.plans[1].services.pcp = { kind: 'flat', amount: 20 }; return d; })(),
    'planSet.plans[1].services.pcp.kind', 'unknown cost-share kind "flat"');
  rejects('a negative deductible', (() => { const d = clone(); d.planSet.plans[0].deductibleIndividual = -5; return d; })(),
    'planSet.plans[0].deductibleIndividual: must be at least 0');
  rejects('a coinsurance rate above 1', (() => { const d = clone(); d.planSet.plans[3].services.imaging = { kind: 'coinsurance', rate: 20 }; return d; })(),
    'planSet.plans[3].services.imaging.rate: must be at most 1');
  rejects('duplicate plan ids', (() => { const d = clone(); d.planSet.plans[2].id = d.planSet.plans[0].id; return d; })(), 'duplicate plan id');
  rejects('an empty plan set', (() => { const d = clone(); d.planSet.plans = []; return d; })(), 'no plans');
  rejects('a tier that does not match the people', (() => { const d = clone(); d.household.tier = 'employee'; return d; })(),
    'household', 'tier "employee" covers 1 adult and no children');
  rejects('a premium given as text', (() => { const d = clone(); d.planSet.plans[0].premiumPerPaycheck.family = '345'; return d; })(),
    'planSet.plans[0].premiumPerPaycheck.family: expected a number');
  rejects('a newer schema version', (() => { const d = clone(); d.schemaVersion = 99; return d; })(), 'newer version');
  rejects('a risk chance above 100%', (() => { const d = clone(); d.risks = [{ id: 'x', personId: 'adult-1', label: 'X', kind: 'chance', value: 150, usage: {} }]; return d; })(), 'risks[0].value: must be at most 100');

  // Tolerant defaults for optional parts.
  const minimal = clone();
  delete minimal.priceBasis;
  delete minimal.priceLevel;
  delete minimal.options;
  delete minimal.tax;
  delete minimal.risks;
  delete minimal.planSet.plans[0].notes;
  delete minimal.planSet.plans[0].familyAccumulation;
  delete minimal.household.people[0].usage;
  const m = validateWorkspace(minimal);
  checkTrue('fills defaults for missing prices/options/tax/risks/notes/usage', m.ok &&
    Object.keys(m.workspace.priceBasis.overrides).length === 0 && m.workspace.priceBasis.anchorVisit === undefined && m.workspace.priceLevel === 'typical' && m.workspace.options.mailOrder === false && m.workspace.tax.stateRate === 0 &&
    m.workspace.risks.length === 0 && m.workspace.planSet.plans[0].notes.length === 0 &&
    m.workspace.planSet.plans[0].familyAccumulation === 'embedded' && m.workspace.household.people[0].usage.pcpVisits === 0,
    m.ok ? '' : m.problems.join('; '));
  // Missing prices now just mean "survey prices, no overrides": nothing to warn about. A version-1
  // `prices` object is migrated with a warning (see the migration section below).
  checkTrue('no price warning when priceBasis is missing (survey prices apply)', m.ok && !m.warnings.some((w) => w.startsWith('prices') || w.startsWith('priceBasis')));
}

// ---------------------------------------------------------------------------
// Tax estimates from bundled data (lib/tax.ts)
// ---------------------------------------------------------------------------
section('Tax estimates (lib/tax.ts, data/tax/2027.json)');
{
  // Federal 2027 figures hard-coded from the JSON: standard deduction single 16,600 / joint 33,200 / HoH 24,925.
  // Income 100,000:
  //   single: 100,000 - 16,600 = 83,400 -> 52,025..109,125 bracket = 22%
  //   joint:  100,000 - 33,200 = 66,800 -> 25,600..104,050 bracket = 12%
  //   HoH:    100,000 - 24,925 = 75,075 -> 69,650..109,100 bracket = 22%
  check('federal single, 100k -> 22%', estimateRates({ income: 100000, filingStatus: 'single', state: null }).federal, 0.22);
  check('federal joint, 100k -> 12%', estimateRates({ income: 100000, filingStatus: 'marriedJoint', state: null }).federal, 0.12);
  check('federal HoH, 100k -> 22%', estimateRates({ income: 100000, filingStatus: 'headOfHousehold', state: null }).federal, 0.22);
  // Below the standard deduction -> lowest bracket; far above -> top bracket (single: 1,000,000 - 16,600 > 661,375).
  check('federal single, 10k (taxable 0) -> 10%', estimateRates({ income: 10000, filingStatus: 'single', state: null }).federal, 0.1);
  check('federal single, 1M -> 37%', estimateRates({ income: 1000000, filingStatus: 'single', state: null }).federal, 0.37);
  check('no state selected -> state 0', estimateRates({ income: 100000, filingStatus: 'single', state: null }).state, 0);

  // States (figures from data/tax/2027.json). Flat: Arizona 2.5%. None: Texas. Graduated: Alabama 2% to 500,
  // 4% to 3,000, 5% above (single), after its standard deduction 3,000 + personal exemption 1,500 = 4,500.
  check('flat state (AZ) -> 2.5%', estimateRates({ income: 100000, filingStatus: 'single', state: 'AZ' }).state, 0.025);
  check('no-tax state (TX) -> 0', estimateRates({ income: 100000, filingStatus: 'single', state: 'TX' }).state, 0);
  check('graduated state (AL), 100k single -> 5%', estimateRates({ income: 100000, filingStatus: 'single', state: 'AL' }).state, 0.05);
  check('graduated state (AL), 4,800 single (taxable 300) -> 2%', estimateRates({ income: 4800, filingStatus: 'single', state: 'AL' }).state, 0.02);
  check('graduated state (AL), 7,000 single (taxable 2,500) -> 4%', estimateRates({ income: 7000, filingStatus: 'single', state: 'AL' }).state, 0.04);
  // Every state now has bundled figures; Georgia (formerly without) is a flat 4.99%.
  checkTrue('no state is "unavailable"', Object.values(taxData.raw.states).every((st) => ['none', 'flat', 'graduated'].includes(st.type)));
  check('GA flat 4.99%', estimateRates({ income: 100000, filingStatus: 'single', state: 'GA' }).state, 0.0499);
  check('a kept state rate (stateRateOverride) replaces the schedule', estimateRates({ income: 100000, filingStatus: 'single', state: 'GA', stateRateOverride: 0.05 }).state, 0.05);
  check('a null override uses the data', estimateRates({ income: 100000, filingStatus: 'single', state: 'AZ', stateRateOverride: null }).state, 0.025);
  // California joint: deduction 11,800 -> taxable 88,200 in 85,722..118,996 = 6%. Head of household has its own
  // schedule (FTB 2026 Schedule Z) but no head-of-household deduction in the data (headOfHouseholdUses 'single'), so
  // it uses the single deduction (5,900): 100,000 - 5,900 = 94,100, in Schedule Z's 86,654..102,356 = 8%; the single
  // schedule would give 9.3% (75,197..384,109). At 75,000: 69,100 in 54,316..70,018 = 4% (single: 59,498..75,197 = 8%).
  check('graduated state (CA), joint 100k -> 6%', estimateRates({ income: 100000, filingStatus: 'marriedJoint', state: 'CA' }).state, 0.06);
  {
    const ca = taxData.raw.states.CA;
    checkTrue('CA: head of household has its own schedule, deduction falls back to single', ca.headOfHouseholdUses === 'single' && !!ca.brackets!.headOfHousehold && ca.standardDeduction!.headOfHousehold === undefined);
    check('CA HoH deduction = single 5,900', stateDeduction(ca, 'headOfHousehold', 1), 5900);
    check('graduated state (CA), HoH 100k -> 8% (Schedule Z)', estimateRates({ income: 100000, filingStatus: 'headOfHousehold', state: 'CA' }).state, 0.08);
    check('CA single 100k -> 9.3%', estimateRates({ income: 100000, filingStatus: 'single', state: 'CA' }).state, 0.093);
    check('graduated state (CA), HoH 75k -> 4%', estimateRates({ income: 75000, filingStatus: 'headOfHousehold', state: 'CA' }).state, 0.04);
    // Tax on 94,100 under Schedule Z: 1% x 22,927 = 229.27; 2% x 31,389 = 627.78; 4% x 15,702 = 628.08;
    // 6% x 16,636 = 998.16; 8% x 7,446 = 595.68; total 3,078.97.
    check('CA HoH schedule: tax on 94,100 = 3,078.97', progressiveTax(ca.brackets!.headOfHousehold!, 94100), 3078.97, 0.005);
  }
  // Connecticut has its own head-of-household schedule: 45,000 HoH - 19,000 exemption = 26,000, in 16,000..80,000 = 4.5%;
  // the single schedule would give 45,000 - 15,000 = 30,000 in 10,000..50,000 = 4.5% too, so use 70,000:
  // HoH 51,000 -> 4.5% (to 80,000); single 55,000 -> 5.5% (50,000..100,000).
  check('state with a head-of-household schedule (CT) uses it', estimateRates({ income: 70000, filingStatus: 'headOfHousehold', state: 'CT' }).state, 0.045);
  check('CT single at the same income -> 5.5%', estimateRates({ income: 70000, filingStatus: 'single', state: 'CT' }).state, 0.055);
  // Federal-amount deduction (Colorado): 2027 federal standard deduction 33,200 joint.
  check('deductionKind "federal" uses the federal standard deduction (CO joint)', stateDeduction(taxData.raw.states.CO, 'marriedJoint', 2), 33200);
  // Per-person exemption (Michigan 5,800 each): joint with four people = 11,600 + 2 x 5,800 = 23,200; two people = 11,600.
  check('personal exemption per person (MI joint, 4 people) = 23,200', stateDeduction(taxData.raw.states.MI, 'marriedJoint', 4), 23200);
  check('personal exemption (MI joint, 2 people) = 11,600', stateDeduction(taxData.raw.states.MI, 'marriedJoint', 2), 11600);
  // Standard deduction plus exemption (Kansas single 3,605 + 9,160 = 12,765; joint 4 people 8,240 + 18,320 + 2 x 2,320 = 31,200).
  check('standard deduction + exemption (KS single, 1 person) = 12,765', stateDeduction(taxData.raw.states.KS, 'single', 1), 12765);
  check('standard deduction + exemption (KS joint, 4 people) = 31,200', stateDeduction(taxData.raw.states.KS, 'marriedJoint', 4), 31200);
  check('progressiveTax: 30,000 on 10% to 12,800 then 12% = 1,280 + 2,064', progressiveTax([{ upTo: 12800, rate: 0.1 }, { upTo: 52025, rate: 0.12 }, { upTo: null, rate: 0.22 }], 30000), 3344);

  // Payroll: Social Security 6.2% up to the 192,300 wage base (at exactly the base a pre-tax dollar
  // still lowers the taxed wages, so it saves 6.2%), none above it. Medicare 1.45%, +0.9% above
  // 200,000 (single) / 250,000 (joint).
  const ss = (income: number) => estimateRates({ income, filingStatus: 'single', state: null }).socialSecurity;
  check('Social Security just under the wage base (192,299)', ss(192299), 0.062);
  check('Social Security at the wage base (192,300): a pre-tax dollar still saves 6.2%', ss(192300), 0.062);
  check('Social Security just above the wage base (192,301)', ss(192301), 0);
  const med = (income: number, filingStatus: 'single' | 'marriedJoint') => estimateRates({ income, filingStatus, state: null }).medicare;
  check('Medicare at 200,000 single', med(200000, 'single'), 0.0145);
  check('Medicare at 200,001 single (+0.9%)', med(200001, 'single'), 0.0235);
  check('Medicare at 200,001 joint (threshold 250,000)', med(200001, 'marriedJoint'), 0.0145);
  check('Medicare at 250,001 joint', med(250001, 'marriedJoint'), 0.0235);

  // Data accessors.
  checkTrue('50 states + DC listed', taxData.states.length === 51 && taxData.states.some((x) => x.code === 'DC'));
  check('HSA family limit comes from the data', taxData.hsaLimitFamily, taxData.raw.hsa.limitFamily);
  check('hsaLimit export follows the data', hsaLimit.family, taxData.raw.hsa.limitFamily);
  check('FSA max export follows the data', HEALTHCARE_FSA_MAX, taxData.raw.fsa.healthFsaLimit);
  checkTrue('stateTreatment: no state -> everything deductible', stateTreatment(null).hsaDeductible && stateTreatment(null).premiumsPreTax);
  // Unconfirmed flags carry the believed value and are shown as "assumed".
  checkTrue('stateTreatment: unconfirmed flags (IL) -> deductible but marked assumed', stateTreatment('IL').hsaDeductible && stateTreatment('IL').hsaAssumed && stateTreatment('IL').premiumsAssumed && stateTreatment('IL').fsaAssumed);
  checkTrue('stateTreatment: confirmed flags (AZ) -> not assumed', stateTreatment('AZ').hsaDeductible && !stateTreatment('AZ').hsaAssumed && !stateTreatment('AZ').premiumsAssumed);
  checkTrue('stateTreatment: confirmed false flags (NJ) -> not pre-tax, not assumed', !stateTreatment('NJ').premiumsPreTax && !stateTreatment('NJ').hsaDeductible && !stateTreatment('NJ').fsaPreTax && !stateTreatment('NJ').premiumsAssumed && !stateTreatment('NJ').hsaAssumed);
  checkTrue('stateTreatment: confirmed true flags (PA) -> not assumed', stateTreatment('PA').hsaDeductible && !stateTreatment('PA').hsaAssumed);
  checkTrue('stateTreatment: no-tax state (TX) -> nothing assumed or unconfirmed', !stateTreatment('TX').hsaAssumed && !stateTreatment('TX').premiumsAssumed && stateTreatment('TX').unconfirmed.length === 0);
  checkTrue('stateTreatment: CA taxes HSA contributions (believed, unconfirmed)', !stateTreatment('CA').hsaDeductible && stateTreatment('CA').hsaAssumed);
  checkTrue('stateTreatment: Colorado rates unconfirmed', stateTreatment('CO').unconfirmed.join() === 'rates' && !stateTreatment('CO').verified);
  check('unconfirmedWhat: CA', unconfirmedWhat('CA') === 'HSA, premium and FSA treatment' ? 1 : 0, 1);
  check('unconfirmedWhat: a fully confirmed state (KS) -> null', unconfirmedWhat('KS') === null ? 1 : 0, 1);
  // Head-of-household fallbacks (data/tax headOfHouseholdConfidence): labelled only for a head-of-household filer.
  // Hawaii has no head-of-household schedule in the data (single used); its deduction has a head-of-household amount.
  checkTrue('unconfirmedWhat: HI single -> no head-of-household mention', unconfirmedWhat('HI', undefined, 'single') === 'HSA, premium and FSA treatment' && unconfirmedWhat('HI') === 'HSA, premium and FSA treatment');
  checkTrue('unconfirmedWhat: HI joint -> no head-of-household mention', unconfirmedWhat('HI', undefined, 'marriedJoint') === 'HSA, premium and FSA treatment');
  checkTrue('unconfirmedWhat: HI head of household -> tax rates named', unconfirmedWhat('HI', undefined, 'headOfHousehold') === 'head-of-household tax rates and HSA, premium and FSA treatment', String(unconfirmedWhat('HI', undefined, 'headOfHousehold')));
  checkTrue('unconfirmedWhat: RI head of household -> rates and deduction named', unconfirmedWhat('RI', undefined, 'headOfHousehold') === 'head-of-household tax rates, head-of-household standard deduction and HSA, premium and FSA treatment', String(unconfirmedWhat('RI', undefined, 'headOfHousehold')));
  checkTrue('unconfirmedWhat: CA head of household -> only the deduction (Schedule Z bundled)', unconfirmedWhat('CA', undefined, 'headOfHousehold') === 'head-of-household standard deduction and HSA, premium and FSA treatment', String(unconfirmedWhat('CA', undefined, 'headOfHousehold')));
  checkTrue('unconfirmedWhat: flat state with a single-only deduction (KY) head of household -> deduction named', unconfirmedWhat('KY', undefined, 'headOfHousehold')!.startsWith('head-of-household standard deduction'));
  checkTrue('unconfirmedWhat: a state with its own head-of-household figures (KS) head of household -> null', unconfirmedWhat('KS', undefined, 'headOfHousehold') === null);
  checkTrue('unconfirmedWhat: flat state without a by-status deduction (PA) head of household -> unchanged', unconfirmedWhat('PA', undefined, 'headOfHousehold') === unconfirmedWhat('PA'));
  {
    const hiS = stateTreatment('HI', undefined, 'single');
    const hiH = stateTreatment('HI', undefined, 'headOfHousehold');
    checkTrue('stateTreatment: HI single -> no head-of-household groups, plain userNote', hiS.headOfHouseholdUnconfirmed.length === 0 && hiS.userNote === taxData.raw.states.HI.userNote && stateTreatment('HI').headOfHouseholdUnconfirmed.length === 0);
    checkTrue('stateTreatment: HI head of household -> rates, note added', hiH.headOfHouseholdUnconfirmed.join() === 'rates' && hiH.userNote!.endsWith(taxData.raw.states.HI.headOfHouseholdConfidence!.note) && hiH.unconfirmed.join() === hiS.unconfirmed.join());
    checkTrue('stateTreatment: CA head of household -> deduction only', stateTreatment('CA', undefined, 'headOfHousehold').headOfHouseholdUnconfirmed.join() === 'standardDeduction');
    checkTrue('stateTreatment: KS head of household -> nothing', stateTreatment('KS', undefined, 'headOfHousehold').headOfHouseholdUnconfirmed.length === 0);
    // A group already unconfirmed for everyone is not repeated (Mississippi's deduction is unconfirmed; rates fall back).
    checkTrue('stateTreatment: MS head of household -> rates only (deduction already unconfirmed)', stateTreatment('MS', undefined, 'headOfHousehold').headOfHouseholdUnconfirmed.join() === 'rates');
  }

  // applyTaxes in estimate mode. HSA Saver family, zero usage: premiums 205 x 26 = 5,330; own HSA 7,500.
  const noMin = { employee: 0, employeeSpouse: 0, employeeChildren: 0, family: 0 };
  const est: TaxOptions = { enabled: true, mode: 'estimate', income: 100000, filingStatus: 'marriedJoint', state: null, federalRate: 22, stateRate: 4.25, payrollRate: 7.65, hsaContribution: 7500, fsaContribution: 0, employerHsaMinPerPaycheck: noMin };
  const r = run('hsa', peopleFor('family'), 'family');
  // No state: 12% federal + 7.65% payroll = 19.65% everywhere (manual rates ignored in estimate mode).
  // Federal taxable 66,800 -> 66,800 - 12,830 = 53,970, still inside the 12% bracket.
  const none = applyTaxes(plans.hsa, r, est);
  check('estimate, no state: premium rate 0.1965', none.premiumRate, 0.1965);
  check('estimate, no state: premium savings 0.1965 x 5,330 = 1,047.345', none.premiumTaxSavings, 1047.345);
  check('estimate, no state: HSA savings 0.1965 x 7,500 = 1,473.75', none.hsaTaxSavings, 1473.75);
  // Arizona flat 2.5% (deduction 31,500 joint: taxable 68,500 -> 55,670, no edge), deductible everywhere: 22.15%.
  const az = applyTaxes(plans.hsa, r, { ...est, state: 'AZ' });
  check('estimate, AZ: premium rate 0.2215', az.premiumRate, 0.2215);
  check('estimate, AZ: HSA rate 0.2215', az.hsaRate, 0.2215);
  // California (believed to tax HSA contributions): only the 5,330 premiums leave state wages. CA taxable 88,200 -> 82,870
  // crosses the 85,722 edge: 2,478 x 6% + 2,852 x 4% = 148.68 + 114.08 = 262.76 (old marginal method: 6% x 5,330 = 319.80).
  const ca = applyTaxes(plans.hsa, r, { ...est, state: 'CA' });
  check('estimate, CA: premium savings 1,047.345 + 262.76 = 1,310.105 (straddles a state bracket edge)', ca.premiumTaxSavings, 1310.105);
  check('estimate, CA: premium rate 1,310.105 / 5,330', ca.premiumRate, 1310.105 / 5330);
  check('estimate, CA: HSA savings 0.1965 x 7,500 = 1,473.75 (no state part)', ca.hsaTaxSavings, 1473.75);
  check('estimate, CA: HSA rate 0.1965', ca.hsaRate, 0.1965);
  check('estimate, CA: state part 262.76', ca.byTax!.state, 262.76);
  checkTrue('estimate, CA: HSA saving per dollar is lower than premium saving per dollar', ca.hsaTaxSavings / 7500 < ca.premiumTaxSavings / 5330);
  // New Jersey (confirmed: premiums, HSA and FSA all state-taxable): no state part at all.
  const nj = applyTaxes(plans.hsa, r, { ...est, state: 'NJ' });
  check('estimate, NJ: HSA savings = federal + payroll only (1,473.75)', nj.hsaTaxSavings, 1473.75);
  check('estimate, NJ: state part 0', nj.byTax!.state, 0);
  // Manual mode unchanged: 22 + 4.25 + 7.65 = 33.9% on everything, whatever the income/state fields say.
  const man = applyTaxes(plans.hsa, r, { ...est, mode: 'manual', state: 'CA' });
  check('manual mode: premium savings 0.339 x 5,330 = 1,806.87', man.premiumTaxSavings, 1806.87);
  check('manual mode: HSA savings 0.339 x 7,500 = 2,542.50', man.hsaTaxSavings, 2542.5);
  check('manual mode: rate = premiumRate = hsaRate', man.rate + man.hsaRate, 0.678);
  checkTrue('manual mode: no by-tax breakdown', man.byTax === null);
  // Manual mode plus a 1% local rate: 34.9% on everything.
  const manLocal = applyTaxes(plans.hsa, r, { ...est, mode: 'manual', localRate: 1 });
  check('manual mode + 1% local: premium savings 0.349 x 5,330 = 1,860.17', manLocal.premiumTaxSavings, 1860.17);
  // A rate kept from a formerly unavailable state (useEnteredStateRate): 4.25% flat, Georgia excludes all three: 23.9%.
  const ga = applyTaxes(plans.hsa, r, { ...est, state: 'GA', useEnteredStateRate: true });
  check('estimate, kept state rate (GA 4.25%): premium rate 0.239', ga.premiumRate, 0.239);
  // Without the kept rate, Georgia's bundled 4.99% (deduction 30,000: taxable 70,000 -> 57,170, flat): 19.65% + 4.99% = 24.64%.
  const gaData = applyTaxes(plans.hsa, r, { ...est, state: 'GA', useEnteredStateRate: false });
  check('estimate, GA bundled 4.99%: premium rate 0.2464', gaData.premiumRate, 0.2464);

  // Validation: new fields default sensibly; an old file with only manual rates stays manual.
  const base = JSON.parse(JSON.stringify(getSampleWorkspace()));
  const noTax = JSON.parse(JSON.stringify(base));
  delete noTax.tax;
  const v1 = validateWorkspace(noTax);
  checkTrue('missing tax block -> estimate mode defaults', v1.ok && v1.workspace.tax.mode === 'estimate' && v1.workspace.tax.income === 100000 && v1.workspace.tax.state === null,
    v1.ok ? '' : v1.problems.join('; '));
  const oldTax = JSON.parse(JSON.stringify(base));
  oldTax.tax = { enabled: true, federalRate: 24, stateRate: 5, payrollRate: 7.65, hsaContribution: 0, fsaContribution: 0 };
  const v2 = validateWorkspace(oldTax);
  checkTrue('old tax block without mode -> manual, rates kept', v2.ok && v2.workspace.tax.mode === 'manual' && v2.workspace.tax.federalRate === 24,
    v2.ok ? '' : v2.problems.join('; '));
  const badState = JSON.parse(JSON.stringify(base));
  badState.tax.state = 'ZZ';
  const v3 = validateWorkspace(badState);
  checkTrue('unknown state code is reported', !v3.ok && v3.problems.some((x) => x.startsWith('tax.state')), v3.ok ? 'accepted' : v3.problems.join('; '));
}

// ---------------------------------------------------------------------------
// Exact pre-tax savings (lib/tax.ts preTaxSavings): tax(income) - tax(income - amounts)
// ---------------------------------------------------------------------------
section('Exact pre-tax savings (preTaxSavings)');
{
  // 2027 federal: single deduction 16,600, 12% to 52,025, 22% to 109,125, 24% to 208,325; joint deduction 33,200,
  // 12% from 25,600 to 104,050. Payroll: Social Security 6.2% to 192,300; Medicare 1.45%, +0.9% above 200,000 single.
  const none = { premiums: 0, hsa: 0, fsa: 0 };
  const sv = (income: number, filingStatus: 'single' | 'marriedJoint' | 'headOfHousehold', state: string | null, amounts: Partial<typeof none>, extra: { people?: number; localRate?: number } = {}) =>
    preTaxSavings({ income, filingStatus, state, ...extra }, { ...none, ...amounts });

  // 1. Entirely inside one bracket: joint 100,000, premiums 5,040 + HSA 7,500 = 12,540. Federal taxable 66,800 -> 54,260,
  //    all at 12% = 1,504.80; Social Security 777.48; Medicare 181.83; total 2,464.11 = the old marginal 19.65% x 12,540.
  const inside = sv(100000, 'marriedJoint', null, { premiums: 5040, hsa: 7500 });
  check('inside one bracket: federal 12% x 12,540 = 1,504.80', inside.byPart.federal, 1504.8);
  check('inside one bracket: Social Security 6.2% x 12,540 = 777.48', inside.byPart.socialSecurity, 777.48);
  check('inside one bracket: Medicare 1.45% x 12,540 = 181.83', inside.byPart.medicare, 181.83);
  check('inside one bracket: total equals the old marginal result 0.1965 x 12,540 = 2,464.11', inside.total, 0.1965 * 12540);
  check('inside one bracket: items split pro rata (premiums 0.1965 x 5,040 = 990.36)', inside.byItem.premiums, 990.36);
  check('inside one bracket: item rate 0.1965', inside.itemRate.hsa, 0.1965);
  check('items sum to the total', inside.byItem.premiums + inside.byItem.hsa + inside.byItem.fsa, inside.total);

  // 2. Straddling a federal edge: single 70,000, premiums 5,000. Taxable 53,400 -> 48,400 crosses 52,025:
  //    1,375 x 22% + 3,625 x 12% = 302.50 + 435 = 737.50 (old marginal: 22% x 5,000 = 1,100). Payroll 310 + 72.50.
  const fedEdge = sv(70000, 'single', null, { premiums: 5000 });
  check('federal bracket edge: federal 302.50 + 435 = 737.50', fedEdge.byPart.federal, 737.5);
  check('federal bracket edge: total 737.50 + 310 + 72.50 = 1,120', fedEdge.total, 1120);
  check('federal bracket edge: effective rate 22.4% (between 19.65% and 29.65%)', fedEdge.itemRate.premiums, 0.224);
  checkTrue('federal bracket edge: less than the old marginal 29.65% x 5,000 = 1,482.50', fedEdge.total < 1482.5);

  // 3. Straddling a state edge: Kansas single 38,000, one person. Deduction 3,605 + exemption 9,160 = 12,765: taxable
  //    25,235 -> 20,235 crosses 23,000: 2,235 x 5.58% + 2,765 x 5.2% = 124.713 + 143.78 = 268.493 (old: 5.58% x 5,000 = 279).
  //    Federal: taxable 21,400 -> 16,400, all at 12% = 600.
  const stEdge = sv(38000, 'single', 'KS', { premiums: 5000 }, { people: 1 });
  check('state bracket edge (KS): state 124.713 + 143.78 = 268.493', stEdge.byPart.state, 268.493);
  check('state bracket edge (KS): federal 12% x 5,000 = 600', stEdge.byPart.federal, 600);

  // 4. Social Security wage base crossing: single 195,000, premiums 5,000 -> 190,000. Only 192,300 - 190,000 = 2,300 was
  //    above the base: 6.2% x 2,300 = 142.60 (old method: 0 because 195,000 is over the base). Medicare 72.50.
  const ssCross = sv(195000, 'single', null, { premiums: 5000 });
  check('wage base crossing: Social Security 6.2% x 2,300 = 142.60', ssCross.byPart.socialSecurity, 142.6);
  check('wage base crossing: Medicare 1.45% x 5,000 = 72.50', ssCross.byPart.medicare, 72.5);
  check('wage base crossing: federal 24% x 5,000 = 1,200 (taxable 178,400 -> 173,400)', ssCross.byPart.federal, 1200);

  // 4b. Two earners filing jointly (tax.ownWages): Social Security is per earner, so it is worked out on the employee's
  //     own pay. Couple at 250,000 (over the 192,300 base), own pay 125,000, premiums 6,000 + HSA 4,000 = 10,000:
  //     125,000 -> 115,000, all under the base: 6.2% x 10,000 = 620. Without the answer: 250,000 -> 240,000, both over
  //     the base: 0 (the old behaviour).
  const own = (income: number, filingStatus: 'single' | 'marriedJoint', ownWages: number | undefined, amounts = { premiums: 6000, hsa: 4000, fsa: 0 }) =>
    preTaxSavings({ income, filingStatus, state: null, ownWages }, amounts);
  check('two earners: own pay 125,000 of 250,000 -> Social Security 6.2% x 10,000 = 620', own(250000, 'marriedJoint', 125000).byPart.socialSecurity, 620);
  check('two earners: Social Security split pro rata, premiums 6.2% x 6,000 = 372 of it', own(250000, 'marriedJoint', 125000).byItem.premiums - own(250000, 'marriedJoint', undefined).byItem.premiums, 372);
  check('two earners, no answer: old behaviour, Social Security 0', own(250000, 'marriedJoint', undefined).byPart.socialSecurity, 0);
  // Own pay 210,000: 210,000 -> 200,000, over the base before and after -> 0.
  check('own pay above the wage base (210,000 -> 200,000): Social Security 0', own(250000, 'marriedJoint', 210000).byPart.socialSecurity, 0);
  // Own pay 200,000: 200,000 -> 190,000 crosses the base: 6.2% x (192,300 - 190,000) = 6.2% x 2,300 = 142.60.
  check('own pay crossing the base (200,000 -> 190,000): 6.2% x 2,300 = 142.60', own(250000, 'marriedJoint', 200000).byPart.socialSecurity, 142.6);
  // Own pay above the household income is clamped to it: 300,000 -> 250,000 -> as without the answer, 0.
  check('own pay clamped to the household income', own(250000, 'marriedJoint', 300000).byPart.socialSecurity, 0);
  // Single filer: one earner, the answer is ignored: 250,000 -> 240,000 over the base -> 0.
  check('single filer: own pay ignored (0)', own(250000, 'single', 125000).byPart.socialSecurity, 0);
  // Couple below the base (150,000): not asked, the answer is ignored; 150,000 -> 140,000 under the base: 620 either way.
  check('couple below the wage base: own pay ignored (620 either way)', own(150000, 'marriedJoint', 20000, { premiums: 6000, hsa: 4000, fsa: 0 }).byPart.socialSecurity, 620);
  // Federal income tax and the additional Medicare tax keep the household income: couple 300,000 (over the 250,000
  // joint threshold before and after), own pay 125,000: Medicare 1.45% x 10,000 + 0.9% x 10,000 = 145 + 90 = 235.
  check('own pay: additional Medicare still on household income (235)', own(300000, 'marriedJoint', 125000).byPart.medicare, 235);
  check('own pay: federal income tax unchanged by the answer', own(300000, 'marriedJoint', 125000).byPart.federal, own(300000, 'marriedJoint', undefined).byPart.federal);
  checkTrue('asksOwnWages: only joint filers above the base', asksOwnWages('marriedJoint', 192301) && !asksOwnWages('marriedJoint', 192300) && !asksOwnWages('single', 400000) && !asksOwnWages('headOfHousehold', 400000));
  check('estimateRates: couple 250,000 with own pay 125,000 shows Social Security 6.2%', estimateRates({ income: 250000, filingStatus: 'marriedJoint', state: null, ownWages: 125000 }).socialSecurity, 0.062);
  check('estimateRates: without the answer 0', estimateRates({ income: 250000, filingStatus: 'marriedJoint', state: null }).socialSecurity, 0);
  {
    // Through applyTaxes (tax.ownWages on the workspace's tax options): the Social Security part is 6.2% of the
    // pre-tax amounts. EPO family premiums: whatever they are, the saving rises by exactly 6.2% x premiums.
    const t0: TaxOptions = { ...defaultTaxOptions, enabled: true, mode: 'estimate', income: 250000, filingStatus: 'marriedJoint', state: null, fsaContribution: 0, hsaContribution: 0 };
    const r = calculatePlanCost(plans.epo, [person({}, 'E'), person({}, 'S')], P, opts('employeeSpouse'));
    const without = applyTaxes(plans.epo, r, t0);
    const withOwn = applyTaxes(plans.epo, r, { ...t0, ownWages: 125000 });
    check('applyTaxes: own pay adds Social Security 6.2% x premiums', withOwn.totalTaxSavings - without.totalTaxSavings, 0.062 * r.annualPremiums);
    check('applyTaxes: byTax.socialSecurity = 6.2% x premiums', withOwn.byTax!.socialSecurity, 0.062 * r.annualPremiums);
  }

  // 5. Additional Medicare threshold: single 202,000, premiums 5,000 -> 197,000. 1.45% x 5,000 + 0.9% x 2,000 = 72.50 + 18.
  const medCross = sv(202000, 'single', null, { premiums: 5000 });
  check('additional-Medicare threshold: 72.50 + 18 = 90.50', medCross.byPart.medicare, 90.5);
  check('additional-Medicare threshold: no Social Security (over the base before and after)', medCross.byPart.socialSecurity, 0);

  // 6. No-tax state (Texas): no state part.
  check('no-tax state (TX): state part 0', sv(100000, 'marriedJoint', 'TX', { premiums: 5040, hsa: 7500 }).byPart.state, 0);

  // 7. Flat state (Georgia 4.99%, deduction 30,000 joint): taxable 70,000 -> 57,460: 4.99% x 12,540 = 625.746.
  check('flat state (GA): 4.99% x 12,540 = 625.746', sv(100000, 'marriedJoint', 'GA', { premiums: 5040, hsa: 7500 }).byPart.state, 625.746);

  // 8. Personal-exemption state with four people (Michigan 4.25%, 5,800 each): joint 30,000, premiums 10,000.
  //    Four people: exemption 23,200, taxable 6,800 -> 0: 4.25% x 6,800 = 289. Two people: 11,600, taxable 18,400 -> 8,400:
  //    4.25% x 10,000 = 425. Federal: taxable 0 both ways (30,000 < 33,200), so no federal part.
  check('personal exemption, 4 people (MI): 4.25% x 6,800 = 289', sv(30000, 'marriedJoint', 'MI', { premiums: 10000 }, { people: 4 }).byPart.state, 289);
  check('personal exemption, 2 people (MI): 4.25% x 10,000 = 425', sv(30000, 'marriedJoint', 'MI', { premiums: 10000 }, { people: 2 }).byPart.state, 425);
  check('below the federal standard deduction: no federal part', sv(30000, 'marriedJoint', 'MI', { premiums: 10000 }, { people: 4 }).byPart.federal, 0);

  // 9. A state that taxes HSA contributions (New Jersey, confirmed): the HSA leaves no state part; premiums neither.
  const njHsa = sv(100000, 'marriedJoint', 'NJ', { hsa: 7500 });
  check('state that taxes HSA contributions (NJ): state part 0', njHsa.byPart.state, 0);
  check('state that taxes HSA contributions (NJ): HSA rate = federal + payroll 19.65%', njHsa.itemRate.hsa, 0.1965);
  // ... while a state that excludes them (Pennsylvania 3.07%, no deduction) saves 3.07% x 7,500 = 230.25.
  check('state that excludes HSA contributions (PA): 3.07% x 7,500 = 230.25', sv(100000, 'marriedJoint', 'PA', { hsa: 7500 }).byPart.state, 230.25);

  // 10. A state that taxes FSA elections (New Jersey): FSA 2,000 saves no state tax; Pennsylvania 3.07% x 2,000 = 61.40.
  check('state that taxes FSA elections (NJ): state part 0', sv(100000, 'marriedJoint', 'NJ', { fsa: 2000 }).byPart.state, 0);
  check('state that excludes FSA elections (PA): 3.07% x 2,000 = 61.40', sv(100000, 'marriedJoint', 'PA', { fsa: 2000 }).byPart.state, 61.4);
  {
    const epoR = run('epo', peopleFor('family'), 'family'); // premiums 345 x 26 = 8,970
    const noMinE = { employee: 0, employeeSpouse: 0, employeeChildren: 0, family: 0 };
    const estE: TaxOptions = { enabled: true, mode: 'estimate', income: 100000, filingStatus: 'marriedJoint', state: 'NJ', federalRate: 22, stateRate: 0, payrollRate: 7.65, hsaContribution: 0, fsaContribution: 2000, employerHsaMinPerPaycheck: noMinE };
    const t = applyTaxes(plans.epo, epoR, estE);
    check('applyTaxes, NJ: FSA rate = federal + payroll 19.65% (taxable 66,800 -> 55,830, inside 12%)', t.fsaRate, 0.1965);
    check('applyTaxes, NJ: FSA amount kept for the breakdown', t.fsaAmount, 2000);
  }

  // 11. Local rate on and off: joint 100,000, 12,540 of pre-tax amounts, 1.5% local = 188.10 extra.
  const withLocal = sv(100000, 'marriedJoint', null, { premiums: 5040, hsa: 7500 }, { localRate: 0.015 });
  check('local rate on: 1.5% x 12,540 = 188.10', withLocal.byPart.local, 188.1);
  check('local rate on: total = 2,464.11 + 188.10', withLocal.total, 2464.11 + 188.1);
  check('local rate off: no local part', inside.byPart.local, 0);
  {
    const r = run('hsa', peopleFor('family'), 'family');
    const noMinL = { employee: 0, employeeSpouse: 0, employeeChildren: 0, family: 0 };
    const estL: TaxOptions = { enabled: true, mode: 'estimate', income: 100000, filingStatus: 'marriedJoint', state: null, federalRate: 22, stateRate: 0, payrollRate: 7.65, hsaContribution: 7500, fsaContribution: 0, employerHsaMinPerPaycheck: noMinL };
    // HSA Saver family premiums 5,330 + own HSA 7,500 = 12,830: 1.5% x 12,830 = 192.45.
    check('applyTaxes: local 1.5% adds 192.45', applyTaxes(plans.hsa, r, { ...estL, localRate: 1.5 }).totalTaxSavings - applyTaxes(plans.hsa, r, estL).totalTaxSavings, 192.45);
    check('applyTaxes: tax disabled -> local rate ignored', applyTaxes(plans.hsa, r, { ...estL, enabled: false, localRate: 1.5 }).totalTaxSavings, 0);
  }

  // Head of household: Connecticut's own schedule. 70,000 - 19,000 = 51,000 -> 46,000, all at 4.5%: 4.5% x 5,000 = 225.
  check('head of household uses the state HoH schedule (CT): 4.5% x 5,000 = 225', sv(70000, 'headOfHousehold', 'CT', { premiums: 5000 }).byPart.state, 225);
  // Amounts larger than the income: only the income's worth is saved (Social Security 6.2% x 5,000 = 310).
  check('amounts above income: Social Security on the income only', sv(5000, 'single', null, { premiums: 10000 }).byPart.socialSecurity, 310);
  // Zero amount: item rate is the first-dollar rate (joint 100,000, no state: 19.65%).
  check('zero amount: item rate is the first-dollar rate', inside.itemRate.fsa, 0.1965);
}

// ---------------------------------------------------------------------------
// Risk levels and care patterns (lib/riskBlocks.ts)
// ---------------------------------------------------------------------------
{
  section('Risk levels and care patterns');
  const sample = getSampleWorkspace();
  const hh = sample.household;
  const ids = new Set(hh.people.map((p) => p.id));
  const withPerson = (patch: Partial<Person>, index = 0): Household => ({
    ...hh,
    people: hh.people.map((p, i) => (i === index ? { ...p, ...patch } : p)),
  });
  const valueOf = (events: RiskEvent[], id: string) => events.find((e) => e.id === id)?.value ?? NaN;

  // Events exist only for covered people, and ids are unique (including with blocks selected).
  const allBlocks = (ageBand: Person['ageBand']) => RISK_BLOCKS.filter((b) => b.appliesTo.includes(ageBand)).map((b) => ({ blockId: b.id }));
  const loaded: Household = { ...hh, people: hh.people.map((p) => ({ ...p, blocks: allBlocks(p.ageBand) })) };
  const built = buildRisks(loaded);
  checkTrue('buildRisks: events only for covered people', built.length > 0 && built.every((e) => ids.has(e.personId)));
  checkTrue('buildRisks: ids are unique', new Set(built.map((e) => e.id)).size === built.length);
  checkTrue('buildRisks: ids look like personId:blockId|base:key', built.every((e) => /^[^:]+:[^:]+:[^:]+$/.test(e.id)));
  const duplicated = buildRisks(withPerson({ blocks: [{ blockId: 'weekly-therapy' }, { blockId: 'recurring-er' }, { blockId: 'recurring-er' }] }));
  checkTrue('buildRisks: a block selected twice is counted once', new Set(duplicated.map((e) => e.id)).size === duplicated.length);
  const sampleBase = buildRisks(hh);
  checkTrue('buildRisks: adults get a surgery event, children do not',
    sampleBase.some((e) => e.id === 'adult-1:base:surgery') && !sampleBase.some((e) => e.id === 'child-1:base:surgery'));
  // ER rates now come from the bundled MEPS table (privately insured, visits not ending in an
  // admission), replacing the all-payer CDC rates (0.99 / 0.41 / 0.45).
  checkTrue('baselineEvents: ER rates come from the survey table (marked survey, below the old all-payer rates)',
    ['infant', 'child', 'adult'].every((band, i) => {
      const er = baselineEvents(band as Person['ageBand']).find((t) => t.key === 'er');
      return !!er && er.source?.kind === 'survey' && er.value > 0 && er.value < [0.99, 0.41, 0.45][i];
    }));

  // Risk level scales baseline odds.
  const at = (level: Person['riskLevel']) => buildRisks(withPerson({ riskLevel: level }));
  for (const id of ['adult-1:base:sick', 'adult-1:base:er', 'adult-1:base:hospital']) {
    const [l, t, h] = [valueOf(at('light'), id), valueOf(at('typical'), id), valueOf(at('heavy'), id)];
    checkTrue(`risk level: light < typical < heavy for ${id}`, l < t && t < h, `${l} ${t} ${h}`);
    check(`risk level: light = typical x ${RISK_LEVEL_MULTIPLIER.light} for ${id}`, l, t * RISK_LEVEL_MULTIPLIER.light, 1e-12);
    check(`risk level: heavy = typical x ${RISK_LEVEL_MULTIPLIER.heavy} for ${id}`, h, t * RISK_LEVEL_MULTIPLIER.heavy, 1e-12);
  }
  check('scaleOdds: a 60% chance at heavy is capped at 95%', scaleOdds('chance', 60, 'heavy'), 95);
  check('scaleOdds: rates are not capped', scaleOdds('rate', 60, 'heavy'), 120);
  check('scaleOdds: typical leaves odds alone', scaleOdds('chance', 4, 'typical'), 4);
  checkTrue('risk level: other people are unaffected', valueOf(at('heavy'), 'adult-2:base:sick') === valueOf(at('typical'), 'adult-2:base:sick'));

  // A block's planned care changes the deterministic cost by the hand-derived amount.
  // EPO, employee tier, mental health $30 copay, physical therapy $40 copay, OOP max $3750:
  //   own care: 2 primary care visits x $30 = $60.
  //   + weekly therapy block: 48 x $30 = $1,440 -> $1,500.
  //   + physical therapy course: 12 x $40 = $480 -> $1,980 (still under the $3,750 maximum).
  const solo: Household = { schemaVersion: SCHEMA_VERSION, tier: 'employee', people: [makePerson('adult-1', 'Adult 1', 'adult', { pcpVisits: 2 })] };
  const soloWith = (blocks: Person['blocks']): Household => ({ ...solo, people: [{ ...solo.people[0], blocks }] });
  const cost = (h: Household) => run('epo', effectivePeople(h) as unknown as TP[]).totalOutOfPocket;
  check('block: no blocks = own care only', cost(solo), 60);
  check('block: weekly therapy adds 48 x $30', cost(soloWith([{ blockId: 'weekly-therapy' }])), 1500);
  check('block: weekly therapy + PT course adds $1,440 + $480', cost(soloWith([{ blockId: 'weekly-therapy' }, { blockId: 'pt-course' }])), 1980);
  check('block: unchecking a block removes its cost', cost(soloWith([])), 60);
  check('block: planned care is not stored on the person', soloWith([{ blockId: 'weekly-therapy' }]).people[0].usage.mentalHealthVisits, 0);
  check('plannedFromBlocks: sums across blocks', plannedFromBlocks(soloWith([{ blockId: 'weekly-therapy' }, { blockId: 'pt-course' }]).people[0]).mentalHealthVisits ?? 0, 48);
  // Hospital days: a block stay on a person with no stays sets the days; own stays keep the larger.
  const stayHouse = soloWith([{ blockId: 'planned-hospital-stay' }]);
  const stayPeople = effectivePeople(stayHouse);
  checkTrue('block: planned hospital stay adds 1 stay of 3 days', stayPeople[0].usage.hospitalStays === 1 && stayPeople[0].usage.hospitalDaysPerStay === 3);
  const blockCost = (h: Household) => comparePlans({ ...sample, household: h, planSet: { ...sample.planSet, plans: [plans.epo] } })[0].result.totalOutOfPocket;
  checkTrue('block flows into comparePlans (deterministic comparison)', blockCost(soloWith([{ blockId: 'weekly-therapy' }])) > blockCost(solo));

  // Blocks that do not apply to the person's age band are ignored.
  const infantBlocks = buildRisks({ ...solo, people: [{ ...solo.people[0], ageBand: 'infant', blocks: [{ blockId: 'weekly-therapy' }] }] });
  checkTrue('blocks that do not apply to the age band add no events', !infantBlocks.some((e) => e.id.includes(':weekly-therapy:')));
  check('blocks that do not apply to the age band add no planned care',
    plannedFromBlocks({ ...solo.people[0], ageBand: 'infant', blocks: [{ blockId: 'weekly-therapy' }] }).mentalHealthVisits ?? 0, 0);

  // Unchecking a block removes its events; odds overrides take effect.
  const withTest = withPerson({ blocks: [{ blockId: 'diagnostic-test' }, { blockId: 'recurring-er' }] });
  checkTrue('block events appear when checked', buildRisks(withTest).some((e) => e.id === 'adult-1:diagnostic-test:test'));
  const unchecked = withPerson({ blocks: [{ blockId: 'recurring-er' }] });
  checkTrue('unchecking a block removes its events', !buildRisks(unchecked).some((e) => e.id.startsWith('adult-1:diagnostic-test:')));
  const overridden = withPerson({ blocks: [{ blockId: 'diagnostic-test', odds: { test: 60 } }], baselineOdds: { sick: 3.5 }, riskLevel: 'heavy' });
  check('block odds override replaces the default', valueOf(buildRisks(overridden), 'adult-1:diagnostic-test:test'), 60);
  check('baseline odds override replaces the level-scaled value', valueOf(buildRisks(overridden), 'adult-1:base:sick'), 3.5);
  check('baseline events without an override still scale', valueOf(buildRisks(overridden), 'adult-1:base:urgent'), 0.3 * 2, 1e-12);

  // Simulation: a certain block event never lowers the mean.
  const simTax: TaxOptions = { ...sample.tax, enabled: false };
  const soloSim = (h: Household) => simulate([plans.epo], effectivePeople(h), buildRisks(h), P, opts('employee'), simTax, 400).stats.epo.mean;
  checkTrue('sim: a planned block raises the mean cost', soloSim(soloWith([{ blockId: 'weekly-therapy' }])) > soloSim(solo));

  // Validation: old workspaces without the new fields get defaults; bad values are rejected.
  const old = JSON.parse(JSON.stringify(sample));
  for (const p of old.household.people) {
    delete p.riskLevel;
    delete p.blocks;
    delete p.baselineOdds;
  }
  delete old.risks;
  const oldRes = validateWorkspace(old);
  checkTrue('old workspace validates and gets riskLevel typical, no blocks, no extra risks',
    oldRes.ok && oldRes.workspace.household.people.every((p) => p.riskLevel === 'typical' && p.blocks.length === 0 && p.baselineOdds === undefined) && oldRes.workspace.risks.length === 0,
    oldRes.ok ? '' : oldRes.problems.join('; '));
  const good = JSON.parse(JSON.stringify(sample));
  good.household.people[0].riskLevel = 'heavy';
  good.household.people[0].blocks = [{ blockId: 'weekly-therapy', odds: { x: 2 } }, { blockId: 'not-a-block' }];
  good.household.people[0].baselineOdds = { sick: 2 };
  const goodRes = validateWorkspace(good);
  checkTrue('new fields round-trip through validation', goodRes.ok && goodRes.workspace.household.people[0].riskLevel === 'heavy' &&
    goodRes.workspace.household.people[0].blocks.length === 2 && goodRes.workspace.household.people[0].baselineOdds?.sick === 2);
  checkTrue('unknown care pattern ids only warn', goodRes.ok && goodRes.warnings.some((w) => w.includes('not-a-block')));
  const bad = JSON.parse(JSON.stringify(sample));
  bad.household.people[0].riskLevel = 'extreme';
  checkTrue('an unknown risk level is rejected', !validateWorkspace(bad).ok);
  const sampleOk = validateWorkspace(JSON.parse(JSON.stringify(sample)));
  checkTrue('sample workspace: everyone typical with no blocks and no extras', sampleOk.ok &&
    sampleOk.workspace.household.people.every((p) => p.riskLevel === 'typical' && p.blocks.length === 0) && sampleOk.workspace.risks.length === 0);
  checkTrue('presets validate against the household rules', householdPresets.every((pr) => {
    const h = presetHousehold(pr);
    return checkTierConsistency(h.tier, h.people) === null && h.people.every((p) => p.blocks.every((b) => !!blockById(b.blockId) && blockById(b.blockId)!.appliesTo.includes(p.ageBand)));
  }));
}

section('Own HSA contribution follows the employer amount (workspace reducer)');
{
  const eqChoice = (name: string, got: unknown, want: unknown) => checkTrue(name, got === want, `got ${String(got)}`);
  const ws = getSampleWorkspace();
  const hdhp = ws.planSet.plans.find((p) => p.hsaEligible)!;
  const tier = ws.household.tier;
  const room = hsaLimit[tier] - hdhp.employerHSA[tier];
  // The sample starts at the employer's minimum: family $20 a paycheck x 26 = $520 (typed amount 520 too).
  eqChoice('sample: HSA choice starts at the employer minimum', ws.tax.hsaChoice, 'minimum');
  check('sample: typed contribution is the minimum, 20 x 26', ws.tax.hsaContribution, 520);
  // The stored custom amount is clamped only to the legal limit (9,000 family, no catch-up at 41);
  // each plan then lowers what it prices by its own employer money (resolveHsa). A custom 7,800
  // stays 7,800 when the employer deposit goes up by 4,000; the HSA plan prices 9,000 - 5,200 = 3,800.
  const atMax = workspaceReducer(ws, { type: 'setTax', patch: { hsaChoice: 'custom', hsaContribution: room } });
  const raised = workspaceReducer(atMax, { type: 'setPlanTierValue', planId: hdhp.id, field: 'employerHSA', tier, value: hdhp.employerHSA[tier] + 4000 });
  check('raising the employer HSA keeps the stored amount (7,800)', raised.tax.hsaContribution, room);
  check('... and the HSA plan prices what is left: 9,000 - 5,200 = 3,800', workspaceHsa(raised, raised.planSet.plans.find((p) => p.hsaEligible)!).ownAnnual, Math.max(0, room - 4000));
  const same = workspaceReducer(ws, { type: 'setTax', patch: { hsaContribution: 100 } });
  check('a contribution under the limit is left alone', same.tax.hsaContribution, 100);
  const over = workspaceReducer(ws, { type: 'setTax', patch: { hsaContribution: hsaLimit[tier] + 1000 } });
  check('a contribution over the legal limit is pulled back to it (9,000)', over.tax.hsaContribution, hsaLimit[tier]);
  // FUNC-15: Plan A with 1,200 employer money, Plan B with none: a legal 8,000 is priced as 7,800
  // on A (9,000 - 1,200) and 8,000 on B, not 7,800 everywhere.
  const twoHsa = { ...over, planSet: { ...over.planSet, plans: [...over.planSet.plans, { ...hdhp, id: 'hsa-b', name: 'HSA B', employerHSA: { employee: 0, employeeSpouse: 0, employeeChildren: 0, family: 0 } }] } };
  const eight = workspaceReducer(twoHsa, { type: 'setTax', patch: { hsaChoice: 'custom', hsaContribution: 8000 } });
  check('two HSA plans: stored 8,000 kept', eight.tax.hsaContribution, 8000);
  check('two HSA plans: A prices 7,800', workspaceHsa(eight, eight.planSet.plans.find((p) => p.id === hdhp.id)!).ownAnnual, 7800);
  check('two HSA plans: B prices 8,000', workspaceHsa(eight, eight.planSet.plans.find((p) => p.id === 'hsa-b')!).ownAnnual, 8000);
  const edited = workspaceReducer(ws, { type: 'updatePlan', planId: hdhp.id, patch: { employerHSA: { ...hdhp.employerHSA, [tier]: hsaLimit[tier] } } });
  // With no employer minimum, a custom 520 on a plan whose employer deposit fills the limit: 9,000 - 9,000 = 0 left.
  const noMin = { ...edited, tax: { ...edited.tax, hsaChoice: 'custom' as const, employerHsaMinPerPaycheck: { employee: 0, employeeSpouse: 0, employeeChildren: 0, family: 0 } } };
  check('an employer deposit that fills the limit: the plan prices 0 of your own', workspaceHsa(noMin, noMin.planSet.plans.find((p) => p.hsaEligible)!).ownAnnual, 0);
}

// ---------------------------------------------------------------------------
// Household controls: "expecting" moves in one step, 0 children while expecting, tier round trips
// ---------------------------------------------------------------------------
section('Household controls (store reducer and session stash)');
{
  // Sample household: family, adult-1 (41), adult-2 (39), child-1 (8), child-2 (1).
  const sample = getSampleWorkspace();
  const run = (s: StoreState, ...actions: WorkspaceAction[]): StoreState => actions.reduce(storeReducer, s);
  const start: StoreState = { workspace: sample, stash: [] };
  const ids = (s: StoreState) => s.workspace.household.people.map((p) => p.id).join(',');
  const withoutFlag = (s: StoreState) => JSON.stringify(s.workspace.household.people.map(({ expectingBaby: _f, ...rest }) => rest));

  // (a) Moving "expecting" between adults with no child listed: one action, nobody added.
  const noKids = run(start, { type: 'setExpecting', personId: 'adult-1' }, { type: 'setChildCount', count: 0 });
  checkTrue('expecting: 0 children is allowed through the count action', ids(noKids) === 'adult-1,adult-2' && validateWorkspace(JSON.parse(JSON.stringify(noKids.workspace))).ok);
  const moved = run(noKids, { type: 'setExpecting', personId: 'adult-2' });
  const [m1, m2] = moved.workspace.household.people;
  checkTrue('moving "expecting" to the other adult keeps the people list (no phantom child)', ids(moved) === 'adult-1,adult-2' && withoutFlag(moved) === withoutFlag(noKids));
  checkTrue('...and only the flag moved', m1.expectingBaby === undefined && m2.expectingBaby === true);
  checkTrue('setExpecting on a child or unknown id changes nothing', run(start, { type: 'setExpecting', personId: 'child-1' }) === start && run(start, { type: 'setExpecting', personId: 'nobody' }) === start);
  const twoFlags = run(start, { type: 'setExpecting', personId: 'adult-1' }, { type: 'setExpecting', personId: 'adult-2' });
  checkTrue('at most one adult is expecting', twoFlags.workspace.household.people.filter((p) => p.expectingBaby).map((p) => p.id).join() === 'adult-2' && ids(twoFlags) === ids(start));
  // (b) Without anyone expecting the count cannot go below 1; clearing "expecting" brings back one child (the stashed child-1, age 8).
  checkTrue('nobody expecting: a count of 0 keeps one child', ids(run(start, { type: 'setChildCount', count: 0 })) === 'adult-1,adult-2,child-1');
  const cleared = run(moved, { type: 'setExpecting', personId: null });
  const back = cleared.workspace.household.people[2];
  checkTrue('clearing "expecting" with no child listed restores one child from the stash', ids(cleared) === 'adult-1,adult-2,child-1' && back.age === 8 && cleared.workspace.household.people.every((p) => !p.expectingBaby));
  checkTrue('the plain workspace reducer applies the same rule (one default child)', workspaceReducer(noKids.workspace, { type: 'setExpecting', personId: null }).household.people.length === 3);

  // (c) Tier round trip: family -> employee -> family brings back the same people.
  const marked = run(start, { type: 'updatePerson', personId: 'child-2', patch: { riskLevel: 'heavy' } }, { type: 'updateUsage', personId: 'child-2', patch: { pcpVisits: 3 } });
  const solo = run(marked, { type: 'setTier', tier: 'employee' });
  checkTrue('to Employee: one person left, three stashed', ids(solo) === 'adult-1' && solo.stash.map((p) => p.id).join() === 'adult-2,child-1,child-2');
  const again = run(solo, { type: 'setTier', tier: 'family' });
  const agePairs = again.workspace.household.people.map((p) => `${p.id}:${p.age}`).join(',');
  const c2 = again.workspace.household.people[3];
  checkTrue('back to Family: same ids and ages, adults first', agePairs === 'adult-1:41,adult-2:39,child-1:8,child-2:1', agePairs);
  checkTrue('...with their care level and planned care', c2.riskLevel === 'heavy' && c2.usage.pcpVisits === 3 && again.stash.length === 0);
  const viaSpouse = run(solo, { type: 'setTier', tier: 'employeeSpouse' }, { type: 'setTier', tier: 'family' });
  checkTrue('Employee -> Employee + Spouse -> Family restores the spouse, then both children', ids(viaSpouse) === 'adult-1,adult-2,child-1,child-2');
  const viaChildren = run(solo, { type: 'setTier', tier: 'employeeChildren' });
  checkTrue('Employee -> Employee + Children restores both children, the spouse stays stashed', ids(viaChildren) === 'adult-1,child-1,child-2' && viaChildren.stash.map((p) => p.id).join() === 'adult-2');
  // Child count: removing a child and adding one back restores that child; new people never take a stashed id.
  const oneKid = run(start, { type: 'setChildCount', count: 1 });
  checkTrue('count 2 -> 1 -> 2 restores child-2 (age 1)', ids(run(oneKid, { type: 'setChildCount', count: 2 })) === ids(start) && run(oneKid, { type: 'setChildCount', count: 2 }).workspace.household.people[3].age === 1);
  const three = run(oneKid, { type: 'setChildCount', count: 3 });
  checkTrue('a third child is new, with a fresh id', ids(three) === 'adult-1,adult-2,child-1,child-2,child-3' && three.workspace.household.people[4].age === 9);
  // The stashed spouse keeps "expecting" only while no kept adult is expecting.
  const spouseExpecting = run(start, { type: 'setExpecting', personId: 'adult-2' }, { type: 'setTier', tier: 'employee' });
  checkTrue('a restored spouse is still expecting', run(spouseExpecting, { type: 'setTier', tier: 'employeeSpouse' }).workspace.household.people[1].expectingBaby === true);
  const bothFlags = run(spouseExpecting, { type: 'setExpecting', personId: 'adult-1' }, { type: 'setTier', tier: 'employeeSpouse' });
  checkTrue('...but not when the kept adult is expecting now', bothFlags.workspace.household.people.filter((p) => p.expectingBaby).map((p) => p.id).join() === 'adult-1');
  // A new document or household drops the stash.
  checkTrue('replace and setHousehold clear the stash', run(solo, { type: 'replace', workspace: sample }).stash.length === 0 && run(solo, { type: 'setHousehold', household: sample.household }).stash.length === 0);
  // The stash is never part of the saved or exported document (the store saves and exports `state.workspace`).
  const saved = JSON.stringify(solo.workspace);
  checkTrue('the stash is absent from the saved workspace JSON', !/stash/i.test(saved) && !saved.includes('"adult-2"') && !saved.includes('"child-2"') && JSON.stringify(Object.keys(solo.workspace).sort()) === JSON.stringify(Object.keys(sample).sort()));
  const reloaded = validateWorkspace(JSON.parse(saved));
  checkTrue('...and a reload of it starts with no stash: Family gets new default people', reloaded.ok && ids(run({ workspace: reloaded.workspace, stash: [] }, { type: 'setTier', tier: 'family' })) === 'adult-1,adult-2,child-1');
}

// ---------------------------------------------------------------------------
// SBC details: validation tolerance
// ---------------------------------------------------------------------------
section('SBC details (plan.sbc): validation tolerance');
{
  const base = JSON.parse(JSON.stringify(plans.epo)) as PlanDoc;
  const noSbc = validatePlanDoc(base);
  checkTrue('a plan without sbc is valid and gets no sbc key', noSbc.ok && !('sbc' in noSbc.value) && noSbc.warnings.length === 0);

  const junk = validatePlanDoc({ ...base, sbc: 'junk' });
  checkTrue('sbc that is not an object: plan still valid, block dropped with a warning', junk.ok && !junk.value.sbc && junk.warnings.some((w) => /^sbc: /.test(w)), JSON.stringify(junk));

  const messy = validatePlanDoc({
    ...base,
    sbc: {
      outOfNetwork: { covered: 'yes' },
      notInOopLimit: ['Premiums', 42, ''],
      coveredBeforeDeductible: 'Preventive care',
      otherRows: [{ label: 'Home health care', inNetwork: 'No charge', limits: 7 }, { label: '', inNetwork: 'x' }, 'row'],
      excludedServices: ['Cosmetic surgery'],
      limits: [{ service: 'physicalTherapy', text: '20 visits per year.' }, { service: 'dentalCleaning', text: 'x' }],
      examples: [{ key: 'baby', youPay: 1000, totalCost: 12700 }, { key: 'surgery', youPay: 1, totalCost: 2 }, { key: 'fracture', youPay: -5, totalCost: 2800 }],
    },
  });
  checkTrue('malformed parts are dropped, the rest kept, never a hard failure', messy.ok, messy.ok ? '' : messy.problems.join('; '));
  if (messy.ok) {
    const s = messy.value.sbc!;
    checkTrue('  bad outOfNetwork dropped', s.outOfNetwork === undefined);
    checkTrue('  non-text list items dropped', JSON.stringify(s.notInOopLimit) === '["Premiums"]');
    checkTrue('  a list that is not a list dropped', s.coveredBeforeDeductible === undefined);
    checkTrue('  bad rows dropped, good row kept without its bad limits', JSON.stringify(s.otherRows) === '[{"label":"Home health care","inNetwork":"No charge"}]', JSON.stringify(s.otherRows));
    checkTrue('  unknown service in limits dropped', JSON.stringify(s.limits) === '[{"service":"physicalTherapy","text":"20 visits per year."}]');
    checkTrue('  bad examples dropped', JSON.stringify(s.examples) === '[{"key":"baby","youPay":1000,"totalCost":12700}]');
    checkTrue('  each dropped part has a warning', messy.warnings.length >= 7, JSON.stringify(messy.warnings));
  }
  const noRows = validatePlanDoc({ ...base, sbc: { excludedServices: ['Cosmetic surgery'] } });
  checkTrue('missing otherRows is filled with an empty list', noRows.ok && JSON.stringify(noRows.value.sbc) === '{"otherRows":[],"excludedServices":["Cosmetic surgery"]}', JSON.stringify(noRows));

  const sample = getSampleWorkspace();
  checkTrue('every sample plan has an sbc block', sample.planSet.plans.every((p) => !!p.sbc && p.sbc.otherRows.length > 0));
  const round = validateWorkspace(JSON.parse(JSON.stringify(sample)));
  checkTrue('sample workspace round-trips through validation with sbc unchanged', round.ok && JSON.stringify(round.workspace.planSet.plans.map((p) => p.sbc)) === JSON.stringify(sample.planSet.plans.map((p) => p.sbc)));
  const stripped = { ...sample, planSet: { ...sample.planSet, plans: sample.planSet.plans.map((p) => ({ ...p, sbc: undefined })) } };
  const a = comparePlans(sample).map((r) => r.total);
  const b = comparePlans(stripped).map((r) => r.total);
  checkTrue('sbc never changes a cost', JSON.stringify(a) === JSON.stringify(b), `${a} vs ${b}`);
}

// ---------------------------------------------------------------------------
// "About this estimate" content (lib/aboutEstimate.ts)
// ---------------------------------------------------------------------------
section('About this estimate: names, family style');
{
  const eqS = (name: string, got: unknown, want: unknown) => checkTrue(name, JSON.stringify(got) === JSON.stringify(want), `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`);
  eqS('joinNames: none', joinNames([]), '');
  eqS('joinNames: one', joinNames(['A']), 'A');
  eqS('joinNames: two', joinNames(['A', 'B']), 'A and B');
  eqS('joinNames: three', joinNames(['A', 'B', 'C']), 'A, B and C');

  const all = planOrder.map((k) => plans[k]);
  const agg = (p: PlanDoc): PlanDoc => ({ ...p, familyAccumulation: 'aggregate' });
  eqS('family: all embedded', familyStyleText(all), 'Family coverage is embedded on every plan: each person has their own deductible and out-of-pocket limit inside the family ones.');
  eqS('family: single embedded plan', familyStyleText([plans.epo]), 'Family coverage on Test Copay EPO is embedded: each person has their own deductible and out-of-pocket limit inside the family ones.');
  eqS('family: single aggregate plan', familyStyleText([agg(plans.hsa)]), 'Family coverage on Test HSA Saver is aggregate: the whole family deductible must be met before the plan pays for anyone.');
  eqS('family: all aggregate', familyStyleText([agg(plans.choicePpo), agg(plans.hsa)]), 'Family coverage is aggregate on every plan: the whole family deductible must be met before the plan pays for anyone.');
  eqS('family: aggregate with the ACA per-person cap', familyStyleText([agg(plans.hsa)], { amount: 12000, year: 2027 }), 'Family coverage on Test HSA Saver is aggregate: the whole family deductible must be met before the plan pays for anyone. Even then, no one person pays more than $12,000 a year, the federal limit for 2027.');
  eqS('family: embedded only, no cap sentence', familyStyleText(all, { amount: 12000, year: 2027 }), 'Family coverage is embedded on every plan: each person has their own deductible and out-of-pocket limit inside the family ones.');
  eqS(
    'family: mixed (one aggregate)',
    familyStyleText([plans.epo, plans.choicePpo, agg(plans.hsa)]),
    'Family coverage is embedded on Test Copay EPO and Test Choice PPO (each person has their own deductible and out-of-pocket limit inside the family ones) and aggregate on Test HSA Saver (the whole family deductible must be met first).'
  );
  eqS(
    'family: mixed (two aggregate)',
    familyStyleText([agg(plans.epo), plans.choicePpo, agg(plans.hsa)]),
    'Family coverage is embedded on Test Choice PPO (each person has their own deductible and out-of-pocket limit inside the family ones) and aggregate on Test Copay EPO and Test HSA Saver (the whole family deductible must be met first).'
  );
}

section('About this estimate: taxes');
{
  const eqS = (name: string, got: unknown, want: unknown) => checkTrue(name, JSON.stringify(got) === JSON.stringify(want), `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`);
  const all = planOrder.map((k) => plans[k]);
  const T = (patch: Partial<TaxOptions>): TaxOptions => ({ ...getSampleWorkspace().tax, enabled: true, hsaContribution: 0, fsaContribution: 0, ...patch });
  const hsaLine = "On Test HSA Saver, your own $7,000 HSA contribution (assumed to go through payroll) is counted only for the tax it saves: the money stays yours, so it isn't a cost.";

  eqS('tax off -> no paragraph', taxText(T({ enabled: false }), all), null);
  const wageBelow = "Treated as one earner's wages, that income is below the $192,300 Social Security wage base, so pre-tax deductions also save Social Security tax (only on the part below the wage base when they cross it).";
  const assumedNoLocal = "Assumed: the income is one earner's wages; no tax credits or itemized deductions; phase-outs of state deductions and exemptions are ignored; no local income tax.";
  const exact = (what: string, who: string, schedules: string, rates: string) =>
    `Tax savings on ${what} are worked out exactly for a ${who}: the tax on that income minus the tax on it less the pre-tax amounts, using the full federal ${schedules}, so an amount that crosses a bracket edge is taxed at both rates. At that income the top rates are ${rates}.`;
  // $100,000 married filing jointly: 12% federal (see the tax checks above), no state, 6.2% + 1.45% payroll.
  eqS('estimate, below the wage base, HSA counted', taxText(T({ mode: 'estimate', income: 100000, filingStatus: 'marriedJoint', state: null, hsaContribution: 7000 }), all), [
    exact('premiums and your HSA contribution', '$100,000 household income (married filing jointly, no state selected)', 'schedule', 'federal 12%, state 0%, Social Security and Medicare 7.65%'),
    wageBelow,
    assumedNoLocal,
    hsaLine,
  ]);
  // $250,000 married filing jointly in a 2.5% flat-tax state: taxable 250,000 - 33,200 = 216,800, inside
  // the 22% bracket (up to 218,250); over the $192,300 wage base
  // so no Social Security; not over the $250,000 additional-Medicare threshold -> 1.45%. Arizona's treatment is confirmed.
  eqS('estimate, above the wage base, flat-tax state', taxText(T({ mode: 'estimate', income: 250000, filingStatus: 'marriedJoint', state: 'AZ' }), all), [
    exact('premiums', '$250,000 household income (married filing jointly, Arizona)', 'and Arizona schedules', 'federal 22%, state 2.5%, Social Security and Medicare 1.45%'),
    "Treated as one earner's wages, that income is at or above the $192,300 Social Security wage base, so only Medicare tax is saved on pre-tax deductions.",
    assumedNoLocal,
  ]);
  const ownPay = taxText(T({ mode: 'estimate', income: 250000, filingStatus: 'marriedJoint', state: 'AZ', ownWages: 125000 }), all)!;
  checkTrue('own pay given: Social Security worked out on it', ownPay.includes('Social Security tax is worked out on your own pay of $125,000, below the $192,300 wage base, so the deductions from your paycheck also save Social Security tax (only on the part below the wage base when they cross it); income tax and Medicare use the household income.'), JSON.stringify(ownPay));
  checkTrue('own pay given: rates line shows Social Security and Medicare 7.65%', ownPay[0].includes('Social Security and Medicare 7.65%'), ownPay[0]);
  const il = taxText(T({ mode: 'estimate', income: 100000, filingStatus: 'marriedJoint', state: 'IL', hsaContribution: 7000 }), all)!;
  checkTrue('unconfirmed flags are named as assumed', il.includes("Illinois's treatment of payroll-deducted premiums, HSA contributions and FSA elections is assumed (not confirmed from the state)."), JSON.stringify(il));
  // Head-of-household fallback (Rhode Island: single schedule and deduction) named only for a head-of-household filer.
  const hohLine = "For head of household, Rhode Island's single-filer tax rates and deduction are used; not confirmed from the state's own publication for head of household.";
  checkTrue('head-of-household fallback named for a head-of-household filer (RI)', taxText(T({ mode: 'estimate', income: 60000, filingStatus: 'headOfHousehold', state: 'RI' }), all)!.includes(hohLine));
  checkTrue('head-of-household fallback not named for a single filer (RI)', !taxText(T({ mode: 'estimate', income: 60000, filingStatus: 'single', state: 'RI' }), all)!.some((l) => /head of household/.test(l)));
  eqS('manual rates, FSA on the non-HSA plans', taxText(T({ mode: 'manual', federalRate: 24, stateRate: 5, payrollRate: 7.65, fsaContribution: 2000 }), all), [
    'Tax savings on premiums and your FSA election use the rates you entered: federal 24%, state 5%, payroll 7.65%.',
    'Payroll tax is whatever you entered; the Social Security wage base is not checked.',
    'On Test Copay EPO, Test Choice PPO and Test Value PPO, your $2,000 FSA election saves tax too; any part not spent on care is counted as forfeited.',
  ]);
  const manLocal = taxText(T({ mode: 'manual', federalRate: 24, stateRate: 5, payrollRate: 7.65, localRate: 1.5 }), all)!;
  checkTrue('manual rates with a local rate', manLocal[0] === 'Tax savings on premiums use the rates you entered: federal 24%, state 5%, payroll 7.65%, local 1.5%.' && manLocal.includes('The local rate is applied to premiums, HSA contributions and FSA elections alike; some local taxes do not exempt these amounts.'), JSON.stringify(manLocal));
  const estLocal = taxText(T({ mode: 'estimate', income: 100000, filingStatus: 'marriedJoint', state: null, localRate: 1.5 }), all)!;
  checkTrue('estimate with a local rate names it as entered', estLocal.includes("Assumed: the income is one earner's wages; no tax credits or itemized deductions; phase-outs of state deductions and exemptions are ignored; a 1.5% local income tax as you entered it."), JSON.stringify(estLocal));
  // California is believed to tax HSA contributions (unconfirmed).
  const ca = taxText(T({ mode: 'estimate', income: 100000, filingStatus: 'marriedJoint', state: 'CA', hsaContribution: 7000 }), all)!;
  const caRate = estimateRates({ income: 100000, filingStatus: 'marriedJoint', state: 'CA' }).state * 100;
  eqS('state that taxes HSA contributions', ca, [
    exact('premiums and your HSA contribution', '$100,000 household income (married filing jointly, California)', 'and California schedules', `federal 12%, state ${Number(caRate.toFixed(2))}%, Social Security and Medicare 7.65%`),
    wageBelow,
    assumedNoLocal,
    'California taxes HSA contributions, so the state part of the saving is not applied to them.',
    "California's treatment of payroll-deducted premiums, HSA contributions and FSA elections is assumed (not confirmed from the state).",
    hsaLine,
  ]);
  const ga = taxText(T({ mode: 'estimate', income: 100000, filingStatus: 'marriedJoint', state: 'GA', stateRate: 5, useEnteredStateRate: true }), all)!;
  checkTrue('kept state rate: used and said so', ga[0].includes('using the full federal schedule') && ga[0].includes('state 5%') && ga.includes('For Georgia the state part uses the 5% rate you entered (flat), not the bundled figures.'), JSON.stringify(ga));
  const co = taxText(T({ mode: 'estimate', income: 100000, filingStatus: 'marriedJoint', state: 'CO' }), all)!;
  checkTrue('unconfirmed rates are named (CO)', co.includes("Colorado's tax rates are not confirmed from the state's own publication."), JSON.stringify(co));
  const nj = taxText(T({ mode: 'estimate', income: 100000, filingStatus: 'marriedJoint', state: 'NJ' }), [plans.epo])!;
  checkTrue('HSA-taxing state with no HSA plan: no HSA note, premium and FSA notes kept', !nj.some((s) => /taxes HSA/.test(s)) && nj.some((s) => s === "New Jersey doesn't treat payroll-deducted premiums as pre-tax, so the state part of the saving is not applied to premiums.") && nj.some((s) => s === 'New Jersey taxes healthcare FSA elections, so the state part of the saving is not applied to them.'), JSON.stringify(nj));
}

section('About this estimate: not included (per plan, from plan.sbc)');
{
  const eqS = (name: string, got: unknown, want: unknown) => checkTrue(name, JSON.stringify(got) === JSON.stringify(want), `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`);
  const withSbc = (p: PlanDoc, sbc: PlanDoc['sbc']): PlanDoc => ({ ...p, sbc });
  const row = (label: string, inNetwork: string, limits?: string) => (limits ? { label, inNetwork, limits } : { label, inNetwork });
  const epo = withSbc(plans.epo, {
    outOfNetwork: { covered: false, emergencyCovered: true },
    notInOopLimit: ['Premiums', "Health care this plan doesn't cover"],
    otherRows: [row('Durable medical equipment', 'No charge'), row('Home health care', 'No charge', 'Limited to 60 visits per year.'), row("Children's eye exam", 'Not covered'), row("Children's dental check-up", 'Not covered')],
    excludedServices: ['Cosmetic surgery', 'Acupuncture', 'Hearing aids'],
    limits: [{ service: 'physicalTherapy', text: '30 visits per year.' }],
    examples: [{ key: 'baby', youPay: 1880, totalCost: 12700 }],
  });
  const ppo = withSbc(plans.choicePpo, {
    outOfNetwork: { covered: true, emergencyCovered: true, deductibleIndividual: 2400, deductibleFamily: 4800, oopMaxIndividual: 9600, oopMaxFamily: 19200, typicalCoinsurance: 0.35, note: 'Not covered out-of-network: prescription drugs.' },
    notInOopLimit: ['Premiums', 'Balance-billed charges', 'Health care the plan doesn’t cover'],
    otherRows: [row('Durable medical equipment', '15% coinsurance'), row('Ambulance (emergency transportation)', '15% coinsurance'), row("Children's eye exam", 'Not covered'), row("Children's dental check-up", 'Not covered')],
    excludedServices: ['Cosmetic surgery', 'Hearing aids', 'Weight loss programs'],
    limits: [{ service: 'physicalTherapy', text: '30 visits per year.' }],
  });
  const mixed = [epo, ppo, plans.valuePpo, plans.hsa];
  const g = notIncludedGroups(mixed);
  const byId = (id: string) => g.find((x) => x.id === id);
  eqS('group order', g.map((x) => x.id), ['outOfNetwork', 'services', 'oopLimit', 'limits', 'excluded', 'dentalVision', 'noSbc']);
  eqS('out-of-network: SBC terms, and the plan flag for plans without SBC details', byId('outOfNetwork')!.items[0].lines, [
    'Test Copay EPO: Not covered except emergencies',
    'Test Choice PPO: Usually 35% coinsurance after a separate $2,400 individual / $4,800 family deductible; out-of-pocket limit $9,600 individual / $19,200 family. Not covered out-of-network: prescription drugs.',
    'Test Value PPO and Test HSA Saver: Covered at a higher cost share (no SBC details loaded)',
  ]);
  eqS('unmodeled rows: one item per label, plans grouped, a plan without the row says so', byId('services')!.items, [
    { label: 'Durable medical equipment', lines: ['Test Copay EPO: No charge', 'Test Choice PPO: 15% coinsurance'] },
    { label: 'Home health care', lines: ['Test Copay EPO: No charge (limited to 60 visits per year)', 'Test Choice PPO: Not listed on its SBC'] },
    { label: 'Ambulance (emergency transportation)', lines: ['Test Copay EPO: Not listed on its SBC', 'Test Choice PPO: 15% coinsurance'] },
  ]);
  eqS('out-of-pocket exclusions: shared once, differences called out (singular verb)', byId('oopLimit')!.items[0].lines, [
    "Test Copay EPO and Test Choice PPO: premiums, health care this plan doesn't cover",
    'Test Choice PPO also leaves out: balance-billed charges',
  ]);
  eqS('caps: identical text grouped', byId('limits')!.items, [{ label: 'Physical therapy and rehabilitation', lines: ['Test Copay EPO and Test Choice PPO: 30 visits per year.'] }]);
  eqS('exclusions: shared list once, then each plan’s extras', byId('excluded')!.items[0].lines, [
    'Test Copay EPO and Test Choice PPO: cosmetic surgery, hearing aids',
    'Test Copay EPO also excludes: acupuncture',
    'Test Choice PPO also excludes: weight loss programs',
  ]);
  eqS('dental and vision: all not covered collapses to one line', byId('dentalVision')!.items.map((i) => i.lines), [
    ["Test Copay EPO and Test Choice PPO: children's eye exams and dental check-ups are not covered"],
    ['Separate dental and vision plans, and their premiums, are not included (they are usually the same whichever medical plan you pick).'],
  ]);
  eqS('plans without SBC details: one fallback, plural', byId('noSbc')!.items[0].lines, [
    'Test Value PPO and Test HSA Saver: no SBC details loaded. Import their SBCs to see what they say about out-of-network care, equipment, home health and exclusions.',
    "For Test Value PPO and Test HSA Saver: durable medical equipment, home health care, ambulance rides and anything else the plan set doesn't describe are not included.",
  ]);
  eqS('title for several plans without SBC', byId('noSbc')!.title, 'Plans without SBC details');

  const one = notIncludedGroups([epo, plans.choicePpo]).find((x) => x.id === 'noSbc')!;
  eqS('plans without SBC details: singular', [one.title, one.items[0].lines[0]], [
    'Plan without SBC details',
    'Test Choice PPO: no SBC details loaded. Import its SBC to see what it says about out-of-network care, equipment, home health and exclusions.',
  ]);

  // Every plan has SBC details and they agree: "Every plan".
  const ppo2 = withSbc(plans.valuePpo, { ...ppo.sbc!, excludedServices: ['Cosmetic surgery', 'Hearing aids', 'Weight loss programs'] });
  const agree = notIncludedGroups([ppo, ppo2]);
  eqS('identical SBC rows on every plan say "Every plan"', agree.find((x) => x.id === 'services')!.items[0].lines, ['Every plan: 15% coinsurance']);
  eqS('identical exclusions: one line, no "also"', agree.find((x) => x.id === 'excluded')!.items[0].lines, ['Every plan: cosmetic surgery, hearing aids, weight loss programs']);
  checkTrue('no fallback group when every plan has SBC details', !agree.some((x) => x.id === 'noSbc'));

  // A single plan never says "Every plan".
  const single = notIncludedGroups([epo]);
  eqS('single plan: lines name the plan', single.find((x) => x.id === 'outOfNetwork')!.items[0].lines, ['Test Copay EPO: Not covered except emergencies']);
  eqS('single plan: exclusions with no extras line', single.find((x) => x.id === 'excluded')!.items[0].lines, ['Test Copay EPO: cosmetic surgery, acupuncture, hearing aids']);

  // No plan has SBC details: out-of-network from the plan flags, dental/vision note, fallback.
  const none = notIncludedGroups([plans.epo, plans.choicePpo]);
  eqS('no SBC details at all: groups', none.map((x) => x.id), ['outOfNetwork', 'dentalVision', 'noSbc']);
  eqS('no SBC details at all: out-of-network lines', none[0].items[0].lines, ['Test Copay EPO: Not covered except emergencies', 'Test Choice PPO: Covered at a higher cost share (no SBC details loaded)']);

  // Plans whose children's rows differ get one item per row.
  const eyeCovered = withSbc(plans.valuePpo, { otherRows: [row("Children's eye exam", 'No charge', 'One exam per year.')] });
  const dv = notIncludedGroups([epo, eyeCovered]).find((x) => x.id === 'dentalVision')!;
  eqS('dental and vision: rows that differ are listed per plan', dv.items.slice(0, 2), [
    { label: "Children's eye exam", lines: ['Test Copay EPO: Not covered', 'Test Value PPO: No charge (one exam per year)'] },
    { label: "Children's dental check-up", lines: ['Test Copay EPO: Not covered', 'Test Value PPO: Not listed on its SBC'] },
  ]);

  eqS('plan card notes from the SBC', planSbcNotes(epo), ['SBC coverage example, having a baby: $12,700 total cost, you pay $1,880.', 'SBC limit, physical therapy and rehabilitation: 30 visits per year.']);
  eqS('plan card notes without SBC details', planSbcNotes(plans.epo), []);
  eqS('out-of-network not covered, emergencies not covered either', outOfNetworkText(withSbc(plans.epo, { otherRows: [], outOfNetwork: { covered: false, emergencyCovered: false } })), 'Not covered');
  eqS('out-of-network covered with no amounts read', outOfNetworkText(withSbc(plans.choicePpo, { otherRows: [], outOfNetwork: { covered: true } })), 'Covered at a higher cost share.');
}

// ---------------------------------------------------------------------------
// Verdict sentences (lib/verdict.ts) and import naming (lib/planNaming.ts)
// ---------------------------------------------------------------------------
section('Verdict');
{
  const eqS = (name: string, got: unknown, want: unknown) => checkTrue(name, JSON.stringify(got) === JSON.stringify(want), `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`);
  const vp = (id: string, mean: number, p90: number, winShare: number, hsaEligible = false) => ({ id, name: id, hsaEligible, mean, p50: mean, p90, winShare });

  // A leads on average and wins most often; B is safer in a bad year (10,000 - 9,000 = 1,000 >= $100).
  const v1 = buildVerdict({ runs: 5000, plans: [vp('B', 8500, 9000, 0.4), vp('A', 8000, 10000, 0.6)] });
  eqS('verdict: leader is the lowest average', v1.leaderId, 'A');
  eqS('verdict: headline', v1.headline, 'A is likely to cost the least: about $8,000 in an average year, $500 less than B.');
  // Win share 0.6 -> "about 6 in 10".
  eqS('verdict: win share', v1.details, ['It was the cheapest plan in about 6 in 10 simulated years.']);
  eqS('verdict: bad-year flip', v1.flips, ['In a bad year (1 in 10), B would cost less: about $9,000 against $10,000.']);

  // Another plan wins more often but costs more on average.
  const v2 = buildVerdict({ runs: 5000, plans: [vp('EPO', 8076, 9000, 0.6), vp('HDHP', 7753, 9100, 0.4, true)] });
  eqS('verdict: most-often winner differs', v2.details, ['EPO was cheapest more often (about 6 in 10 simulated years against about 4 in 10), but its expensive years cost more, so it loses on average.']);
  // Gap 8,076 - 7,753 = 323: above the tie threshold max(100, 77.53) but under the $500 margin -> close.
  eqS('verdict: a gap under the margin is "slightly ahead"', [v2.closeness, v2.tie, v2.headline], [
    'close',
    false,
    'HDHP is slightly ahead of EPO: about $7,800 in an average year, $300 less, within this estimate’s margin of roughly ±$500, so treat these two as close.',
  ]);
  // 9,100 - 9,000 = 100 < max(100, 90) is false (100 >= 100), so the bad-year flip is shown.
  eqS('verdict: bad-year flip at the threshold', v2.flips, ['In a bad year (1 in 10), EPO would cost less: about $9,000 against $9,100.']);

  // HSA: gap 500, rate 25%, own contribution 4,000 -> 4,000 - 500 / 0.25 = 2,000.
  const v3 = buildVerdict({ runs: 5000, plans: [vp('HDHP', 8000, 9000, 0.7, true), vp('PPO', 8500, 9500, 0.3)], hsa: { contribution: 4000, rate: 0.25 } });
  eqS('verdict: HSA threshold flip', v3.flips, ['If you put less than $2,000 a year into the HSA, PPO would come out ahead.']);
  // Rate 10%: 4,000 - 5,000 < 0, so even no contribution keeps the lead: no sentence.
  const v4 = buildVerdict({ runs: 5000, plans: [vp('HDHP', 8000, 9000, 0.7, true), vp('PPO', 8500, 9500, 0.3)], hsa: { contribution: 4000, rate: 0.1 } });
  eqS('verdict: no HSA sentence when the lead survives a zero contribution', v4.flips, []);
  // Runner-up also an HSA plan: no sentence (its total moves too).
  const v5 = buildVerdict({ runs: 5000, plans: [vp('H1', 8000, 9000, 0.7, true), vp('H2', 8500, 9500, 0.3, true)], hsa: { contribution: 4000, rate: 0.25 } });
  eqS('verdict: no HSA sentence between two HSA plans', v5.flips, []);

  // Tie: 8,050 - 8,000 = 50 < max(100, 80).
  const v6 = buildVerdict({ runs: 5000, plans: [vp('A', 8000, 9000, 0.5), vp('B', 8050, 9000, 0.5)] });
  // Dollar figures round to the nearest $100: 8,050 -> $8,100.
  eqS('verdict: tie headline', [v6.tie, v6.closeness, v6.headline], [true, 'tie', 'A and B are effectively tied: about $8,000 and $8,100 in an average year.']);
  eqS('verdict: tie has no flips when bad years match', v6.flips, []);

  const v7 = buildVerdict({ runs: 5000, plans: [vp('Solo', 6123, 9000, 1)] });
  eqS('verdict: one plan', [v7.headline, v7.details], ['Solo would cost about $6,100 in an average year.', ['Only one plan is loaded; add another to compare.']]);
  const v8 = buildVerdict({ runs: 5000, plans: [vp('A', 5000, 6000, 1), vp('B', 7000, 8000, 0)] });
  eqS('verdict: wins every year', v8.details, ['It was the cheapest plan in virtually all simulated years.']);
  eqS('verdict: no plans', buildVerdict({ runs: 5000, plans: [] }).leaderId, null);
  check('verdict: tie threshold floor', tieThreshold(2000), 100);
  check('verdict: tie threshold 1%', tieThreshold(25000), 250);
}

section('Import naming and HSA inference');
{
  const eqS = (name: string, got: unknown, want: unknown) => checkTrue(name, JSON.stringify(got) === JSON.stringify(want), `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`);
  const hdhp = { type: 'HDHP' as const, deductibleIndividual: 3200 };
  eqS('name: keeps a plan-like name', proposePlanName('Evergreen Gold PPO', { type: 'PPO', deductibleIndividual: 1500 }, ['Sample Copay EPO']), { name: 'Evergreen Gold PPO' });
  eqS('name: network name replaced', proposePlanName('Wide Access Network', hdhp, []).name, 'HDHP 3200');
  eqS('name: equals the parsed network', proposePlanName('Choice Select', hdhp, [], 'Choice Select').name, 'HDHP 3200');
  eqS('name: duplicate replaced', proposePlanName('Gold PPO', { type: 'PPO', deductibleIndividual: 1700 }, ['gold ppo']).name, 'PPO 1700');
  eqS('name: proposal kept unique', proposePlanName('Wide Access Network', hdhp, ['HDHP 3200']).name, 'HDHP 3200 (2)');
  eqS('name: missing name', proposePlanName('', { type: 'EPO', deductibleIndividual: 0 }, []).name, 'EPO, no deductible');
  checkTrue('name: a name with digits is not a network name', !looksLikeNetworkName('Choice Plus 2000'));
  checkTrue('name: "Coastal Select EPO" is kept', !looksLikeNetworkName('Coastal Select EPO'));
  eqS('name: from numbers', nameFromNumbers({ type: 'PPO', deductibleIndividual: 2750.4 }), 'PPO 2750');

  const mins = { selfOnly: 1750, family: 3500 };
  const base = plans.hsa;
  const coins = { kind: 'coinsurance' as const, rate: 0.2 };
  const svc = { ...base.services, pcp: coins, specialist: coins };
  checkTrue('HSA: HDHP above the minimum with visits after the deductible', hsaEligibleConfidently({ ...base, type: 'HDHP', deductibleIndividual: 3500, deductibleFamily: 7000, services: svc }, mins));
  checkTrue('HSA: aggregate family deductible needs no embedded check', hsaEligibleConfidently({ ...base, type: 'HDHP', familyAccumulation: 'aggregate', deductibleIndividual: 3000, deductibleFamily: 6000, services: svc }, mins));
  // (a) Embedded: the individual deductible inside family coverage must reach the family minimum (3,000 < 3,500).
  checkTrue('HSA: embedded individual deductible below the family minimum stays flagged', !hsaEligibleConfidently({ ...base, type: 'HDHP', familyAccumulation: 'embedded', deductibleIndividual: 3000, deductibleFamily: 6000, services: svc }, mins));
  // (b) Out-of-pocket maximums above the 2027 limits (8,700 self-only / 17,400 family).
  const lim = hdhpMinimumsFor(2027);
  const okPlan = { ...base, type: 'HDHP' as const, deductibleIndividual: 3500, deductibleFamily: 7000, services: svc };
  checkTrue('HSA: within the 2027 out-of-pocket limits', hsaEligibleConfidently({ ...okPlan, oopMaxIndividual: 8700, oopMaxFamily: 17400 }, lim));
  checkTrue('HSA: individual out-of-pocket max above the limit stays flagged', !hsaEligibleConfidently({ ...okPlan, oopMaxIndividual: 8701 }, lim));
  checkTrue('HSA: family out-of-pocket max above the limit stays flagged', !hsaEligibleConfidently({ ...okPlan, oopMaxFamily: 17401 }, lim));
  checkTrue('HSA: no out-of-pocket limits in the data -> that check is skipped', hsaEligibleConfidently({ ...okPlan, oopMaxIndividual: 20000, oopMaxFamily: 40000 }, mins));
  // (c) Anything but preventive care (and telehealth) paid before the deductible.
  checkTrue('HSA: generic drug copay before the deductible stays flagged', !hsaEligibleConfidently({ ...okPlan, services: { ...svc, rxGeneric: { kind: 'copay', amount: 10 } } }, lim));
  checkTrue('HSA: "no charge" labs before the deductible stay flagged', !hsaEligibleConfidently({ ...okPlan, services: { ...svc, labXray: { kind: 'copay', amount: 0 } } }, lim));
  checkTrue('HSA: ER copay + coinsurance (deductible does not apply) stays flagged', !hsaEligibleConfidently({ ...okPlan, services: { ...svc, emergencyRoom: { kind: 'copayPlusCoinsurance', copay: 250, rate: 0.2 } } }, lim));
  checkTrue('HSA: specialty drugs not after the deductible stay flagged', !hsaEligibleConfidently({ ...okPlan, services: { ...svc, rxSpecialty: { kind: 'specialty', rate: 0.2, maxPerFill: 250, afterDeductible: false } } }, lim));
  checkTrue('HSA: mail-order copay before the deductible stays flagged', !hsaEligibleConfidently({ ...okPlan, mailOrder: { ...okPlan.mailOrder, rxGeneric: { kind: 'copay', amount: 20 } } }, lim));
  checkTrue('HSA: telehealth copay before the deductible is allowed (safe harbor)', hsaEligibleConfidently({ ...okPlan, services: { ...svc, telehealth: { kind: 'copay', amount: 0 } } }, lim));
  checkTrue('HSA: below the IRS minimum stays flagged', !hsaEligibleConfidently({ ...base, type: 'HDHP', deductibleIndividual: 1500, deductibleFamily: 3000, services: svc }, mins));
  checkTrue('HSA: family deductible below the minimum stays flagged', !hsaEligibleConfidently({ ...base, type: 'HDHP', deductibleIndividual: 2000, deductibleFamily: 3000, services: svc }, mins));
  checkTrue('HSA: copay office visits stay flagged', !hsaEligibleConfidently({ ...base, type: 'HDHP', deductibleIndividual: 3000, deductibleFamily: 6000, services: { ...svc, pcp: { kind: 'copay', amount: 30 } } }, mins));
  checkTrue('HSA: not an HDHP stays flagged', !hsaEligibleConfidently({ ...base, type: 'PPO', deductibleIndividual: 3000, deductibleFamily: 6000, services: svc }, mins));
  eqS('HSA: bundled 2027 limits', hdhpMinimumsFor(2027), { selfOnly: 1750, family: 3500, maxOopSelfOnly: 8700, maxOopFamily: 17400 });
}

// ---------------------------------------------------------------------------
// Survey prices: typical/high per key, anchor, overrides, migration (lib/priceBasis.ts)
// ---------------------------------------------------------------------------
section('Survey prices (lib/priceBasis.ts, invented fixture table)');
{
  const eqS = (name: string, got: unknown, want: unknown) => checkTrue(name, JSON.stringify(got) === JSON.stringify(want), `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`);
  const lv = (b: PriceBook, k: keyof PriceAssumptions) => [b[k].typical, b[k].high, b[k].origin];
  const nat = surveyPriceBook(fixturePriceTable, null);
  const mw = surveyPriceBook(fixturePriceTable, 'Midwest');

  // Visits: typical = median, high = mean.
  eqS('pcp national: median 100 / mean 160', lv(nat, 'pcp'), [100, 160, 'survey']);
  eqS('pcp Midwest: regional cell 120 / 200', [...lv(mw, 'pcp'), mw.pcp.survey?.scope], [120, 200, 'survey', 'region']);
  // Specialist high = mean without oncology and hematology (national 400); typical = median.
  eqS('specialist national: median 200 / mean excluding oncology and hematology 400', lv(nat, 'specialist'), [200, 400, 'survey']);
  // Midwest: typical from the Midwest cell (240), high from national (Midwest high cell suppressed): mixed.
  eqS('specialist Midwest: 240 (region) / 400 (national) -> scope mixed', [...lv(mw, 'specialist'), mw.specialist.survey?.scope], [240, 400, 'survey', 'mixed']);
  checkTrue('specialist high label names the exclusion', /excluding oncology and hematology/.test(nat.specialist.label), nat.specialist.label);
  checkTrue('mixed cells are labelled as mixed', /mixed: partly Midwest, partly national/.test(mw.specialist.label), mw.specialist.label);
  eqS('telehealth Midwest suppressed -> national 80 / 120', [...lv(mw, 'telehealth'), mw.telehealth.survey?.scope], [80, 120, 'survey', 'national']);
  checkTrue('suppressed fallback is labelled "too few or too uncertain Midwest cases"', mw.telehealth.label.includes('national (too few or too uncertain Midwest cases)'), mw.telehealth.label);
  // Prescription bands have no regional breakdown at all: "not estimated by region", not "too few".
  checkTrue('a measure never estimated by region says so', mw.rxGeneric.label.includes('national (not estimated by region)') && mw.rxGeneric.survey?.regionMissing === 'not estimated', mw.rxGeneric.label);
  eqS('mental health 110 / 130', lv(nat, 'mentalHealth'), [110, 130, 'survey']);
  eqS('physical therapy 90 / 140', lv(nat, 'physicalTherapy'), [90, 140, 'survey']);
  eqS('chiro/acupuncture from the chiropractic cell: 50 / 70', lv(nat, 'chiroAcupuncture'), [50, 70, 'survey']);
  // Tests and scans: typical = office median, high = hospital outpatient mean.
  eqS('echo national: office median 300 / hospital mean 900', lv(nat, 'echo'), [300, 900, 'survey']);
  eqS('echo Midwest: office 320 (region) / hospital 900 (national) -> scope mixed', [...lv(mw, 'echo'), mw.echo.survey?.scope], [320, 900, 'survey', 'mixed']);
  eqS('imaging national: 400 / 1200', lv(nat, 'imaging'), [400, 1200, 'survey']);
  // Midwest office median 1500 > national hospital mean 1200: high is raised to typical.
  eqS('imaging Midwest: typical above high -> high raised to 1500', lv(mw, 'imaging'), [1500, 1500, 'survey']);
  // Hospital: ER, surgery, per night, delivery.
  eqS('emergency room 1000 / 2000', lv(nat, 'emergencyRoom'), [1000, 2000, 'survey']);
  eqS('outpatient surgery 3000 / 6000', lv(nat, 'outpatientSurgery'), [3000, 6000, 'survey']);
  // Per night: typical = median stay 12,000 / 3 nights = 4,000; high = mean stay 24,000 / 3 = 8,000,
  // so a stay of the median length costs the average stay.
  eqS('hospital per night national: 12,000 / 3 = 4,000 and 24,000 / 3 = 8,000', lv(nat, 'inpatientPerDay'), [4000, 8000, 'survey']);
  // Midwest stay cell: 15,000 / 3 = 5,000 and 27,000 / 3 = 9,000 (nights are national by design).
  eqS('hospital per night Midwest: 15,000 / 3 = 5,000 and 27,000 / 3 = 9,000, regional', [...lv(mw, 'inpatientPerDay'), mw.inpatientPerDay.survey?.scope], [5000, 9000, 'survey', 'region']);
  eqS('delivery suppressed everywhere -> unsourced default at both levels', lv(nat, 'delivery'), [UNSOURCED_DEFAULT_PRICES.delivery, UNSOURCED_DEFAULT_PRICES.delivery, 'default']);
  checkTrue('delivery default is labelled', nat.delivery.label.startsWith('Unsourced default'), nat.delivery.label);
  // Prescriptions from cost bands.
  eqS('generic from the cheapest-80% band: 10 / 14', lv(nat, 'rxGeneric'), [10, 14, 'survey']);
  eqS('preferred brand from the 80th-95th band: 200 / 300', lv(nat, 'rxPreferred'), [200, 300, 'survey']);
  // No survey figure.
  for (const k of ['urgentCare', 'labXray', 'rxNonPreferred', 'rxSpecialty'] as const) {
    eqS(`${k}: unsourced default at both levels, with the reason`, [...lv(nat, k), nat[k].label.includes('the survey')], [UNSOURCED_DEFAULT_PRICES[k], UNSOURCED_DEFAULT_PRICES[k], 'default', true]);
  }
  checkTrue('typical <= high for every key, both scopes', PRICE_KEYS.every((k) => nat[k].typical <= nat[k].high && mw[k].typical <= mw[k].high));
  eqS('pricesAt picks the level', [pricesAt(nat, 'typical').specialist, pricesAt(nat, 'high').specialist], [200, 400]);

  // Anchor: 150 against the typical primary-care 100 -> ratio 1.5.
  const anc = applyAnchor(nat, 150);
  eqS('anchor: primary care = 150 at both levels', lv(anc, 'pcp'), [150, 150, 'anchor']);
  eqS('anchor: specialist 200 x 1.5 = 300, 400 x 1.5 = 600', lv(anc, 'specialist'), [300, 600, 'anchor']);
  eqS('anchor: telehealth 80 x 1.5 = 120, 120 x 1.5 = 180', lv(anc, 'telehealth'), [120, 180, 'anchor']);
  eqS('anchor: mental health 110 x 1.5 = 165, 130 x 1.5 = 195', lv(anc, 'mentalHealth'), [165, 195, 'anchor']);
  eqS('anchor: urgent care default 200 x 1.5 = 300', lv(anc, 'urgentCare'), [300, 300, 'anchor']);
  checkTrue('anchor: tests, hospital, drugs and therapy untouched', (['physicalTherapy', 'chiroAcupuncture', 'echo', 'imaging', 'labXray', 'emergencyRoom', 'inpatientPerDay', 'outpatientSurgery', 'rxGeneric', 'rxPreferred', 'delivery'] as const).every((k) => anc[k] === nat[k]));
  checkTrue('anchor: undefined, zero or negative changes nothing', applyAnchor(nat, undefined) === nat && applyAnchor(nat, 0) === nat && applyAnchor(nat, -5) === nat);
  eqS('anchor base recorded for the explanation', anc.pcp.anchorBase, 100);

  // Overrides win over anchor and survey, at both levels.
  const full = priceBook({ anchorVisit: 150, overrides: { specialist: 275, delivery: 0 } }, null, fixturePriceTable);
  eqS('override beats the anchor', lv(full, 'specialist'), [275, 275, 'override']);
  eqS('an override of 0 is a real figure', lv(full, 'delivery'), [0, 0, 'override']);
  eqS('anchor still applies to keys without an override', lv(full, 'telehealth'), [120, 180, 'anchor']);

  // Region from the state chosen under Taxes.
  eqS('regionForState', ['IL', 'NY', 'DC', 'CA', 'XX', null].map((c) => regionForState(c as string | null)), ['Midwest', 'Northeast', 'South', 'West', null, null]);

  // Migration of version-1 flat prices.
  eqS('migratePrices: defaults dropped, changed values kept, invalid ignored',
    migratePrices({ ...UNSOURCED_DEFAULT_PRICES, specialist: 300, imaging: -1, rxGeneric: Number.NaN }), { specialist: 300 });
  const sample = getSampleWorkspace();
  const v1 = (prices: Record<string, unknown>) => {
    const d = JSON.parse(JSON.stringify(sample));
    d.schemaVersion = 1;
    d.planSet.schemaVersion = 1;
    d.household.schemaVersion = 1;
    delete d.priceBasis;
    delete d.priceLevel;
    d.prices = prices;
    return d;
  };
  const mig = validateWorkspace(v1({ ...UNSOURCED_DEFAULT_PRICES, specialist: 300, delivery: 12000 }));
  checkTrue('v1 workspace with changed prices: hand-entered values kept as overrides', mig.ok && JSON.stringify(mig.workspace.priceBasis) === JSON.stringify({ overrides: { specialist: 300, delivery: 12000 } }) && mig.workspace.priceLevel === 'typical' && mig.workspace.schemaVersion === SCHEMA_VERSION,
    mig.ok ? JSON.stringify(mig.workspace.priceBasis) : mig.problems.join('; '));
  checkTrue('v1 migration warns how many prices were kept', mig.ok && mig.warnings.some((w) => w.includes('2 prices you changed kept')), mig.ok ? mig.warnings.join(' | ') : '');
  const migDefault = validateWorkspace(v1({ ...UNSOURCED_DEFAULT_PRICES }));
  checkTrue('v1 workspace with all-default prices: no overrides (survey prices apply)', migDefault.ok && Object.keys(migDefault.workspace.priceBasis.overrides).length === 0 && migDefault.warnings.some((w) => w.includes('survey prices apply')));
  checkTrue('migrated workspace round-trips as version 2', mig.ok && (() => {
    const again = validateWorkspace(JSON.parse(JSON.stringify(mig.workspace)));
    return again.ok && JSON.stringify(again.workspace) === JSON.stringify(mig.workspace) && again.warnings.length === 0;
  })());
  checkTrue('a version-11 document is rejected as newer', !validateWorkspace({ ...JSON.parse(JSON.stringify(sample)), schemaVersion: 11 }).ok);
  checkTrue('a version-10 document is read', validateWorkspace({ ...JSON.parse(JSON.stringify(sample)), schemaVersion: 10 }).ok);
  // Version 7: optional tax.ownWages. A version-6 document has none (the old behaviour); a value round-trips;
  // a negative one is reported.
  {
    const v6 = JSON.parse(JSON.stringify(sample));
    v6.schemaVersion = 6;
    const r6 = validateWorkspace(v6);
    checkTrue('version-6 document opens as the current version without ownWages', r6.ok && r6.workspace.schemaVersion === SCHEMA_VERSION && r6.workspace.tax.ownWages === undefined);
    const v7 = JSON.parse(JSON.stringify(sample));
    v7.tax.ownWages = 125000;
    const r7 = validateWorkspace(v7);
    checkTrue('ownWages is read and round-trips', r7.ok && r7.workspace.tax.ownWages === 125000);
    v7.tax.ownWages = -5;
    checkTrue('negative ownWages is reported', !validateWorkspace(v7).ok);
  }

  // Version 5: every state has bundled tax figures. An older estimate-mode workspace that typed a state rate for a state
  // that had none keeps using it (useEnteredStateRate) until the user switches; anything else uses the bundled figures.
  {
    const v4tax = (tax: Record<string, unknown>) => {
      const d = JSON.parse(JSON.stringify(sample));
      d.schemaVersion = 4;
      d.tax = { ...d.tax, ...tax };
      delete d.tax.localRate;
      delete d.tax.useEnteredStateRate;
      return validateWorkspace(d);
    };
    const kept = v4tax({ mode: 'estimate', state: 'GA', stateRate: 5 });
    checkTrue('v4, estimate, formerly unavailable state with a typed rate -> rate kept', kept.ok && kept.workspace.tax.useEnteredStateRate === true && kept.workspace.tax.stateRate === 5 && kept.workspace.tax.localRate === 0, kept.ok ? JSON.stringify(kept.workspace.tax) : kept.problems.join('; '));
    const caOld = v4tax({ mode: 'estimate', state: 'CA', stateRate: 5 });
    checkTrue('v4, estimate, a state that always had figures -> bundled figures', caOld.ok && caOld.workspace.tax.useEnteredStateRate === false);
    const zero = v4tax({ mode: 'estimate', state: 'GA', stateRate: 0 });
    checkTrue('v4, estimate, formerly unavailable state with no typed rate -> bundled figures', zero.ok && zero.workspace.tax.useEnteredStateRate === false);
    const manualOld = v4tax({ mode: 'manual', state: 'GA', stateRate: 5 });
    checkTrue('v4, manual mode -> unchanged, flag off', manualOld.ok && manualOld.workspace.tax.mode === 'manual' && manualOld.workspace.tax.useEnteredStateRate === false);
    const v5 = JSON.parse(JSON.stringify(sample));
    v5.tax = { ...v5.tax, mode: 'estimate', state: 'GA', stateRate: 5 };
    delete v5.tax.useEnteredStateRate;
    const cur = validateWorkspace(v5);
    checkTrue('v5 without the flag -> bundled figures (no migration)', cur.ok && cur.workspace.tax.useEnteredStateRate === false);
    checkTrue('migrated tax round-trips', kept.ok && (() => {
      const again = validateWorkspace(JSON.parse(JSON.stringify(kept.workspace)));
      return again.ok && JSON.stringify(again.workspace.tax) === JSON.stringify(kept.workspace.tax);
    })());
    const badLocal = JSON.parse(JSON.stringify(sample));
    badLocal.tax.localRate = 150;
    checkTrue('a local rate above 100% is reported', !validateWorkspace(badLocal).ok);
    // The store: picking another state drops the kept rate; the switch button clears it.
    if (kept.ok) {
      const moved = workspaceReducer(kept.workspace, { type: 'setTax', patch: { state: 'AZ' } });
      checkTrue('store: changing state clears useEnteredStateRate', moved.tax.useEnteredStateRate === false && moved.tax.state === 'AZ');
      const same = workspaceReducer(kept.workspace, { type: 'setTax', patch: { income: 90000 } });
      checkTrue('store: other tax edits keep it', same.tax.useEnteredStateRate === true);
    }
  }

  // Version 4: ages. Older people get an age from their band, a slot from their band and the
  // "assumed" flag; the coarse band always follows the age.
  {
    const clone = () => JSON.parse(JSON.stringify(sample));
    const rejects = (name: string, doc: unknown, ...fragments: string[]) => {
      const r = validateWorkspace(doc);
      const text = r.ok ? '' : r.problems.join(' | ');
      checkTrue(`rejects ${name}`, !r.ok && fragments.every((f) => text.includes(f)), r.ok ? 'was accepted' : `problems: ${text}`);
    };
    const v3 = JSON.parse(JSON.stringify(sample));
    v3.schemaVersion = 3;
    v3.household.schemaVersion = 3;
    for (const p of v3.household.people) {
      delete p.age;
      delete p.coveredAs;
    }
    const m = validateWorkspace(v3);
    const people = m.ok ? m.workspace.household.people : [];
    checkTrue('v3 people without ages: adult 40, child 9, infant 0, flagged as assumed', m.ok && people.map((p) => p.age).join() === '40,40,9,0' && people.every((p) => p.ageAssumed === true), m.ok ? people.map((p) => `${p.age}/${p.ageAssumed}`).join() : m.problems.join('; '));
    checkTrue('v3 people: slot from the old band, band unchanged', m.ok && people.map((p) => p.coveredAs).join() === 'adult,adult,child,child' && people.map((p) => p.ageBand).join() === 'adult,adult,child,infant');
    checkTrue('migrated ages round-trip as the current version with the flag kept', m.ok && (() => {
      const again = validateWorkspace(JSON.parse(JSON.stringify(m.workspace)));
      return again.ok && JSON.stringify(again.workspace) === JSON.stringify(m.workspace) && again.workspace.schemaVersion === SCHEMA_VERSION;
    })());
    checkTrue('the sample carries ages and no assumed flag', sample.household.people.every((p) => typeof p.age === 'number' && !p.ageAssumed));
    const withAge = (edit: (people: Record<string, unknown>[]) => void) => {
      const d = clone();
      edit(d.household.people);
      return validateWorkspace(d);
    };
    const disagree = withAge((ps) => { ps[2].age = 1; ps[2].ageBand = 'child'; });
    checkTrue('a stored band that disagrees with the age is replaced by the age’s band', disagree.ok && disagree.workspace.household.people[2].ageBand === 'infant');
    const adultChild = withAge((ps) => { ps[2].age = 19; ps[2].ageBand = 'child'; });
    checkTrue('a covered child aged 19 is accepted: still a child for the tier, adult band by age', adultChild.ok && adultChild.workspace.household.people[2].coveredAs === 'child' && adultChild.workspace.household.people[2].ageBand === 'adult' && checkTierConsistency('family', adultChild.workspace.household.people) === null);
    const senior = withAge((ps) => { ps[0].age = 70; });
    checkTrue('an employee aged 70 is accepted', senior.ok && senior.workspace.household.people[0].age === 70);
    rejects('a covered child aged 26', (() => { const d = clone(); d.household.people[2].age = 26; return d; })(), 'household.people[2].age', 'a covered child must be 0 to 25');
    rejects('an employee aged 16', (() => { const d = clone(); d.household.people[0].age = 16; return d; })(), 'household.people[0].age', 'must be 18 to 120');
    rejects('a fractional age', (() => { const d = clone(); d.household.people[0].age = 40.5; return d; })(), 'whole number');
    rejects('an age above 120', (() => { const d = clone(); d.household.people[0].age = 130; return d; })(), 'must be at most 120');
    rejects('an unknown slot', (() => { const d = clone(); d.household.people[0].coveredAs = 'grandparent'; return d; })(), 'household.people[0].coveredAs');

    // Reducer: age edits.
    let w = workspaceReducer(m.ok ? m.workspace : sample, { type: 'updatePerson', personId: 'child-2', patch: { age: 3 } });
    let c2 = w.household.people.find((p) => p.id === 'child-2')!;
    checkTrue('reducer: a new age re-derives the band and clears the assumed flag for that person only', c2.age === 3 && c2.ageBand === 'child' && !c2.ageAssumed && w.household.people.filter((p) => p.ageAssumed).length === 3);
    w = workspaceReducer(w, { type: 'updatePerson', personId: 'child-2', patch: { age: 40 } });
    c2 = w.household.people.find((p) => p.id === 'child-2')!;
    checkTrue('reducer: a child’s age is kept to 0-25', c2.age === 25 && c2.ageBand === 'adult');
    w = workspaceReducer(w, { type: 'updatePerson', personId: 'adult-1', patch: { age: 10 } });
    checkTrue('reducer: an adult’s age is kept to 18+', w.household.people[0].age === 18);
    checkTrue('reducer: tier counts follow the slot, not the age', checkTierConsistency(w.household.tier, w.household.people) === null);
    w = workspaceReducer(w, { type: 'confirmAges' });
    checkTrue('reducer: confirming ages clears every flag and keeps the ages', w.household.people.every((p) => !p.ageAssumed) && w.household.people[1].age === 40);
    const kid = workspaceReducer({ ...sample, household: { ...sample.household, people: sample.household.people.map((p) => (p.id === 'child-1' ? { ...p, blocks: [{ blockId: 'weekly-therapy' }] } : p)) } }, { type: 'updatePerson', personId: 'child-1', patch: { age: 0 } });
    const k1 = kid.household.people.find((p) => p.id === 'child-1')!;
    checkTrue('reducer: an age change into another band drops care patterns that do not apply', k1.ageBand === 'infant' && k1.blocks.every((b) => blockById(b.blockId)?.appliesTo.includes('infant')));
    const t = workspaceReducer(workspaceReducer(sample, { type: 'updatePerson', personId: 'child-1', patch: { age: 22 } }), { type: 'setTier', tier: 'employeeChildren' });
    checkTrue('reducer: a covered adult child stays a child through a tier change', t.household.people.filter((p) => p.coveredAs === 'child').length === 2 && t.household.people.find((p) => p.id === 'child-1')?.age === 22);
    const fresh = workspaceReducer(sample, { type: 'setChildCount', count: 3 });
    const c3 = fresh.household.people[fresh.household.people.length - 1];
    checkTrue('reducer: a new child gets age 9, not flagged', c3.coveredAs === 'child' && c3.age === 9 && c3.ageBand === 'child' && !c3.ageAssumed);
  }
  const badAnchor = JSON.parse(JSON.stringify(sample));
  badAnchor.priceBasis = { anchorVisit: -10, overrides: { pcp: 'x' } };
  const ba = validateWorkspace(badAnchor);
  checkTrue('bad anchor and override values are rejected with paths', !ba.ok && ba.problems.some((p) => p.startsWith('priceBasis.anchorVisit')) && ba.problems.some((p) => p.startsWith('priceBasis.overrides.pcp')));

  // Reducer actions.
  let ws = workspaceReducer(sample, { type: 'setAnchorVisit', value: 200 });
  ws = workspaceReducer(ws, { type: 'setPriceOverrides', patch: { imaging: 999 } });
  checkTrue('reducer: anchor and override stored', ws.priceBasis.anchorVisit === 200 && ws.priceBasis.overrides.imaging === 999);
  ws = workspaceReducer(ws, { type: 'setPriceOverrides', patch: { imaging: null } });
  checkTrue('reducer: null clears an override', !('imaging' in ws.priceBasis.overrides));
  ws = workspaceReducer(ws, { type: 'setPriceLevel', level: 'high' });
  checkTrue('reducer: level stored', ws.priceLevel === 'high');
  ws = workspaceReducer(workspaceReducer(ws, { type: 'resetPrices' }), { type: 'setAnchorVisit', value: null });
  checkTrue('reducer: reset drops anchor and overrides', ws.priceBasis.anchorVisit === undefined && Object.keys(ws.priceBasis.overrides).length === 0);

  // Workspace level: high prices never lower a plan's planned-care total.
  const typ = comparePlans(sample, 'typical');
  const high = comparePlans(sample, 'high');
  checkTrue('comparePlans: high >= typical for every plan', typ.every((r, i) => high[i].total >= r.total - EPS));
  checkTrue('comparePlans: default level is the saved one', JSON.stringify(comparePlans({ ...sample, priceLevel: 'high' })) === JSON.stringify(high));
  const anchored = { ...sample, priceBasis: { overrides: {}, anchorVisit: 300 } };
  checkTrue('resolvePrices: the anchor reaches the engine', resolvePrices(anchored, 'typical').pcp === 300 && resolvePrices(anchored, 'high').pcp === 300);

  // Shared draws: prices do not consume random numbers, so doubling every price exactly doubles
  // every simulated year's pre-insurance bill.
  const hh = sample.household;
  const twice = Object.fromEntries(PRICE_KEYS.map((k) => [k, P[k] * 2])) as unknown as PriceAssumptions;
  const simA = simulate([plans.epo], effectivePeople(hh), allRisks(sample), P, opts('family'), { ...sample.tax, enabled: false }, 600);
  const simB = simulate([plans.epo], effectivePeople(hh), allRisks(sample), twice, opts('family'), { ...sample.tax, enabled: false }, 600);
  checkTrue('simulation at two price levels shares the simulated years (bills exactly x2)', simA.curve.every((pt, i) => Math.abs(simB.curve[i].billed - 2 * pt.billed) < 1e-6) && Math.abs(simB.medianBilled - 2 * simA.medianBilled) < 1e-6);
}

section('Verdict robustness sentence');
{
  const eqS = (name: string, got: unknown, want: unknown) => checkTrue(name, JSON.stringify(got) === JSON.stringify(want), `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`);
  const vp = (id: string, mean: number) => ({ id, name: id, hsaEligible: false, mean, p50: mean, p90: mean, winShare: 0.5 });
  const plansT = [vp('A', 8000), vp('B', 8500)];
  const same = buildVerdict({ runs: 5000, plans: plansT, other: { level: 'high', plans: [{ id: 'A', name: 'A', mean: 9000 }, { id: 'B', name: 'B', mean: 9600 }] } });
  eqS('robustness: same leader at high bills', same.robustness, 'The answer is the same if your bills run high.');
  // High bills: A 9,800, B 9,300 -> B ahead by 500.
  const flip = buildVerdict({ runs: 5000, plans: plansT, other: { level: 'high', plans: [{ id: 'A', name: 'A', mean: 9800 }, { id: 'B', name: 'B', mean: 9300 }] } });
  eqS('robustness: another plan ahead at high bills', flip.robustness, 'If your bills run high, B comes out ahead by about $500.');
  // 9,050 - 9,000 = 50 < max(100, 90): counts as the same answer.
  const near = buildVerdict({ runs: 5000, plans: plansT, other: { level: 'high', plans: [{ id: 'A', name: 'A', mean: 9050 }, { id: 'B', name: 'B', mean: 9000 }] } });
  eqS('robustness: a flip within the tie threshold is the same answer', near.robustness, 'The answer is the same if your bills run high.');
  const fromHigh = buildVerdict({ runs: 5000, plans: plansT, level: 'high', other: { level: 'typical', plans: [{ id: 'A', name: 'A', mean: 7800 }, { id: 'B', name: 'B', mean: 7300 }] } });
  eqS('robustness: worded for typical bills when high is shown', fromHigh.robustness, 'With typical bills, B comes out ahead by about $500.');
  eqS('robustness: absent without the other level', buildVerdict({ runs: 5000, plans: plansT }).robustness, null);
  eqS('robustness: one plan has none', buildVerdict({ runs: 5000, plans: [vp('A', 1)], other: { level: 'high', plans: [{ id: 'A', name: 'A', mean: 2 }] } }).robustness, null);
  eqS('robustness: existing lines unchanged', [same.headline, same.flips], ['A is likely to cost the least: about $8,000 in an average year, $500 less than B.', []]);
}

section('Everyday odds from the survey table (lib/riskBlocks.ts)');
{
  const eqS = (name: string, got: unknown, want: unknown) => checkTrue(name, JSON.stringify(got) === JSON.stringify(want), `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`);
  const ev = (band: Person['ageBand'], key: string, table = fixtureUtilizationTable) => baselineEvents(band, table).find((e) => e.key === key);
  // Sick visits: doctor visits only (0.5), not the doctor + nurse practitioner upper bound (0.8).
  eqS('adult sick visits 0.5 from doctor visits only (survey)', [ev('adult', 'sick')?.value, ev('adult', 'sick')?.source?.kind], [0.5, 'survey']);
  eqS('adult ER visits 0.12, no extra test added', [ev('adult', 'er')?.value, ev('adult', 'er')?.usage], [0.12, { emergencyRoomVisits: 1 }]);
  // Stays per person 0.04 (repeat stays counted), as a rate, not the 3% share with a stay; median nights 2.
  eqS('adult hospital: 0.04 stays a year (rate), 2 nights', [ev('adult', 'hospital')?.value, ev('adult', 'hospital')?.kind, ev('adult', 'hospital')?.usage.hospitalDaysPerStay, ev('adult', 'hospital')?.label], [0.04, 'rate', 2, 'Unplanned hospital stay (2 nights) with 2 follow-up visits']);
  // The two specialist visits of the stay are its follow-up visits (priced as specialist visits).
  eqS('adult hospital: 1 stay and 2 follow-up (specialist) visits', ev('adult', 'hospital')?.usage, { hospitalStays: 1, hospitalDaysPerStay: 2, specialistVisits: 2 });
  eqS('adult surgery: 5% chance', ev('adult', 'surgery')?.value, 5);
  eqS('child has no surgery event', ev('child', 'surgery'), undefined);
  eqS('infant sick visits use the infant cell (1.2)', ev('infant', 'sick')?.value, 1.2);
  const infEr = ev('infant', 'er');
  checkTrue('infant ER suppressed -> child figure 0.1, labelled', infEr?.value === 0.1 && infEr?.source?.kind === 'survey' && /children 2-17/.test(infEr?.source?.note ?? ''), JSON.stringify(infEr));
  eqS('infant hospital suppressed -> child 0.025 stays a year', ev('infant', 'hospital')?.value, 0.025);
  eqS('urgent care is always an unsourced default', ['adult', 'child', 'infant'].map((b) => [ev(b as Person['ageBand'], 'urgent')?.value, ev(b as Person['ageBand'], 'urgent')?.source?.kind]), [[0.3, 'default'], [0.4, 'default'], [0.3, 'default']]);
  const empty = baselineEvents('adult', emptyUtilizationTable);
  eqS('empty table: every figure falls back to the labelled defaults', empty.map((e) => [e.key, e.value, e.source?.kind]), [['sick', 0.5, 'default'], ['urgent', 0.3, 'default'], ['er', 0.45, 'default'], ['hospital', 0.04, 'default'], ['surgery', 4, 'default']]);
  eqS('empty table: 3 nights default', empty.find((e) => e.key === 'hospital')?.usage.hospitalDaysPerStay, 3);
  // The bundled table (real survey figures) feeds the default odds.
  const real = (band: Person['ageBand'], key: string) => baselineEvents(band).find((e) => e.key === key);
  checkTrue('bundled table: adult sick, ER, hospital and surgery odds are survey figures', ['sick', 'er', 'hospital', 'surgery'].every((k) => real('adult', k)?.source?.kind === 'survey'));
  checkTrue('bundled table: infant hospital odds fall back to the child figure (labelled)', real('infant', 'hospital')?.value === real('child', 'hospital')?.value && /children 2-17/.test(real('infant', 'hospital')?.source?.note ?? ''));
  // Saved per-person overrides still win, and levels still scale.
  const p0 = getSampleWorkspace().household.people[0];
  const evs = personEvents({ ...p0, riskLevel: 'heavy', baselineOdds: { er: 1.25 } });
  checkTrue('saved odds override respected; others scaled by the level', evs.find((e) => e.key === 'er')?.event.value === 1.25 && Math.abs((evs.find((e) => e.key === 'sick')?.event.value ?? 0) - 2 * (real('adult', 'sick')?.value ?? NaN)) < 1e-9);
  checkTrue('personEvents carries the odds source for the marker', evs.filter((e) => e.source === 'baseline').every((e) => !!e.oddsSource));
}

section('About this estimate: survey lines');
{
  const sample = getSampleWorkspace();
  const table = fixturePriceTable;
  const base = { region: null, level: 'typical' as const, dataYear: 2024, planYear: 2027, citation: 'Invented citation.' };
  const lines = surveyText({ ...base, book: surveyPriceBook(table, null) });
  checkTrue('names the survey and population', /2024 Medical Expenditure Panel Survey \(MEPS\) of privately insured people under 65, national figures/.test(lines[0]), lines[0]);
  checkTrue('explains typical and high', lines.some((l) => /typical and a high level because real bills/.test(l) && /show typical bills/.test(l)));
  checkTrue('lists the unsourced defaults', lines.some((l) => l.startsWith('Still unsourced defaults: prices for urgent care, lab tests and X-rays, non-preferred brand drugs, specialty drugs and childbirth')), lines.join(' | '));
  checkTrue('without a trend summary: survey-year dollars', lines.some((l) => l === 'Survey prices are in 2024 dollars.'));
  // Overall price index (personal health care) 2024 116.0 -> 2027 125.1: x1.0784 -> about +8%.
  const trended = surveyText({ ...base, book: surveyPriceBook(table, null), trend: trendSummary(2024, 2027, 'price') });
  checkTrue('with trend: one sentence, price growth by type of service, about +8%', trended.some((l) => l === 'Survey prices are scaled to 2027 by CMS projected growth in health care prices, by type of service (about +8% from 2024 to 2027); your own figures, network prices and unsourced defaults are not scaled.'), trended.join(' | '));
  // 2036 is past the last projected year (2034): 150.5 / 116.0 = 1.297 -> about +30%, held.
  const held = surveyText({ ...base, planYear: 2036, book: surveyPriceBook(table, null), trend: trendSummary(2024, 2036, 'price') });
  checkTrue('past the last projected year: says the level is held', held.some((l) => /about \+30% from 2024 to 2034, the last year CMS projects, held after that/.test(l)));
  checkTrue('ends with the citation', lines[lines.length - 1] === 'Invented citation.');
  const mwLines = surveyText({ ...base, region: 'Midwest', book: surveyPriceBook(table, 'Midwest') });
  checkTrue('names the region when one applies', /using Midwest figures for prices where the survey has enough cases/.test(mwLines[0]), mwLines[0]);
  const anchored = surveyText({ ...base, anchorVisit: 150, book: priceBook({ anchorVisit: 150, overrides: { imaging: 500 } }, null, table) });
  checkTrue('says what the anchor did', anchored.some((l) => l.startsWith('Your regular doctor visit cost ($150) is used for primary care at both levels, and specialist, telehealth, mental health and urgent care prices are scaled by 1.50× (your figure ÷ the typical $100)')), anchored.join(' | '));
  checkTrue('mentions the user’s own figures', anchored.some((l) => l === 'Your own figure is used for MRI / CT scans at both levels.'));
  checkTrue('the bundled table carries the AHRQ citation with "computed by this project"', priceTableFor(2027).citation.startsWith('Source: Agency for Healthcare Research and Quality, Medical Expenditure Panel Survey (MEPS)') && priceTableFor(2027).citation.endsWith('Estimates computed by this project from MEPS public-use data.'));
  checkTrue('sample workspace: national survey prices, no overrides', workspaceRegion(sample) === null && Object.keys(sample.priceBasis.overrides).length === 0);
}

/** Tax options for the checks below: the defaults with no employer minimum. */
const defaultTaxForTests: TaxOptions = { ...defaultTaxOptions, employerHsaMinPerPaycheck: { employee: 0, employeeSpouse: 0, employeeChildren: 0, family: 0 } };

// ---------------------------------------------------------------------------
// Hospital stay lengths in the simulation (lib/simulation.ts addUsage, lib/calculator.ts addStays)
// ---------------------------------------------------------------------------
section('Simulated hospital stays keep their own length');
{
  // A per-day-copay plan: $300 a day, at most 5 days per stay, no doctor-fee share; facility price $4,000 a night.
  const perDay: PlanDoc = { ...plans.epo, id: 'per-day', services: { ...plans.epo.services, inpatient: { kind: 'perDayCopay', amount: 300, maxDays: 5 } } };
  const noTax = { ...defaultTaxForTests, enabled: false };
  const zero = calculatePlanCost(perDay, [person({}, 'Solo')], P, opts('employee'));
  // emptyUsage() has hospitalDaysPerStay 3 with no stays. A random 1-night stay must be priced as 1 night.
  const u = { ...emptyUsage() };
  addUsage(u, { hospitalStays: 1, hospitalDaysPerStay: 1 }, 1);
  check('addUsage: a 1-night stay on an empty year is 1 night (not the 3 on file)', u.hospitalDaysPerStay, 1);
  const u2 = { ...emptyUsage() };
  addUsage(u2, { hospitalDaysPerStay: 1, hospitalStays: 1 }, 1);
  check('addUsage: the result does not depend on the key order', u2.hospitalDaysPerStay, 1);
  const oneNight: RiskEvent = { id: 'stay', personId: 'Solo', label: 'stay', kind: 'chance', value: 100, usage: { hospitalStays: 1, hospitalDaysPerStay: 1 } };
  const simOne = simulate([perDay], [person({}, 'Solo')], [oneNight], P, opts('employee'), noTax, 20);
  // Every year: one 1-night stay -> 1 x min(300 x 1, 4,000) = 300 on top of the no-care year.
  check('simulate: a certain 1-night stay costs one day\'s copay ($300)', simOne.stats[perDay.id].mean - zero.netCost, 300);
  // Planned 7-night stay plus a random 2-night stay: each keeps its own length (total 9 nights, average 4.5 on file).
  const planned = person({ hospitalStays: 1, hospitalDaysPerStay: 7 }, 'Solo');
  const u3: CalcUsage = { ...planned.usage };
  addUsage(u3, { hospitalStays: 1, hospitalDaysPerStay: 2 }, 1);
  checkTrue('addUsage: planned 7 + random 2 nights -> stays of 7 and 2 nights, 2 stays, average 4.5 on file',
    JSON.stringify(u3.stayNights) === '[7,2]' && u3.hospitalStays === 2 && u3.hospitalDaysPerStay === 4.5, JSON.stringify(u3));
  checkTrue('addUsage: the person\'s own usage is not changed', planned.usage.stayNights === undefined && planned.usage.hospitalStays === 1);
  const twoNight: RiskEvent = { ...oneNight, usage: { hospitalStays: 1, hospitalDaysPerStay: 2 } };
  const simTwo = simulate([perDay], [planned], [twoNight], P, opts('employee'), noTax, 20);
  // Per-stay cap: min(7, 5) x 300 + min(2, 5) x 300 = 1,500 + 600 = 2,100 (under the EPO's $3,750 maximum).
  // The old averaged stays gave 2 x min(4.5, 5) x 300 = 2,700; two 7-night stays 2 x 5 x 300 = 3,000.
  check('simulate: planned 7 + random 2 nights at $300/day, 5 days per stay = 5 x 300 + 2 x 300 = 2,100', simTwo.stats[perDay.id].mean - zero.netCost, 2100);
  const line = calculatePlanCost(perDay, [{ name: 'Solo', usage: u3 }], P, opts('employee')).people[0].items.find((it) => it.service === 'inpatient');
  // Bill: 9 nights x $4,000 = $36,000 over 2 stays.
  checkTrue('per-stay line: one line "Hospital stays (7 and 2 days)", 2 stays, $36,000 billed, $2,100 to pay',
    line?.label === 'Hospital stays (7 and 2 days)' && line.quantity === 2 && Math.abs(line.allowedTotal - 36000) < EPS && Math.abs(line.cost - 2100) < EPS, JSON.stringify(line));
  // A per-year limit uses the total nights: 9 nights, at most 5 days a year -> 5 x 300 = 1,500.
  const perYear: PlanDoc = { ...perDay, id: 'per-year', services: { ...perDay.services, inpatient: { kind: 'perDayCopay', amount: 300, maxDays: 5, perYear: true } } };
  check('per-year day limit on stays of 7 and 2 nights: min(9, 5) x 300 = 1,500', oop(perYear, [{ id: 'Solo', name: 'Solo', usage: u3 }]), 1500);
  // A per-stay copay is bounded by each stay's own bill: $5,000 copay on stays of 7 nights ($28,000) and 1 night ($4,000)
  // -> 5,000 + 4,000 = 9,000 (the average stay, $16,000 each, would give 2 x 5,000 = 10,000). Line cost is before the maximum.
  const bigCopay: PlanDoc = { ...plans.epo, id: 'big-copay', services: { ...plans.epo.services, inpatient: { kind: 'copay', amount: 5000 } } };
  const u4: CalcUsage = { ...emptyUsage() };
  addUsage(u4, { hospitalStays: 1, hospitalDaysPerStay: 7 }, 1);
  addUsage(u4, { hospitalStays: 1, hospitalDaysPerStay: 1 }, 1);
  const copayLine = calculatePlanCost(bigCopay, [{ name: 'Solo', usage: u4 }], P, opts('employee')).people[0].items.find((it) => it.service === 'inpatient');
  check('per-stay copay bounded by each stay\'s own bill: 5,000 + min(5,000, 4,000) = 9,000', copayLine?.cost ?? NaN, 9000);
  // Monotonicity: adding a stay of any length never lowers the cost (per stay and per year caps, copays).
  let monotone = true;
  for (const plan of [perDay, perYear, bigCopay]) {
    for (const first of [1, 2, 5, 7, 12]) {
      for (const added of [1, 3, 6, 9]) {
        const a: CalcUsage = { ...emptyUsage() };
        addUsage(a, { hospitalStays: 1, hospitalDaysPerStay: first }, 1);
        const b: CalcUsage = { ...a };
        addUsage(b, { hospitalStays: 1, hospitalDaysPerStay: added }, 1);
        const c = (x: CalcUsage) => calculatePlanCost(plan, [{ name: 'Solo', usage: x }], P, opts('employee')).people[0].items.find((it) => it.service === 'inpatient')?.cost ?? 0;
        if (c(b) < c(a) - EPS) monotone = false;
      }
    }
  }
  checkTrue('adding a stay never lowers the cost of the stays', monotone);
  check('combineStayLength: nothing on file -> the added length', combineStayLength(0, 3, 1, 1), 1);
  check('combineStayLength: 2 stays of 3 + 1 stay of 6 -> 12 / 3 = 4', combineStayLength(2, 3, 1, 6), 4);
  // Care patterns: own 7-night stay + the planned 3-night stay keep both lengths (average 5 on file).
  const merged = mergeUsage({ ...emptyUsage(), hospitalStays: 1, hospitalDaysPerStay: 7 }, { hospitalStays: 1, hospitalDaysPerStay: 3 });
  checkTrue('mergeUsage (care patterns): 7 + 3 -> stays of 7 and 3, average 5', JSON.stringify(merged.stayNights) === '[7,3]' && merged.hospitalDaysPerStay === 5 && merged.hospitalStays === 2, JSON.stringify(merged));
  // min(7, 5) x 300 + min(3, 5) x 300 = 1,500 + 900 = 2,400 (the average would give 2 x 5 x 300 = 3,000).
  check('care patterns: own 7 + planned 3 nights at $300/day, 5 per stay = 2,400', oop(perDay, [{ id: 'Solo', name: 'Solo', usage: merged }]), 2400);
  const stayBlock = effectivePeople({ schemaVersion: SCHEMA_VERSION, tier: 'employee', people: [{ ...makePerson('adult-1', 'Adult 1', 'adult', { hospitalStays: 1, hospitalDaysPerStay: 7 }), blocks: [{ blockId: 'planned-hospital-stay' }] }] })[0];
  checkTrue('effectivePeople: own 7-night stay + "Planned hospital stay" (3 nights) -> stays of 7 and 3', JSON.stringify((stayBlock.usage as CalcUsage).stayNights) === '[7,3]', JSON.stringify(stayBlock.usage));
  // Saved documents never carry the in-memory list: validation drops it with a warning.
  const withList = JSON.parse(JSON.stringify(getSampleWorkspace()));
  withList.household.people[0].usage.stayNights = [7, 2];
  const wl = validateWorkspace(withList);
  checkTrue('validation: a stayNights list in a file is not read', wl.ok && !('stayNights' in wl.workspace.household.people[0].usage), wl.ok ? '' : wl.problems.join('; '));
}

// ---------------------------------------------------------------------------
// Rate events above 30 a year (lib/simulation.ts poisson) and the 365-a-year bound
// ---------------------------------------------------------------------------
section('Rate events: exact draws for large means, bounded at 365 a year');
{
  // Small seeded generator for the draw checks (the same as the simulation's).
  const gen = (seed: number) => {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  // The previous draw (one Knuth draw, mean clamped at 30), for the unchanged-sequence check.
  const oldPoisson = (mean: number, rand: () => number) => {
    if (mean <= 0) return 0;
    const limit = Math.exp(-Math.min(mean, 30));
    let k = 0;
    let p = rand();
    while (p > limit) {
      k += 1;
      p *= rand();
    }
    return k;
  };
  let same = true;
  for (const mean of [0.04, 0.5, 2, 12.5, 30]) {
    const r1 = gen(7);
    const r2 = gen(7);
    for (let i = 0; i < 500; i++) if (poisson(mean, r1) !== oldPoisson(mean, r2)) same = false;
    if (r1() !== r2()) same = false; // and the same count of random numbers used
  }
  checkTrue('poisson: means up to 30 give the same draws and use the same random numbers as before', same);
  // Mean 100 (sum of 4 chunks of 25): sample mean over 4,000 draws within 1 of 100 (standard error 10 / sqrt(4,000) = 0.16).
  const r = gen(11);
  const n = 4000;
  let sum = 0;
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const k = poisson(100, r);
    sum += k;
    sumSq += k * k;
  }
  const mean = sum / n;
  check('poisson: mean 100 draws average about 100 (not 30)', mean, 100, 1);
  // Poisson variance = mean: about 100 (within 10).
  check('poisson: mean 100 draws have variance about 100', sumSq / n - mean * mean, 100, 10);
  // In the simulation: a rate event of 100 primary care visits a year at $150 -> median bill about 100 x 150 = 15,000 (within 3 visits).
  const visits: RiskEvent = { id: 'visits', personId: 'Solo', label: 'visits', kind: 'rate', value: 100, usage: { pcpVisits: 1 } };
  const simV = simulate([plans.epo], [person({}, 'Solo')], [visits], P, opts('employee'), { ...defaultTaxForTests, enabled: false }, 1000);
  check('simulate: a rate of 100 visits a year bills about 100 x $150 = $15,000 (median)', simV.medianBilled, 15000, 450);
  // Validation: a saved rate above 365 a year is clamped to 365 with a warning; 365 itself is kept.
  const big = JSON.parse(JSON.stringify(getSampleWorkspace()));
  const pid = big.household.people[0].id;
  big.risks = [
    { id: 'r1', personId: pid, label: 'Many visits', kind: 'rate', value: 1000, usage: { pcpVisits: 1 } },
    { id: 'r2', personId: pid, label: 'Daily', kind: 'rate', value: 365, usage: { pcpVisits: 1 } },
  ];
  big.household.people[0].baselineOdds = { sick: 500 };
  const vb = validateWorkspace(big);
  checkTrue('validation: a rate of 1,000 a year becomes 365, with a warning', vb.ok && vb.workspace.risks[0].value === MAX_RATE_PER_YEAR && vb.warnings.some((w) => /risks\[0\]\.value.*more than 365 times a year/.test(w)), vb.ok ? JSON.stringify(vb.warnings) : vb.problems.join('; '));
  checkTrue('validation: a rate of 365 is kept', vb.ok && vb.workspace.risks[1].value === 365);
  checkTrue('validation: a typed everyday rate above 365 is clamped too', vb.ok && vb.workspace.household.people[0].baselineOdds?.sick === 365);
}

// ---------------------------------------------------------------------------
// "Might start a specialty drug" (lib/riskBlocks.ts, lib/simulation.ts startsDuringYear)
// ---------------------------------------------------------------------------
section('Specialty drug start: months left in the year, never on top of "on it now"');
{
  // EPO with a $100 copay per specialty fill and no charge for specialist visits: the extra cost of a
  // year is 100 x the fills (12 fills = 1,200, under the $3,750 maximum).
  const rxPlan: PlanDoc = { ...plans.epo, id: 'rx-plan', services: { ...plans.epo.services, rxSpecialty: { kind: 'copay', amount: 100 }, specialist: { kind: 'copay', amount: 0 } } };
  const noTax = { ...defaultTaxForTests, enabled: false };
  const base = makePerson('adult-1', 'Adult 1', 'adult');
  const hh = (blocks: Person['blocks']): Household => ({ schemaVersion: SCHEMA_VERSION, tier: 'employee', people: [{ ...base, blocks }] });
  const zero = calculatePlanCost(rxPlan, [base], P, opts('employee')).netCost;
  // Only the care-pattern events (no everyday ones), so every extra dollar is a specialty fill.
  const blockRisks = (h: Household) => buildRisks(h).filter((e) => !e.id.includes(':base:'));
  const sim = (h: Household, runs = 4000) => simulate([rxPlan], effectivePeople(h), blockRisks(h), P, opts('employee'), noTax, runs).stats[rxPlan.id];
  // Certain start (odds 100): fills = months left after a start month spread evenly over 1-12 -> 12..1, mean 6.5 -> $650.
  const start = sim(hh([{ blockId: 'might-start-specialty', odds: { start: 100 } }]));
  check('started this year: fewest fills is 1 ($100)', start.min - zero, 100);
  check('started this year: most fills is 12 ($1,200)', start.max - zero, 1200);
  // Mean of 4,000 draws of 1..12: standard error 3.45 / sqrt(4,000) = 0.055 fills -> within 0.25 fills ($25) of 6.5.
  check('started this year: about 6.5 fills on average ($650)', start.mean - zero, 650, 25);
  checkTrue('started this year: whole fills only', [start.p10, start.p50, start.p90].every((v) => Math.abs((v - zero) / 100 - Math.round((v - zero) / 100)) < 1e-6), JSON.stringify(start));
  checkTrue('the start event is marked as starting during the year', buildRisks(hh([{ blockId: 'might-start-specialty' }])).some((e) => e.id.endsWith(':might-start-specialty:start') && (e as SimRiskEvent).startsDuringYear === true));
  check('partYearUsage: 1 fill a month for the last 4 months = 4/12 a month, other care in full', partYearUsage({ specialtyRxPerMonth: 1, specialistVisits: 3 }, 4).specialtyRxPerMonth ?? NaN, 4 / 12);
  // Both selected: "on it now" wins, 12 fills a year, never 24.
  const both = hh([{ blockId: 'might-start-specialty', odds: { start: 100 } }, { blockId: 'on-specialty-now' }]);
  checkTrue('both selected: only "On a specialty drug now" is active', JSON.stringify(activeBlocks(both.people[0]).map((b) => b.block.id)) === '["on-specialty-now"]');
  checkTrue('both selected: no start event', !buildRisks(both).some((e) => e.id.includes(':might-start-specialty:')));
  check('both selected: 1 specialty fill a month (12 a year, not 24)', plannedFromBlocks(both.people[0]).specialtyRxPerMonth ?? NaN, 1);
  const bothSim = sim(both, 200);
  const nowSim = sim(hh([{ blockId: 'on-specialty-now' }]), 200);
  checkTrue('both selected: every simulated year costs the same as "on it now" alone (no extra fills)', JSON.stringify(bothSim) === JSON.stringify(nowSim) && bothSim.min === bothSim.max, `${JSON.stringify(bothSim)} vs ${JSON.stringify(nowSim)}`);
  // The picker: ticking one unticks the other; other blocks and odds are kept.
  const sel = [{ blockId: 'weekly-therapy' }, { blockId: 'might-start-specialty', odds: { start: 40 } }];
  checkTrue('picker: ticking "on it now" unticks "might start"', JSON.stringify(toggleBlockSelection(sel, 'on-specialty-now', true)) === JSON.stringify([{ blockId: 'weekly-therapy' }, { blockId: 'on-specialty-now' }]));
  checkTrue('picker: ticking "might start" unticks "on it now"', JSON.stringify(toggleBlockSelection([{ blockId: 'on-specialty-now' }], 'might-start-specialty', true)) === JSON.stringify([{ blockId: 'might-start-specialty' }]));
  checkTrue('picker: re-ticking a selected block keeps its odds; unticking removes it', JSON.stringify(toggleBlockSelection(sel, 'might-start-specialty', true)) === JSON.stringify(sel) && JSON.stringify(toggleBlockSelection(sel, 'might-start-specialty', false)) === JSON.stringify([{ blockId: 'weekly-therapy' }]));
}

// ---------------------------------------------------------------------------
// Own HSA contribution, employer minimum, catch-up, legal cap (lib/hsa.ts, engine)
// ---------------------------------------------------------------------------
section('HSA: choice, employer minimum, catch-up and the legal cap');
{
  const hsaP = plans.hsa; // employer 600 self-only / 1,200 family; family premium 205 x 26 = 5,330
  const fam = peopleFor('family');
  const min20 = { employee: 10, employeeSpouse: 20, employeeChildren: 20, family: 20 };
  const withHsa = (hsaChoice: TaxOptions['hsaChoice'], hsaContribution = 0, holderAge?: number, minimum = min20) =>
    opts('family', { hsa: { hsaChoice, hsaContribution, employerHsaMinPerPaycheck: minimum, planYear: 2027, holderAge } });
  // Below the minimum: none -> employer money not credited.
  const none = calculatePlanCost(hsaP, fam, P, withHsa('none'));
  check('none: employer money nominal', none.employerHSANominal, 1200);
  check('none: employer money credited 0', none.employerHSAContribution, 0);
  check('none: forfeited 1,200', none.employerHSAForfeited, 1200);
  check('none: net cost = 5,330 + 0 - 0', none.netCost, 5330);
  check('none: best case = 5,330', none.bestCase, 5330);
  check('none: worst case = 5,330 + 12,800', none.worstCase, 18130);
  // Minimum: 20 x 26 = 520 -> credited.
  const atMin = calculatePlanCost(hsaP, fam, P, withHsa('minimum'));
  check('minimum: own contribution 20 x 26 = 520', atMin.hsa!.ownAnnual, 520);
  check('minimum: credited 1,200, net cost 5,330 - 1,200', atMin.netCost, 4130);
  // Custom 519: a dollar short -> not credited.
  check('custom 519 (< 520): not credited', calculatePlanCost(hsaP, fam, P, withHsa('custom', 519)).employerHSAContribution, 0);
  check('custom 520: credited', calculatePlanCost(hsaP, fam, P, withHsa('custom', 520)).employerHSAContribution, 1200);
  // Max: family limit 9,000 - 1,200 = 7,800; holder 55+ adds the 1,000 catch-up -> 8,800.
  check('max (holder 40): 9,000 - 1,200', calculatePlanCost(hsaP, fam, P, withHsa('max', 0, 40)).hsa!.ownAnnual, 7800);
  check('max (holder 55): 9,000 + 1,000 - 1,200', calculatePlanCost(hsaP, fam, P, withHsa('max', 0, 55)).hsa!.ownAnnual, 8800);
  check('max (holder 54): no catch-up', calculatePlanCost(hsaP, fam, P, withHsa('max', 0, 54)).hsa!.ownAnnual, 7800);
  // Self-only, holder 56: 4,500 + 1,000 - 600 = 4,900.
  check('max self-only (holder 56): 4,500 + 1,000 - 600', resolveHsa(hsaP, { hsaChoice: 'max', hsaContribution: 0, employerHsaMinPerPaycheck: min20 }, { tier: 'employee', paychecksPerYear: 26, planYear: 2027, holderAge: 56 }).ownAnnual, 4900);
  check('legal limit: catch-up from the 2027 data', hsaLegalLimit('family', 2027, 60).catchUp, 1000);
  // The cap: a file carrying 20,000 is priced as 7,800.
  const over = calculatePlanCost(hsaP, fam, P, withHsa('custom', 20000, 40));
  checkTrue('custom 20,000 is clamped to 7,800', over.hsa!.ownAnnual === 7800 && over.hsa!.clamped && over.hsa!.requestedAnnual === 20000);
  const flat30: TaxOptions = { ...defaultTaxForTests, enabled: true, mode: 'manual', federalRate: 22, stateRate: 0, payrollRate: 8, hsaContribution: 20000 };
  const tOver = applyTaxes(hsaP, over, flat30, 2027);
  // Tax saved: 0.3 x (5,330 + 7,800) = 3,939; total 5,330 - 1,200 - 3,939 = 191 (never negative).
  check('clamped: HSA tax saving on 7,800 only (0.3 x 7,800)', tOver.hsaTaxSavings, 2340);
  check('clamped: after-tax net cost 5,330 - 1,200 - 0.3 x 13,130', tOver.afterTaxNetCost, 191);
  // Engine without HSA settings (legacy direct call): still clamped to limit - employer money.
  const legacy = calculatePlanCost(hsaP, fam, P, opts('family'));
  check('no HSA settings: employer money credited (no minimum known)', legacy.employerHSAContribution, 1200);
  check('no HSA settings: applyTaxes still clamps a 20,000 contribution to 7,800', applyTaxes(hsaP, legacy, flat30, 2027).hsaAmount, 7800);
  // Not HSA-eligible: no own contribution, and employer (HRA) money is not counted: it only reimburses care.
  const hra: PlanDoc = { ...plans.epo, employerHSA: { employee: 500, employeeSpouse: 500, employeeChildren: 500, family: 500 } };
  const rHra = calculatePlanCost(hra, fam, P, withHsa('none'));
  checkTrue('non-HSA plan: employer (HRA) money not counted', rHra.employerHSAContribution === 0 && rHra.hsa!.ownAnnual === 0 && rHra.hsa!.employerOverLimit === 500);
  // No-care year: best case = premiums only (345 x 26 = 8970), not 8970 - 500.
  check('non-HSA plan with HRA money: best case is the premiums, 8970', rHra.bestCase, 8970);
  checkTrue('validation warns about employer money on a non-HSA plan', (() => { const v = validatePlanDoc(hra); return v.ok && v.warnings.some((w) => /not HSA-eligible is not counted/.test(w)); })());
  // Simulation fills the HSA settings from the tax options: every year moves by the 1,200 forfeited.
  const taxNone: TaxOptions = { ...defaultTaxForTests, enabled: false, hsaChoice: 'none', employerHsaMinPerPaycheck: min20 };
  const taxMin: TaxOptions = { ...taxNone, hsaChoice: 'minimum' };
  const sNone = simulate([hsaP], fam, [], P, opts('family'), taxNone, 10);
  const sMin = simulate([hsaP], fam, [], P, opts('family'), taxMin, 10);
  check('simulate: below the minimum costs exactly the 1,200 more', sNone.stats[hsaP.id].mean - sMin.stats[hsaP.id].mean, 1200);
  // Holder: the first person covered as an adult.
  check('holder: first adult slot', hsaHolderAge([{ ageBand: 'child', coveredAs: 'child', age: 10 }, { ageBand: 'adult', coveredAs: 'adult', age: 57 }])!, 57);
  // Default choice: minimum when the tier has one.
  checkTrue('default choice: minimum when set, else none', defaultHsaChoice({ employerHsaMinPerPaycheck: min20 }, 'family') === 'minimum' && defaultHsaChoice({ employerHsaMinPerPaycheck: { ...min20, family: 0 } }, 'family') === 'none');
}

section('HSA in the workspace: migration, validation clamp, reducer');
{
  const sample = getSampleWorkspace();
  const raw = JSON.parse(JSON.stringify(sample));
  // Version 5 without a choice: the typed amount is kept as 'custom'.
  const v5 = JSON.parse(JSON.stringify(raw));
  v5.schemaVersion = 5;
  delete v5.tax.hsaChoice;
  v5.tax.hsaContribution = 3000;
  const r5 = validateWorkspace(v5);
  checkTrue('v5: typed HSA amount kept as custom', r5.ok && r5.workspace.tax.hsaChoice === 'custom' && r5.workspace.tax.hsaContribution === 3000);
  const noTax = JSON.parse(JSON.stringify(raw));
  delete noTax.tax;
  const rNo = validateWorkspace(noTax);
  checkTrue('no tax block: default choice for the tier (defaults set no minimum -> none)', rNo.ok && rNo.workspace.tax.hsaChoice === 'none');
  checkTrue('an unknown HSA choice is a problem', !validateWorkspace({ ...raw, tax: { ...raw.tax, hsaChoice: 'lots' } }).ok);
  // 20,000 in a file: the family limit 9,000 (holder Adult 1 is 41: no catch-up), with a warning.
  // Each plan then lowers it by its own employer money when priced.
  const big = validateWorkspace({ ...raw, tax: { ...raw.tax, hsaChoice: 'custom', hsaContribution: 20000 } });
  checkTrue('validation clamps 20,000 to the legal 9,000 with a warning', big.ok && big.workspace.tax.hsaContribution === 9000 && big.warnings.some((w) => /tax\.hsaContribution/.test(w) && /9,000/.test(w)), big.ok ? big.warnings.join(' | ') : '');
  const old = JSON.parse(JSON.stringify(raw));
  old.household.people[0].age = 58;
  const bigOld = validateWorkspace({ ...old, tax: { ...old.tax, hsaContribution: 20000 } });
  checkTrue('validation: the holder aged 58 gets the catch-up (9,000 + 1,000 = 10,000)', bigOld.ok && bigOld.workspace.tax.hsaContribution === 10000);
  // comparePlans uses the choice: the sample's minimum (20 x 26 = 520) keeps the employer money.
  const cmp = comparePlans(sample).find((c) => c.plan.hsaEligible)!;
  checkTrue('sample: HSA plan priced with 520 own and 1,200 employer money credited', cmp.result.hsa!.ownAnnual === 520 && cmp.result.employerHSAContribution === 1200 && cmp.tax.hsaAmount === 520);
  const cmpNone = comparePlans({ ...sample, tax: { ...sample.tax, hsaChoice: 'none' } }).find((c) => c.plan.hsaEligible)!;
  checkTrue('sample with choice none: employer money forfeited, shown as nominal vs credited', cmpNone.result.employerHSANominal === 1200 && cmpNone.result.employerHSAContribution === 0);
  checkTrue('workspaceHsa resolves the same', workspaceHsa(sample, cmp.plan).ownAnnual === 520);
  // Tier change: the contribution is no longer set to the maximum.
  const custom = workspaceReducer(sample, { type: 'setTax', patch: { hsaChoice: 'custom', hsaContribution: 1000 } });
  const toEmployee = workspaceReducer(custom, { type: 'setTier', tier: 'employee' });
  checkTrue('tier change keeps your choice and amount (no silent maximum)', toEmployee.tax.hsaChoice === 'custom' && toEmployee.tax.hsaContribution === 1000);
  const minToEmployee = workspaceReducer(sample, { type: 'setTier', tier: 'employee' });
  checkTrue('tier change keeps "minimum", which now resolves to 10 x 26 = 260', minToEmployee.tax.hsaChoice === 'minimum' && workspaceHsa(minToEmployee, cmp.plan).ownAnnual === 260);
}

section('Premiums: "not entered yet" is its own state');
{
  const sample = getSampleWorkspace();
  const tier = sample.household.tier;
  const plan0 = sample.planSet.plans[0];
  checkTrue('sample: every premium entered', plansMissingPremium(sample.planSet, tier).length === 0 && sample.planSet.plans.every((p) => p.premiumEntered?.family === true));
  const zeroed = workspaceReducer(sample, { type: 'setPlanTierValue', planId: plan0.id, field: 'premiumPerPaycheck', tier, value: 0 });
  const z = zeroed.planSet.plans[0];
  checkTrue('typing 0 is an entered $0 premium', z.premiumPerPaycheck[tier] === 0 && z.premiumEntered?.[tier] === true && plansMissingPremium(zeroed.planSet, tier).length === 0);
  const cleared = workspaceReducer(sample, { type: 'setPlanTierValue', planId: plan0.id, field: 'premiumPerPaycheck', tier, value: null });
  checkTrue('clearing makes it not entered', cleared.planSet.plans[0].premiumEntered?.[tier] === false && plansMissingPremium(cleared.planSet, tier).map((p) => p.id).join() === plan0.id);
  const negative = workspaceReducer(sample, { type: 'setPlanTierValue', planId: plan0.id, field: 'premiumPerPaycheck', tier, value: -50 });
  checkTrue('a negative premium is rejected (nothing changes)', negative.planSet.plans[0].premiumPerPaycheck[tier] === plan0.premiumPerPaycheck[tier] && negative.planSet.plans[0].premiumEntered?.[tier] === true);
  const nan = workspaceReducer(sample, { type: 'setPlanTierValue', planId: plan0.id, field: 'premiumPerPaycheck', tier, value: Number.NaN });
  checkTrue('a non-number premium is rejected', nan.planSet.plans[0].premiumPerPaycheck[tier] === plan0.premiumPerPaycheck[tier]);
  // An imported plan (no premiums entered) stays not entered; editing one tier marks only that tier.
  const imported: PlanDoc = { ...plans.epo, id: 'imported', premiumPerPaycheck: { employee: 0, employeeSpouse: 0, employeeChildren: 0, family: 0 }, premiumEntered: { employee: false, employeeSpouse: false, employeeChildren: false, family: false } };
  const added = workspaceReducer(sample, { type: 'addPlan', plan: imported });
  checkTrue('an imported plan is listed as missing its premium', plansMissingPremium(added.planSet, tier).map((p) => p.id).join() === 'imported');
  const edited = workspaceReducer(added, { type: 'updatePlan', planId: 'imported', patch: { premiumPerPaycheck: { ...imported.premiumPerPaycheck, family: 125, employee: -3 } } });
  const e = edited.planSet.plans.find((p) => p.id === 'imported')!;
  checkTrue('editor patch: the changed tier is entered, a negative value is dropped', e.premiumEntered?.family === true && e.premiumPerPaycheck.family === 125 && e.premiumEntered?.employee === false && e.premiumPerPaycheck.employee === 0);
  // Validation migration: version 5 plan with 0 for a tier -> not entered; > 0 -> entered; an explicit flag wins.
  const raw = JSON.parse(JSON.stringify(sample));
  raw.schemaVersion = 5;
  delete raw.planSet.plans[0].premiumEntered;
  raw.planSet.plans[0].premiumPerPaycheck.employee = 0;
  raw.planSet.plans[1].premiumPerPaycheck.employee = 0;
  raw.planSet.plans[1].premiumEntered = { employee: true };
  const v = validateWorkspace(raw);
  checkTrue('migration: 0 without a flag is not entered, > 0 is entered, an explicit true for 0 is kept', v.ok && v.workspace.planSet.plans[0].premiumEntered?.employee === false && v.workspace.planSet.plans[0].premiumEntered?.family === true && v.workspace.planSet.plans[1].premiumEntered?.employee === true);
  checkTrue('a negative premium in a file is a problem', !validateWorkspace({ ...JSON.parse(JSON.stringify(sample)), planSet: { ...sample.planSet, plans: sample.planSet.plans.map((p, i) => (i === 0 ? { ...p, premiumPerPaycheck: { ...p.premiumPerPaycheck, family: -1 } } : p)) } }).ok);
  checkTrue('premiumEnteredFor: no flag -> above 0', premiumEnteredFor({ premiumPerPaycheck: { employee: 0, employeeSpouse: 5, employeeChildren: 0, family: 0 } }, 'employeeSpouse') && !premiumEnteredFor({ premiumPerPaycheck: { employee: 0, employeeSpouse: 5, employeeChildren: 0, family: 0 } }, 'employee'));
}

section('Deductibles and out-of-pocket maximums: "not entered" is its own state');
{
  const sample = getSampleWorkspace();
  const tier = sample.household.tier; // family
  const plan0 = sample.planSet.plans[0];
  checkTrue('sample: every limit entered, nothing missing', missingInputsOf(sample).length === 0 && sample.planSet.plans.every((p) => p.limitsEntered?.oopMaxFamily === true));
  // Clearing a maximum blocks the comparison with a prompt naming the plan and the field.
  const cleared = workspaceReducer(sample, { type: 'setPlanLimit', planId: plan0.id, key: 'oopMaxFamily', value: null });
  const c0 = cleared.planSet.plans[0];
  checkTrue('clearing the family maximum: stored as 0, not entered', c0.oopMaxFamily === 0 && c0.limitsEntered?.oopMaxFamily === false);
  const miss = missingInputsOf(cleared);
  checkTrue('missing inputs name the plan and the field', JSON.stringify(miss) === JSON.stringify([{ planId: plan0.id, name: plan0.name, fields: ['oopMax'] }]), JSON.stringify(miss));
  const v = buildVerdict({ runs: 100, plans: [{ id: 'a', name: 'A', hsaEligible: false, mean: 1, p50: 1, p90: 1, winShare: 1 }], missingInputs: miss });
  checkTrue('verdict is incomplete with the general prompt', v.status === 'incomplete' && v.leaderId === null && v.headline === `Enter ${plan0.name}'s out-of-pocket maximum to see a comparison.`, v.headline);
  const pv = buildPopulationVerdict({ runs: 100, plans: [{ id: 'a', name: 'A', hsaEligible: false, mean: 1, p50: 1, p90: 1, winShare: 1 }], winsByThird: { a: [1, 0, 0] }, missingInputs: miss });
  checkTrue('population verdict too', pv.status === 'incomplete' && pv.headline === v.headline);
  // Several fields and plans in one sentence; premiums alone keep the premium wording.
  eqText('two plans, several fields', missingInputsSentence([{ planId: 'a', name: 'Plan A', fields: ['premium', 'deductible'] }, { planId: 'b', name: 'Plan B', fields: ['oopMax'] }]), "Enter Plan A's premium and deductible and Plan B's out-of-pocket maximum to see a comparison.");
  eqText('premiums only: the premium prompt', buildVerdict({ runs: 1, plans: [], missingInputs: [{ planId: 'a', name: 'A', fields: ['premium'] }] }).headline, 'Enter the premium for A to compare the plans.');
  // $0 is a valid limit once entered (a plan can have no deductible); a negative one is rejected.
  const zeroDed = workspaceReducer(sample, { type: 'setPlanLimit', planId: plan0.id, key: 'deductibleFamily', value: 0 });
  checkTrue('a typed $0 deductible is entered', zeroDed.planSet.plans[0].deductibleFamily === 0 && zeroDed.planSet.plans[0].limitsEntered?.deductibleFamily === true && missingInputsOf(zeroDed).length === 0);
  const neg = workspaceReducer(sample, { type: 'setPlanLimit', planId: plan0.id, key: 'oopMaxFamily', value: -5 });
  checkTrue('a negative limit is rejected (nothing changes)', neg.planSet.plans[0].oopMaxFamily === plan0.oopMaxFamily);
  const back = workspaceReducer(cleared, { type: 'setPlanLimit', planId: plan0.id, key: 'oopMaxFamily', value: 7500 });
  checkTrue('entering it again unblocks the comparison', back.planSet.plans[0].oopMaxFamily === 7500 && missingInputsOf(back).length === 0);
  // The editor's patch: a changed limit counts as entered.
  const patched = workspaceReducer(cleared, { type: 'updatePlan', planId: plan0.id, patch: { oopMaxFamily: 8000 } });
  checkTrue('editor patch: a changed maximum is entered', patched.planSet.plans[0].limitsEntered?.oopMaxFamily === true);
  // Which limits a tier needs: employee -> the individual pair; family -> the family pair, plus the
  // individual pair on an embedded plan; an aggregate plan never uses the individual pair on a family tier.
  checkTrue('limits used per tier', JSON.stringify(limitsUsedFor({ familyAccumulation: 'aggregate' }, 'family')) === JSON.stringify(['deductibleFamily', 'oopMaxFamily']) && limitsUsedFor({ familyAccumulation: 'embedded' }, 'family').length === 4 && JSON.stringify(limitsUsedFor({ familyAccumulation: 'aggregate' }, 'employee')) === JSON.stringify(['deductibleIndividual', 'oopMaxIndividual']));
  // Older files (no flag): a deductible counts as entered (0 included); a maximum only above 0.
  const raw = JSON.parse(JSON.stringify(sample));
  raw.schemaVersion = 8;
  for (const p of raw.planSet.plans) delete p.limitsEntered;
  raw.planSet.plans[0].deductibleFamily = 0;
  raw.planSet.plans[0].oopMaxFamily = 0;
  const r = validateWorkspace(raw);
  checkTrue('version 8: a 0 deductible is entered, a 0 maximum is not', r.ok && r.workspace.planSet.plans[0].limitsEntered?.deductibleFamily === true && r.workspace.planSet.plans[0].limitsEntered?.oopMaxFamily === false && r.workspace.planSet.plans[1].limitsEntered?.oopMaxFamily === true);
  checkTrue('...so that old file asks for the maximum', r.ok && JSON.stringify(missingInputsOf(r.workspace).map((m) => m.fields)) === JSON.stringify([['oopMax']]));
  checkTrue('limitEnteredFor without a flag', limitEnteredFor({ deductibleIndividual: 0, deductibleFamily: 0, oopMaxIndividual: 0, oopMaxFamily: 5 }, 'deductibleIndividual') && !limitEnteredFor({ deductibleIndividual: 0, deductibleFamily: 0, oopMaxIndividual: 0, oopMaxFamily: 5 }, 'oopMaxIndividual') && limitEnteredFor({ deductibleIndividual: 0, deductibleFamily: 0, oopMaxIndividual: 0, oopMaxFamily: 5 }, 'oopMaxFamily'));
  // A version-9 document round-trips its flags.
  const again = validateWorkspace(JSON.parse(JSON.stringify(cleared)));
  checkTrue('a "not entered" maximum survives export and import', again.ok && again.workspace.planSet.plans[0].limitsEntered?.oopMaxFamily === false);
  // A not-covered service and pregnancy rows round-trip through validation.
  const withNew = JSON.parse(JSON.stringify(sample));
  withNew.planSet.plans[0].services.chiroAcupuncture = { kind: 'notCovered' };
  withNew.planSet.plans[0].maternity = { officeVisits: { kind: 'copay', amount: 0 }, deliveryFacility: { kind: 'perDayCopay', amount: 250, maxDays: 5 }, deliveryProfessional: { kind: 'coinsurance', rate: 0.2 } };
  const wn = validateWorkspace(withNew);
  checkTrue('notCovered and maternity validate and are kept', wn.ok && wn.workspace.planSet.plans[0].services.chiroAcupuncture.kind === 'notCovered' && JSON.stringify(wn.workspace.planSet.plans[0].maternity) === JSON.stringify(withNew.planSet.plans[0].maternity) && wn.warnings.length === 0, wn.ok ? JSON.stringify(wn.warnings) : JSON.stringify(wn.problems));
}

section('Verdict: precision, HSA cliff, network note, incomplete inputs');
{
  const eqS = (name: string, got: unknown, want: unknown) => checkTrue(name, JSON.stringify(got) === JSON.stringify(want), `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`);
  const vp = (id: string, mean: number, p90: number, winShare: number, hsaEligible = false) => ({ id, name: id, hsaEligible, mean, p50: mean, p90, winShare });
  check('margin constant', ESTIMATE_MARGIN, 500);
  eqS('closeness: 50 on 8,000 is a tie, 300 close, 500 clear', [closenessOf(50, 8000), closenessOf(300, 8000), closenessOf(500, 8000)], ['tie', 'close', 'clear']);
  eqS('shareWords', [0, 0.02, 0.05, 0.38, 0.6, 0.94, 0.972, 0.999].map(shareWords), ['none', 'fewer than 1 in 20', 'about 1 in 10', 'about 4 in 10', 'about 6 in 10', 'about 9 in 10', 'more than 9 in 10', 'virtually all']);
  eqS('about(): nearest $100', [about(8049), about(8050), about(149)], ['$8,000', '$8,100', '$100']);
  // Cliff: own 520 = minimum (20 x 26). Gap 600, rate 0.25: linear 520 - 2,400 < 0 never flips; just below
  // 520 the HDHP loses 1,200: 8,000 + 1,200 > 8,600 -> PPO.
  const cliff = buildVerdict({ runs: 5000, plans: [{ ...vp('HDHP', 8000, 9000, 0.7, true), employerHsa: 1200 }, vp('PPO', 8600, 9500, 0.3)], hsa: { contribution: 520, rate: 0.25, minimum: { perPaycheck: 20, annual: 520 } } });
  eqS('cliff: per paycheck and per year', cliff.flips, ['If you put less than $520 a year ($20 a paycheck) into the HSA, HDHP loses its $1,200 employer HSA money and PPO would come out ahead.']);
  // Linear threshold above the minimum: 4,000 - 500 / 0.25 = 2,000 > 520 -> the linear sentence.
  const lin = buildVerdict({ runs: 5000, plans: [{ ...vp('HDHP', 8000, 9000, 0.7, true), employerHsa: 1200 }, vp('PPO', 8500, 9500, 0.3)], hsa: { contribution: 4000, rate: 0.25, minimum: { perPaycheck: 20, annual: 520 } } });
  eqS('linear threshold above the minimum', lin.flips, ['If you put less than $2,000 a year into the HSA, PPO would come out ahead.']);
  // Employer money larger than the lead would not flip: 8,000 + 100 + tiny < 9,000 -> no sentence.
  const safe = buildVerdict({ runs: 5000, plans: [{ ...vp('HDHP', 8000, 9000, 0.7, true), employerHsa: 100 }, vp('PPO', 9000, 9500, 0.3)], hsa: { contribution: 520, rate: 0.25, minimum: { perPaycheck: 20, annual: 520 } } });
  eqS('cliff that does not change the leader: no sentence', safe.flips, []);
  // Below the minimum now: reaching 520 gains 1,200 + 0.25 x 520 = 1,330: 8,600 - 1,330 = 7,270 < 8,000.
  const reach = buildVerdict({ runs: 5000, plans: [vp('PPO', 8000, 9000, 0.6), { ...vp('HDHP', 8600, 9500, 0.4, true), employerHsa: 1200 }], hsa: { contribution: 0, rate: 0.25, minimum: { perPaycheck: 20, annual: 520 } } });
  eqS('below the minimum: reaching it would change the leader', reach.flips, ['If you put at least $520 a year ($20 a paycheck) into the HSA, you would get HDHP’s $1,200 employer HSA money and HDHP would come out ahead.']);
  // Per-paycheck amounts with cents are quoted exactly: 19.23 x 26 = 499.98.
  const cents = buildVerdict({ runs: 5000, plans: [{ ...vp('HDHP', 8000, 9000, 0.7, true), employerHsa: 1200 }, vp('PPO', 8600, 9500, 0.3)], hsa: { contribution: 499.98, rate: 0.25, minimum: { perPaycheck: 19.23, annual: 499.98 } } });
  eqS('cliff: cents kept in the exact amounts', cents.flips, ['If you put less than $499.98 a year ($19.23 a paycheck) into the HSA, HDHP loses its $1,200 employer HSA money and PPO would come out ahead.']);
  // Network note.
  const net = buildVerdict({ runs: 5000, plans: [{ ...vp('A', 8000, 9000, 0.6), hasOutOfNetworkCoverage: false }, { ...vp('B', 9000, 9000, 0.3), hasOutOfNetworkCoverage: false }, { ...vp('C', 9500, 9000, 0.1), hasOutOfNetworkCoverage: true }] });
  eqS('network note: one sentence naming each plan without out-of-network coverage', net.networkNote, 'A and B cover no out-of-network care except emergencies; check that your doctors are in their networks.');
  eqS('network note: none when all plans agree', buildVerdict({ runs: 5000, plans: [{ ...vp('A', 8000, 9000, 0.6), hasOutOfNetworkCoverage: true }, { ...vp('B', 9000, 9000, 0.4), hasOutOfNetworkCoverage: true }] }).networkNote, null);
  // Incomplete inputs.
  const inc = buildVerdict({ runs: 5000, plans: [vp('A', 8000, 9000, 0.6), vp('B', 9000, 9000, 0.4)], missingPremiums: ['A', 'B'] });
  eqS('incomplete: no verdict, names the plans', [inc.status, inc.leaderId, inc.headline, inc.missingPremiums], ['incomplete', null, 'Enter the premium for A and B to compare the plans.', ['A', 'B']]);
  // Robustness within the margin: high bills A 9,300, B 9,000 -> B ahead by 300.
  const rob = buildVerdict({ runs: 5000, plans: [vp('A', 8000, 9000, 0.6), vp('B', 8600, 9000, 0.4)], other: { level: 'high', plans: [{ id: 'A', name: 'A', mean: 9300 }, { id: 'B', name: 'B', mean: 9000 }] } });
  eqS('robustness: a flip within the margin is "slightly ahead"', rob.robustness, 'If your bills run high, B comes out slightly ahead, by about $300, which is within this estimate’s margin.');
  // Workspace -> verdict inputs (sample: family, minimum $20 x 26 = 520, HSA Saver employer 1,200, EPO without out-of-network cover).
  const ws = getSampleWorkspace();
  const hsaPlan = ws.planSet.plans.find((p) => p.hsaEligible)!;
  eqS('verdictHsaFor: contribution as priced, rate, minimum', verdictHsaFor(ws, hsaPlan.id, 0.3), { contribution: 520, rate: 0.3, minimum: { perPaycheck: 20, annual: 520 } });
  eqS('verdictHsaFor: rate 0 with tax off', verdictHsaFor({ ...ws, tax: { ...ws.tax, enabled: false } }, hsaPlan.id, 0.3)?.rate, 0);
  eqS('verdictPlanExtras: HSA plan carries its employer money', verdictPlanExtras(ws, hsaPlan), { hasOutOfNetworkCoverage: true, employerHsa: 1200 });
  eqS('verdictPlanExtras: EPO', verdictPlanExtras(ws, ws.planSet.plans[0]), { hasOutOfNetworkCoverage: false });
  eqS('missingPremiumNames: none on the sample', missingPremiumNames(ws), []);
}

section('UI helpers: HSA change sentence, import lines, freshness, plan-card lines, sample replacement');
{
  const eqS = (name: string, got: unknown, want: unknown) => checkTrue(name, JSON.stringify(got) === JSON.stringify(want), `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`);
  // Hand-built effects for an HSA plan H against P (averages 8,000 and 9,000; $20 x 26 = $520 now).
  // none: 9,300 (1,300 more: 1,200 employer money lost + 100 less tax saved), P ahead by 300 (< 500: slightly).
  // max: 6,600 (1,400 less), ahead of P by 2,400.
  const effects = {
    planId: 'H',
    current: 'minimum' as const,
    currentAnnual: 520,
    outcomes: [
      { choice: 'none' as const, available: true, annual: 0, perPaycheck: 0, employerCredited: 0, mean: 9300, nextPlanId: 'P', lead: -300 },
      { choice: 'minimum' as const, available: true, annual: 520, perPaycheck: 20, employerCredited: 1200, mean: 8000, nextPlanId: 'P', lead: 1000 },
      { choice: 'max' as const, available: true, annual: 7350, perPaycheck: 282.69, employerCredited: 1200, mean: 6600, nextPlanId: 'P', lead: 2400 },
    ],
  };
  eqS(
    'hsaChangeSentence: nothing and the most allowed, against the current minimum',
    hsaChangeSentence({ effects, means: { H: 8000, P: 9000 }, name: (id) => id, employerNominal: 1200, paychecksPerYear: 26 }),
    'Assumes you put $520 a year into the HSA ($20 a paycheck). With nothing: H would cost about $1,300 more a year (you’d miss the employer’s $1,200), and P would be slightly ahead; with the most allowed ($7,350 a year): H would cost about $1,400 less a year, ahead of P by about $2,400.'
  );
  // Current 'none' with no employer minimum: only the most allowed is offered. 8,000 -> 7,960 is under $50: "about the same"; lead 40 on 7,960 is a tie (under $100).
  const none = {
    planId: 'H',
    current: 'none' as const,
    currentAnnual: 0,
    outcomes: [
      { choice: 'none' as const, available: true, annual: 0, perPaycheck: 0, employerCredited: 0, mean: 8000, nextPlanId: 'P', lead: 1000 },
      { choice: 'minimum' as const, available: false, annual: 0, perPaycheck: 0, employerCredited: 0, mean: 8000, nextPlanId: 'P', lead: 1000 },
      { choice: 'max' as const, available: true, annual: 4400, perPaycheck: 169.23, employerCredited: 0, mean: 7960, nextPlanId: 'P', lead: 40 },
    ],
  };
  eqS(
    'hsaChangeSentence: from nothing, unavailable minimum left out',
    hsaChangeSentence({ effects: none, means: { H: 8000, P: 8000 }, name: (id) => id, employerNominal: 0, paychecksPerYear: 26 }),
    'Assumes you put nothing into the HSA yourself. With the most allowed ($4,400 a year): H would cost about the same, about even with P.'
  );
  eqS('import lines: migration warnings become one line', friendlyImportLines(['prices: older price format: every price was a built-in default', 'estimateMode: saved before the simpler estimate'], false), [UPGRADED_LINE]);
  eqS('import lines: an older file with a dropped part', friendlyImportLines(['planSet.plans.0.sbc: expected an object; ignored'], true), [UPGRADED_LINE, 'One part of the file could not be read and was left out.']);
  eqS('import lines: nothing to say for a current, clean file', friendlyImportLines([], false), []);
  eqS('userFreshness: plan-year fallback, no state counts', userFreshness(2028, null, '2026-12-01'), ['Using 2027 tax figures for a 2028 plan year.']);
  checkTrue('userFreshness: never counts state entries', !userFreshness(2027, 'IL', '2026-12-01').some((n) => /state entries|of \d+ state/.test(n)));
  const limited: PlanDoc = {
    ...plans.epo,
    hasOutOfNetworkCoverage: false,
    sbc: { otherRows: [], limits: [{ service: 'physicalTherapy', text: '30 visits per year.' }, { service: 'emergencyRoom', text: 'copay waived if admitted.' }] },
  };
  eqS('planLimitLines: only the caps', planLimitLines(limited), ['Physical therapy and rehabilitation: 30 visits per year.']);
  eqS('planSbcNotes without the caps keeps other conditions', planSbcNotes(limited, { limits: false }), ['SBC limit, emergency room: Copay waived if admitted.']);
  eqS('noOutOfNetworkLine: no coverage', noOutOfNetworkLine(limited), 'No out-of-network coverage except emergencies: check that your doctors are in this plan’s network.');
  eqS('noOutOfNetworkLine: covered', noOutOfNetworkLine({ ...limited, hasOutOfNetworkCoverage: true, sbc: undefined }), null);
  // Sample replacement: the first own plan replaces the sample plans; the next one is added.
  const sample = getSampleWorkspace();
  checkTrue('sample holds only sample plans', holdsOnlySamplePlans(sample.planSet) && isSamplePlan(sample.planSet.plans[0]) && !isSamplePlan({ ...sample.planSet.plans[0], name: 'Renamed' }));
  const mine: PlanDoc = { ...plans.epo, id: 'mine', name: 'My EPO' };
  const first = workspaceReducer(sample, { type: 'addPlan', plan: mine, replaceSample: true });
  checkTrue(
    'first own plan: replaces the sample, neutral set name, sample minimum cleared, "minimum" back to "none"',
    first.planSet.plans.length === 1 && first.planSet.plans[0].id === 'mine' && first.planSet.name === 'My plans' && first.tax.employerHsaMinPerPaycheck.family === 0 && first.tax.hsaChoice === 'none'
  );
  const second = workspaceReducer(first, { type: 'addPlan', plan: { ...mine, id: 'mine-2', name: 'My PPO' }, replaceSample: true });
  checkTrue('second own plan is added', second.planSet.plans.map((p) => p.id).join() === 'mine,mine-2');
  const dup = workspaceReducer(sample, { type: 'addPlan', plan: { ...sample.planSet.plans[0], id: 'copay-epo', name: 'Sample Copay EPO (copy)' } });
  checkTrue('a duplicate (no replaceSample) keeps the sample plans', dup.planSet.plans.length === sample.planSet.plans.length + 1);
}

section('Second review: taxes, HSA rules, federal limits, sample');
{
  const sample = getSampleWorkspace();
  const eqS = (name: string, got: unknown, want: unknown) => checkTrue(name, JSON.stringify(got) === JSON.stringify(want), `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`);
  const zeroT = { employee: 0, employeeSpouse: 0, employeeChildren: 0, family: 0 };
  // FUNC-7: $210,000 of wages, $30,000 of 401(k) deferrals, $10,000 of premiums, single, 2027.
  // Income entered (after deferrals): 180,000.
  // Without deferrals (old): SS 6.2% x (180,000 - 170,000) = 620; Medicare 1.45% x 10,000 = 145.
  // With deferrals: SS wages 210,000 -> 200,000, both above the 192,300 base -> 0; Medicare wages
  // 210,000 -> 200,000: 1.45% x 10,000 = 145 + 0.9% x (210,000 - 200,000) = 90 -> 235.
  const base7 = { income: 180000, filingStatus: 'single' as const, state: null, planYear: 2027 };
  const old7 = preTaxSavings(base7, { premiums: 10000, hsa: 0, fsa: 0 });
  const new7 = preTaxSavings({ ...base7, retirementDeferrals: 30000 }, { premiums: 10000, hsa: 0, fsa: 0 });
  check('FUNC-7 without deferrals: Social Security saving 620', old7.byPart.socialSecurity, 620);
  check('FUNC-7 without deferrals: Medicare saving 145', old7.byPart.medicare, 145);
  check('FUNC-7 with 30,000 deferrals: Social Security saving 0', new7.byPart.socialSecurity, 0);
  check('FUNC-7 with 30,000 deferrals: Medicare saving 235', new7.byPart.medicare, 235);
  check('FUNC-7: the old figure overstated the saving by 530', old7.total - new7.total, 530);
  check('FUNC-7: income tax unchanged by deferrals', new7.byPart.federal, old7.byPart.federal);
  // Joint filers with an own-pay figure: the deferral is added to the employee's own pay.
  // Own pay 150,000 + 50,000 deferrals = 200,000 > 192,300 -> and 190,000 after 10,000 of premiums:
  // 6.2% x (192,300 - 190,000) = 142.60.
  const joint = preTaxSavings({ income: 260000, filingStatus: 'marriedJoint', state: null, planYear: 2027, ownWages: 150000, retirementDeferrals: 50000 }, { premiums: 10000, hsa: 0, fsa: 0 });
  check('FUNC-7 joint: deferrals added to the own pay for Social Security', joint.byPart.socialSecurity, 142.6);
  // Limits (IR-2026-136): 25,500; + 8,500 at 50; + 11,750 at 60-63; age unknown: the largest.
  check('max deferral at 40: 25,500', maxRetirementDeferral(2027, 40), 25500);
  check('max deferral at 55: 25,500 + 8,500', maxRetirementDeferral(2027, 55), 34000);
  check('max deferral at 61: 25,500 + 11,750', maxRetirementDeferral(2027, 61), 37250);
  check('max deferral at 64: 25,500 + 8,500', maxRetirementDeferral(2027, 64), 34000);
  // Asked only when a deferral could move the wages across a line: at 180,000 with 10,000 pre-tax
  // and up to 25,500 deferred, the base 192,300 lies in (170,000, 205,500).
  checkTrue('asks near the wage base (180,000)', asksRetirementDeferrals(base7, 10000, 40));
  checkTrue('does not ask at 100,000 (SS range 90,000-125,500; Medicare line 200,000 far away)', !asksRetirementDeferrals({ ...base7, income: 100000 }, 10000, 40));
  checkTrue('does not ask at 300,000 (above both lines whatever the deferral)', !asksRetirementDeferrals({ ...base7, income: 300000 }, 10000, 40));
  // Joint at 240,000: Social Security wages are above the base whatever the deferral (230,000 to
  // 265,500), but the 250,000 additional-Medicare line lies inside that range.
  checkTrue('asks near the additional-Medicare line only (joint 240,000)', asksRetirementDeferrals({ ...base7, filingStatus: 'marriedJoint', income: 240000 }, 10000, 40));
  checkTrue('does not ask with nothing pre-tax', !asksRetirementDeferrals(base7, 0, 40));
  checkTrue('a 60-year-old reaches further: 160,000 + 37,250 > 192,300', asksRetirementDeferrals({ ...base7, income: 160000 }, 1000, 61) && !asksRetirementDeferrals({ ...base7, income: 160000 }, 1000, 40));

  // FUNC-9: employer money above the legal limit: family 2027 limit 9,000, employer 11,000 -> 9,000 credited.
  const r9 = resolveHsa({ hsaEligible: true, employerHSA: { ...zeroT, family: 11000 } }, { hsaChoice: 'max', hsaContribution: 0, employerHsaMinPerPaycheck: zeroT }, { tier: 'family', paychecksPerYear: 26, planYear: 2027 });
  checkTrue('FUNC-9: 11,000 employer money credits 9,000, 2,000 over the limit, nothing left for you', r9.employerCredited === 9000 && r9.employerOverLimit === 2000 && r9.maxOwn === 0 && r9.ownAnnual === 0, JSON.stringify(r9));
  const big9 = validateWorkspace({ ...JSON.parse(JSON.stringify(sample)), planSet: { ...sample.planSet, plans: sample.planSet.plans.map((p: PlanDoc) => (p.hsaEligible ? { ...p, employerHSA: { ...p.employerHSA, family: 11000 } } : p)) } });
  checkTrue('FUNC-9: validation warns that only the legal limit is counted', big9.ok && big9.warnings.some((w) => /above the legal limit/.test(w) && /9,000/.test(w)), big9.ok ? big9.warnings.join(' | ') : '');

  // FUNC-10: Medicare at 66 on an HSA plan: no own money, no employer money.
  const med = (age: number) => resolveHsa({ hsaEligible: true, employerHSA: { ...zeroT, family: 1200 } }, { hsaChoice: 'max', hsaContribution: 0, employerHsaMinPerPaycheck: zeroT, onMedicare: true }, { tier: 'family', paychecksPerYear: 26, planYear: 2027, holderAge: age });
  checkTrue('FUNC-10: on Medicare at 66: own 0, employer 0 (1,200 forfeited)', med(66).ownAnnual === 0 && med(66).employerCredited === 0 && med(66).employerForfeited === 1200 && med(66).medicare);
  checkTrue('FUNC-10: the answer is ignored below 65 (the question is not asked)', !med(50).medicare && med(50).employerCredited === 1200);
  const ws10 = getSampleWorkspace();
  ws10.household.people[0].age = 66;
  const on = comparePlans({ ...ws10, tax: { ...ws10.tax, onMedicare: true } }).find((c) => c.plan.hsaEligible)!;
  const off = comparePlans(ws10).find((c) => c.plan.hsaEligible)!;
  // The sample HSA plan: employer 1,200 credited when off Medicare; on Medicare the no-care year rises by it.
  check('FUNC-10: on Medicare the HSA plan loses the 1,200 employer money', on.result.netCost - off.result.netCost, 1200);

  // FUNC-12: premiums taken after tax save nothing; HSA money still does (manual 30%).
  const hsaP = plans.hsa;
  const fam = [person({}, 'E'), person({}, 'S')];
  const flat30: TaxOptions = { ...defaultTaxForTests, enabled: true, mode: 'manual', federalRate: 30, stateRate: 0, payrollRate: 0, hsaChoice: 'custom', hsaContribution: 2000 };
  const r12 = calculatePlanCost(hsaP, fam, P, opts('employeeSpouse'));
  const before12 = applyTaxes(hsaP, r12, flat30, 2027);
  const after12 = applyTaxes(hsaP, r12, { ...flat30, premiumsAfterTax: true }, 2027);
  check('FUNC-12: pre-tax premiums save 30% of 150 x 26 = 1,170', before12.premiumTaxSavings, 1170);
  check('FUNC-12: after-tax premiums save nothing', after12.premiumTaxSavings, 0);
  check('FUNC-12: HSA saving unchanged (30% x 2,000 = 600)', after12.hsaTaxSavings, 600);

  // FUNC-15b: a plan's own minimum wins over the workspace's: 50 x 26 = 1,300 against 20 x 26 = 520.
  const own15 = employerMinimum({ employerHsaMinPerPaycheck: { ...zeroT, family: 20 } }, 'family', 26, { employerHsaMinPerPaycheck: { family: 50 } });
  check('FUNC-15b: the plan\'s own minimum (50 x 26)', own15.annual, 1300);
  check('FUNC-15b: no own minimum -> the workspace\'s (20 x 26)', employerMinimum({ employerHsaMinPerPaycheck: { ...zeroT, family: 20 } }, 'family', 26, {}).annual, 520);
  const ws15 = getSampleWorkspace();
  const hp = ws15.planSet.plans.find((p) => p.hsaEligible)!;
  const withOwn = { ...ws15, planSet: { ...ws15.planSet, plans: ws15.planSet.plans.map((p) => (p.id === hp.id ? { ...p, employerHsaMinPerPaycheck: { family: 50 } } : p)) } };
  // The sample's choice is 'minimum': the plan now asks 1,300 a year, and you put that in.
  check('FUNC-15b: "minimum" follows the plan\'s own minimum', workspaceHsa(withOwn, withOwn.planSet.plans.find((p) => p.id === hp.id)!).ownAnnual, 1300);
  const rt = validateWorkspace(JSON.parse(JSON.stringify(withOwn)));
  checkTrue('FUNC-15b: the per-plan minimum survives validation', rt.ok && rt.workspace.planSet.plans.find((p) => p.id === hp.id)!.employerHsaMinPerPaycheck?.family === 50);

  // Version-10 fields round-trip and old files have none.
  const v10 = validateWorkspace({ ...JSON.parse(JSON.stringify(sample)), tax: { ...sample.tax, retirementDeferrals: 12000, onMedicare: true, premiumsAfterTax: true }, planSet: { ...sample.planSet, plans: sample.planSet.plans.map((p: PlanDoc, i: number) => (i === 0 ? { ...p, grandfathered: true } : p)) } });
  checkTrue('v10 fields survive validation', v10.ok && v10.workspace.tax.retirementDeferrals === 12000 && v10.workspace.tax.onMedicare === true && v10.workspace.tax.premiumsAfterTax === true && v10.workspace.planSet.plans[0].grandfathered === true);
  const v9 = validateWorkspace({ ...JSON.parse(JSON.stringify(sample)), schemaVersion: 9 });
  checkTrue('a version-9 file has none of them', v9.ok && v9.workspace.tax.retirementDeferrals === undefined && v9.workspace.tax.onMedicare === undefined && v9.workspace.tax.premiumsAfterTax === undefined && v9.workspace.planSet.plans.every((p) => p.grandfathered === undefined && p.employerHsaMinPerPaycheck === undefined));

  // FUNC-3 note: plan maximums above the federal limits.
  const a15 = aboveFederalLimit({ oopMaxIndividual: 12500, oopMaxFamily: 24000 }, 2027)!;
  checkTrue('above the limit: individual only', !!a15 && a15.individual && !a15.family && a15.year === 2027);
  eqS('above-limit sentence', aboveFederalLimitSentence(a15, false), "This plan's individual out-of-pocket maximum is above the 2027 federal limit of $12,000; the estimate uses $12,000. Grandfathered plans are exempt: if yours is, tick the box below.");
  eqS('above-limit sentence, grandfathered', aboveFederalLimitSentence(a15, true), "This plan's individual out-of-pocket maximum is above the 2027 federal limit of $12,000. It is marked grandfathered (exempt), so the estimate uses the plan's own maximum.");
  checkTrue('at the limit: no note', aboveFederalLimit({ oopMaxIndividual: 12000, oopMaxFamily: 24000 }, 2027) === null);
  checkTrue('plan year 2025 uses 9,200: a 9,500 maximum is above it', !!aboveFederalLimit({ oopMaxIndividual: 9500, oopMaxFamily: 18400 }, 2025));

  // MAINT-1: every sample plan marked HSA-eligible is a qualified design by the project's own rule.
  const lim = hdhpMinimumsFor(sample.planSet.planYear);
  checkTrue('sample: every HSA-eligible plan passes hsaEligibleConfidently', sample.planSet.plans.filter((p: PlanDoc) => p.hsaEligible).every((p: PlanDoc) => hsaEligibleConfidently(p, lim)));
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
