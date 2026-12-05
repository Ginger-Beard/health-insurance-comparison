// The three standard SBC coverage examples, described neutrally so a caller can line the
// calculator's output up against the "you pay" an SBC prints, and `checkCoverageExamples`, which
// reprices each example with the cost engine (pure) for the import review.
//
// What every SBC prints for each example (federal template): the total example cost, and the
// person's share split into Deductibles, Copayments, Coinsurance and "Limits or exclusions",
// plus the four plan parameters used ("overall deductible", "Specialist copay/coinsurance",
// "Hospital (facility) copay/coinsurance", "Other copay/coinsurance"). The examples are always
// for one person (self-only coverage), in-network. The federal instructions fix which services
// each example contains and their allowed amounts, but the per-service price list is NOT
// printed on the SBC, so it is not reproduced here.

import type { SbcExample } from './parse';
import { calculatePlanCostFromBills } from '../calculator';
import type { Bill, CalcOptions } from '../calculator';
import type { CostShare, PlanDoc, ServiceKey } from '../schema';
import { limitEnteredFor } from '../planInputs';

export interface CoverageExampleSpec {
  key: SbcExample['key'];
  /** Title as printed on SBCs. */
  title: string;
  /** What the SBC says the example covers. */
  summary: string;
  /** Services the SBC lists under "This EXAMPLE event includes services like:". */
  services: { label: string; calculatorService: string | null }[];
  /**
   * 'approximate': every listed service except minor supplies maps to a calculator service, so a
   * usage profile priced to the SBC's total can be run and compared within a tolerance.
   * 'informational': the example relies on services or quantities the calculator cannot express
   * (bundled delivery fees, drug and supply quantities); show the SBC's numbers side by side only.
   */
  checkable: 'approximate' | 'informational';
  why: string;
  /** For 'approximate' examples: visit counts the caller can feed to the engine (prices are the caller's). */
  usage?: { emergencyRoomVisits: number; labXrayCount: number; physicalTherapyVisits: { min: number; max: number } };
}

export const COVERAGE_EXAMPLES: CoverageExampleSpec[] = [
  {
    key: 'fracture',
    title: "Mia's Simple Fracture",
    summary: 'In-network emergency room visit and follow-up care.',
    services: [
      { label: 'Emergency room care (including medical supplies)', calculatorService: 'emergencyRoom' },
      { label: 'Diagnostic test (x-ray)', calculatorService: 'labXray' },
      { label: 'Durable medical equipment (crutches)', calculatorService: null },
      { label: 'Rehabilitation services (physical therapy)', calculatorService: 'physicalTherapy' },
    ],
    checkable: 'approximate',
    why:
      'One ER visit, one x-ray and a short course of physical therapy are all calculator services; only the crutches (DME) are not. ' +
      'On copay plans the printed "Copayments" line equals the ER copay plus N physical-therapy copays, which pins down N; ' +
      'published SBCs are consistent with a single-digit number of therapy visits. Allowed prices are not printed, so compare ' +
      'with a tolerance, or compare only the Copayments line on copay plans.',
    usage: { emergencyRoomVisits: 1, labXrayCount: 1, physicalTherapyVisits: { min: 1, max: 10 } },
  },
  {
    key: 'baby',
    title: 'Peg is Having a Baby',
    summary: '9 months of in-network prenatal care and a hospital delivery.',
    services: [
      { label: 'Specialist office visits (prenatal care)', calculatorService: 'specialist' },
      { label: 'Childbirth/delivery professional services', calculatorService: null },
      { label: 'Childbirth/delivery facility services', calculatorService: 'inpatient' },
      { label: 'Diagnostic tests (ultrasounds and blood work)', calculatorService: 'labXray' },
      { label: 'Specialist visit (anesthesia)', calculatorService: 'specialist' },
    ],
    checkable: 'informational',
    why:
      'Most of the cost is the delivery, billed as professional and facility fees whose split, length of stay and number of ' +
      'prenatal visits are not printed. The calculator\'s pregnancy bundle is its own assumption. Show side by side only.',
  },
  {
    key: 'diabetes',
    title: "Managing Joe's Type 2 Diabetes",
    summary: 'A year of routine in-network care of a well-controlled condition.',
    services: [
      { label: 'Primary care physician office visits (including disease education)', calculatorService: 'pcp' },
      { label: 'Diagnostic tests (blood work)', calculatorService: 'labXray' },
      { label: 'Prescription drugs', calculatorService: 'rxGeneric' },
      { label: 'Durable medical equipment (glucose meter)', calculatorService: null },
    ],
    checkable: 'informational',
    why:
      'Drug tiers, fill counts and supplies are not printed, and some plans treat diabetes drugs as preventive. Show side by side only.',
  },
];

export interface ExampleComparison {
  key: SbcExample['key'];
  sbcYouPay: number;
  engineYouPay: number;
  difference: number;
  /** |difference| within max($tolerance, tolerancePct of the SBC figure). Undefined for informational examples. */
  withinTolerance?: boolean;
  checkable: CoverageExampleSpec['checkable'];
}

/**
 * Compare the engine's "you pay" for an example scenario the caller built with the SBC's figure.
 * Only 'approximate' examples get a pass/fail; the others are returned for display.
 */
export function compareExample(
  sbc: SbcExample,
  engineYouPay: number,
  tolerance: { dollars?: number; pct?: number } = {}
): ExampleComparison {
  const spec = COVERAGE_EXAMPLES.find((e) => e.key === sbc.key)!;
  const difference = engineYouPay - sbc.youPay;
  const allowed = Math.max(tolerance.dollars ?? 100, (tolerance.pct ?? 0.15) * sbc.youPay);
  return {
    key: sbc.key,
    sbcYouPay: sbc.youPay,
    engineYouPay,
    difference,
    checkable: spec.checkable,
    ...(spec.checkable === 'approximate' ? { withinTolerance: Math.abs(difference) <= allowed } : {}),
  };
}

// ---------------------------------------------------------------------------
// Repricing the examples with the engine (import review)
// ---------------------------------------------------------------------------

/**
 * This calculator's own split of each example's total cost into bills. The SBC prints only the
 * total, so the split is an assumption: round numbers that add up to the federal totals ($12,700,
 * $5,600 and $2,800), scaled to the SBC's printed total when it differs. `other` is the part the
 * calculator has no service for (equipment and supplies); it is charged at the SBC's printed
 * "Other coinsurance" after the deductible (20% when none is printed).
 */
export const EXAMPLE_BILLS: Record<SbcExample['key'], { bills: Bill[]; other: number; services: ServiceKey[] }> = {
  // Prenatal visits $1,000 (no charge as preventive care, or the plan's pregnancy office-visit row
  // when it has one); delivery stay (2 nights) $10,000 (on a plan with pregnancy rows: split into
  // its facility and professional rows, see `splitDelivery`); anesthesia (specialist) $900;
  // ultrasounds and blood work 4 x $200.
  baby: {
    bills: [
      { service: 'preventive', quantity: 1, allowedTotal: 1000, label: 'Prenatal visits', category: 'maternity', maternity: 'prenatal' },
      { service: 'inpatient', quantity: 1, allowedTotal: 10000, nights: 2, category: 'maternity', label: 'Childbirth stay', maternity: 'delivery' },
      { service: 'specialist', quantity: 1, allowedTotal: 900, label: 'Specialist (anesthesia)' },
      { service: 'labXray', quantity: 4, allowedTotal: 800, label: 'Ultrasounds and blood work' },
    ],
    other: 0,
    services: ['inpatient', 'specialist', 'labXray'],
  },
  // Primary care visits 4 x $250; blood work 6 x $100; 12 preferred-brand fills of $250; glucose
  // meter and supplies $1,000 (other).
  diabetes: {
    bills: [
      { service: 'pcp', quantity: 4, allowedTotal: 1000 },
      { service: 'labXray', quantity: 6, allowedTotal: 600 },
      { service: 'rxPreferred', quantity: 12, allowedTotal: 3000 },
    ],
    other: 1000,
    services: ['pcp', 'labXray', 'rxPreferred'],
  },
  // Emergency room visit $1,500; x-ray $300; physical therapy 6 x $150; crutches $100 (other).
  fracture: {
    bills: [
      { service: 'emergencyRoom', quantity: 1, allowedTotal: 1500 },
      { service: 'labXray', quantity: 1, allowedTotal: 300 },
      { service: 'physicalTherapy', quantity: 6, allowedTotal: 900 },
    ],
    other: 100,
    services: ['emergencyRoom', 'labXray', 'physicalTherapy'],
  },
};

/**
 * Tolerance for "matches the insurer's example". The SBC does not print how its total splits
 * across services, so even a perfectly read plan comes out somewhat different on this calculator's
 * split (a copay counted for one visit more or fewer, coinsurance on a bill a little larger or
 * smaller). Reading a deductible, a copay or "after the deductible" wrongly moves an example by the
 * size of that deductible or of several copays, which is what the check is for. It is a sanity
 * check, not proof the plan was read right.
 *  - The fracture example (federal spec 'approximate': every service but the crutches is a
 *    calculator service): within max($250, 20% of the insurer's figure); on the synthetic fixtures
 *    a correctly read plan stays within about $100.
 *  - Having a baby and managing diabetes ('informational': the delivery's professional/facility
 *    split, the length of stay and the drug tiers are not printed): within max($500, 30%).
 */
export const EXAMPLE_TOLERANCE: Record<CoverageExampleSpec['checkable'], { dollars: number; pct: number }> = {
  approximate: { dollars: 250, pct: 0.2 },
  informational: { dollars: 500, pct: 0.3 },
};

export type CheckedExample = ExampleComparison & { label: string; services: ServiceKey[] };

export interface ExampleCheck {
  comparisons: CheckedExample[];
  /** Largest absolute difference among the examples checked. */
  worst: CheckedExample | null;
  allWithin: boolean;
  /** One plain sentence for the review. */
  line: string;
}

const EXAMPLE_PLAIN: Record<SbcExample['key'], string> = { baby: 'having a baby', diabetes: 'managing diabetes', fracture: 'a simple fracture' };
const dollarsText = (n: number) => `$${Math.round(Math.abs(n)).toLocaleString('en-US')}`;

/**
 * Reprice each of an SBC's coverage examples with the engine on the imported plan (one person,
 * self-only, in-network; the "Limits or exclusions" amount the SBC prints is added as printed,
 * since the calculator does not price excluded care) and compare with the insurer's "you pay".
 */
export function checkCoverageExamples(plan: PlanDoc, examples: readonly SbcExample[], options: Partial<CalcOptions> = {}): ExampleCheck {
  const comparisons: CheckedExample[] = [];
  // Without the individual deductible and maximum the examples cannot be repriced (a limit not read is not $0).
  if (examples.length && !(limitEnteredFor(plan, 'deductibleIndividual') && limitEnteredFor(plan, 'oopMaxIndividual'))) {
    return { comparisons, worst: null, allWithin: false, line: 'The SBC’s coverage examples were not checked: the plan’s deductible or out-of-pocket maximum could not be read.' };
  }
  for (const ex of examples) {
    const spec = EXAMPLE_BILLS[ex.key];
    if (!spec || !Number.isFinite(ex.youPay) || !Number.isFinite(ex.totalCost) || ex.totalCost <= 0) continue;
    const base = spec.bills.reduce((a, b) => a + b.allowedTotal, 0) + spec.other;
    const scale = ex.totalCost / base;
    const other = ex.parameters?.other ?? '';
    const otherRate = /^\d+(?:\.\d+)?%$/.test(other) ? parseFloat(other) / 100 : 0.2;
    // The equipment part rides on the "echo" service, priced at the SBC's other coinsurance after the deductible.
    const otherShare: CostShare = { kind: 'coinsurance', rate: otherRate };
    const priced: PlanDoc = { ...plan, services: { ...plan.services, echo: otherShare } };
    const bills: Bill[] = spec.bills.map((b) => ({ ...b, allowedTotal: b.allowedTotal * scale }));
    if (spec.other > 0) bills.push({ service: 'echo', quantity: 1, allowedTotal: spec.other * scale, label: 'Equipment and supplies' });
    const r = calculatePlanCostFromBills(priced, [{ name: 'Example', bills }], { tier: 'employee', paychecksPerYear: 26, tier1Providers: false, mailOrder: false, perPersonOopLimit: null, ...options });
    const notCovered = Number.isFinite(ex.notCovered) ? ex.notCovered : 0;
    const c = compareExample(ex, r.totalOutOfPocket + notCovered);
    const tol = EXAMPLE_TOLERANCE[c.checkable];
    comparisons.push({ ...c, withinTolerance: Math.abs(c.difference) <= Math.max(tol.dollars, tol.pct * ex.youPay), label: EXAMPLE_PLAIN[ex.key], services: spec.services });
  }
  const worst = comparisons.reduce<CheckedExample | null>((w, c) => (!w || Math.abs(c.difference) > Math.abs(w.difference) ? c : w), null);
  const allWithin = comparisons.every((c) => c.withinTolerance);
  const n = comparisons.length;
  const largest = Math.max(0, ...comparisons.map((c) => Math.abs(c.difference)));
  let line: string;
  if (!worst) line = 'The SBC’s coverage examples could not be read, so they were not checked.';
  else if (allWithin) line = `Checked against the insurer’s own ${n === 1 ? 'example' : n === 2 ? 'two examples' : 'three examples'}: within ${dollarsText(largest)} on ${n === 1 ? 'it' : n === 2 ? 'both' : 'all three'}.`;
  else line = `The insurer’s example for ${worst.label} comes out ${dollarsText(worst.difference)} different from this calculator (the SBC says ${dollarsText(worst.sbcYouPay)}, this calculator ${dollarsText(worst.engineYouPay)}) — check the rows marked below.`;
  return { comparisons, worst, allWithin, line };
}
