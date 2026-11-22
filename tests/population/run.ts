/**
 * Population estimate checks: the bundled profile table, the bills path of the calculator
 * (hand-derived, plus the invariant sweep), the seeded population simulation, the population
 * verdict and the estimate-mode migration.
 *
 * Run: npx tsx tests/population/run.ts   (part of npm test)
 *
 * Hand-derived expectations use the fictional fixture plans (tests/fixtures/plans.ts) and fixed
 * bills; the arithmetic is in the comments.
 */

import { calculatePlanCost, calculatePlanCostFromBills } from '../../lib/calculator';
import type { Bill, BillsPerson, CalcOptions } from '../../lib/calculator';
import { emptyUsage } from '../../lib/defaults';
import { DEFAULT_AGE, ageBandForAge } from '../../lib/household';
import { detailedInputs, hasDetailedInputs, migratedEstimateMode } from '../../lib/estimateMode';
import { CARE_RANGE, PROFILE_CATEGORIES, bandDraw, beyondSurveyAge, profileBandForAge, binBills, planScales, regionalScales, simulatePopulation, simulateWorkspacePopulation } from '../../lib/populationSim';
import type { PopulationInput, PopulationPerson } from '../../lib/populationSim';
import { getSampleWorkspace } from '../../lib/sampleData';
import type { CoverageTier, PlanDoc, PriceAssumptions, RiskLevel, Workspace } from '../../lib/schema';
import { SCHEMA_VERSION } from '../../lib/schema';
import type { ProfileBand, ProfileCategory } from '../../lib/surveyTables';
import { validateWorkspace } from '../../lib/validate';
import { buildPopulationVerdict, crossoverFor, roundShare } from '../../lib/verdict';
import { populationText } from '../../lib/aboutEstimate';
import { priceTableFor } from '../../data/prices';
import { PROFILE_TABLES, profileTableFor } from '../../data/profiles';
import { FIXTURE_PAYCHECKS, fixtureOrder, fixturePlans } from '../fixtures/plans';

let passed = 0;
let failed = 0;
const EPS = 0.005;

function check(name: string, actual: number, expected: number, tol = EPS): void {
  if (Math.abs(actual - expected) <= tol) {
    passed++;
    console.log(`PASS  ${name}  (${actual.toFixed(2)})`);
  } else {
    failed++;
    console.log(`FAIL  ${name}  expected ${expected.toFixed(4)}, got ${actual.toFixed(4)}`);
  }
}
function checkTrue(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    passed++;
    console.log(`PASS  ${name}`);
  } else {
    failed++;
    console.log(`FAIL  ${name}${detail ? '  ' + detail : ''}`);
  }
}
const section = (t: string) => console.log(`\n=== ${t} ===`);
const opts = (tier: CoverageTier, extra: Partial<CalcOptions> = {}): CalcOptions => ({ tier, tier1Providers: false, mailOrder: false, paychecksPerYear: FIXTURE_PAYCHECKS, ...extra });
const one = (bills: Bill[], name = 'P1'): BillsPerson[] => [{ name, bills }];

// ---------------------------------------------------------------------------
section('Profile table: shape, bin sizes, weights, means');
// ---------------------------------------------------------------------------
{
  const t = profileTableFor(2027);
  const bands: ProfileBand[] = t.ageBands.map((b) => b.key);
  checkTrue('age bands are contiguous from 0 to 64, youngest first, each in one coarse group', t.ageBands[0].ageLo === 0 && t.ageBands[t.ageBands.length - 1].ageHi === 64 && t.ageBands.every((b, i) => b.ageHi >= b.ageLo && (i === 0 || b.ageLo === t.ageBands[i - 1].ageHi + 1) && b.group === (b.ageLo < 2 ? 'infant' : b.ageLo < 18 ? 'child' : 'adult') && b.ageHi < (b.group === 'infant' ? 2 : b.group === 'child' ? 18 : 65)));
  checkTrue('2024 table: the target bands all held (under 2, 2-5, 6-12, 13-17, 18-29, 30-44, 45-54, 55-64)', bands.join(',') === '0-1,2-5,6-12,13-17,18-29,30-44,45-54,55-64' && t.bandMerges.length === 0, bands.join(','));
  checkTrue('every band has a table and checks; nothing else', Object.keys(t.bands).sort().join() === [...bands].sort().join() && Object.keys(t.checks).sort().join() === [...bands].sort().join());
  checkTrue('the band rule is recorded', /at least 300 respondents/.test(t.bandRule) && /at least 12 bins/.test(t.bandRule));
  checkTrue('a 2024 table is registered and chosen for plan year 2027', t.dataYear === 2024 && PROFILE_TABLES[2024] === t);
  checkTrue('carries the AHRQ citation and "computed by this project"', t.citation.startsWith('Source: Agency for Healthcare Research and Quality, Medical Expenditure Panel Survey (MEPS)') && t.citation.endsWith('Estimates computed by this project from MEPS public-use data.'));
  checkTrue('records file ids, the hand-download date and the population', t.fileIds.join(',') === 'h256,h254a,h254d,h254e,h254f,h254g' && t.downloadedOn === '2026-12-01' && /INSURC24 = 1/.test(t.population));
  checkTrue('minimum bin size is at least 11', t.minBinSize >= 11);
  checkTrue('every category maps to a known rule', Object.keys(t.categories).every((c) => (PROFILE_CATEGORIES as string[]).includes(c)) && PROFILE_CATEGORIES.every((c) => c in t.categories));
  for (const band of bands) {
    const rows = t.bands[band];
    const meta = t.checks[band];
    checkTrue(`${band}: every bin has at least ${t.minBinSize} people`, rows.every((r) => r.n >= t.minBinSize), `smallest ${Math.min(...rows.map((r) => r.n))}`);
    checkTrue(`${band}: no person identifiers or extra fields`, rows.every((r) => Object.keys(r).every((k) => ['pLo', 'pHi', 'weight', 'n', 'values', 'hospitalStay'].includes(k))));
    checkTrue(`${band}: values are [events, dollars] or [stays, dollars, nights]`, rows.every((r) => Object.entries(r.values).every(([c, v]) => (PROFILE_CATEGORIES as string[]).includes(c) && Array.isArray(v) && (v.length === 2 || ((c === 'inpatient' || c === 'delivery') && v.length === 3)) && v.every((x) => Number.isFinite(x) && x >= 0))));
    checkTrue(`${band}: percentile ranges cover 0 to 1`, rows[0].pLo === 0 && Math.max(...rows.map((r) => r.pHi)) === 1 && rows.every((r) => r.pHi > r.pLo && r.pLo >= 0 && r.pHi <= 1));
    checkTrue(`${band}: metadata records respondents, bins, smallest bin, mean and zero share`, meta.bins === rows.length && meta.smallestBin === Math.min(...rows.map((r) => r.n)) && meta.smallestBin >= t.minBinSize && meta.meanTotal > 0 && meta.zeroSpendingShare >= 0 && meta.zeroSpendingShare < 1);
    if (band !== '0-1') checkTrue(`${band}: at least 300 respondents and 12 bins (the band rule)`, meta.people >= 300 && meta.bins >= 12);
    checkTrue(`${band}: hospital-stay bins sit in the top fifth`, rows.filter((r) => r.hospitalStay !== undefined).every((r) => r.pLo >= 0.8) && meta.hospitalStayBins === rows.filter((r) => r.hospitalStay === true).length);
    const W = rows.reduce((s, r) => s + r.weight, 0);
    check(`${band}: bin weights add up to the band's population`, W, meta.population, rows.length);
    checkTrue(`${band}: people in bins add up to people surveyed`, rows.reduce((s, r) => s + r.n, 0) === meta.people);
    const total = rows.reduce((s, r) => s + r.weight * Object.values(r.values).reduce((a, v) => a + v[1], 0), 0) / W;
    check(`${band}: weighted mean total reproduces the person-level mean`, total, meta.meanTotal, Math.max(1, meta.meanTotal * 0.005));
    let worst = 0;
    for (const c of PROFILE_CATEGORIES) {
      const amt = rows.reduce((s, r) => s + r.weight * (r.values[c]?.[1] ?? 0), 0) / W;
      const n = rows.reduce((s, r) => s + r.weight * (r.values[c]?.[0] ?? 0), 0) / W;
      const [mn, ma] = meta.means[c];
      if (Math.abs(amt - ma) > Math.max(1, ma * 0.005) || Math.abs(n - mn) > Math.max(0.002, mn * 0.005)) worst++;
    }
    checkTrue(`${band}: weighted mean of every category reproduces the person-level mean`, worst === 0, `${worst} categories off`);
    if (meta.zeroSpendingBin) checkTrue(`${band}: a bin for people with no spending, with its weight`, Object.keys(rows[0].values).length === 0 && Math.abs(rows[0].pHi - meta.zeroBinShare) < 1e-4 && meta.zeroBinShare <= meta.zeroSpendingShare + 1e-9);
  }
  for (const b of t.ageBands.filter((x) => x.group === 'adult')) {
    checkTrue(`${b.key}: upper bins keep people with and without a hospital stay apart (the band rule for adults)`, t.bands[b.key].some((r) => r.hospitalStay === true) && t.bands[b.key].some((r) => r.hospitalStay === false));
  }
  const adultMeans = t.ageBands.filter((x) => x.group === 'adult').map((b) => t.checks[b.key].meanTotal);
  checkTrue('mean spending rises across the adult bands (2024 data)', adultMeans.every((m, i) => i === 0 || m > adultMeans[i - 1]), adultMeans.join(', '));
  checkTrue('the share with no spending falls across the adult bands (2024 data)', t.ageBands.filter((x) => x.group === 'adult').map((b) => t.checks[b.key].zeroSpendingShare).every((z, i, a) => i === 0 || z < a[i - 1]));
  checkTrue('prescription cost bands documented as cost bands, not tiers', t.rxCostBands.lowMax > 0 && t.rxCostBands.middleMax > t.rxCostBands.lowMax && /not formulary tiers/.test(t.rxCostBands.note));
}

// ---------------------------------------------------------------------------
section('Bills path: hand-derived');
// ---------------------------------------------------------------------------
{
  const epo = fixturePlans.epo;
  // EPO, employee: 2 PCP visits ($300) at $30 copay = 60; preventive ($400) no charge; lab ($200) is
  // "no charge after deductible" -> the full $200 counts to the $600 deductible. Total 260.
  let r = calculatePlanCostFromBills(epo, one([
    { service: 'pcp', quantity: 2, allowedTotal: 300 },
    { service: 'preventive', quantity: 1, allowedTotal: 400 },
    { service: 'labXray', quantity: 1, allowedTotal: 200 },
  ]), opts('employee'));
  check('EPO: copays + preventive + lab toward the deductible', r.totalOutOfPocket, 260);
  check('EPO: deductible paid = the lab bill', r.deductiblePaid, 200);
  checkTrue('EPO: preventive line says no charge', r.people[0].items.some((it) => it.label === 'Preventive care' && it.cost === 0 && /No charge/.test(it.rule)));

  // Fractional stay: 0.5 stays, 1.5 nights, $10,000 -> 3 days per stay (1.5 / 0.5), unit price
  // $20,000. Per-year day limit: 0.5 x 3 = 1.5 days x $400 = 600 (facility part 0.5 x 15,000 =
  // 7,500 caps nothing). Doctor share 25% of 10,000 = 2,500 subject to the deductible -> 600.
  // Total 1,200.
  r = calculatePlanCostFromBills(epo, one([{ service: 'inpatient', quantity: 0.5, allowedTotal: 10000, nights: 1.5 }]), opts('employee'));
  check('EPO: half a 3-night stay pays half its day copays plus the deductible', r.totalOutOfPocket, 1200);
  // Whole stay: 3 days x 400 = 1,200 + 600 deductible = 1,800.
  r = calculatePlanCostFromBills(epo, one([{ service: 'inpatient', quantity: 1, allowedTotal: 20000, nights: 3 }]), opts('employee'));
  check('EPO: a whole 3-night stay', r.totalOutOfPocket, 1800);
  // 0.2 stays with no nights count as 1 day each: 0.2 x 400 = 80; doctor share 0.25 x 1,000 = 250
  // to the deductible. Total 330.
  r = calculatePlanCostFromBills(epo, one([{ service: 'inpatient', quantity: 0.2, allowedTotal: 1000, nights: 0 }]), opts('employee'));
  check('EPO: 0-night stays count as one day', r.totalOutOfPocket, 330);
  // Per-year day cap across two stay bills: 1 stay x 3 nights (3 days, 1,200) then 1 stay x 2 nights:
  // only 4 days in the year are charged, so the second stay pays 1 day (400). Doctor shares
  // 0.25 x (12,000 + 4,000) = 4,000 -> 600. Total 1,200 + 400 + 600 = 2,200.
  r = calculatePlanCostFromBills(epo, one([
    { service: 'inpatient', quantity: 1, allowedTotal: 12000, nights: 3 },
    { service: 'inpatient', quantity: 1, allowedTotal: 4000, nights: 2, category: 'maternity' },
  ]), opts('employee'));
  check('EPO: the 4-day yearly cap is shared by every stay bill', r.totalOutOfPocket, 2200);

  // HSA Saver family, embedded: A has a $40,000 stay -> deductible 3,000 + 10% of 37,000 = 6,700,
  // capped at the $6,400 individual max. B has 3 PCP visits ($600), all to the deductible.
  // Family deductible 3,000 + 600 = 3,600 <= 6,000. Total 7,000.
  r = calculatePlanCostFromBills(fixturePlans.hsa, [
    { name: 'A', bills: [{ service: 'inpatient', quantity: 1, allowedTotal: 40000, nights: 4 }] },
    { name: 'B', bills: [{ service: 'pcp', quantity: 3, allowedTotal: 600 }] },
  ], opts('employeeSpouse'));
  check('HSA Saver family: individual cap and embedded deductible', r.totalOutOfPocket, 7000);
  check('HSA Saver family: deductible paid', r.deductiblePaid, 3600);
  check('HSA Saver family: net cost = premiums + OOP - employer HSA', r.netCost, 150 * 26 + 7000 - 1200);

  // Choice PPO ER: 2 visits, $5,000 -> $2,500 each: 200 + 15% x 2,300 = 545 each = 1,090.
  r = calculatePlanCostFromBills(fixturePlans.choicePpo, one([{ service: 'emergencyRoom', quantity: 2, allowedTotal: 5000 }]), opts('employee'));
  check('Choice PPO: ER copay plus coinsurance per visit', r.totalOutOfPocket, 1090);
  // Tier 1: 2 specialist visits at $25 = 50.
  r = calculatePlanCostFromBills(fixturePlans.choicePpo, one([{ service: 'specialist', quantity: 2, allowedTotal: 500 }]), opts('employee', { tier1Providers: true }));
  check('Choice PPO: Tier 1 specialist copay', r.totalOutOfPocket, 50);
  // Fractional visits: 0.4 specialist visits ($100) at $45 copay = 18.
  r = calculatePlanCostFromBills(fixturePlans.choicePpo, one([{ service: 'specialist', quantity: 0.4, allowedTotal: 100 }]), opts('employee'));
  check('Choice PPO: 0.4 of a visit pays 0.4 of a copay', r.totalOutOfPocket, 18);

  // EPO generic fills: 12 retail fills ($240) at min($5, $20) = 60; by mail: 4 fills of $60 at $10 = 40.
  r = calculatePlanCostFromBills(epo, one([{ service: 'rxGeneric', quantity: 12, allowedTotal: 240 }]), opts('employee'));
  check('EPO: retail generic fills', r.totalOutOfPocket, 60);
  r = calculatePlanCostFromBills(epo, one([{ service: 'rxGeneric', quantity: 12, allowedTotal: 240 }]), opts('employee', { mailOrder: true }));
  check('EPO: the same fills by 90-day mail order', r.totalOutOfPocket, 40);

  // Same care through both paths gives the same answer.
  const P = { pcp: 150, specialist: 250, telehealth: 80, urgentCare: 200, emergencyRoom: 2500, inpatientPerDay: 4000, outpatientSurgery: 8000, mentalHealth: 150, physicalTherapy: 120, chiroAcupuncture: 75, labXray: 100, echo: 1200, imaging: 1500, rxGeneric: 20, rxPreferred: 300, rxNonPreferred: 450, rxSpecialty: 5000, delivery: 10000 } as PriceAssumptions;
  const usage = { ...emptyUsage(), pcpVisits: 3, specialistVisits: 2, emergencyRoomVisits: 1, hospitalStays: 1, hospitalDaysPerStay: 3, labXrayCount: 4, imagingCount: 1, genericRxPerMonth: 1, specialtyRxPerMonth: 1 };
  const bills: Bill[] = [
    { service: 'pcp', quantity: 3, allowedTotal: 450 },
    { service: 'specialist', quantity: 2, allowedTotal: 500 },
    { service: 'emergencyRoom', quantity: 1, allowedTotal: 2500 },
    { service: 'inpatient', quantity: 1, allowedTotal: 12000, nights: 3 },
    { service: 'labXray', quantity: 4, allowedTotal: 400 },
    { service: 'imaging', quantity: 1, allowedTotal: 1500 },
    { service: 'rxGeneric', quantity: 12, allowedTotal: 240 },
    { service: 'rxSpecialty', quantity: 12, allowedTotal: 60000 },
  ];
  for (const key of fixtureOrder) {
    const a = calculatePlanCost(fixturePlans[key], [{ name: 'P1', usage }], P, opts('employee'));
    const b = calculatePlanCostFromBills(fixturePlans[key], one(bills), opts('employee'));
    check(`${key}: bills path equals the usage path for the same care`, b.totalOutOfPocket, a.totalOutOfPocket);
  }
}

// ---------------------------------------------------------------------------
section('Bills path: invariants (random sweep)');
// ---------------------------------------------------------------------------
{
  let seed = 424242;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const services = ['preventive', 'pcp', 'specialist', 'telehealth', 'urgentCare', 'emergencyRoom', 'inpatient', 'outpatientSurgery', 'mentalHealth', 'physicalTherapy', 'chiroAcupuncture', 'labXray', 'echo', 'imaging', 'rxGeneric', 'rxPreferred', 'rxNonPreferred', 'rxSpecialty'] as const;
  const randomBill = (): Bill => {
    const service = services[Math.floor(rand() * services.length)];
    const quantity = rand() < 0.3 ? Math.round(rand() * 1000) / 1000 : Math.round(rand() * 20 * 100) / 100;
    const unit = service === 'inpatient' ? 5000 + rand() * 40000 : service === 'rxSpecialty' ? 500 + rand() * 8000 : 20 + rand() * 900;
    const b: Bill = { service, quantity, allowedTotal: Math.round(quantity * unit), category: service === 'inpatient' && rand() < 0.3 ? 'maternity' : undefined };
    if (service === 'inpatient') b.nights = Math.round(quantity * rand() * 6 * 100) / 100;
    return b;
  };
  const tiers: CoverageTier[] = ['employee', 'employeeSpouse', 'employeeChildren', 'family'];
  const bad: Record<string, number> = {};
  const first: Record<string, string> = {};
  const inv = (name: string, ok: boolean, detail: () => string) => {
    bad[name] ??= 0;
    if (!ok) {
      if (bad[name] === 0) first[name] = detail();
      bad[name]++;
    }
  };
  let scenarios = 0;
  for (let iter = 0; iter < 800; iter++) {
    const tier = tiers[Math.floor(rand() * 4)];
    const n = tier === 'employee' ? 1 : tier === 'employeeSpouse' ? 2 : tier === 'employeeChildren' ? 2 + Math.floor(rand() * 2) : 3 + Math.floor(rand() * 2);
    const people: BillsPerson[] = Array.from({ length: n }, (_, i) => ({ name: `P${i + 1}`, bills: Array.from({ length: Math.floor(rand() * 8) }, randomBill) }));
    const o = opts(tier, { tier1Providers: rand() < 0.5, mailOrder: rand() < 0.5 });
    for (const key of fixtureOrder) {
      const plan: PlanDoc = key === 'hsa' && rand() < 0.5 ? { ...fixturePlans.hsa, familyAccumulation: 'aggregate' } : fixturePlans[key];
      scenarios++;
      const r = calculatePlanCostFromBills(plan, people, o);
      const ctx = () => `${key} ${tier} ${JSON.stringify(people)}`;
      const aggregate = plan.familyAccumulation === 'aggregate' && tier !== 'employee';
      const oopLimit = tier === 'employee' ? plan.oopMaxIndividual : plan.oopMaxFamily;
      const dedLimit = tier === 'employee' ? plan.deductibleIndividual : plan.deductibleFamily;
      inv('OOP never exceeds the applicable OOP max', r.totalOutOfPocket <= oopLimit + EPS, ctx);
      inv('No person exceeds the individual OOP max (embedded)', aggregate || r.people.every((p) => p.total <= plan.oopMaxIndividual + EPS), ctx);
      inv('OOP is never negative', r.totalOutOfPocket >= -EPS, ctx);
      inv('netCost = premiums + OOP - HSA', Math.abs(r.netCost - (plan.premiumPerPaycheck[tier] * FIXTURE_PAYCHECKS + r.totalOutOfPocket - plan.employerHSA[tier])) <= EPS, ctx);
      inv('bestCase <= netCost <= worstCase', r.bestCase - EPS <= r.netCost && r.netCost <= r.worstCase + EPS, ctx);
      inv('Deductible paid never exceeds the applicable deductible', r.deductiblePaid <= dedLimit + EPS, ctx);
      const catSum = Object.values(r.categoryTotals).reduce((a, b) => a + b, 0);
      inv('Category totals add up to the uncapped OOP', Math.abs(catSum - r.uncappedOutOfPocket) <= 0.01, ctx);
      inv('oopMaxSavings = uncapped - total', Math.abs(r.oopMaxSavings - (r.uncappedOutOfPocket - r.totalOutOfPocket)) <= EPS, ctx);
      inv('No line item costs more than its bill', r.people.every((p) => p.items.every((it) => it.cost <= it.allowedTotal + EPS)), ctx);
      // Monotonicity: adding a bill, or more of the same care (quantity, dollars and nights scaled together).
      for (let m = 0; m < 3; m++) {
        const who = Math.floor(rand() * n);
        let more: BillsPerson[];
        const target = people[who];
        if (target.bills.length > 0 && rand() < 0.5) {
          const j = Math.floor(rand() * target.bills.length);
          const k = 1 + rand() * 2;
          more = people.map((p, i) => (i === who ? { ...p, bills: p.bills.map((b, bj) => (bj === j ? { ...b, quantity: b.quantity * k, allowedTotal: b.allowedTotal * k, ...(b.nights !== undefined ? { nights: b.nights * k } : {}) } : b)) } : p));
        } else {
          more = people.map((p, i) => (i === who ? { ...p, bills: [...p.bills, randomBill()] } : p));
        }
        const r2 = calculatePlanCostFromBills(plan, more, o);
        inv('Cost is non-decreasing as care increases', r2.totalOutOfPocket >= r.totalOutOfPocket - EPS, () => `${r.totalOutOfPocket} -> ${r2.totalOutOfPocket}: ${ctx()} more=${JSON.stringify(more)}`);
      }
    }
  }
  for (const name of Object.keys(bad)) checkTrue(name, bad[name] === 0, `${bad[name]} violation(s) in ${scenarios} scenarios; first: ${first[name]}`);
}

// ---------------------------------------------------------------------------
section('Population simulation');
// ---------------------------------------------------------------------------
const profiles = profileTableFor(2027);
const priceTable = priceTableFor(2027);
const plans = fixtureOrder.map((k) => fixturePlans[k]);
const family: PopulationPerson[] = [
  { id: 'a1', name: 'Adult 1', age: 40 },
  { id: 'a2', name: 'Adult 2', age: 38 },
  { id: 'c1', name: 'Child 1', age: 9 },
];
const tax = { enabled: false, mode: 'manual' as const, income: 0, filingStatus: 'single' as const, state: null, federalRate: 0, stateRate: 0, payrollRate: 0, hsaContribution: 0, fsaContribution: 0, employerHsaMinPerPaycheck: { employee: 0, employeeSpouse: 0, employeeChildren: 0, family: 0 } };
const base: PopulationInput = { plans, people: family, options: opts('employeeChildren'), tax, profiles, priceTable, region: null, runs: 1500, seed: 7 };
{
  const a = simulatePopulation(base);
  const b = simulatePopulation(base);
  checkTrue('deterministic for a seed', JSON.stringify(a.stats) === JSON.stringify(b.stats) && a.cheapestBySlice.join() === b.cheapestBySlice.join());
  const c = simulatePopulation({ ...base, seed: 8 });
  checkTrue('a different seed gives different draws', JSON.stringify(a.stats) !== JSON.stringify(c.stats));
  checkTrue('win shares add up to 1', Math.abs(Object.values(a.stats).reduce((s, x) => s + x.winShare, 0) - 1) < 1e-9);
  checkTrue('p10 <= p50 <= p90 <= p99 for every plan', Object.values(a.stats).every((s) => s.p10 <= s.p50 && s.p50 <= s.p90 && s.p90 <= s.p99));
  checkTrue('curve has 50 slices and households run lightest to heaviest', a.curve.length === 50 && a.curve.every((p, i) => i === 0 || p.billed >= a.curve[i - 1].billed));
  checkTrue('examples: the typical year bills no more than the heavy year', a.examples.typical.billed <= a.examples.heavy.billed && Object.keys(a.examples.typical.plans).length === plans.length);
  checkTrue('examples carry line items per person', Object.values(a.examples.heavy.plans).every((e) => e.result.people.length === family.length));

  const reversed = simulatePopulation({ ...base, plans: [...plans].reverse() });
  checkTrue('independent of plan order', plans.every((p) => Math.abs(reversed.stats[p.id].mean - a.stats[p.id].mean) < 1e-6 && Math.abs(reversed.stats[p.id].p90 - a.stats[p.id].p90) < 1e-6));

  // Conditioning: mean cost rises with expected care, for every plan.
  const at = (care: RiskLevel) => simulatePopulation({ ...base, people: family.map((p) => ({ ...p, care })) });
  const light = at('light');
  const heavy = at('heavy');
  const veryHeavy = at('veryHeavy');
  checkTrue('heavy >= typical >= light in mean cost (every plan)', plans.every((p) => light.stats[p.id].mean <= a.stats[p.id].mean && a.stats[p.id].mean <= heavy.stats[p.id].mean));
  checkTrue('very heavy >= heavy in mean cost (every plan)', plans.every((p) => heavy.stats[p.id].mean <= veryHeavy.stats[p.id].mean));
  checkTrue('light draws only the bottom half of each band', profiles.ageBands.every((b) => bandDraw(profiles.bands[b.key], CARE_RANGE.light).index.every((i) => profiles.bands[b.key][i].pLo < 0.5)));
  checkTrue('very heavy draws only the top fifth of each band', profiles.ageBands.every((b) => bandDraw(profiles.bands[b.key], CARE_RANGE.veryHeavy).index.every((i) => profiles.bands[b.key][i].pHi > 0.8)));
  const one = bandDraw(profiles.bands['6-12'], CARE_RANGE.typical);
  checkTrue('typical draws every bin by weight', one.index.length === profiles.bands['6-12'].length && Math.abs(one.cum[one.cum.length - 1] - 1) < 1e-12);

  // Regional scaling: Midwest primary care = Midwest mean / national mean (261 / 251 in the table).
  const mw = regionalScales(priceTable, 'Midwest');
  const pcp = priceTable.measures.pcpVisit!;
  const ratio = (pcp.byRegion.Midwest as { mean: number }).mean / (pcp.national as { mean: number }).mean;
  check('Midwest primary care scale = regional mean / national mean', mw.pcp.factor, ratio, 1e-12);
  checkTrue('categories without a regional measure stay national', mw.rxGenericLike.factor === 1 && mw.rxGenericLike.source === 'national' && mw.tests.factor === 1);
  const nat = regionalScales(priceTable, null);
  checkTrue('no state: every category national', PROFILE_CATEGORIES.every((c) => nat[c].factor === 1 && nat[c].source === 'national'));
  const bin = profiles.bands['30-44'][profiles.bands['30-44'].length - 1];
  const scaled = binBills(bin, mw).find((b) => b.label === 'Primary care visits');
  checkTrue('a bin’s primary care dollars scale by the regional factor', !bin.values.pcp || Math.abs((scaled?.allowedTotal ?? 0) - bin.values.pcp[1] * ratio) < 1e-9);
  const mwRun = simulatePopulation({ ...base, region: 'Midwest' });
  checkTrue('a regional run changes the household bills', mwRun.medianBilled !== a.medianBilled);

  // Network scaling: a plan whose network primary-care price is twice the survey's national median.
  const book = priceTable.measures.pcpVisit!.national as { median: number };
  const withNet: PlanDoc = { ...fixturePlans.hsa, networkPrices: { values: { pcp: book.median * 2 }, source: { provider: 'ratecommons', baseUrl: 'https://example.invalid', payer: 'x', product: 'y', state: 'IL', setting: 'independent', fetchedAt: '2026-01-01T00:00:00Z' }, details: {} } };
  const ps = planScales(withNet, priceTable, mw);
  check('network scale = network price / survey national median', ps.pcp.factor, 2, 1e-12);
  checkTrue('network replaces the regional factor for that category only', ps.pcp.source === 'network' && ps.specialist.source === mw.specialist.source && ps.specialist.factor === mw.specialist.factor);
  const netRun = simulatePopulation({ ...base, plans: [withNet, fixturePlans.choicePpo], region: 'Midwest' });
  const plain = simulatePopulation({ ...base, plans: [fixturePlans.hsa, fixturePlans.choicePpo], region: 'Midwest' });
  checkTrue('a higher network price raises that plan’s mean and leaves the other plan alone', netRun.stats[withNet.id].mean > plain.stats[withNet.id].mean && Math.abs(netRun.stats.choicePpo.mean - plain.stats.choicePpo.mean) < 1e-9);
  checkTrue('network-priced lines are marked "network"', Object.values(netRun.examples.heavy.plans[withNet.id].result.people).some((p) => p.items.some((it) => it.priceSource === 'network')) || netRun.examples.heavy.plans[withNet.id].result.people.every((p) => p.items.every((it) => it.label !== 'Primary care visits')));
  checkTrue('scaling records which categories used network prices', netRun.scaling.networkCategories[withNet.id].join() === 'pcp' && netRun.scaling.networkCategories.choicePpo.length === 0);

  // Workspace entry point: the sample in population mode.
  const ws = getSampleWorkspace();
  const pop = simulateWorkspacePopulation(ws, 500);
  checkTrue('sample workspace runs with every plan', ws.planSet.plans.every((p) => pop.stats[p.id]) && pop.runs === 500);
}

// ---------------------------------------------------------------------------
section('Ages: band lookup and cost by age');
// ---------------------------------------------------------------------------
{
  const key = (age: number) => profileBandForAge(profiles, age).key;
  const edges: [number, string][] = [[0, '0-1'], [1, '0-1'], [2, '2-5'], [5, '2-5'], [6, '6-12'], [12, '6-12'], [13, '13-17'], [17, '13-17'], [18, '18-29'], [29, '18-29'], [30, '30-44'], [44, '30-44'], [45, '45-54'], [54, '45-54'], [55, '55-64'], [64, '55-64'], [65, '55-64'], [90, '55-64'], [120, '55-64']];
  checkTrue('band lookup at the edges (1/2, 5/6, 12/13, 17/18, 29/30, 44/45, 54/55, 64/65, 120)', edges.every(([a, k]) => key(a) === k), edges.filter(([a, k]) => key(a) !== k).map(([a]) => `${a}->${key(a)}`).join(' '));
  checkTrue('fractional and out-of-range ages: floor, youngest for negative', key(17.9) === '13-17' && key(-3) === '0-1' && key(Number.NaN) === '0-1');
  checkTrue('65+ is beyond the survey population; 64 is not', beyondSurveyAge(profiles, 65) && !beyondSurveyAge(profiles, 64));

  // Coarse band for the detailed estimate, derived from age.
  checkTrue('coarse band from age: 1 infant, 2 child, 17 child, 18 adult, 70 adult', ageBandForAge(1) === 'infant' && ageBandForAge(2) === 'child' && ageBandForAge(17) === 'child' && ageBandForAge(18) === 'adult' && ageBandForAge(70) === 'adult');

  // Mean cost rises with the adult's age band on a fixture plan (single adult, 3,000 runs, seed 11).
  // The 2024 table's mean spending rises across all four adult bands (4,003 / 5,958 / 8,117 / 11,370).
  const single = (age: number) => simulatePopulation({ ...base, people: [{ id: 'a', name: 'A', age }], options: opts('employee'), runs: 3000, seed: 11 });
  const byAge = [25, 37, 50, 60].map(single);
  for (const plan of plans) {
    const m = byAge.map((r) => r.stats[plan.id].mean);
    checkTrue(`${plan.id}: mean yearly cost rises 25 -> 37 -> 50 -> 60`, m.every((x, i) => i === 0 || x > m[i - 1]), m.map((x) => x.toFixed(0)).join(' / '));
  }
  const billed = byAge.map((r) => r.medianBilled);
  checkTrue('median bills before insurance rise with adult age', billed.every((x, i) => i === 0 || x >= billed[i - 1]), billed.map((x) => x.toFixed(0)).join(' / '));
  checkTrue('ages in the same band give identical results', JSON.stringify(single(31).stats) === JSON.stringify(single(44).stats));
  checkTrue('65 and over use the 55-64 band', JSON.stringify(single(70).stats) === JSON.stringify(byAge[3].stats));
  checkTrue('deterministic with ages', JSON.stringify(single(60).stats) === JSON.stringify(byAge[3].stats));

  // A covered child aged 19 is drawn from the 18-29 band, like an adult of the same age.
  const famWith = (childAge: number) => simulatePopulation({ ...base, people: [{ id: 'a', name: 'A', age: 45 }, { id: 'c', name: 'C', age: childAge }], runs: 1000, seed: 3 });
  checkTrue('a covered child aged 19 uses the 18-29 band', key(19) === '18-29' && JSON.stringify(famWith(19).stats) === JSON.stringify(famWith(25).stats) && JSON.stringify(famWith(19).stats) !== JSON.stringify(famWith(15).stats));

  // Workspace entry point uses each person's age; a person with no age uses the band default.
  const ws = getSampleWorkspace();
  const young = { ...ws, household: { ...ws.household, people: ws.household.people.map((p) => (p.coveredAs === 'adult' ? { ...p, age: 28, ageBand: 'adult' as const } : p)) } };
  const old = { ...ws, household: { ...ws.household, people: ws.household.people.map((p) => (p.coveredAs === 'adult' ? { ...p, age: 58, ageBand: 'adult' as const } : p)) } };
  const ry = simulateWorkspacePopulation(young, 2000);
  const ro = simulateWorkspacePopulation(old, 2000);
  checkTrue('sample: parents aged 58 cost more than parents aged 28 on every plan', ws.planSet.plans.every((p) => ro.stats[p.id].mean > ry.stats[p.id].mean));
  const noAge = { ...ws, household: { ...ws.household, people: ws.household.people.map(({ age: _a, ...p }) => p) } };
  const forty = { ...ws, household: { ...ws.household, people: ws.household.people.map((p) => ({ ...p, age: DEFAULT_AGE[p.ageBand] })) } };
  checkTrue('a person without an age uses the band default (adult 40, child 9, infant 0)', JSON.stringify(simulateWorkspacePopulation(noAge, 300).stats) === JSON.stringify(simulateWorkspacePopulation(forty, 300).stats));
}

// ---------------------------------------------------------------------------
section('Population verdict');
// ---------------------------------------------------------------------------
{
  const vp = (id: string, mean: number, winShare: number, p90 = mean * 1.5, hsaEligible = false) => ({ id, name: id.toUpperCase(), hsaEligible, mean, p50: mean, p90, winShare });
  // One plan cheapest for everyone.
  let v = buildPopulationVerdict({ runs: 5000, plans: [vp('hdhp', 5000, 1, 7000), vp('ppo', 9000, 0, 11000)], cheapestBySlice: Array(50).fill('hdhp') });
  checkTrue('cheapest for everyone: headline', v.headline === 'HDHP is cheapest for virtually every household like yours.', v.headline);
  checkTrue('cheapest for everyone: no crossover line', v.details.length === 1 && v.details[0] === 'Its average year is about $5,000, $4,000 less than PPO.', v.details.join(' | '));
  // Crossover at the 80th percentile: the last 10 of 50 slices go to the PPO.
  const slices = [...Array(40).fill('hdhp'), ...Array(10).fill('ppo')];
  v = buildPopulationVerdict({ runs: 5000, plans: [vp('hdhp', 6000, 0.78, 12000), vp('ppo', 7500, 0.22, 9000)], cheapestBySlice: slices });
  checkTrue('crossover: headline names the share', v.headline === 'HDHP is cheapest for about 78% of households like yours.', v.headline);
  checkTrue('crossover: the top 20% sentence comes first', v.details[0] === 'PPO comes out ahead if your care lands in roughly the top 20%.', v.details.join(' | '));
  checkTrue('crossover: bad-year line when the other plan wins at the 90th percentile', v.flips.some((f) => f.startsWith('In a bad year (1 in 10), PPO would cost less')));
  checkTrue('crossoverFor finds the light end too', JSON.stringify(crossoverFor('ppo', slices)) === JSON.stringify({ planId: 'hdhp', side: 'bottom', share: 80 }));
  checkTrue('crossoverFor: none when the plan wins at both ends', crossoverFor('hdhp', ['hdhp', 'ppo', 'hdhp']) === null);
  checkTrue('roundShare: nearest 5 from 10 up, nearest 1 below', roundShare(22) === 20 && roundShare(23) === 25 && roundShare(6) === 6 && roundShare(0.4) === 1);
  // Near tie.
  v = buildPopulationVerdict({ runs: 5000, plans: [vp('a', 8000, 0.52), vp('b', 8050, 0.48)], cheapestBySlice: [...Array(25).fill('a'), ...Array(25).fill('b')] });
  checkTrue('near tie: called a tie', v.tie && v.headline === 'A and B are effectively tied for households like yours: about $8,000 and $8,050 in an average year.', v.headline);
  checkTrue('near tie: says how often each wins', v.details.some((d) => d === 'A is cheapest for about 52% of households like yours, B for about 48%.'), v.details.join(' | '));
  // The plan cheapest most often is not the cheapest on average.
  v = buildPopulationVerdict({ runs: 5000, plans: [vp('hdhp', 7000, 0.7, 15000), vp('ppo', 6500, 0.3, 8000)], cheapestBySlice: [...Array(35).fill('hdhp'), ...Array(15).fill('ppo')] });
  checkTrue('most often vs on average: both said', v.headline === 'HDHP is cheapest for about 70% of households like yours, but PPO costs less on average.', v.headline);
  // HSA flip.
  v = buildPopulationVerdict({ runs: 5000, plans: [vp('hdhp', 6000, 0.9, 8000, true), vp('ppo', 6500, 0.1, 8500)], cheapestBySlice: Array(50).fill('hdhp'), hsa: { contribution: 4000, rate: 0.3 } });
  checkTrue('HSA line kept when the numbers support it', v.flips.some((f) => /If you put less than \$2,350 a year into the HSA, PPO would come out ahead\./.test(f)), v.flips.join(' | '));
}

// ---------------------------------------------------------------------------
section('Estimate mode and migration');
// ---------------------------------------------------------------------------
{
  const sample = getSampleWorkspace();
  checkTrue('the sample loads in population mode', sample.estimateMode === 'population' && sample.schemaVersion === SCHEMA_VERSION);
  const raw = JSON.parse(JSON.stringify(sample)) as Record<string, unknown> & Workspace;
  const asV2 = (mut: (w: Workspace) => void) => {
    const w = JSON.parse(JSON.stringify(raw)) as Workspace & Record<string, unknown>;
    delete (w as Record<string, unknown>).estimateMode;
    w.schemaVersion = 2 as never;
    w.household.people.forEach((p) => (p.usage = emptyUsage()));
    mut(w);
    const res = validateWorkspace(w);
    if (!res.ok) throw new Error(res.problems.join('; '));
    return res;
  };
  checkTrue('version 2 without detailed inputs -> population', asV2(() => {}).workspace.estimateMode === 'population');
  checkTrue('expected-care level alone is not a detailed input', asV2((w) => (w.household.people[0].riskLevel = 'heavy')).workspace.estimateMode === 'population');
  const withCounts = asV2((w) => (w.household.people[0].usage.pcpVisits = 2));
  checkTrue('planned care counts -> detailed, with a warning', withCounts.workspace.estimateMode === 'detailed' && withCounts.warnings.some((x) => /opens in the detailed estimate/.test(x)));
  checkTrue('pregnancy -> detailed', asV2((w) => (w.household.people[0].usage.pregnancy = true)).workspace.estimateMode === 'detailed');
  checkTrue('care pattern -> detailed', asV2((w) => (w.household.people[0].blocks = [{ blockId: 'weekly-therapy' }])).workspace.estimateMode === 'detailed');
  checkTrue('custom risk event -> detailed', asV2((w) => (w.risks = [{ id: 'r1', personId: w.household.people[0].id, label: 'x', kind: 'chance', value: 10, usage: { pcpVisits: 1 } }])).workspace.estimateMode === 'detailed');
  checkTrue('odds override -> detailed', asV2((w) => (w.household.people[0].baselineOdds = { er: 0.2 })).workspace.estimateMode === 'detailed');
  checkTrue('price override -> detailed', asV2((w) => (w.priceBasis = { overrides: { pcp: 120 } })).workspace.estimateMode === 'detailed');
  checkTrue('anchor -> detailed', asV2((w) => (w.priceBasis = { anchorVisit: 140, overrides: {} })).workspace.estimateMode === 'detailed');
  const stated = JSON.parse(JSON.stringify(raw));
  stated.estimateMode = 'population';
  stated.household.people[0].usage.pcpVisits = 5;
  const sres = validateWorkspace(stated);
  checkTrue('a stated mode is kept even with detailed inputs', sres.ok && sres.workspace.estimateMode === 'population');
  const badMode = validateWorkspace({ ...raw, estimateMode: 'guess' });
  checkTrue('an unknown mode is a problem', !badMode.ok);
  checkTrue('detailedInputs names what it found', detailedInputs({ household: withCounts.workspace.household, risks: [], priceBasis: { overrides: { pcp: 1 } } }).join(', ') === 'planned visits or prescriptions, prices you entered');
  checkTrue('hasDetailedInputs / migratedEstimateMode agree', hasDetailedInputs(withCounts.workspace) && migratedEstimateMode(undefined, withCounts.workspace) === 'detailed' && migratedEstimateMode('population', withCounts.workspace) === 'population');
  const conv = asV2((w) => (w.household.people[0].baselineOdds = { hospital: 5 }));
  checkTrue('an old hospital-stay override (5% chance) becomes 0.05 stays a year, with a warning', conv.workspace.household.people[0].baselineOdds?.hospital === 0.05 && conv.warnings.some((x) => /stays per year/.test(x)));
  checkTrue('very heavy is a readable expected-care level', validateWorkspace({ ...raw, household: { ...raw.household, people: raw.household.people.map((p, i) => (i === 0 ? { ...p, riskLevel: 'veryHeavy' } : p)) } }).ok);
}

section('About this estimate: population lines');
{
  const base0 = () => ({ dataYear: 2024, planYear: 2027, region: null, regionalCategories: 0, unusualCare: [], people: 1, networkPlans: [], minBinSize: 11, bands: [], persons: [], citation: 'c' });
  const lines = populationText({ dataYear: 2024, planYear: 2027, region: 'Midwest', regionalCategories: 9, unusualCare: [{ name: 'Adult 1', words: 'much more' }], people: 3, networkPlans: [], minBinSize: 11, bands: [{ label: 'under 2', group: 'infant', people: 146, meanTotal: 2778 }, { label: '2 to 17', group: 'child', people: 1777, meanTotal: 2648 }, { label: '18 to 29', group: 'adult', people: 1280, meanTotal: 4003 }, { label: '55 to 64', group: 'adult', people: 1790, meanTotal: 11370 }], persons: [{ name: 'Adult 1', age: 67, band: '55 to 64', beyond: true }, { name: 'Adult 2', age: 28, band: '18 to 29', beyond: false }, { name: 'Child 1', age: 1, band: 'under 2', beyond: false }], citation: 'Invented citation.' });
  checkTrue('says it replays real people’s years from the 2024 survey of privately insured people under 65', /replays real people’s years/.test(lines[0]) && /2024 Medical Expenditure Panel Survey/.test(lines[0]) && /privately insured people under 65/.test(lines[0]));
  checkTrue('explains the expected-care control and who uses it', lines.some((l) => /heaviest fifth/.test(l) && /Adult 1 \(much more\)/.test(l)));
  checkTrue('says family members are drawn independently', lines.some((l) => /drawn independently/.test(l)));
  checkTrue('states the bin-averaging limitation', lines.some((l) => /bins of at least 11/.test(l) && /fraction of a hospital stay/.test(l)));
  checkTrue('states 2024 dollars and the region', lines.some((l) => /in 2024 dollars/.test(l) && /Midwest price levels/.test(l)));
  checkTrue('flags infants and what is not included, ends with the citation', lines.some((l) => /Only 146 infants/.test(l)) && lines.some((l) => l.startsWith('Not included: dental')) && lines[lines.length - 1] === 'Invented citation.');
  const single = populationText({ dataYear: 2024, planYear: 2027, region: null, regionalCategories: 0, unusualCare: [], people: 1, networkPlans: ['Plan A'], minBinSize: 11, bands: [{ label: 'under 2', group: 'infant', people: 146, meanTotal: 2778 }, { label: '2 to 17', group: 'child', people: 1777, meanTotal: 2648 }, { label: '18 to 29', group: 'adult', people: 1280, meanTotal: 4003 }, { label: '55 to 64', group: 'adult', people: 1790, meanTotal: 11370 }], persons: [{ name: 'Solo', age: 30, band: '18 to 29', beyond: false }], citation: 'c' });
  checkTrue('names every age group and says ages matter because spending rises with age', /same age group \(under 2, 2 to 17, 18 to 29 or 55 to 64\)/.test(lines[0]) && lines.some((l) => /Ages matter because health spending rises with age/.test(l) && /about \$4,000 for people 18 to 29 and about \$11,400 for people 55 to 64/.test(l)));
  checkTrue('lists the age group used for each person', lines.some((l) => /Age groups used: Adult 1 \(67\): 55 to 64; Adult 2 \(28\): 18 to 29; Child 1 \(1\): under 2\./.test(l)));
  checkTrue('65 and over: says the survey covers under-65s and the oldest group is used', lines.some((l) => /under 65 with employer coverage, so Adult 1 is drawn from the 55 to 64 group/.test(l)));
  checkTrue('thin bands are flagged only when someone is drawn from them', !single.some((l) => /Only \d+/.test(l)) && populationText({ ...base0(), persons: [{ name: 'K', age: 3, band: '2 to 5', beyond: false }], bands: [{ label: '2 to 5', group: 'child', people: 394, meanTotal: 2257 }] }).some((l) => /Only 394 people aged 2 to 5/.test(l)));
  checkTrue('one person: no independence line; national prices; network plans named', !single.some((l) => /independently/.test(l)) && single.some((l) => /National prices/.test(l) && /Plan A uses looked-up network prices/.test(l)));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);

// Keep the unused-import checker quiet for types only used in annotations.
export type _Unused = ProfileCategory;
