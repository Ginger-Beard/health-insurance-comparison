// The three standard SBC coverage examples, described neutrally so a caller can line the
// calculator's output up against the "you pay" an SBC prints. Pure data plus one helper;
// this module does not call the cost engine.
//
// What every SBC prints for each example (federal template): the total example cost, and the
// person's share split into Deductibles, Copayments, Coinsurance and "Limits or exclusions",
// plus the four plan parameters used ("overall deductible", "Specialist copay/coinsurance",
// "Hospital (facility) copay/coinsurance", "Other copay/coinsurance"). The examples are always
// for one person (self-only coverage), in-network. The federal instructions fix which services
// each example contains and their allowed amounts, but the per-service price list is NOT
// printed on the SBC, so it is not reproduced here.

import type { SbcExample } from './parse';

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
