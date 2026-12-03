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
import { NEWBORN_DEFAULTS, emptyUsage } from '../../lib/defaults';
import { DEFAULT_AGE, ageBandForAge } from '../../lib/household';
import { detailedFlagFrom, detailedEstimateAvailable, detailedInputs, hasDetailedInputs, migratedEstimateMode, setDetailedEstimateAvailable } from '../../lib/estimateMode';
import { workspaceReducer } from '../../lib/workspaceStore';
import { hsaChoiceEffects } from '../../lib/comparison';
import { CARE_RANGE, CATEGORY_RULES, PROFILE_CATEGORIES, bandDraw, beyondSurveyAge, binBills, binMeanBills, cholesky, newbornPrices, copulaFactor, copulaMatrix, copulaRho, familyPositions, normalCdf, optionalCategories, pickBin, planScales, profileBandForAge, regionalScales, simulatePopulation, simulateWorkspacePopulation, spendingOrder, tableCorrelation, trendScales } from '../../lib/populationSim';
import { TREND_CATEGORY_OF_PRICE, TREND_CATEGORY_OF_PROFILE, profileTrendFactors, trendFactor, trendFactorFrom, trendSummary } from '../../lib/trend';
import { TREND_TABLES, trendTableFor } from '../../data/trend';
import { priceBook, resolvePrices } from '../../lib/priceBasis';
import { fixturePriceTable } from '../fixtures/survey-fixture';
import type { PopulationInput, PopulationPerson } from '../../lib/populationSim';
import { getSampleWorkspace } from '../../lib/sampleData';
import type { CoverageTier, PlanDoc, PriceAssumptions, RiskLevel, Workspace } from '../../lib/schema';
import { SCHEMA_VERSION } from '../../lib/schema';
import type { ProfileBand, ProfileBaseCategory, ProfileCategory } from '../../lib/surveyTables';
const BASE_CATEGORIES = PROFILE_CATEGORIES.filter((c) => !c.endsWith('Listed')) as ProfileBaseCategory[];
import { validateWorkspace } from '../../lib/validate';
import { buildPopulationVerdict, crossoverFor, crossoversFor, roundShare } from '../../lib/verdict';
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
    checkTrue(`${band}: values are [share, items], items [events, dollars] or [stays, dollars, nights]`, rows.every((r) => Object.entries(r.values).every(([c, v]) => (PROFILE_CATEGORIES as string[]).includes(c) && Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && v[0] > 0 && v[0] <= 1 && Array.isArray(v[1]) && v[1].length > 0 && v[1].every((it) => (it.length === 2 || ((c === 'inpatient' || c === 'delivery') && it.length === 3)) && it.every((x) => Number.isFinite(x) && x >= 0)))));
    checkTrue(`${band}: percentile ranges cover 0 to 1`, rows[0].pLo === 0 && Math.max(...rows.map((r) => r.pHi)) === 1 && rows.every((r) => r.pHi > r.pLo && r.pLo >= 0 && r.pHi <= 1));
    checkTrue(`${band}: metadata records respondents, bins, smallest bin, mean and zero share`, meta.bins === rows.length && meta.smallestBin === Math.min(...rows.map((r) => r.n)) && meta.smallestBin >= t.minBinSize && meta.meanTotal > 0 && meta.zeroSpendingShare >= 0 && meta.zeroSpendingShare < 1);
    if (band !== '0-1') checkTrue(`${band}: at least 300 respondents and 12 bins (the band rule)`, meta.people >= 300 && meta.bins >= 12);
    checkTrue(`${band}: hospital-stay bins sit in the top fifth`, rows.filter((r) => r.hospitalStay !== undefined).every((r) => r.pLo >= 0.8) && meta.hospitalStayBins === rows.filter((r) => r.hospitalStay === true).length);
    const W = rows.reduce((s, r) => s + r.weight, 0);
    check(`${band}: bin weights add up to the band's population`, W, meta.population, rows.length);
    checkTrue(`${band}: people in bins add up to people surveyed`, rows.reduce((s, r) => s + r.n, 0) === meta.people);
    // Mean per person of a bin = share x the items' sum (the presence draw reproduces it); listed
    // preventive fills fold into their cost band for the person-level means.
    const flat = (r: (typeof rows)[number], c: ProfileBaseCategory, k: 0 | 1) =>
      [c, `${c}Listed`].reduce((a, cc) => {
        const v = r.values[cc as ProfileCategory];
        return a + (v ? v[0] * v[1].reduce((x, it) => x + it[k], 0) : 0);
      }, 0);
    const total = rows.reduce((s, r) => s + r.weight * Object.values(r.values).reduce((a, v) => a + v[0] * v[1].reduce((x, it) => x + it[1], 0), 0), 0) / W;
    check(`${band}: weighted mean total reproduces the person-level mean`, total, meta.meanTotal, Math.max(1, meta.meanTotal * 0.005));
    let worst = 0;
    for (const c of BASE_CATEGORIES) {
      const amt = rows.reduce((s, r) => s + r.weight * flat(r, c, 1), 0) / W;
      const n = rows.reduce((s, r) => s + r.weight * flat(r, c, 0), 0) / W;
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
      const variant = key === 'hsa' ? rand() : 1;
      // HSA plan: embedded, aggregate, or a wide aggregate plan (family max 30000) where the ACA per-person cap binds.
      const plan: PlanDoc = variant < 0.25 ? { ...fixturePlans.hsa, familyAccumulation: 'aggregate' } : variant < 0.5 ? { ...fixturePlans.hsa, familyAccumulation: 'aggregate', oopMaxIndividual: 15000, oopMaxFamily: 30000 } : fixturePlans[key];
      scenarios++;
      const r = calculatePlanCostFromBills(plan, people, o);
      const ctx = () => `${key} ${tier} ${JSON.stringify(people)}`;
      const aggregate = plan.familyAccumulation === 'aggregate' && tier !== 'employee';
      const oopLimit = tier === 'employee' ? plan.oopMaxIndividual : plan.oopMaxFamily;
      const dedLimit = tier === 'employee' ? plan.deductibleIndividual : plan.deductibleFamily;
      inv('OOP never exceeds the applicable OOP max', r.totalOutOfPocket <= oopLimit + EPS, ctx);
      inv('No person exceeds the individual OOP max (embedded)', aggregate || r.people.every((p) => p.total <= plan.oopMaxIndividual + EPS), ctx);
      inv('No person exceeds the ACA self-only limit (12000) on a multi-person tier', tier === 'employee' || r.people.every((p) => p.total <= 12000 + EPS), ctx);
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
  checkTrue('examples: the typical year bills no more than the heavy year', a.exampleYears.middle.billed <= a.exampleYears.heavy.billed && Object.keys(a.exampleYears.middle.plans).length === plans.length);
  checkTrue('examples carry line items per person', Object.values(a.exampleYears.heavy.plans).every((e) => e.result.people.length === family.length));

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
  checkTrue('a bin’s primary care dollars scale by the regional factor', !bin.values.pcp || Math.abs((scaled?.allowedTotal ?? 0) - bin.values.pcp[1][0][1] * ratio) < 1e-9);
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
  checkTrue('network-priced lines are marked "network"', Object.values(netRun.exampleYears.heavy.plans[withNet.id].result.people).some((p) => p.items.some((it) => it.priceSource === 'network')) || netRun.exampleYears.heavy.plans[withNet.id].result.people.every((p) => p.items.every((it) => it.label !== 'Primary care visits')));
  checkTrue('scaling records which categories used network prices', netRun.scaling.networkCategories[withNet.id].join() === 'pcp' && netRun.scaling.networkCategories.choicePpo.length === 0);

  // Workspace entry point: the sample in population mode.
  const ws = getSampleWorkspace();
  const pop = simulateWorkspacePopulation(ws, 500);
  checkTrue('sample workspace runs with every plan', ws.planSet.plans.every((p) => pop.stats[p.id]) && pop.runs === 500);
}

// ---------------------------------------------------------------------------
section('Trend from the survey year to the plan year (lib/trend.ts, data/trend/2026.json)');
// ---------------------------------------------------------------------------
{
  // Per-enrollee levels from data/trend/2026.json (spending / enrollment, dollars):
  //   hospital 2024 2608.03, 2027 3142.92, 2034 (last projected) 4136.81
  //   3142.92 / 2608.03 = 1.205093...; 4136.81 / 2608.03 = 1.586182...
  const h = trendFactor('hospital', 2024, 2027, 'perEnrollee');
  check('hospital per enrollee 2024 -> 2027 = 3142.92 / 2608.03', h.factor, 3142.92 / 2608.03, 1e-12);
  check('... about 1.2051', h.factor, 1.2051, 1e-4);
  checkTrue('... used 2027, a projection, not held, release 2026', h.usedYear === 2027 && h.projected && !h.heldAtLastYear && h.release === '2026');
  // Drugs: 1007.03 / 803.08 = 1.253960...
  check('prescription drugs per enrollee 2024 -> 2027 = 1007.03 / 803.08', trendFactor('prescriptionDrugs', 2024, 2027).factor, 1007.03 / 803.08, 1e-12);
  // Overall (sum of the four groups): 7239.93 / 6035.46 = 1.199566 -> "about +20%"
  check('overall per enrollee 2024 -> 2027 = 7239.93 / 6035.46', trendFactor('overall', 2024, 2027).factor, 7239.93 / 6035.46, 1e-12);
  // Price index (Table 18): physician and clinical 2024 108.0, 2027 112.9 -> 1.045370...
  check('physician/clinical price index 2024 -> 2027 = 112.9 / 108.0', trendFactor('physicianClinical', 2024, 2027, 'price').factor, 112.9 / 108.0, 1e-12);
  // Overall price (personal health care): 125.1 / 116.0 = 1.078448...
  check('overall price index 2024 -> 2027 = 125.1 / 116.0', trendSummary(2024, 2027, 'price').factor, 125.1 / 116.0, 1e-12);
  const same = trendFactor('hospital', 2024, 2024);
  checkTrue('plan year = survey year: factor 1, not projected', same.factor === 1 && same.usedYear === 2024 && !same.projected && !same.heldAtLastYear);
  checkTrue('plan year before the survey year: factor 1 (never deflated)', trendFactor('hospital', 2024, 2020).factor === 1 && trendFactor('prescriptionDrugs', 2024, 2019, 'price').factor === 1);
  const held = trendFactor('hospital', 2024, 2040);
  check('after the last projected year: held at 2034 = 4136.81 / 2608.03', held.factor, 4136.81 / 2608.03, 1e-12);
  checkTrue('... flagged held, used 2034', held.heldAtLastYear && held.usedYear === 2034 && held.projected);
  checkTrue('a survey year the table lacks gives 1', trendFactorFrom(TREND_TABLES[2026], 'hospital', 2010, 2027).factor === 1);
  // The table's own stated factors match those recomputed from its levels (full check in tests/data/run.ts).
  const t = TREND_TABLES[2026];
  checkTrue('stated factorsFromBaseYear match the level ratios', (Object.keys(t.factorsFromBaseYear.factors) as (keyof typeof t.factorsFromBaseYear.factors)[]).every((c) => Object.entries(t.factorsFromBaseYear.factors[c]).every(([y, f]) => Math.abs(f - t.perEnrollee[c][y] / t.perEnrollee[c]['2024']) < 6e-5)));
  checkTrue('registry: exact release, later plan year uses the latest earlier, earlier uses the earliest', trendTableFor(2026) === t && trendTableFor(2031) === t && trendTableFor(2020) === t);
  checkTrue('mapping: every profile category and price key has a CMS group', PROFILE_CATEGORIES.every((c) => !!TREND_CATEGORY_OF_PROFILE[c]) && Object.keys(TREND_CATEGORY_OF_PRICE).length === 18);

  // Population estimate. The same capped options for both runs, so only the trend differs.
  const capped = opts('employeeChildren', { perPersonOopLimit: 12000 });
  const before = simulatePopulation({ ...base, options: capped });
  const at2024 = simulatePopulation({ ...base, options: capped, planYear: 2024 });
  checkTrue('plan year = survey year (2024): identical to the untrended estimate', JSON.stringify(before.stats) === JSON.stringify(at2024.stats) && before.medianBilled === at2024.medianBilled && at2024.trend?.factor === 1);
  const at2027 = simulatePopulation({ ...base, options: capped, planYear: 2027 });
  checkTrue('plan year 2027: household bills grow by between the smallest and largest group factor', at2027.medianBilled > before.medianBilled * 1.14 && at2027.medianBilled < before.medianBilled * 1.26);
  check('scaling.trend per category: hospital stays = hospital factor', at2027.scaling.trend.inpatient, 3142.92 / 2608.03, 1e-12);
  check('scaling.trend: therapy = other professional factor 307.40 / 267.38', at2027.scaling.trend.physicalTherapy, 307.4 / 267.38, 1e-12);
  checkTrue('scaling.regional keeps the untrended regional factors', PROFILE_CATEGORIES.every((c) => at2027.scaling.regional[c].factor === 1));
  checkTrue('every plan costs at least as much at 2027 prices (mean)', plans.every((p) => at2027.stats[p.id].mean >= before.stats[p.id].mean - 1e-9));
  checkTrue('no plan year: no trend summary, all factors 1', before.trend === null && PROFILE_CATEGORIES.every((c) => before.scaling.trend[c] === 1));

  // A bin's bills: a category without a network price grows by regional x trend; a network-priced
  // category is network price / untrended survey median, whatever the plan year.
  const factors = profileTrendFactors(profiles.dataYear, 2027);
  const mwT = trendScales(regionalScales(priceTable, 'Midwest'), factors);
  const median = (priceTable.measures.pcpVisit!.national as { median: number }).median;
  const net: PlanDoc = { ...fixturePlans.hsa, networkPrices: { values: { pcp: median * 2 }, source: { provider: 'ratecommons', baseUrl: 'https://example.invalid', payer: 'x', product: 'y', state: 'IL', setting: 'independent', fetchedAt: '2026-01-01T00:00:00Z' }, details: {} } };
  const psT = planScales(net, priceTable, mwT);
  check('network-priced category: scale stays network / survey median = 2 with trend', psT.pcp.factor, 2, 1e-12);
  const mwPlain = regionalScales(priceTable, 'Midwest');
  check('other categories: regional x trend (specialist)', psT.specialist.factor, mwPlain.specialist.factor * factors.specialist, 1e-12);
  const heavyBin = profiles.bands['30-44'][profiles.bands['30-44'].length - 1];
  const pcpBill = (scales: typeof psT) => binBills(heavyBin, scales).find((b) => b.label === 'Primary care visits')?.allowedTotal ?? 0;
  checkTrue('a network-priced bill is the same with and without trend', pcpBill(psT) === pcpBill(planScales(net, priceTable, mwPlain)));
  const netNow = simulatePopulation({ ...base, plans: [net], options: capped, planYear: 2024 });
  const netLater = simulatePopulation({ ...base, plans: [net], options: capped, planYear: 2027 });
  const pcpLines = (r: typeof netNow) => r.exampleYears.heavy.plans[net.id].result.people.flatMap((p) => p.items.filter((it) => it.priceSource === 'network').map((it) => it.allowedTotal));
  checkTrue('network categories: still recorded and not trended in a 2027 run', netLater.scaling.networkCategories[net.id].join() === 'pcp');
  checkTrue('network-priced line items carry the network unit price in both years', pcpLines(netNow).length === 0 || pcpLines(netLater).every((x) => x > 0));
}

// Detailed estimate: survey prices trended by the price index; overrides, anchors and defaults not.
{
  // Fixture table data year 2020. Physician/clinical index 2020 102.6 -> 2027 112.9: x1.100390.
  // pcp typical 100 -> round(110.039) = 110, high 160 -> round(176.062) = 176.
  // Hospital index 2020 107.9 -> 2027 132.8: x1.230769. ER typical 1000 -> 1231, high 2000 -> round(2461.54) = 2462.
  const plain = priceBook({ overrides: {} }, null, fixturePriceTable);
  const later = priceBook({ overrides: {} }, null, fixturePriceTable, 2027);
  checkTrue('pcp 100/160 -> 110/176 at 2027 prices', later.pcp.typical === 110 && later.pcp.high === 176 && plain.pcp.typical === 100);
  checkTrue('ER 1000/2000 -> 1231/2462', later.emergencyRoom.typical === 1231 && later.emergencyRoom.high === 2462);
  checkTrue('labelled defaults are not trended (urgent care 200, delivery default 10000)', later.urgentCare.typical === 200 && later.urgentCare.origin === 'default' && later.delivery.typical === 10000);
  checkTrue('trend recorded on the survey point (not on defaults)', Math.abs((later.pcp.trend ?? 0) - 112.9 / 102.6) < 1e-12 && plain.pcp.trend === undefined && later.urgentCare.trend === undefined);
  const plan2020 = priceBook({ overrides: {} }, null, fixturePriceTable, 2020);
  checkTrue('plan year = survey year: the same book as no plan year', JSON.stringify(plan2020) === JSON.stringify(plain));
  const own = priceBook({ overrides: { pcp: 123, emergencyRoom: 900 } }, null, fixturePriceTable, 2027);
  checkTrue('overrides are never trended', own.pcp.typical === 123 && own.pcp.high === 123 && own.emergencyRoom.typical === 900);
  // Anchor 150: primary care = 150 exactly; specialist scales by 150 / trended pcp 110 on the trended
  // specialist figure: specialist median 200 x 1.100390 = round(220.08) = 220 -> round(220 x 150 / 110) = 300.
  const anchored = priceBook({ anchorVisit: 150, overrides: {} }, null, fixturePriceTable, 2027);
  checkTrue('anchor visit is used as given, specialist 220 x 150/110 = 300', anchored.pcp.typical === 150 && anchored.specialist.typical === 300);
  // Workspace path: the sample (plan year 2027, bundled 2024 table) trends its survey prices.
  const ws = getSampleWorkspace();
  const p27 = resolvePrices(ws, 'typical');
  const p24 = resolvePrices({ ...ws, planSet: { ...ws.planSet, planYear: 2024 } }, 'typical');
  checkTrue('sample workspace: 2027 survey prices above 2024 ones, defaults equal', p27.pcp > p24.pcp && p27.rxGeneric > p24.rxGeneric && p27.urgentCare === p24.urgentCare);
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
section('Profile table v2: presence draw and the same draw for every plan');
// ---------------------------------------------------------------------------
{
  // A bin's mean year (share x items) is what the presence draw reproduces on average.
  const band = profiles.bands['30-44'];
  const W = band.reduce((s, b) => s + b.weight, 0);
  const meanFromBins = band.reduce((s, b) => s + b.weight * binMeanBills(b, regionalScales(priceTable, null)).reduce((a, x) => a + x.allowedTotal, 0), 0) / W;
  check('30-44: bins (share x items) reproduce the person-level mean total', meanFromBins, profiles.checks['30-44'].meanTotal, Math.max(1, profiles.checks['30-44'].meanTotal * 0.005));
  // Simulated: one adult, 20,000 runs. The mean of the household bills before insurance must be the
  // table's mean within sampling error (the spending distribution is heavy-tailed: 4% tolerance).
  const solo = simulatePopulation({ ...base, people: [{ id: 'a', name: 'A', age: 37 }], options: opts('employee'), runs: 20000, seed: 21 });
  const billedMean = solo.curve.reduce((s, p) => s + p.billed, 0) / solo.curve.length;
  check('30-44: simulated mean bills before insurance = the table mean (4%)', billedMean, profiles.checks['30-44'].meanTotal, profiles.checks['30-44'].meanTotal * 0.04);
  // The mask: categories with share < 1 are optional, in table order; bit k = optional[k].
  const bin = band.find((b) => optionalCategories(b).length >= 2)!;
  const opt = optionalCategories(bin);
  const none = binBills(bin, regionalScales(priceTable, null), 0);
  const all = binBills(bin, regionalScales(priceTable, null));
  checkTrue('mask 0 keeps only the always-present categories; no mask keeps every item', none.length === all.length - opt.reduce((n, c) => n + bin.values[c]![1].length, 0));
  // The same draw is priced on every plan: two copies of one plan get identical results.
  const twin: PlanDoc = { ...fixturePlans.hsa, id: 'hsa-twin', name: 'Twin' };
  const tw = simulatePopulation({ ...base, plans: [fixturePlans.hsa, twin], runs: 800 });
  checkTrue('two copies of a plan: identical simulated costs (same draws, same masks)', JSON.stringify({ ...tw.stats.hsa, winShare: 0 }) === JSON.stringify({ ...tw.stats['hsa-twin'], winShare: 0 }));
}

// ---------------------------------------------------------------------------
section('Preventive medicines before the deductible');
// ---------------------------------------------------------------------------
{
  // HSA Saver (deductible 3,000; generic $12 and preferred $50 copays after the deductible; 10% after),
  // one person: 12 listed generic fills ($480), 12 listed preferred fills ($2,400), 2 PCP visits ($400).
  // Flag off: everything goes to the deductible: subject 480 + 2,400 + 400 = 3,280, deductible 3,000;
  //   after-deductible amounts 12 x 12 + 12 x 50 + 10% x 400 = 784 -> 3,000 + 784 x 280/3,280 = 3,066.93.
  // Flag on: the listed fills pay their copays from the first fill: 144 + 600 = 744; the PCP visits
  //   (400) go to the deductible -> 744 + 400 = 1,144. The flag saves 1,922.93.
  const listed: Bill[] = [
    { service: 'rxGeneric', quantity: 12, allowedTotal: 480, preventiveList: true },
    { service: 'rxPreferred', quantity: 12, allowedTotal: 2400, preventiveList: true },
    { service: 'pcp', quantity: 2, allowedTotal: 400 },
  ];
  const off = calculatePlanCostFromBills(fixturePlans.hsa, one(listed), opts('employee')).totalOutOfPocket;
  const on = calculatePlanCostFromBills({ ...fixturePlans.hsa, preventiveRxBeforeDeductible: true }, one(listed), opts('employee')).totalOutOfPocket;
  check('flag off: listed fills go to the deductible = 3,066.93', off, 3000 + (784 * 280) / 3280, 0.01);
  check('flag on: listed fills before the deductible = 1,144', on, 1144, 0.01);
  check('the flag saves 1,922.93 on this year', off - on, 3000 + (784 * 280) / 3280 - 1144, 0.01);
  const line = calculatePlanCostFromBills({ ...fixturePlans.hsa, preventiveRxBeforeDeductible: true }, one(listed), opts('employee')).people[0].items[0];
  checkTrue('the line says "preventive-list medicine, before the deductible"', /preventive-list medicine, before the deductible/.test(line.rule), line.rule);
  // A flag on a copay plan whose drug copays never wait for the deductible changes nothing.
  check('copay EPO: the flag changes nothing', calculatePlanCostFromBills({ ...fixturePlans.epo, preventiveRxBeforeDeductible: true }, one(listed), opts('employee')).totalOutOfPocket, calculatePlanCostFromBills(fixturePlans.epo, one(listed), opts('employee')).totalOutOfPocket, 1e-9);
  // Population: flag false = no flag (identical), and an HDHP's mean cost falls with the flag on.
  const older: PopulationPerson[] = [{ id: 'a', name: 'A', age: 60 }];
  const sim = (plan: PlanDoc) => simulatePopulation({ ...base, plans: [plan, fixturePlans.choicePpo], people: older, options: opts('employee'), runs: 3000, seed: 12 });
  const plain = sim(fixturePlans.hsa);
  const offRun = sim({ ...fixturePlans.hsa, preventiveRxBeforeDeductible: false });
  checkTrue('flag false: identical to a plan without the flag', JSON.stringify(plain.stats) === JSON.stringify(offRun.stats));
  const onRun = sim({ ...fixturePlans.hsa, preventiveRxBeforeDeductible: true });
  checkTrue('flag on: the HDHP’s mean yearly cost falls (55-64, which has listed fills)', onRun.stats.hsa.mean < plain.stats.hsa.mean, `${onRun.stats.hsa.mean.toFixed(0)} vs ${plain.stats.hsa.mean.toFixed(0)}`);
  checkTrue('...and the other plan is unchanged', Math.abs(onRun.stats.choicePpo.mean - plain.stats.choicePpo.mean) < 1e-9);
  checkTrue('the table’s preventive list is confirmed against the notice and leaves out the GLP-1 class', profiles.preventiveRx.toBeConfirmed === false && /2019-45/.test(profiles.preventiveRx.basis) && profiles.preventiveRx.excludedClasses['373'] !== undefined && Object.values(profiles.preventiveRx.groups).every((g) => !g.classes.includes(373)));
}

// ---------------------------------------------------------------------------
section('Expecting a baby');
// ---------------------------------------------------------------------------
{
  const couple: PopulationPerson[] = [
    { id: 'a1', name: 'Adult 1', age: 31, coveredAs: 'adult', expectingBaby: true },
    { id: 'a2', name: 'Adult 2', age: 33, coveredAs: 'adult' },
  ];
  const run = (people: PopulationPerson[], tier: CoverageTier, extra: Partial<PopulationInput> = {}) =>
    simulatePopulation({ ...base, plans: [fixturePlans.epo, fixturePlans.hsa], people, options: opts(tier), runs: 2000, seed: 17, ...extra });
  // Unticked: identical to a household without the field.
  const plainPeople = couple.map(({ expectingBaby: _e, ...p }) => p);
  checkTrue('unticked household: identical to before', JSON.stringify(run(plainPeople, 'family').stats) === JSON.stringify(run(couple.map((p) => ({ ...p, expectingBaby: false })), 'family').stats));
  // Family tier: the baby is priced as a third person.
  const fam = run(couple, 'family');
  checkTrue('family tier: the baby is added (3 people priced) and recorded', fam.drawn.expecting && fam.drawn.newbornIncluded && fam.drawn.people === 3 && fam.exampleYears.middle.plans.epo.result.people.length === 3);
  // Employee + spouse: priced without the baby, and the result says so.
  const es = run(couple, 'employeeSpouse');
  checkTrue('a tier without children: priced without the baby, and the result says so', es.drawn.expecting && !es.drawn.newbornIncluded && es.drawn.people === 2);
  // The expecting adult draws from the birth-year bins: every simulated year has a childbirth stay,
  // so the median household bill is far above an unticked couple's.
  checkTrue('the expecting adult draws from the birth-year bins (median bills well above an unticked couple’s)', es.medianBilled > run(plainPeople, 'employeeSpouse').medianBilled + 10000);
  // Hand-check, middle example year on the copay EPO (pcp copay $30):
  const ex = fam.exampleYears.middle.plans.epo.result;
  const mother = ex.people[0];
  const baby = ex.people[2];
  const birth = mother.items.filter((it) => it.label === 'Childbirth stays').reduce((a, it) => a + it.allowedTotal, 0);
  const nbStay = baby.items.filter((it) => it.label === 'Newborn care during the birth stay').reduce((a, it) => a + it.allowedTotal, 0);
  // The baby's part is 15% of the whole birth bill and the mother keeps 85%: baby = mother x 15/85.
  check('the baby’s part of the birth stay = the mother’s part x 0.15 / 0.85', nbStay, (birth * 0.15) / 0.85, 0.01);
  checkTrue('the birth lines sit in "Childbirth and newborn care"', mother.items.some((it) => it.label === 'Childbirth stays' && it.category === 'birth') && baby.items.every((it) => it.category === 'birth'));
  const visits = baby.items.find((it) => it.label === "Baby's sick visits")!;
  const nb = newbornPrices(profiles);
  // 2 sick visits (the default) at the surveyed babies' average primary-care payment; EPO copay
  // $30 each when the visit costs more: 2 x min(30, price) = 60.
  checkTrue('the baby’s 2 default sick visits at the survey visit price, $30 copay each = $60', visits.quantity === 2 && Math.abs(visits.unitPrice - nb.visit) < 1e-9 && Math.abs(visits.cost - 2 * Math.min(30, nb.visit)) < 1e-9, JSON.stringify(visits));
  checkTrue('newborn prices: survey stay and visit figures are positive', nb.stay.dollars > 0 && nb.stay.nights > 0 && nb.visit > 0);
  checkTrue('the three newborn figures are labelled defaults (15%, 10%, 2 visits)', NEWBORN_DEFAULTS.birthBillShare.value === 0.15 && NEWBORN_DEFAULTS.separateStayChance.value === 0.1 && NEWBORN_DEFAULTS.sickVisits.value === 2 && Object.values(NEWBORN_DEFAULTS).every((d) => d.origin === 'default'));
  // Invariants in the expecting household's example years.
  for (const yr of [fam.exampleYears.middle, fam.exampleYears.heavy]) {
    for (const plan of [fixturePlans.epo, fixturePlans.hsa]) {
      const r = yr.plans[plan.id].result;
      checkTrue(`${plan.id} ${yr.percentile}th: out-of-pocket within the family maximum and never negative`, r.totalOutOfPocket <= plan.oopMaxFamily + EPS && r.totalOutOfPocket >= 0);
    }
  }
  // A full household of 10 plus the expected baby is priced as 11 people.
  const ten: PopulationPerson[] = [couple[0], couple[1], ...Array.from({ length: 8 }, (_, i) => ({ id: `c${i}`, name: `Child ${i + 1}`, age: 3 + i, coveredAs: 'child' as const }))];
  const big = run(ten, 'family', { runs: 200 });
  checkTrue('10 people + the expected baby: 11 priced (the baby is not a household member)', big.drawn.people === 11 && big.exampleYears.middle.plans.epo.result.people.length === 11);
  // Store and validation: a children tier may list no child while an adult is expecting.
  let ws = workspaceReducer(getSampleWorkspace(), { type: 'setTier', tier: 'employee' });
  const adultId = ws.household.people[0].id;
  ws = workspaceReducer(ws, { type: 'updatePerson', personId: adultId, patch: { expectingBaby: true } });
  ws = workspaceReducer(ws, { type: 'setTier', tier: 'employeeChildren' });
  checkTrue('expecting + switch to Employee + Child(ren): no child is invented (the baby is the child)', ws.household.people.length === 1 && ws.household.people[0].expectingBaby === true);
  const v = validateWorkspace(JSON.parse(JSON.stringify(ws)));
  checkTrue('...and the household validates and round-trips the flag', v.ok && v.workspace.household.people[0].expectingBaby === true);
  checkTrue('...and the workspace estimate prices the baby (2 people)', simulateWorkspacePopulation(ws, 200).drawn.people === 2);
  const unticked = workspaceReducer(ws, { type: 'updatePerson', personId: adultId, patch: { expectingBaby: false } });
  checkTrue('unticking on a children tier with no child adds one child back (the tier rule)', unticked.household.people.length === 2 && unticked.household.people.every((p) => p.expectingBaby === undefined) && validateWorkspace(JSON.parse(JSON.stringify(unticked))).ok);
  const noKidsNotExpecting = JSON.parse(JSON.stringify(ws));
  delete noKidsNotExpecting.household.people[0].expectingBaby;
  checkTrue('a children tier with no child and nobody expecting is still rejected', !validateWorkspace(noKidsNotExpecting).ok);
  const onChild = JSON.parse(JSON.stringify(getSampleWorkspace()));
  const childIdx = onChild.household.people.findIndex((p: { coveredAs?: string }) => p.coveredAs === 'child');
  if (childIdx >= 0) onChild.household.people[childIdx].expectingBaby = true;
  const vc = validateWorkspace(onChild);
  checkTrue('"expecting" on a covered child is dropped with a warning', childIdx < 0 || (vc.ok && vc.workspace.household.people[childIdx].expectingBaby === undefined && vc.warnings.some((w) => /expecting/.test(w))));
  // The expected-care level does not apply to the expecting adult (5 bins).
  checkTrue('expected care is ignored for the expecting adult', JSON.stringify(run(couple.map((p, i) => (i === 0 ? { ...p, care: 'veryHeavy' as const } : p)), 'family').stats) === JSON.stringify(fam.stats));
}

// ---------------------------------------------------------------------------
section('Family correlation (normal copula)');
// ---------------------------------------------------------------------------
{
  const published = tableCorrelation(profiles);
  checkTrue('the table publishes all three rank correlations (adult-adult about 0.20)', Math.abs(published.adultAdult - 0.197) < 1e-9 && published.adultChild > 0 && published.childChild > 0);
  // 2 sin(pi x 0.197 / 6) = 2 sin(0.103149) = 2 x 0.102966 = 0.205932 (the table's copulaRho 0.206).
  check('copula correlation for the adult pair = 2 sin(pi x 0.197 / 6)', copulaRho(0.197), 0.205932, 1e-5);
  checkTrue('...matches the table copulaRho', Math.abs(copulaRho(published.adultAdult) - profiles.familyCorrelation.adultAdult.copulaRho) < 0.001);
  // Single person: no copula at all, so the published correlation changes nothing.
  const soloBase = { ...base, people: [{ id: 'a', name: 'A', age: 40 }], options: opts('employee'), runs: 600 };
  checkTrue('one person: identical with and without the correlation', JSON.stringify(simulatePopulation(soloBase).stats) === JSON.stringify(simulatePopulation({ ...soloBase, correlation: null }).stats));
  // All correlations 0: the independent path, so results equal independent draws exactly.
  checkTrue('rho forced to 0: identical to independent draws', JSON.stringify(simulatePopulation({ ...base, runs: 600, correlation: { adultAdult: 0, adultChild: 0, childChild: 0 } }).stats) === JSON.stringify(simulatePopulation({ ...base, runs: 600, correlation: null }).stats));
  checkTrue('the published correlation changes a family of three', JSON.stringify(simulatePopulation({ ...base, runs: 600 }).stats) !== JSON.stringify(simulatePopulation({ ...base, runs: 600, correlation: null }).stats));
  // Two adults, 40,000 draws: the rank correlation of their positions is the published 0.197. The
  // standard error of a correlation near 0.2 from 40,000 pairs is about 0.005; tolerance 0.02.
  const [u1, u2] = familyPositions(['adult', 'adult'], published, 40000, 99);
  const pearson = (x: Float64Array, y: Float64Array) => {
    const n = x.length;
    const mx = x.reduce((a, b) => a + b, 0) / n;
    const my = y.reduce((a, b) => a + b, 0) / n;
    let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < n; i++) {
      sxy += (x[i] - mx) * (y[i] - my);
      sxx += (x[i] - mx) ** 2;
      syy += (y[i] - my) ** 2;
    }
    return sxy / Math.sqrt(sxx * syy);
  };
  // Positions are uniform, so their Pearson correlation is their rank (Spearman) correlation.
  check('two adults: simulated rank correlation of positions = 0.197 (tolerance 0.02)', pearson(u1, u2), 0.197, 0.02);
  // Marginals unchanged: each person's position is uniform (mean 1/2, variance 1/12), so the bin
  // drawn has the band's conditioned distribution; check the drawn bins' CDF against the weights.
  check('marginal: position mean 0.5 (tolerance 0.01)', u1.reduce((a, b) => a + b, 0) / u1.length, 0.5, 0.01);
  check('marginal: position variance 1/12 (tolerance 0.003)', u1.reduce((a, b) => a + (b - 0.5) ** 2, 0) / u1.length, 1 / 12, 0.003);
  const d = bandDraw(profiles.bands['30-44'], CARE_RANGE.typical);
  const counts = new Map<number, number>();
  u2.forEach((x) => counts.set(pickBin(d, x), (counts.get(pickBin(d, x)) ?? 0) + 1));
  let cdf = 0, worstGap = 0;
  d.index.forEach((bin, k) => {
    cdf += (counts.get(bin) ?? 0) / u2.length;
    worstGap = Math.max(worstGap, Math.abs(cdf - d.cum[k]));
  });
  checkTrue('marginal: drawn bins follow the band weights (largest CDF gap under 0.015)', worstGap < 0.015, worstGap.toFixed(4));
  // Mean cost per person unchanged: one adult priced alone vs the same adult inside a correlated pair.
  // The pair's mean household bill = the sum of the two marginal means (correlation moves the spread, not the mean).
  const pair = (corr: typeof published | null) => simulatePopulation({ ...base, people: [{ id: 'a', name: 'A', age: 40 }, { id: 'b', name: 'B', age: 40 }], options: opts('employeeSpouse'), runs: 20000, seed: 4, correlation: corr });
  const meanBilled = (r: ReturnType<typeof pair>) => r.curve.reduce((s, p) => s + p.billed, 0) / r.curve.length;
  check('pair: mean bills with the correlation = without it (4%)', meanBilled(pair(published)), meanBilled(pair(null)), meanBilled(pair(null)) * 0.04);
  // Spending order: by percentile midpoint, then mean total; the hospital-stay bins of an adult band
  // come after the bins of the same percentile range without a stay.
  const ord = spendingOrder(profiles.bands['30-44']);
  const mids = ord.map((i) => (profiles.bands['30-44'][i].pLo + profiles.bands['30-44'][i].pHi) / 2);
  checkTrue('bins in spending order: midpoints never decrease', mids.every((m, i) => i === 0 || m >= mids[i - 1]));
  // Not positive definite: three children with rank correlation -0.9 (copula -0.907 < -1/2) -> independence.
  const bad = { adultAdult: 0, adultChild: 0, childChild: -0.9 };
  checkTrue('not positive definite: no copula factor (independent fallback)', copulaFactor(['child', 'child', 'child'], bad) === null && cholesky(copulaMatrix(['child', 'child', 'child'], bad)) === null);
  const kids = [{ id: 'x', name: 'X', age: 8 }, { id: 'y', name: 'Y', age: 10 }, { id: 'z', name: 'Z', age: 12 }];
  checkTrue('...and the simulation then equals independent draws', JSON.stringify(simulatePopulation({ ...base, people: kids, runs: 400, correlation: bad }).stats) === JSON.stringify(simulatePopulation({ ...base, people: kids, runs: 400, correlation: null }).stats));
  checkTrue('a positive definite family matrix factors (2 adults, 3 children, published)', copulaFactor(['adult', 'adult', 'child', 'child', 'child'], published) !== null);
  check('normal CDF at 0, 1.96 and -1', normalCdf(0) + normalCdf(1.96) + normalCdf(-1), 0.5 + 0.9750021 + 0.1586553, 1e-6);
}

// ---------------------------------------------------------------------------
section('Population verdict');
// ---------------------------------------------------------------------------
{
  const vp = (id: string, mean: number, winShare: number, p90 = mean * 1.5, hsaEligible = false) => ({ id, name: id.toUpperCase(), hsaEligible, mean, p50: mean, p90, winShare });
  const fill = (...runs: [string, number][]) => runs.flatMap(([id, n]) => Array(n).fill(id) as string[]);
  // One plan cheapest for everyone.
  let v = buildPopulationVerdict({ runs: 5000, plans: [vp('hdhp', 5000, 1, 7000), vp('ppo', 9000, 0, 11000)], cheapestBySlice: Array(50).fill('hdhp') });
  checkTrue('cheapest for everyone: headline', v.headline === 'HDHP is cheapest for virtually every household like yours.', v.headline);
  checkTrue('cheapest for everyone: no crossover line', v.details.length === 1 && v.details[0] === 'Its average year is about $5,000, $4,000 less than PPO.', v.details.join(' | '));
  // Crossover at the 80th percentile: the last 10 of 50 slices go to the PPO (10 / 50 = 20%, all in the top third).
  const slices = fill(['hdhp', 40], ['ppo', 10]);
  v = buildPopulationVerdict({ runs: 5000, plans: [vp('hdhp', 6000, 0.78, 12000), vp('ppo', 7500, 0.22, 9000)], cheapestBySlice: slices });
  checkTrue('crossover: headline names the share in words (0.78 -> about 8 in 10)', v.headline === 'HDHP is cheapest for about 8 in 10 households like yours.', v.headline);
  checkTrue('crossover: the heavy-end sentence comes first, with the real share', v.details[0] === 'PPO comes out ahead for about 20% of households like yours, mostly those with the heaviest care.', v.details.join(' | '));
  checkTrue('crossover: bad-year line when the other plan wins at the 90th percentile', v.flips.some((f) => f.startsWith('In a bad year (1 in 10), PPO would cost less')));
  // Light end seen from the PPO: the HDHP holds slices 0-39 (80%), thirds 0 (17) and 1 (17) and 2 (6):
  // 17 + 17 = 34 >= 0.75 x 40 = 30, so "light to moderate".
  const fromPpo = crossoverFor('ppo', slices);
  checkTrue('crossoverFor finds the light end too', !!fromPpo && fromPpo.planId === 'hdhp' && fromPpo.share === 80 && fromPpo.slices === 40 && JSON.stringify(fromPpo.runs) === '[{"from":0,"to":40}]' && fromPpo.position === 'lightToModerate', JSON.stringify(fromPpo));

  // The four shapes (50 slices; thirds are slices 0-16, 17-33, 34-49).
  // Ends only: PPO holds 0-9 and 40-49 = 20 slices = 40%; thirds 10 / 0 / 10 -> "lightest or heaviest".
  const ends = fill(['ppo', 10], ['hdhp', 30], ['ppo', 10]);
  const cEnds = crossoversFor('hdhp', ends);
  checkTrue('ends only: one crossover, both runs, 40%, lightest or heaviest', cEnds.length === 1 && cEnds[0].share === 40 && JSON.stringify(cEnds[0].runs) === '[{"from":0,"to":10},{"from":40,"to":50}]' && cEnds[0].position === 'lightestOrHeaviest', JSON.stringify(cEnds));
  v = buildPopulationVerdict({ runs: 5000, plans: [vp('hdhp', 6000, 0.6, 9000), vp('ppo', 7000, 0.4, 9000)], cheapestBySlice: ends });
  checkTrue('ends only: sentence', v.details[0] === 'PPO comes out ahead for about 40% of households like yours, mostly those with the lightest or the heaviest care.', v.details.join(' | '));
  // Middle only: HDHP wins at both ends, the copay plan holds 15-34 = 20 slices = 40%; thirds 2 / 17 / 1:
  // 17 >= 0.75 x 20 = 15, so the middle third alone: "moderate". The old ends-only rule missed this entirely.
  const middle = fill(['hdhp', 15], ['ppo', 20], ['hdhp', 15]);
  const cMid = crossoversFor('hdhp', middle);
  checkTrue('middle only: found, 40%, moderate', cMid.length === 1 && cMid[0].share === 40 && JSON.stringify(cMid[0].runs) === '[{"from":15,"to":35}]' && cMid[0].position === 'moderate', JSON.stringify(cMid));
  v = buildPopulationVerdict({ runs: 5000, plans: [vp('hdhp', 6000, 0.6, 9000), vp('ppo', 7000, 0.4, 9000)], cheapestBySlice: middle });
  checkTrue('middle only: sentence', v.details[0] === 'PPO comes out ahead for about 40% of households like yours, mostly those with moderate care.', v.details.join(' | '));
  // Middle and heavy end: PPO holds 20-29 and 35-49 = 25 slices = 50%; thirds 0 / 10 / 15 -> 15 < 18.75, + 10 -> "moderate to heavy".
  const midEnd = fill(['hdhp', 20], ['ppo', 10], ['hdhp', 5], ['ppo', 15]);
  const cME = crossoversFor('hdhp', midEnd);
  checkTrue('middle + end: both runs, 50%, moderate to heavy', cME.length === 1 && cME[0].share === 50 && cME[0].slices === 25 && JSON.stringify(cME[0].runs) === '[{"from":20,"to":30},{"from":35,"to":50}]' && cME[0].position === 'moderateToHeavy', JSON.stringify(cME));
  // Never: no crossover at all.
  checkTrue('never: no crossover', crossoversFor('hdhp', Array(50).fill('hdhp')).length === 0 && crossoverFor('hdhp', Array(50).fill('hdhp')) === null);
  // Three plans: each other plan's share is the share of slices in which it is cheapest (10% and 30%).
  const three = fill(['b', 5], ['a', 30], ['c', 15]);
  const c3 = crossoversFor('a', three);
  checkTrue('three plans: each share = its own cheapest slices, largest first', c3.length === 2 && c3[0].planId === 'c' && c3[0].share === 30 && c3[1].planId === 'b' && c3[1].share === 10 && c3[1].position === 'lightest' && c3[0].position === 'heaviest', JSON.stringify(c3));
  checkTrue('roundShare: nearest 5 from 10 up, nearest 1 below', roundShare(22) === 20 && roundShare(23) === 25 && roundShare(6) === 6 && roundShare(0.4) === 1);
  // Near tie: 8,050 - 8,000 = 50 < max(100, 80); dollar figures round to $100.
  v = buildPopulationVerdict({ runs: 5000, plans: [vp('a', 8000, 0.52), vp('b', 8050, 0.48)], cheapestBySlice: fill(['a', 25], ['b', 25]) });
  checkTrue('near tie: called a tie', v.tie && v.closeness === 'tie' && v.headline === 'A and B are effectively tied for households like yours: about $8,000 and $8,100 in an average year.', v.headline);
  checkTrue('near tie: says how often each wins, in words', v.details.some((d) => d === 'A is cheapest for about 5 in 10 households like yours, B for about 5 in 10.'), v.details.join(' | '));
  // Close: gap 300 is above the tie threshold max(100, 80) but under the $500 margin.
  v = buildPopulationVerdict({ runs: 5000, plans: [vp('a', 8000, 0.6), vp('b', 8300, 0.4)], cheapestBySlice: fill(['a', 30], ['b', 20]) });
  checkTrue('close: slightly ahead within the margin', v.closeness === 'close' && !v.tie && v.headline === 'A is slightly ahead of B for households like yours: about $300 a year less on average, within this estimate’s margin of roughly ±$500, so treat these two as close.', v.headline);
  // The plan cheapest most often is not the cheapest on average.
  v = buildPopulationVerdict({ runs: 5000, plans: [vp('hdhp', 7000, 0.7, 15000), vp('ppo', 6500, 0.3, 8000)], cheapestBySlice: fill(['hdhp', 35], ['ppo', 15]) });
  checkTrue('most often vs on average: both said', v.headline === 'HDHP is cheapest for about 7 in 10 households like yours, but PPO costs less on average.', v.headline);
  // HSA flip: 4,000 - 500 / 0.3 = 2,333.33 -> "$2,300" (nearest $100).
  v = buildPopulationVerdict({ runs: 5000, plans: [vp('hdhp', 6000, 0.9, 8000, true), vp('ppo', 6500, 0.1, 8500)], cheapestBySlice: Array(50).fill('hdhp'), hsa: { contribution: 4000, rate: 0.3 } });
  checkTrue('HSA line kept when the numbers support it', v.flips.some((f) => f === 'If you put less than $2,300 a year into the HSA, PPO would come out ahead.'), v.flips.join(' | '));
  // HSA cliff: own 520 = the minimum ($20 x 26); employer money 1,200. Gap 800 at rate 0.3: the linear
  // threshold 520 - 800 / 0.3 < 0 never flips, but just below 520 the HDHP loses 1,200 (and ~156 of
  // tax saving): 6,000 + 1,200 + 0.3 x 0.01 > 6,800 -> PPO leads.
  v = buildPopulationVerdict({ runs: 5000, plans: [{ ...vp('hdhp', 6000, 0.9, 8000, true), employerHsa: 1200 }, vp('ppo', 6800, 0.1, 8500)], cheapestBySlice: Array(50).fill('hdhp'), hsa: { contribution: 520, rate: 0.3, minimum: { perPaycheck: 20, annual: 520 } } });
  checkTrue('HSA cliff (population): names the minimum per paycheck and per year', v.flips.some((f) => f === 'If you put less than $520 a year ($20 a paycheck) into the HSA, HDHP loses its $1,200 employer HSA money and PPO would come out ahead.'), v.flips.join(' | '));
  // Incomplete inputs: no ranking.
  v = buildPopulationVerdict({ runs: 5000, plans: [vp('hdhp', 6000, 0.9), vp('ppo', 6800, 0.1)], cheapestBySlice: Array(50).fill('hdhp'), missingPremiums: ['HDHP'] });
  checkTrue('incomplete: names the plan, ranks nothing', v.status === 'incomplete' && v.leaderId === null && v.headline === 'Enter the premium for HDHP to compare the plans.' && JSON.stringify(v.missingPremiums) === '["HDHP"]', v.headline);
  // Network note.
  v = buildPopulationVerdict({ runs: 5000, plans: [{ ...vp('epo', 6000, 0.9), hasOutOfNetworkCoverage: false }, { ...vp('ppo', 6800, 0.1), hasOutOfNetworkCoverage: true }], cheapestBySlice: Array(50).fill('epo') });
  checkTrue('network note names the plan without out-of-network coverage', v.networkNote === 'EPO covers no out-of-network care except emergencies; check that your doctors are in its network.', String(v.networkNote));
}

// ---------------------------------------------------------------------------
section('Estimate mode and migration');
// ---------------------------------------------------------------------------
{
  // The detailed estimate is hidden by default; the migration rule below is checked with it enabled.
  checkTrue('detailed estimate unavailable by default (no browser, no override)', detailedEstimateAvailable() === false);
  checkTrue('detailedFlagFrom: ?detailed=1 or a stored "1" enables it, ?detailed=0 wins over storage', detailedFlagFrom('?detailed=1', null) && detailedFlagFrom('', '1') && !detailedFlagFrom('?detailed=0', '1') && !detailedFlagFrom('?x=1', null) && !detailedFlagFrom(undefined, undefined));
  setDetailedEstimateAvailable(true);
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

  // Unavailable: every document opens in the population estimate, detailed inputs kept untouched.
  setDetailedEstimateAvailable(false);
  const hidden = asV2((w) => (w.household.people[0].usage.pcpVisits = 2));
  checkTrue('unavailable: a document with detailed inputs opens in population', hidden.workspace.estimateMode === 'population' && migratedEstimateMode('detailed', hidden.workspace) === 'population');
  checkTrue('unavailable: its detailed inputs are kept', hidden.workspace.household.people[0].usage.pcpVisits === 2);
  const statedDetailed = validateWorkspace({ ...raw, estimateMode: 'detailed' });
  checkTrue('unavailable: a stated detailed mode opens in population', statedDetailed.ok && statedDetailed.workspace.estimateMode === 'population');
  checkTrue('unavailable: the store refuses to switch to detailed', workspaceReducer(sample, { type: 'setEstimateMode', mode: 'detailed' }).estimateMode === 'population');
  checkTrue('unavailable: replacing with a detailed document opens it in population, inputs kept', (() => {
    const w = workspaceReducer(sample, { type: 'replace', workspace: { ...hidden.workspace, estimateMode: 'detailed' } });
    return w.estimateMode === 'population' && w.household.people[0].usage.pcpVisits === 2;
  })());
  checkTrue('explicit availability argument wins', migratedEstimateMode('detailed', hidden.workspace, true) === 'detailed' && migratedEstimateMode(undefined, hidden.workspace, false) === 'population');
  setDetailedEstimateAvailable(null);
}

// ---------------------------------------------------------------------------
section('Other hospital outpatient visits use the outpatient facility rule');
// ---------------------------------------------------------------------------
{
  const rule = (CATEGORY_RULES as Record<string, { service: string }>);
  checkTrue('opOther is priced by the outpatient surgery (facility) rule; otherOffice keeps the specialist rule', rule.opOther.service === 'outpatientSurgery' && rule.otherOffice.service === 'specialist');
  // EPO fixture: outpatient facility copay $400 with a 25% doctor-fee share toward the $600 deductible.
  // One $1,000 clinic visit, employee tier: facility part 750 -> copay min(400, 750) = 400; fee part
  // 250 is under the deductible -> paid in full. Total 400 + 250 = 650.
  const epo = fixturePlans.epo;
  const bigBill = calculatePlanCostFromBills(epo, one([{ service: CATEGORY_RULES.opOther.service, quantity: 1, allowedTotal: 1000 }]), opts('employee'));
  check('opOther $1,000 on the EPO: 400 copay + 250 fee share to the deductible', bigBill.totalOutOfPocket, 650);
  // A $120 visit: facility part 90 < 400 copay -> charged 90 (never more than the bill); fee part 30 -> 30. Total 120 = the bill.
  const smallBill = calculatePlanCostFromBills(epo, one([{ service: CATEGORY_RULES.opOther.service, quantity: 1, allowedTotal: 120 }]), opts('employee'));
  check('opOther $120 on the EPO: a $400 facility copay charges no more than the bill', smallBill.totalOutOfPocket, 120);
  // A plain $500 facility copay with no fee share against a $300 visit: charged $300.
  const plain: PlanDoc = { ...epo, services: { ...epo.services, outpatientSurgery: { kind: 'copay', amount: 500 } } };
  check('plain $500 facility copay on a $300 visit charges $300', calculatePlanCostFromBills(plain, one([{ service: 'outpatientSurgery', quantity: 1, allowedTotal: 300 }]), opts('employee')).totalOutOfPocket, 300);
}

// ---------------------------------------------------------------------------
section('Population result: worst case, typical year, employer HSA minimum');
// ---------------------------------------------------------------------------
{
  const hsaPlan = fixturePlans.hsa;
  const famPeople: PopulationPerson[] = [...family, { id: 'c2', name: 'Child 2', age: 4 }];
  const famBase: PopulationInput = { ...base, plans: [hsaPlan, fixturePlans.epo], people: famPeople, options: opts('family'), runs: 400 };
  // Tax off, no minimum: HSA family premiums 205 x 26 = 5,330; OOP max 12,800; employer 1,200 -> 5,330 + 12,800 - 1,200 = 16,930.
  const r0 = simulatePopulation(famBase);
  check('worst case (tax off): 205 x 26 + 12,800 - 1,200', r0.worstCase[hsaPlan.id].worstCase, 16930);
  check('worst case (tax off): after-tax equals plain', r0.worstCase[hsaPlan.id].afterTaxWorstCase, 16930);
  // EPO family: 345 x 26 = 8,970 + 7,500 = 16,470 (no employer money).
  check('worst case EPO (tax off): 345 x 26 + 7,500', r0.worstCase[fixturePlans.epo.id].total, 16470);
  checkTrue('typical year = the median simulated cost (p50) for every plan', famBase.plans.every((p) => r0.typicalYear[p.id] === r0.stats[p.id].p50));
  // Employer minimum $20 a paycheck, choice 'none': the employer's 1,200 is not credited -> 5,330 + 12,800 = 18,130.
  const minTax = { ...tax, employerHsaMinPerPaycheck: { employee: 10, employeeSpouse: 20, employeeChildren: 20, family: 20 } };
  const rNone = simulatePopulation({ ...famBase, tax: { ...minTax, hsaChoice: 'none' as const } });
  check('below the minimum: worst case without the employer money, 5,330 + 12,800', rNone.worstCase[hsaPlan.id].worstCase, 18130);
  // Every simulated year moves by exactly the 1,200 forfeited (tax off); the EPO does not move.
  check('below the minimum: the HSA plan average rises by exactly 1,200', rNone.stats[hsaPlan.id].mean - r0.stats[hsaPlan.id].mean, 1200, 1e-6);
  check('below the minimum: the EPO average is unchanged', rNone.stats[fixturePlans.epo.id].mean - r0.stats[fixturePlans.epo.id].mean, 0, 1e-9);
  const ex = rNone.exampleYears.middle.plans[hsaPlan.id].result;
  checkTrue('the example year exposes nominal and credited employer money', ex.employerHSANominal === 1200 && ex.employerHSAContribution === 0 && ex.employerHSAForfeited === 1200);
  checkTrue('netCost = premiums + out-of-pocket - employer HSA credited', Math.abs(ex.netCost - (ex.annualPremiums + ex.totalOutOfPocket - ex.employerHSAContribution)) < 1e-9);
  // Choice 'minimum' (20 x 26 = 520): credited again. Manual tax 30% flat (22 + 8):
  // savings = 0.3 x (5,330 + 520) = 1,755 -> after-tax worst case 16,930 - 1,755 = 15,175.
  const taxOn = { ...minTax, enabled: true, federalRate: 22, payrollRate: 8, hsaChoice: 'minimum' as const };
  const rMin = simulatePopulation({ ...famBase, tax: taxOn });
  check('at the minimum: worst case credits the employer money again', rMin.worstCase[hsaPlan.id].worstCase, 16930);
  check('at the minimum: after-tax worst case 16,930 - 0.3 x (5,330 + 520)', rMin.worstCase[hsaPlan.id].afterTaxWorstCase, 15175);
  check('at the minimum: the figure shown is the after-tax one', rMin.worstCase[hsaPlan.id].total, 15175);
}

// ---------------------------------------------------------------------------
section('HSA choice effects (leading HSA plan at none / minimum / max)');
// ---------------------------------------------------------------------------
{
  // Sample: family tier, 26 paychecks, minimum $20 a paycheck (520 a year), employer 1,200, limit 9,000.
  // Tax off so only the employer money moves: none -> +1,200 vs minimum; max (7,800) -> same as minimum.
  const ws0 = getSampleWorkspace();
  const ws = { ...ws0, tax: { ...ws0.tax, enabled: false } };
  const hsaId = ws.planSet.plans.find((p) => p.hsaEligible)!.id;
  const means: Record<string, number> = {};
  ws.planSet.plans.forEach((p, i) => (means[p.id] = 9000 + i * 100));
  means[hsaId] = 8500;
  const e = hsaChoiceEffects(ws, means)!;
  const by = (c: string) => e.outcomes.find((o) => o.choice === c)!;
  checkTrue('effects: the leading HSA plan and the current choice', e.planId === hsaId && e.current === 'minimum' && e.currentAnnual === 520);
  check('effects: minimum keeps the average (520 a year)', by('minimum').mean, 8500);
  check('effects: minimum is 20 a paycheck', by('minimum').perPaycheck, 20);
  check('effects: none forfeits the 1,200 employer money', by('none').mean, 9700);
  check('effects: none lead vs the cheapest other plan (9,000 - 9,700)', by('none').lead!, -700);
  check('effects: max contributes 9,000 - 1,200 = 7,800', by('max').annual, 7800);
  check('effects: max with tax off moves nothing beyond minimum', by('max').mean, 8500);
  check('effects: lead at minimum 9,000 - 8,500', by('minimum').lead!, 500);
  // Tax on, manual 30% flat: max saves 0.3 x (7,800 - 520) = 2,184 more than minimum; none loses 0.3 x 520 = 156 + 1,200.
  const wsT = { ...ws0, tax: { ...ws0.tax, enabled: true, mode: 'manual' as const, federalRate: 22, stateRate: 0, payrollRate: 8, localRate: 0 } };
  const t = hsaChoiceEffects(wsT, means)!;
  const byT = (c: string) => t.outcomes.find((o) => o.choice === c)!;
  check('effects (tax 30%): max = 8,500 - 0.3 x (7,800 - 520)', byT('max').mean, 8500 - 2184, 1e-6);
  check('effects (tax 30%): none = 8,500 + 1,200 + 0.3 x 520', byT('none').mean, 8500 + 1356, 1e-6);
  checkTrue('effects: null without an HSA plan', hsaChoiceEffects({ ...ws, planSet: { ...ws.planSet, plans: ws.planSet.plans.filter((p) => !p.hsaEligible) } }, means) === null);
}

section('About this estimate: population lines');
{
  const base0 = () => ({ dataYear: 2024, planYear: 2027, region: null, regionalCategories: 0, unusualCare: [], people: 1, networkPlans: [], minBinSize: 11, bands: [], persons: [], citation: 'c' });
  const lines = populationText({ dataYear: 2024, planYear: 2027, region: 'Midwest', regionalCategories: 9, unusualCare: [{ name: 'Adult 1', words: 'much more' }], people: 3, networkPlans: [], minBinSize: 11, bands: [{ label: 'under 2', group: 'infant', people: 146, meanTotal: 2778 }, { label: '2 to 17', group: 'child', people: 1777, meanTotal: 2648 }, { label: '18 to 29', group: 'adult', people: 1280, meanTotal: 4003 }, { label: '55 to 64', group: 'adult', people: 1790, meanTotal: 11370 }], persons: [{ name: 'Adult 1', age: 67, band: '55 to 64', beyond: true }, { name: 'Adult 2', age: 28, band: '18 to 29', beyond: false }, { name: 'Child 1', age: 1, band: 'under 2', beyond: false }], citation: 'Invented citation.' });
  checkTrue('says it replays real people’s years from the 2024 survey of privately insured people under 65', /replays real people’s years/.test(lines[0]) && /2024 Medical Expenditure Panel Survey/.test(lines[0]) && /privately insured people under 65/.test(lines[0]));
  checkTrue('explains the expected-care control and who uses it', lines.some((l) => /heaviest fifth/.test(l) && /Adult 1 \(much more\)/.test(l)));
  checkTrue('without correlations: says family members are drawn independently', lines.some((l) => /drawn independently/.test(l)));
  const linked = populationText({ ...base0(), people: 3, familyCorrelation: { adultAdult: 0.197, adultChild: 0.253, childChild: 0.409 } });
  checkTrue('with the published correlations: says family years are linked, with the three figures', linked.some((l) => /years are linked as in the survey/.test(l) && /about 0\.20 between two adults, 0\.25 between an adult and a child, 0\.41 between two children/.test(l)) && !linked.some((l) => /independently/.test(l)));
  checkTrue('states how bins keep who had care, and the fraction fallback', lines.some((l) => /bins of at least 11/.test(l) && /includes a kind of care or not/.test(l) && /fewer than 3/.test(l)));
  checkTrue('without a trend summary: survey-year dollars, and the region', lines.some((l) => /in 2024 dollars/.test(l) && /Midwest price levels/.test(l)));
  // Overall per enrollee 7239.93 / 6035.46 = 1.1996 -> about +20%.
  const trendLines = populationText({ ...base0(), trend: trendSummary(2024, 2027, 'perEnrollee') });
  checkTrue('with trend: scaled to 2027 by private-insurance spending per person, about +20%', trendLines.some((l) => l.includes('Survey amounts are scaled to 2027 by CMS projected growth in private-insurance spending per person, by type of service (about +20% from 2024 to 2027).')), trendLines.join(' | '));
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
