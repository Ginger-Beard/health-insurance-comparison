// SBC importer tests. Run with:  npx tsx tests/sbc/run.ts
//
//  1. Cell grammar table: cell text -> CostShare + "deductible applies" flag.
//  2. Three synthetic SBC fixtures (tests/sbc/fixtures/*.txt), end to end from plain text.
//  3. The same fixtures rendered to real PDFs (tests/sbc/pdf-fixture.ts) and imported through
//     pdfjs + layout reconstruction; the result must equal the plain-text result. Plus the
//     error paths: not a PDF, no text layer.
//  4. Optional regression on real SBC PDFs in local/sbc/ (gitignored; or SBC_LOCAL_DIR=...).
//     Each foo.pdf may have a foo.expected.json holding a partial PlanDoc to compare against.
//     Skipped silently when the folder does not exist.
//
// Exits non-zero if any check fails.

import * as fs from 'fs';
import * as path from 'path';
import type { CostShare, SbcDetails } from '../../lib/schema';
import { validatePlanDoc } from '../../lib/validate';
import { calculatePlanCostFromBills } from '../../lib/calculator';
import { interpretCell } from '../../lib/sbc/cell';
import { parseSbcPlainText } from '../../lib/sbc/layout';
import { condenseCell, limitSentences, outOfNetworkAmounts, parseSbcDocument, parseSbcText, sbcRowLabel, splitSbcList, type SbcParseResult } from '../../lib/sbc/parse';
import { importSbc, SbcExtractError } from '../../lib/sbc/index';
import { checkCoverageExamples, EXAMPLE_TOLERANCE } from '../../lib/sbc/examples';
import { renderSbcPdf, renderTextlessPdf } from './pdf-fixture';

let pass = 0;
let fail = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = '') {
  if (ok) {
    pass++;
    console.log(`PASS  ${name}`);
  } else {
    fail++;
    failures.push(name);
    console.log(`FAIL  ${name}${detail ? '\n        ' + detail : ''}`);
  }
}
const j = (x: unknown) => JSON.stringify(x);

/** Every key in `expected` must equal the same key in `actual` (recursively for plain objects). */
function partialDiff(actual: unknown, expected: unknown, at = ''): string[] {
  if (expected !== null && typeof expected === 'object' && !Array.isArray(expected)) {
    if (actual === null || typeof actual !== 'object') return [`${at || '.'}: expected object, got ${j(actual)}`];
    const out: string[] = [];
    for (const k of Object.keys(expected as object)) {
      out.push(...partialDiff((actual as Record<string, unknown>)[k], (expected as Record<string, unknown>)[k], at ? `${at}.${k}` : k));
    }
    return out;
  }
  return j(actual) === j(expected) ? [] : [`${at}: got ${j(actual)}, want ${j(expected)}`];
}

// ---------------------------------------------------------------------------
// 1. Cell grammar
// ---------------------------------------------------------------------------

type CellCase = [text: string, opts: { listed?: boolean; specialty?: boolean }, pick: number | RegExp, share: CostShare | null, applies: boolean];
const OFFICE = '$40 copay/office visit**\nNo charge/MDLIVE visit**\n**Deductible does not apply';
const RX_WRAPPED = '$12 copay/prescription (retail\n30 days), $24\ncopay/prescription (retail &\nhome delivery 90 days)';
const TIERED = 'Tier 1 provider: $15 copay per visit\nTier 2 provider: $30 copay per visit\nVirtual visit: $0 copay';
const RETAIL_MAIL = 'Retail: $10 copay; Mail order: $25 copay';

const cellCases: CellCase[] = [
  [OFFICE, {}, 0, { kind: 'copay', amount: 40 }, false],
  [OFFICE, {}, /mdlive/, { kind: 'copay', amount: 0 }, false],
  ['$20 copay/office visit**\nNo charge/all other services\n**Deductible does not apply', {}, /all other/, { kind: 'coinsurance', rate: 0 }, true],
  ['$10 copay/Tier 1 visit**\n$25 copay/Non-Tier 1 visit**\nNo charge/MDLIVE visit**\n**Deductible does not apply', {}, /non-tier 1/, { kind: 'copay', amount: 25 }, false],
  ['No charge\nDeductible does not apply', {}, 0, { kind: 'copay', amount: 0 }, false],
  ['No charge', {}, 0, { kind: 'coinsurance', rate: 0 }, true],
  ['No charge', { listed: true }, 0, { kind: 'copay', amount: 0 }, false],
  ['20% coinsurance', {}, 0, { kind: 'coinsurance', rate: 0.2 }, true],
  ['20% coinsurance', { listed: true }, 0, { kind: 'copayPlusCoinsurance', copay: 0, rate: 0.2 }, false],
  ['20% coinsurance/office visit\nNo charge/MDLIVE visit', {}, /mdlive/, { kind: 'coinsurance', rate: 0 }, true],
  ['$30 copay per visit', {}, 0, { kind: 'copayAfterDeductible', amount: 30 }, true],
  ['$30 copay per visit', { listed: true }, 0, { kind: 'copay', amount: 30 }, false],
  ['$30 copay per visit; deductible waived', {}, 0, { kind: 'copay', amount: 30 }, false],
  ['$30 copayment/visit, deductible does not apply', {}, 0, { kind: 'copay', amount: 30 }, false],
  ['30% coinsurance after deductible', {}, 0, { kind: 'coinsurance', rate: 0.3 }, true],
  ['30% coinsurance after deductible', { listed: true }, 0, { kind: 'coinsurance', rate: 0.3 }, true],
  ['No charge after deductible', {}, 0, { kind: 'coinsurance', rate: 0 }, true],
  ['No charge\nDeductible waived', {}, 0, { kind: 'copay', amount: 0 }, false],
  ['$150 copay/visit, plus 20%\ncoinsurance\nDeductible does not apply', {}, 0, { kind: 'copayPlusCoinsurance', copay: 150, rate: 0.2 }, false],
  ['$300 copay per visit, then 20% coinsurance; deductible waived', {}, 0, { kind: 'copayPlusCoinsurance', copay: 300, rate: 0.2 }, false],
  ['$100 copay + 10% coinsurance', { listed: true }, 0, { kind: 'copayPlusCoinsurance', copay: 100, rate: 0.1 }, false],
  ['$500 copay/day, for 3 days per\nyear\nDeductible does not apply', {}, 0, { kind: 'perDayCopay', amount: 500, maxDays: 3, perYear: true }, false],
  ['$250 copay per day up to 5 days per admission, deductible waived', {}, 0, { kind: 'perDayCopay', amount: 250, maxDays: 5, perYear: false }, false],
  ['$1,000 copay/admission\nDeductible does not apply', {}, 0, { kind: 'copay', amount: 1000 }, false],
  ['$1,500 per admission', {}, 0, { kind: 'copayAfterDeductible', amount: 1500 }, true],
  [RX_WRAPPED + '\nDeductible does not apply', {}, 0, { kind: 'copay', amount: 12 }, false],
  [RX_WRAPPED + '\nDeductible does not apply', {}, /90 days/, { kind: 'copay', amount: 24 }, false],
  [RX_WRAPPED, {}, /90 days/, { kind: 'copayAfterDeductible', amount: 24 }, true],
  ['20% coinsurance but not more\nthan $250/prescription (retail &\nhome delivery 30 days)\nDeductible does not apply', { specialty: true }, 0, { kind: 'specialty', rate: 0.2, maxPerFill: 250, afterDeductible: false }, false],
  ['30% coinsurance but not more\nthan $250/prescription (retail &\nhome delivery 30 days)', { specialty: true }, 0, { kind: 'specialty', rate: 0.3, maxPerFill: 250, afterDeductible: true }, true],
  ['50% coinsurance, up to $500 per fill\nDeductible does not apply', { specialty: true }, 0, { kind: 'specialty', rate: 0.5, maxPerFill: 500, afterDeductible: false }, false],
  ['20% coinsurance after deductible', { specialty: true }, 0, { kind: 'coinsurance', rate: 0.2 }, true],
  [RETAIL_MAIL, {}, /mail/, { kind: 'copayAfterDeductible', amount: 25 }, true],
  [RETAIL_MAIL, { listed: true }, /retail/, { kind: 'copay', amount: 10 }, false],
  [TIERED, { listed: true }, /virtual/, { kind: 'copay', amount: 0 }, false],
  [TIERED, { listed: true }, /tier 2/, { kind: 'copay', amount: 30 }, false],
  [TIERED, { listed: true }, /tier 1/, { kind: 'copay', amount: 15 }, false],
  ['Not covered', {}, 0, { kind: 'notCovered' }, true],
  ['$10 copay after deductible (retail); $20 copay after deductible (mail order)', {}, /mail/, { kind: 'copayAfterDeductible', amount: 20 }, true],
  ['Lab: No charge\nX-ray: 20% coinsurance after deductible', {}, /x-ray/, { kind: 'coinsurance', rate: 0.2 }, true],
  ['Lab: No charge\nX-ray: 20% coinsurance after deductible', {}, /lab/, { kind: 'coinsurance', rate: 0 }, true],
  ['20% coinsurance at an\noutpatient facility\n20% coinsurance in the office', {}, /office/, { kind: 'coinsurance', rate: 0.2 }, true],
  ['$45 copay/visit for Physical,\nSpeech, Hearing & Occupational\ntherapy**\n$45 copay/visit for Chiropractic\ncare**\n**Deductible does not apply', {}, /chiropractic/, { kind: 'copay', amount: 45 }, false],
  ['$0 copay', {}, 0, { kind: 'coinsurance', rate: 0 }, true],
  ['0% coinsurance', {}, 0, { kind: 'coinsurance', rate: 0 }, true],
  ['10% co-insurance after deductible', {}, 0, { kind: 'coinsurance', rate: 0.1 }, true],
  ['$25 co-pay; deductible does not apply', {}, 0, { kind: 'copay', amount: 25 }, false],
  ['Covered in full', {}, 0, { kind: 'coinsurance', rate: 0 }, true],
  ['Covered in full', { listed: true }, 0, { kind: 'copay', amount: 0 }, false],
  ['$45 copay/office visit**\n**Deductible does not apply', {}, 0, { kind: 'copay', amount: 45 }, false],
  ['$40 copay (30-day supply)\n$80 copay (90-day supply via mail)', { listed: true }, /90/, { kind: 'copay', amount: 80 }, false],
  ['No charge/Tier 1\n20% coinsurance/Non-Tier 1', {}, /non-tier/, { kind: 'coinsurance', rate: 0.2 }, true],
  ['$75 copay per visit, subject to deductible', { listed: true }, 0, { kind: 'copayAfterDeductible', amount: 75 }, true],
  ['You pay nothing', {}, 0, { kind: 'coinsurance', rate: 0 }, true],
  ['20% coinsurance up to $1,000 per admission', {}, 0, { kind: 'coinsurance', rate: 0.2 }, true],
  ['$20 copay/visit\nDeductible does not apply', {}, 0, { kind: 'copay', amount: 20 }, false],
  // "First N visits, then": the first clause is the rule (low confidence, see below), never copay plus coinsurance on every visit.
  ['$30 copay for first 3 visits, then 20% coinsurance thereafter', { listed: true }, 0, { kind: 'copay', amount: 30 }, false],
  ['$30 copay for first 3 visits, then 20% coinsurance thereafter', {}, 0, { kind: 'copayAfterDeductible', amount: 30 }, true],
  // "$0 copay ..., plus 20% coinsurance" is 20% coinsurance, with the cell's deductible treatment.
  ['$0 copay/visit, plus 20% coinsurance', {}, 0, { kind: 'coinsurance', rate: 0.2 }, true],
  ['$0 copay/visit, plus 20% coinsurance; deductible waived', {}, 0, { kind: 'copayPlusCoinsurance', copay: 0, rate: 0.2 }, false],
  ['$0 copay, plus 20% coinsurance', { listed: true }, 0, { kind: 'copayPlusCoinsurance', copay: 0, rate: 0.2 }, false],
  // Per-year caps and minimums never become a per-fill maximum or a clause of their own.
  ['20% coinsurance up to $1,500 per calendar year', { specialty: true }, 0, { kind: 'coinsurance', rate: 0.2 }, true],
  ['20% coinsurance, $1,500 maximum per calendar year', { specialty: true }, 0, { kind: 'coinsurance', rate: 0.2 }, true],
  ['20% coinsurance, minimum $10, maximum $100 per prescription', { specialty: true }, 0, { kind: 'specialty', rate: 0.2, maxPerFill: 100, afterDeductible: true }, true],
  ['20% coinsurance, minimum $25', {}, 0, { kind: 'coinsurance', rate: 0.2 }, true],
];

console.log(`\n== Cell grammar (${cellCases.length} cells)`);
cellCases.forEach(([text, opts, pick, share, applies], i) => {
  const rows = interpretCell(text, { listedBeforeDeductible: opts.listed, specialty: opts.specialty });
  const row = typeof pick === 'number' ? rows[pick] : rows.find((r) => pick.test(r.clause.qualifier));
  const label = `cell ${String(i + 1).padStart(2)}: ${j(text).slice(0, 70)}${opts.listed ? ' [listed]' : ''}`;
  if (!row) {
    check(label, false, `no clause matched ${pick}; clauses: ${j(rows.map((r) => r.clause.qualifier))}`);
    return;
  }
  const ok = j(row.result.share) === j(share) && row.applies === applies;
  check(label, ok, `got ${j(row.result.share)} applies=${row.applies}; want ${j(share)} applies=${applies}`);
});
{
  // The wording a rule cannot price exactly is kept as a low-confidence note (a review item at import).
  const note = (text: string, opts: { specialty?: boolean } = {}) => interpretCell(text, { specialty: opts.specialty });
  const first = note('$30 copay for first 3 visits, then 20% coinsurance thereafter');
  check('first N visits: one clause, low confidence, the other clause stated', first.length === 1 && first[0].result.confidence === 'low' && /first 3 visits only, then 20% coinsurance/.test(first[0].result.note ?? ''), j(first.map((r) => r.result)));
  const thenCo = note('$300 copay per visit, then 20% coinsurance; deductible waived');
  check('"$300 copay per visit, then 20%" stays copay then coinsurance, confident', thenCo.length === 1 && thenCo[0].result.confidence === 'high', j(thenCo.map((r) => r.result)));
  const yearly = note('20% coinsurance, $1,500 maximum per calendar year', { specialty: true });
  check('yearly maximum: one clause, low confidence, note says per year', yearly.length === 1 && yearly[0].result.confidence === 'low' && /\$1,500 per year/.test(yearly[0].result.note ?? ''), j(yearly.map((r) => r.result)));
  const upTo = note('20% coinsurance up to $1,500 per calendar year', { specialty: true });
  check('"up to ... per calendar year": low confidence, not a per-fill maximum', upTo[0].result.confidence === 'low' && upTo[0].result.share?.kind === 'coinsurance', j(upTo.map((r) => r.result)));
  const min = note('20% coinsurance, minimum $10, maximum $100 per prescription', { specialty: true });
  check('stated minimum: low confidence with a note', min.length === 1 && min[0].result.confidence === 'low' && /minimum of \$10/.test(min[0].result.note ?? ''), j(min.map((r) => r.result)));
}

// ---------------------------------------------------------------------------
// 1b. SBC-details helpers
// ---------------------------------------------------------------------------

console.log('\n== SBC details helpers');
const eq = (name: string, got: unknown, want: unknown) => check(name, j(got) === j(want), `got ${j(got)}, want ${j(want)}`);
eq('oon amounts after the marker', outOfNetworkAmounts('For in-network providers: $1,000/individual or\n$3,000/family\nFor out-of-network providers: $2,250/individual or\n$6,750/family'), { individual: 2250, family: 6750 });
eq('oon amounts before the marker', outOfNetworkAmounts('$3,200 self-only / $6,400 family (in-network)\n$6,400 / $12,800 out-of-network'), { individual: 6400, family: 12800 });
eq('oon amounts with "no more than ... within a family"', outOfNetworkAmounts('For out-of-network providers: $5,500/individual -\nemployee only or $11,000/family maximum (no more\nthan $5,500 per individual - within a family)\nCombined medical/behavioral and pharmacy deductible'), { individual: 5500, family: 11000 });
eq('no oon amounts in an in-network-only answer', outOfNetworkAmounts('$750 individual / $1,500 family'), {});
eq('list: commas, "and", parentheses', splitSbcList('Penalties for failure to obtain pre-authorization (precert), certain drug coupon amounts, premiums, and health care this plan doesn\'t cover.'), ['Penalties for failure to obtain pre-authorization (precert)', 'Certain drug coupon amounts', 'Premiums', "Health care this plan doesn't cover"]);
eq('list: "Yes." prefix and "are covered before" suffix', splitSbcList('Yes. Office visits, generic drugs and preventive care are covered before you meet your deductible.'), ['Office visits', 'Generic drugs', 'Preventive care']);
eq('list: "and" inside an item stays', splitSbcList('Yes. In-network preventive care & immunizations, in-network generic and preferred brand preventive drugs.'), ['In-network preventive care & immunizations', 'In-network generic and preferred brand preventive drugs']);
eq('list: "No."', splitSbcList('No.'), []);
eq('condense: footnoted clauses', condenseCell('$30 copay/visit for Physical,\nSpeech therapy**\n$30 copay/visit for Chiropractic\ncare**\n**Deductible does not apply'), '$30 copay/visit for Physical, Speech therapy; $30 copay/visit for Chiropractic care; deductible does not apply');
eq('condense: two clauses', condenseCell('20% coinsurance/inpatient\nservices\n20% coinsurance/outpatient\nservices'), '20% coinsurance/inpatient services; 20% coinsurance/outpatient services');
eq('limits: caps and penalties only', limitSentences('$250 penalty for no out-of-network\nprecertification. Coverage is limited to\n100 visits annual max. (The limit is not\napplicable to some conditions.)'), ['$250 penalty for no out-of-network precertification.', 'Coverage is limited to 100 visits annual max.']);
eq('limits: "None"', limitSentences('None'), []);
eq('limits: nothing capped', limitSentences('You may have to pay for services that aren\'t preventive.'), []);
eq('row label: pregnancy office visits', sbcRowLabel('If you are pregnant', 'Office visits'), 'Pregnancy: office visits');
eq('row label: hospital physician fees', sbcRowLabel('If you have a hospital stay', 'Physician/surgeon fees'), 'Hospital stay: physician/surgeon fees');
eq('row label: transportation', sbcRowLabel('If you need immediate medical attention', 'Emergency medical\ntransportation'), 'Ambulance (emergency transportation)');

// ---------------------------------------------------------------------------
// 2. Synthetic fixtures, plain text
// ---------------------------------------------------------------------------

const FIX = path.join(__dirname, 'fixtures');
interface FixtureExpect {
  file: string;
  plan: Record<string, unknown>;
  review: string[];
  notReview: string[];
  warningsMatch?: RegExp[];
  notesMatch?: RegExp[];
  /** Hand-written expectations for plan.sbc. `otherRows` is checked by label order plus the rows listed in `rows`. */
  sbc: Omit<SbcDetails, 'otherRows'> & { otherRowLabels: string[]; rows: SbcDetails['otherRows'] };
}

const UNMODELED_LABELS = [
  'Outpatient surgery: physician/surgeon fees',
  'Ambulance (emergency transportation)',
  'Hospital stay: physician/surgeon fees',
  'Mental health: inpatient services',
  'Home health care',
  'Habilitation services',
  'Skilled nursing care',
  'Durable medical equipment',
  'Hospice services',
  "Children's eye exam",
  "Children's glasses",
  "Children's dental check-up",
];
const c = (amount: number): CostShare => ({ kind: 'copay', amount });
const cad = (amount: number): CostShare => ({ kind: 'copayAfterDeductible', amount });
const co = (rate: number): CostShare => ({ kind: 'coinsurance', rate });

const fixtures: FixtureExpect[] = [
  {
    file: 'northwind-gold-ppo.txt',
    plan: {
      name: 'Evergreen Gold PPO',
      insurer: 'Northwind Health Alliance',
      type: 'PPO',
      hsaEligible: false,
      hasOutOfNetworkCoverage: true,
      deductibleIndividual: 1500,
      deductibleFamily: 3000,
      oopMaxIndividual: 6500,
      oopMaxFamily: 13000,
      familyAccumulation: 'embedded',
      services: {
        pcp: c(30),
        specialist: c(60),
        telehealth: c(0),
        urgentCare: c(50),
        emergencyRoom: { kind: 'copayPlusCoinsurance', copay: 300, rate: 0.2 },
        inpatient: { kind: 'perDayCopay', amount: 250, maxDays: 5, perYear: false },
        outpatientSurgery: co(0.2),
        mentalHealth: c(30),
        physicalTherapy: c(40),
        chiroAcupuncture: c(40),
        labXray: co(0),
        echo: co(0),
        imaging: co(0.2),
        rxGeneric: c(10),
        rxPreferred: c(35),
        rxNonPreferred: c(70),
        rxSpecialty: { kind: 'specialty', rate: 0.3, maxPerFill: 200, afterDeductible: false },
      },
      tier1: { pcp: c(15), specialist: c(40) },
      mailOrder: { rxGeneric: c(25), rxPreferred: c(87.5), rxNonPreferred: c(175) },
      premiumPerPaycheck: { employee: 0, employeeSpouse: 0, employeeChildren: 0, family: 0 },
      limitsEntered: { deductibleIndividual: true, deductibleFamily: true, oopMaxIndividual: true, oopMaxFamily: true },
      // "If you are pregnant": office visits "No charge" (preventive care is listed before the
      // deductible), professional and facility services 20% after the deductible.
      maternity: { officeVisits: c(0), deliveryProfessional: co(0.2), deliveryFacility: co(0.2) },
    },
    review: ['services.chiroAcupuncture', 'services.labXray', 'premiumPerPaycheck', 'employerHSA', 'type', 'hsaEligible'],
    notReview: ['services.pcp', 'services.emergencyRoom', 'services.inpatient', 'tier1', 'mailOrder.rxPreferred', 'deductibleFamily', 'familyAccumulation', 'services.mentalHealth', 'maternity.officeVisits', 'maternity.deliveryFacility', 'oopMaxIndividual'],
    // Mixed mental-health cell: the office clause is priced, the other clause is a plan note.
    notesMatch: [/^Other outpatient mental health services: 20% after deductible; this estimate prices counselling visits at the office-visit rule\.$/],
    // Separate out-of-network deductible and limit ("Out-of-Network: $3,000 Individual / $6,000 Family").
    sbc: {
      outOfNetwork: {
        covered: true,
        emergencyCovered: true,
        deductibleIndividual: 3000,
        deductibleFamily: 6000,
        oopMaxIndividual: 13000,
        oopMaxFamily: 26000,
        typicalCoinsurance: 0.4,
        note: "Not covered out-of-network: prescription drugs, children's eye exam.",
      },
      notInOopLimit: ['Premiums', 'Balance-billed charges', "Health care this plan doesn't cover"],
      coveredBeforeDeductible: ['Preventive care', 'Primary care', 'Specialist', 'Urgent care and emergency room visits', 'Prescription drugs'],
      excludedServices: ['Cosmetic surgery', 'Dental care (Adult)', 'Long-term care', 'Private-duty nursing', 'Routine foot care', 'Weight loss programs'],
      otherCoveredServices: [
        'Acupuncture (12 visits per year)',
        'Bariatric surgery',
        'Chiropractic care',
        'Hearing aids (one pair every 36 months)',
        'Infertility treatment (diagnosis only)',
        'Non-emergency care when traveling outside the U.S.',
      ],
      limits: [
        { service: 'imaging', text: 'Preauthorization required.' },
        { service: 'outpatientSurgery', text: 'Preauthorization required.' },
        { service: 'emergencyRoom', text: 'Copay waived if admitted.' },
        { service: 'inpatient', text: 'Preauthorization required.' },
        { service: 'physicalTherapy', text: '30 visits per year.' },
      ],
      examples: [
        { key: 'baby', youPay: 3960, totalCost: 12700 },
        { key: 'diabetes', youPay: 1370, totalCost: 5600 },
        { key: 'fracture', youPay: 1250, totalCost: 2800 },
      ],
      otherRowLabels: UNMODELED_LABELS,
      rows: [
        { label: 'Home health care', inNetwork: '20% coinsurance after deductible', outOfNetwork: '40% coinsurance after deductible', limits: '60 visits per year.' },
        { label: 'Habilitation services', inNetwork: '$40 copay per visit, deductible waived', outOfNetwork: '40% coinsurance after deductible', limits: '30 visits per year.' },
        { label: 'Skilled nursing care', inNetwork: '20% coinsurance after deductible', outOfNetwork: '40% coinsurance after deductible', limits: '60 days per year.' },
        { label: "Children's eye exam", inNetwork: 'No charge', outOfNetwork: 'Not covered', limits: 'One exam per year.' },
      ],
    },
  },
  {
    file: 'bluepeak-hsa-3200.txt',
    plan: {
      name: 'Summit Saver HSA 3200',
      insurer: 'Bluepeak Health Cooperative',
      type: 'HDHP',
      hsaEligible: true,
      hasOutOfNetworkCoverage: true,
      deductibleIndividual: 3200,
      deductibleFamily: 6400,
      oopMaxIndividual: 6000,
      oopMaxFamily: 12000,
      familyAccumulation: 'aggregate',
      // "Preventive prescription drugs" are covered before the deductible.
      preventiveRxBeforeDeductible: true,
      services: {
        pcp: co(0.1),
        specialist: co(0.1),
        telehealth: cad(10),
        urgentCare: co(0.1),
        emergencyRoom: co(0.1),
        inpatient: co(0.1),
        outpatientSurgery: co(0.1),
        mentalHealth: co(0.1),
        physicalTherapy: co(0.1),
        chiroAcupuncture: co(0.1),
        labXray: co(0),
        echo: co(0),
        imaging: co(0.1),
        rxGeneric: cad(10),
        rxPreferred: cad(40),
        rxNonPreferred: cad(75),
        rxSpecialty: co(0.2),
      },
      mailOrder: { rxGeneric: cad(20), rxPreferred: cad(80), rxNonPreferred: cad(150) },
      limitsEntered: { deductibleIndividual: true, deductibleFamily: true, oopMaxIndividual: true, oopMaxFamily: true },
      // Every pregnancy row is 10% after the deductible: $1,000 of prenatal visits below the
      // $3,200 deductible costs $1,000 (not free).
      maternity: { officeVisits: co(0.1), deliveryProfessional: co(0.1), deliveryFacility: co(0.1) },
    },
    review: ['type', 'hsaEligible', 'premiumPerPaycheck', 'employerHSA'],
    notReview: ['services.chiroAcupuncture', 'services.telehealth', 'familyAccumulation', 'services.rxSpecialty', 'mailOrder.rxGeneric', 'maternity.officeVisits'],
    notesMatch: [/preventive(?:-list)? (?:drugs|medicines)/i],
    // Out-of-network amounts printed before the marker ("$6,400 / $12,800 out-of-network").
    sbc: {
      outOfNetwork: {
        covered: true,
        emergencyCovered: true,
        deductibleIndividual: 6400,
        deductibleFamily: 12800,
        oopMaxIndividual: 12000,
        oopMaxFamily: 24000,
        typicalCoinsurance: 0.3,
        note: 'Not covered out-of-network: telehealth visit, prescription drugs.',
      },
      notInOopLimit: ['Premiums', 'Balance-billing charges', "Health care this plan doesn't cover"],
      coveredBeforeDeductible: ['Preventive care', 'Preventive prescription drugs'],
      excludedServices: ['Acupuncture', 'Cosmetic surgery', 'Dental care (Adult)', 'Hearing aids', 'Long-term care', 'Private-duty nursing', 'Routine eye care (Adult)', 'Weight loss programs'],
      otherCoveredServices: ['Bariatric surgery', 'Chiropractic care (12 visits per year)', 'Infertility treatment'],
      limits: [
        { service: 'imaging', text: 'Prior authorization required.' },
        { service: 'inpatient', text: 'Prior authorization required.' },
        { service: 'physicalTherapy', text: '20 visits per year.' },
        { service: 'chiroAcupuncture', text: '12 visits per year.' },
      ],
      examples: [
        { key: 'baby', youPay: 4160, totalCost: 12700 },
        { key: 'diabetes', youPay: 3620, totalCost: 5600 },
        { key: 'fracture', youPay: 2800, totalCost: 2800 },
      ],
      otherRowLabels: UNMODELED_LABELS,
      rows: [
        { label: 'Durable medical equipment', inNetwork: '10% coinsurance after deductible', outOfNetwork: '30% coinsurance after deductible' },
        { label: 'Hospice services', inNetwork: 'No charge after deductible', outOfNetwork: '30% coinsurance after deductible' },
      ],
    },
  },
  {
    file: 'harborline-select-epo.txt',
    plan: {
      name: 'Coastal Select EPO',
      insurer: 'Harborline Health Plan, Inc.',
      type: 'EPO',
      hsaEligible: false,
      hasOutOfNetworkCoverage: false,
      deductibleIndividual: 750,
      deductibleFamily: 1500,
      oopMaxIndividual: 5000,
      oopMaxFamily: 10000,
      familyAccumulation: 'embedded',
      services: {
        pcp: c(25),
        specialist: c(45),
        telehealth: c(10),
        urgentCare: c(50),
        emergencyRoom: c(350),
        // Facility copays outside the deductible, physician/surgeon fees "No charge" but subject to it:
        // the doctor part of the bill goes to the deductible (share from the survey at pricing time).
        inpatient: { kind: 'copay', amount: 1000, doctorFees: { rate: 0 } },
        outpatientSurgery: { kind: 'copay', amount: 300, doctorFees: { rate: 0 } },
        mentalHealth: c(25),
        physicalTherapy: cad(25),
        // "Not covered", and the SBC says care the plan doesn't cover is outside the out-of-pocket limit.
        chiroAcupuncture: { kind: 'notCovered' },
        labXray: co(0),
        echo: co(0),
        imaging: cad(150),
        rxGeneric: c(15),
        rxPreferred: cad(40),
        rxNonPreferred: cad(80),
        rxSpecialty: { kind: 'specialty', rate: 0.5, maxPerFill: 500, afterDeductible: false },
      },
      mailOrder: { rxGeneric: c(30), rxPreferred: cad(80), rxNonPreferred: cad(160) },
      limitsEntered: { deductibleIndividual: true, deductibleFamily: true, oopMaxIndividual: true, oopMaxFamily: true },
      // Office visits "No charge" (listed before the deductible); professional services "No charge"
      // after the deductible; facility "$1,000 copay/admission", deductible does not apply.
      maternity: { officeVisits: c(0), deliveryProfessional: co(0), deliveryFacility: c(1000) },
    },
    review: ['type', 'premiumPerPaycheck'],
    notReview: ['hasOutOfNetworkCoverage', 'services.physicalTherapy', 'services.telehealth', 'mailOrder.rxPreferred', 'services.chiroAcupuncture', 'services.mentalHealth'],
    notesMatch: [/doctor fees for outpatient surgery go to the deductible/i, /doctor fees for hospital stays go to the deductible/i],
    // No out-of-network coverage except emergencies; no separate out-of-network amounts.
    sbc: {
      outOfNetwork: { covered: false, emergencyCovered: true },
      notInOopLimit: ['Premiums', "Health care this plan doesn't cover"],
      coveredBeforeDeductible: ['Office visits', 'Urgent care', 'Emergency room services', 'Generic drugs', 'Preventive care'],
      excludedServices: [
        'Acupuncture',
        'Bariatric surgery',
        'Chiropractic care',
        'Cosmetic surgery',
        'Dental care (Adult)',
        'Hearing aids',
        'Infertility treatment',
        'Long-term care',
        'Non-emergency care when traveling outside the United States or its territories',
        'Private-duty nursing',
        'Routine eye care (Adult)',
        'Weight loss programs',
      ],
      otherCoveredServices: ['Routine foot care'],
      limits: [
        { service: 'imaging', text: 'Prior authorization required.' },
        { service: 'emergencyRoom', text: 'Copay waived if admitted.' },
        { service: 'physicalTherapy', text: '30 visits per year.' },
      ],
      examples: [
        { key: 'baby', youPay: 1910, totalCost: 12700 },
        { key: 'diabetes', youPay: 1020, totalCost: 5600 },
        { key: 'fracture', youPay: 1225, totalCost: 2800 },
      ],
      otherRowLabels: UNMODELED_LABELS,
      rows: [
        { label: 'Ambulance (emergency transportation)', inNetwork: '$100 copay/trip', outOfNetwork: '$100 copay/trip' },
        { label: 'Mental health: inpatient services', inNetwork: '$1,000 copay/admission; deductible does not apply', outOfNetwork: 'Not covered' },
        { label: 'Durable medical equipment', inNetwork: '20% coinsurance', outOfNetwork: 'Not covered' },
        { label: "Children's dental check-up", inNetwork: 'Not covered', outOfNetwork: 'Not covered' },
      ],
    },
  },
];

function checkResult(prefix: string, r: SbcParseResult, fx: FixtureExpect) {
  const diffs = partialDiff(r.plan, fx.plan);
  check(`${prefix}: plan fields`, diffs.length === 0, diffs.join('\n        '));
  const reviewPaths = r.needsReview.map((n) => n.path);
  const missing = fx.review.filter((p) => reviewPaths.indexOf(p) < 0);
  check(`${prefix}: needsReview includes ${fx.review.length} expected paths`, missing.length === 0, `missing: ${missing.join(', ')}`);
  const extra = fx.notReview.filter((p) => reviewPaths.indexOf(p) >= 0);
  check(`${prefix}: confident fields not flagged`, extra.length === 0, `flagged: ${extra.join(', ')}`);
  check(`${prefix}: three coverage examples with consistent totals`, r.examples.length === 3 && r.examples.every((e) => e.deductibles + e.copayments + e.coinsurance + e.notCovered === e.youPay), j(r.examples));
  check(`${prefix}: no warnings`, r.warnings.length === 0, r.warnings.join(' | '));
  for (const rx of fx.notesMatch || []) check(`${prefix}: note ${rx}`, r.plan.notes.some((n) => rx.test(n)), j(r.plan.notes));
  check(`${prefix}: unmatched rows reported (DME, home health...)`, r.unmatchedRows.some((u) => /durable medical equipment/i.test(u.label)));
  check(`${prefix}: every field has source text`, r.fields.every((f) => typeof f.sourceText === 'string'));
  checkSbc(prefix, r, fx);
}

function checkSbc(prefix: string, r: SbcParseResult, fx: FixtureExpect) {
  const got = r.plan.sbc;
  if (!got) {
    check(`${prefix}: plan.sbc present`, false);
    return;
  }
  const { otherRowLabels, rows, ...rest } = fx.sbc;
  for (const k of Object.keys(rest) as (keyof typeof rest)[]) {
    check(`${prefix}: sbc.${k}`, j(got[k]) === j(rest[k]), `got  ${j(got[k])}\n        want ${j(rest[k])}`);
  }
  check(`${prefix}: sbc.otherRows labels`, j(got.otherRows.map((x) => x.label)) === j(otherRowLabels), j(got.otherRows.map((x) => x.label)));
  for (const row of rows) {
    const g = got.otherRows.find((x) => x.label === row.label);
    check(`${prefix}: sbc.otherRows "${row.label}"`, j(g) === j(row), `got ${j(g)}`);
  }
  const v = validatePlanDoc(JSON.parse(j(r.plan)));
  check(`${prefix}: plan with sbc validates and keeps the block unchanged`, v.ok && j(v.value.sbc) === j(got) && v.warnings.length === 0, v.ok ? j(v.warnings) : j(v.problems));
}

const textResults: Record<string, SbcParseResult> = {};
console.log('\n== Synthetic fixtures (plain text)');
for (const fx of fixtures) {
  const r = parseSbcText(fs.readFileSync(path.join(FIX, fx.file), 'utf8'));
  textResults[fx.file] = r;
  checkResult(fx.file, r, fx);
  // An SBC has no premiums: the imported plan has none entered (0 is not taken as a real $0 premium).
  check(`${fx.file}: no premium entered on import`, JSON.stringify(r.plan.premiumEntered) === JSON.stringify({ employee: false, employeeSpouse: false, employeeChildren: false, family: false }), JSON.stringify(r.plan.premiumEntered));
  const back = validatePlanDoc(JSON.parse(JSON.stringify(r.plan)));
  check(`${fx.file}: "not entered" survives validation`, back.ok && back.value.premiumEntered?.family === false);
}

// Insurer and network lines (the payer-id mapping itself is tested in tests/network/run.ts).
{
  const base = fs.readFileSync(path.join(FIX, 'northwind-gold-ppo.txt'), 'utf8');
  for (const fx of fixtures) {
    check(`${fx.file}: meta.insurer is the invented sponsor`, textResults[fx.file].meta.insurer === fx.plan.insurer, j(textResults[fx.file].meta));
    check(`${fx.file}: no network line, so no network`, textResults[fx.file].plan.network === undefined);
  }
  // Same synthetic plan, with a national carrier's name in the header (an identifier only).
  const carrier = (header: string, extra = '') =>
    parseSbcText(base.replace('Northwind Health Alliance: Evergreen Gold PPO', header).replace('=== QUESTIONS', `${extra}=== QUESTIONS`));
  const c1 = carrier('Anthem Insurance Companies: National Access Gold');
  check('carrier in header: insurer "Anthem"', c1.meta.insurer === 'Anthem' && c1.plan.insurer === 'Anthem', j(c1.meta));
  check('carrier in header: insurer recorded as a confident field', c1.fields.some((f) => f.path === 'insurer' && f.confidence === 'high'));
  const c2 = carrier('Aetna Life Insurance Company: Choice POS II Sample', 'Network: Choice POS II\n');
  check('explicit network line kept in plan.network', c2.plan.network === 'Choice POS II' && c2.plan.insurer === 'Aetna', j({ network: c2.plan.network, insurer: c2.plan.insurer }));
  const c3 = parseSbcText(base.replace('www.example-northwind.test/providers', 'www.uhc.com/find-a-doctor'));
  // The sponsor line is sometimes the employer, so a recognised carrier elsewhere beats an unrecognised sponsor.
  check('a carrier URL in the network answer beats an unrecognised sponsor', c3.plan.insurer === 'UnitedHealthcare', j(c3.plan.insurer));
  const c4 = parseSbcText(base.replace('Northwind Health Alliance: Evergreen Gold PPO', 'Evergreen Gold PPO').replace('www.example-northwind.test/providers', 'www.uhc.com/find-a-doctor'));
  check('no sponsor: carrier from the network-provider answer', c4.plan.insurer === 'UnitedHealthcare', j(c4.plan.insurer));
  const c5 = parseSbcText(base.replace('In-Network: $1,500', 'In-Network: $1,500'));
  check('"In-Network: $1,500" is not read as a network name', c5.plan.network === undefined, j(c5.plan.network));
}

// Preventive medicines before the deductible: only when the list names preventive drugs.
check('northwind ("Prescription drugs" before the deductible): no preventive-medicine flag', textResults['northwind-gold-ppo.txt'].plan.preventiveRxBeforeDeductible === undefined);
check('harborline ("Generic drugs" before the deductible): no preventive-medicine flag', textResults['harborline-select-epo.txt'].plan.preventiveRxBeforeDeductible === undefined);
check('bluepeak: the flag is a confident field with its source text', textResults['bluepeak-hsa-3200.txt'].fields.some((f) => f.path === 'preventiveRxBeforeDeductible' && f.value === true && f.confidence === 'high' && /preventive/i.test(f.sourceText)));
{
  const hsaText = fs.readFileSync(path.join(FIX, 'bluepeak-hsa-3200.txt'), 'utf8');
  const m = parseSbcText(hsaText.replace(/Preventive prescription drugs/g, 'Maintenance medications'));
  check('"maintenance medications" before the deductible also sets the flag', m.plan.preventiveRxBeforeDeductible === true, j(m.plan.preventiveRxBeforeDeductible));
  const v = validatePlanDoc(JSON.parse(j(textResults['bluepeak-hsa-3200.txt'].plan)));
  check('the flag survives validation', v.ok && v.value.preventiveRxBeforeDeductible === true);
}

// ---------------------------------------------------------------------------
// 2a. The insurer's coverage examples repriced with the engine (import review)
// ---------------------------------------------------------------------------
{
  console.log('\n== Coverage examples repriced');
  // Bluepeak HSA: deductible $3,200. The fracture example's whole $2,800 is below it and every
  // service is subject to it (crutches at the 10% "other" coinsurance after the deductible too),
  // so the person pays the full $2,800, exactly the SBC's figure: difference 0.
  const hsaCheck = checkCoverageExamples(textResults['bluepeak-hsa-3200.txt'].plan, textResults['bluepeak-hsa-3200.txt'].examples);
  const fr = hsaCheck.comparisons.find((c) => c.key === 'fracture')!;
  check('bluepeak fracture: engine $2,800 = the SBC (all below the $3,200 deductible)', Math.abs(fr.engineYouPay - 2800) < 0.01 && fr.difference === fr.engineYouPay - 2800, j(fr));
  check('bluepeak: all three within tolerance, one plain line', hsaCheck.allWithin && hsaCheck.comparisons.length === 3 && /^Checked against the insurer’s own three examples: within \$\d+ on all three\.$/.test(hsaCheck.line), hsaCheck.line);
  // Northwind's invented baby example, now priced on the SBC's own pregnancy rows (it was flagged as
  // off while the delivery used the $250/day hospital copay). Bills: prenatal $1,000 (office visits
  // "No charge", deductible waived -> 0); delivery $10,000 split by the survey's doctor share, both
  // parts 20% after the deductible, so the split does not matter: subject 10,000; anesthesia $900 as
  // a specialist visit at the $60 copay (outside the deductible); 4 tests $800 "No charge" after the
  // deductible (subject 800, 0% after). Subject 10,800, deductible 1,500, after-deductible owed if all
  // of it were past the deductible 2,000, share past it 9,300/10,800:
  // 60 + 1,500 + 2,000 x 9,300/10,800 = 3,282.22, plus the printed $60 "limits or exclusions" = 3,342.22
  // (the SBC says 3,960: within the $1,188 tolerance, 30% of 3,960).
  const ppo = checkCoverageExamples(textResults['northwind-gold-ppo.txt'].plan, textResults['northwind-gold-ppo.txt'].examples);
  const baby = ppo.comparisons.find((c) => c.key === 'baby')!;
  check('northwind baby on the pregnancy rows: 60 + 1,500 + 2,000 x 9,300/10,800 + 60 = 3,342.22', Math.abs(baby.engineYouPay - (60 + 1500 + (2000 * 9300) / 10800 + 60)) < 0.01, j(baby));
  check('northwind baby: now within tolerance', baby.withinTolerance === true, j(baby));
  // The diabetes example (drug tiers and fills not printed) is the one still outside tolerance: flagged with the rows to check.
  check('northwind: the worst example is flagged with its size and the rows to check', !ppo.allWithin && ppo.worst?.key === 'diabetes' && /^The insurer’s example for managing diabetes comes out \$[\d,]+ different from this calculator/.test(ppo.line) && /check the rows marked below/.test(ppo.line), ppo.line);
  check('tolerances: fracture max($250, 20%), the others max($500, 30%)', EXAMPLE_TOLERANCE.approximate.dollars === 250 && EXAMPLE_TOLERANCE.approximate.pct === 0.2 && EXAMPLE_TOLERANCE.informational.dollars === 500 && EXAMPLE_TOLERANCE.informational.pct === 0.3);
  check('no examples: says they were not checked', checkCoverageExamples(textResults['bluepeak-hsa-3200.txt'].plan, []).line.includes('could not be read'));
}

// ---------------------------------------------------------------------------
// 2b. Doctor fees under the deductible on copay plans
// ---------------------------------------------------------------------------
{
  console.log('\n== Doctor fees under the deductible');
  const epo = fs.readFileSync(path.join(FIX, 'harborline-select-epo.txt'), 'utf8');
  const ER_ROW = 'If you need immediate medical attention | Emergency room care | $350 copay/visit | $350 copay/visit | Copay waived if admitted.';
  check('fixture still has the ER row the variants replace', epo.includes(ER_ROW));
  // Two ER rows: a facility copay outside the deductible and physician fees at 20% after it.
  const split = parseSbcText(
    epo.replace(ER_ROW, 'If you need immediate medical attention | Emergency room facility fee | $350 copay/visit<br>Deductible does not apply | $350 copay/visit | Copay waived if admitted.\n| Emergency room physician fees | 20% coinsurance after deductible | 20% coinsurance after deductible | None')
  );
  check('ER facility copay + physician fees after the deductible: doctor fees recorded (20% after)', j(split.plan.services.emergencyRoom) === j({ kind: 'copay', amount: 350, doctorFees: { rate: 0.2 } }), j(split.plan.services.emergencyRoom));
  check('...with a note saying so', split.plan.notes.some((n) => /doctor fees for emergency room visits go to the deductible/i.test(n)), j(split.plan.notes));
  // One cell holding both: "$350 copay/visit facility fee** / 20% coinsurance/physician fee".
  const cell = parseSbcText(epo.replace(ER_ROW, 'If you need immediate medical attention | Emergency room care | $350 copay/visit facility fee**<br>20% coinsurance/physician fee after deductible<br>**Deductible does not apply | $350 copay/visit | None'));
  check('one ER cell with a facility copay and physician coinsurance: doctor fees recorded', j(cell.plan.services.emergencyRoom) === j({ kind: 'copay', amount: 350, doctorFees: { rate: 0.2 } }), j(cell.plan.services.emergencyRoom));
  // Physician fees also outside the deductible: nothing to record.
  const waived = parseSbcText(
    epo.replace('| Physician/surgeon fees | No charge | Not covered | None\nIf you need immediate', '| Physician/surgeon fees | No charge<br>Deductible does not apply | Not covered | None\nIf you need immediate')
  );
  check('outpatient surgeon fees outside the deductible: plain facility copay', j(waived.plan.services.outpatientSurgery) === j(c(300)), j(waived.plan.services.outpatientSurgery));
  // Facility charged by coinsurance: the doctor fees follow the same rule anyway; nothing to record.
  const coins = parseSbcText(epo.replace('| Facility fee (e.g., ambulatory surgery center) | $300 copay<br>Deductible does not apply |', '| Facility fee (e.g., ambulatory surgery center) | 20% coinsurance |'));
  check('facility coinsurance: no doctor-fee record', j(coins.plan.services.outpatientSurgery) === j(co(0.2)), j(coins.plan.services.outpatientSurgery));
  const v = validatePlanDoc(JSON.parse(j(split.plan)));
  check('a plan with doctor fees validates unchanged', v.ok && j(v.value.services.emergencyRoom) === j(split.plan.services.emergencyRoom) && v.warnings.length === 0, v.ok ? j(v.warnings) : j(v.problems));

  // Engine: the coverage-example fracture on the split plan, one person.
  // Bills: ER visit $2,000 (doctor part 14.2% = $284, the survey's national ER share, fixed here),
  // x-ray $300, 6 physical-therapy visits of $150. Plan: deductible $750; ER $350 facility copay,
  // doctor fees to the deductible then 20%; x-ray "No charge" after the deductible; therapy $25
  // copay after the deductible.
  // Hand-derived, in the order the care happens: ER copay 350; doctor fees 284 -> deductible (284);
  // x-ray 300 -> deductible (584); therapy visit 1: 150 -> deductible (734); visit 2: the last 16
  // of the deductible, then the $25 copay; visits 3-6: 4 x 25 = 100.
  // = 350 + 284 + 300 + 150 + 16 + 25 + 100 = 1,225 (the deductible $750 + copays 350 + 5 x 25).
  // The engine spreads deductible-eligible bills evenly through the year:
  //   new: subject 284 + 300 + 900 = 1,484, deductible 750; after-deductible amounts
  //        284 x 20% = 56.80 and 6 x 25 = 150 -> 350 + 750 + 206.80 x (1 - 750/1,484) = 1,202.29;
  //   before (doctor fees not counted): subject 1,200 -> 350 + 750 + 150 x (1 - 750/1,200) = 1,156.25.
  const bills = [
    { service: 'emergencyRoom' as const, quantity: 1, allowedTotal: 2000 },
    { service: 'labXray' as const, quantity: 1, allowedTotal: 300 },
    { service: 'physicalTherapy' as const, quantity: 6, allowedTotal: 900 },
  ];
  const o = { tier: 'employee' as const, paychecksPerYear: 26, tier1Providers: false, mailOrder: false, doctorFeeShares: { erVisitNotAdmitted: 0.142 } };
  const now = calculatePlanCostFromBills(split.plan, [{ name: 'Mia', bills }], o).totalOutOfPocket;
  const { doctorFees: _drop, ...plainEr } = split.plan.services.emergencyRoom as { kind: 'copay'; amount: number; doctorFees?: { rate: number } };
  const before = calculatePlanCostFromBills({ ...split.plan, services: { ...split.plan.services, emergencyRoom: plainEr } }, [{ name: 'Mia', bills }], o).totalOutOfPocket;
  check('fracture: engine with doctor fees = 1,202.29', Math.abs(now - 1202.29) < 0.01, String(now));
  check('fracture: engine before = 1,156.25', Math.abs(before - 1156.25) < 0.01, String(before));
  check('fracture: closer to the hand-derived 1,225 than before', Math.abs(now - 1225) < Math.abs(before - 1225), `${now} vs ${before}`);
  // The plan-card line says where the doctor fees went.
  const line = calculatePlanCostFromBills(split.plan, [{ name: 'Mia', bills }], o).people[0].items.find((it) => it.service === 'emergencyRoom')!;
  check('ER line: "doctor fees, about 14% of the bill, toward the deductible, then 20%"', /doctor fees, about 14% of the bill, toward the deductible, then 20%/.test(line.rule), line.rule);
  // A typed share wins over the survey share.
  const typed = { ...split.plan, services: { ...split.plan.services, emergencyRoom: { kind: 'copay' as const, amount: 350, deductibleShare: 0.3, doctorFees: { rate: 0.2 } } } };
  const t = calculatePlanCostFromBills(typed, [{ name: 'Mia', bills }], o).people[0].items.find((it) => it.service === 'emergencyRoom')!;
  check('typed doctor share (30%) wins over the survey share', /30% of the bill, as entered/.test(t.rule) && Math.abs(t.allowedTotal - 2000) < 1e-9, t.rule);
}

// ---------------------------------------------------------------------------
// 2c. Review fixes: uncovered care, the out-of-pocket question, drugs before the deductible,
//     physician rows, mail order (all on variants of the invented fixtures)
// ---------------------------------------------------------------------------
{
  console.log('\n== Not covered, out-of-pocket question, drug listing, physician rows, mail order');
  const epo = fs.readFileSync(path.join(FIX, 'harborline-select-epo.txt'), 'utf8');
  const ppoText = fs.readFileSync(path.join(FIX, 'northwind-gold-ppo.txt'), 'utf8');
  const NOT_INCLUDED = "What is not included in the out-of-pocket limit? | Premiums and health care this plan doesn't cover. |";
  const PRE_Q = /Are there services covered before you meet your deductible\? \| [^|]*\|/;
  check('harborline still has the answer the variants replace', epo.includes(NOT_INCLUDED));

  // Uncovered care: the standard answer lists it -> not covered, silently (a confident field).
  const std = textResults['harborline-select-epo.txt'];
  check('standard answer: chiropractic not covered, confident, no review', j(std.plan.services.chiroAcupuncture) === j({ kind: 'notCovered' }) && std.fields.some((f) => f.path === 'services.chiroAcupuncture' && f.confidence === 'high') && !std.needsReview.some((n) => n.path === 'services.chiroAcupuncture'));
  // The answer is there but does not list it: still not covered, with one review item on the row.
  const unlisted = parseSbcText(epo.replace(NOT_INCLUDED, 'What is not included in the out-of-pocket limit? | Premiums and balance-billed charges. |'));
  const items = unlisted.needsReview.filter((n) => n.path === 'services.chiroAcupuncture');
  check('answer without uncovered care: not covered, one review item on the row', j(unlisted.plan.services.chiroAcupuncture) === j({ kind: 'notCovered' }) && items.length === 1 && /does not mention care the plan doesn’t cover/.test(items[0].reason), j(items));
  // The engine: a $20,000 uncovered bill stays outside the $5,000 maximum and never makes other care cheaper.
  const o = { tier: 'employee' as const, paychecksPerYear: 26, tier1Providers: false, mailOrder: false };
  const chiro = { service: 'chiroAcupuncture' as const, quantity: 100, allowedTotal: 20000 };
  const img = { service: 'imaging' as const, quantity: 1, allowedTotal: 3000 };
  const withChiro = calculatePlanCostFromBills(std.plan, [{ name: 'A', bills: [chiro, img] }], o);
  const alone = calculatePlanCostFromBills(std.plan, [{ name: 'A', bills: [img] }], o);
  // Imaging alone: $3,000 subject to the $750 deductible, then the $150 copay -> 750 + 150 x (1 - 750/3000) = 862.50.
  check('harborline $3,000 MRI alone = 750 + 150 x 2250/3000 = 862.50', Math.abs(alone.totalOutOfPocket - 862.5) < 0.01, String(alone.totalOutOfPocket));
  check('...and the same with a $20,000 uncovered bill, which is reported apart', Math.abs(withChiro.totalOutOfPocket - 862.5) < 0.01 && Math.abs(withChiro.notCoveredCost - 20000) < 0.01, j({ oop: withChiro.totalOutOfPocket, nc: withChiro.notCoveredCost }));

  // The out-of-pocket question.
  const MAIN_OOP = /^What is the out-of-pocket limit for this plan\?.*\n/m;
  const noMain = ppoText.replace(MAIN_OOP, '');
  check('northwind variant without the main limit question', !MAIN_OOP.test(noMain));
  const penalty = parseSbcText(
    noMain.replace(/What is not included in the out-of-pocket limit\? \| [^|]*\|/, "What is not included in the out-of-pocket limit? | Premiums, a $300 per person penalty for no preauthorization, and health care this plan doesn't cover. |")
  );
  check('no limit question + "$300 penalty" in the not-included answer: the limit is not entered (never $300 or $0 priced)', penalty.plan.limitsEntered?.oopMaxIndividual === false && penalty.plan.limitsEntered?.oopMaxFamily === false && penalty.plan.oopMaxIndividual === 0, j({ v: penalty.plan.oopMaxIndividual, e: penalty.plan.limitsEntered }));
  check('...with a review item saying so', penalty.needsReview.some((n) => n.path === 'oopMaxIndividual' && /Not entered/.test(n.reason)));
  const unchecked = checkCoverageExamples(penalty.plan, penalty.examples);
  check('...and the coverage examples are not repriced against a $0 limit', unchecked.comparisons.length === 0 && !unchecked.allWithin && /were not checked/.test(unchecked.line), unchecked.line);
  const lines = ppoText.split('\n');
  const iMain = lines.findIndex((l) => /^What is the out-of-pocket limit for/.test(l));
  const iNot = lines.findIndex((l) => /^What is not included/.test(l));
  [lines[iMain], lines[iNot]] = [lines[iNot], lines[iMain]];
  const reordered = parseSbcText(lines.join('\n'));
  check('"not included" question listed first: the limit is still $6,500 / $13,000', reordered.plan.oopMaxIndividual === 6500 && reordered.plan.oopMaxFamily === 13000, j([reordered.plan.oopMaxIndividual, reordered.plan.oopMaxFamily]));
  const maxWording = parseSbcText(ppoText.replace('What is the out-of-pocket limit for this plan?', 'What is the out-of-pocket maximum?'));
  check('"out-of-pocket maximum?" wording is read, confidently', maxWording.plan.oopMaxIndividual === 6500 && !maxWording.needsReview.some((n) => n.path === 'oopMaxIndividual'), j(maxWording.needsReview.filter((n) => /oop/.test(n.path))));
  const unreadable = parseSbcText(ppoText.replace(/(What is the out-of-pocket limit for this plan\? \| )[^|]*\|/, '$1See your plan documents. |'));
  check('unreadable limit: not entered, review item', unreadable.plan.limitsEntered?.oopMaxIndividual === false && unreadable.needsReview.some((n) => n.path === 'oopMaxIndividual'));
  const noDed = parseSbcText(ppoText.replace(/^What is the overall deductible\?.*\n/m, ''));
  check('no deductible question: deductible not entered (not a real $0)', noDed.plan.limitsEntered?.deductibleIndividual === false && noDed.plan.limitsEntered?.deductibleFamily === false, j(noDed.plan.limitsEntered));
  const zeroDed = parseSbcText(ppoText.replace(/(What is the overall deductible\? \| )[^|]*\|/, '$1$0 |'));
  check('a $0 deductible read from the SBC is entered', zeroDed.plan.deductibleIndividual === 0 && zeroDed.plan.limitsEntered?.deductibleIndividual === true, j(zeroDed.plan.limitsEntered));
  const back = validatePlanDoc(JSON.parse(j(penalty.plan)));
  check('"not entered" limits survive validation', back.ok && back.value.limitsEntered?.oopMaxIndividual === false && back.value.limitsEntered?.deductibleIndividual === true);

  // Drugs before the deductible: each wording waives only its own tiers. Harborline's drug cells have no markers.
  const listing = (list: string) => parseSbcText(epo.replace(PRE_Q, `Are there services covered before you meet your deductible? | Yes. ${list} are covered before you meet your deductible. |`));
  const tiers = (r: SbcParseResult) => j([r.plan.services.rxGeneric, r.plan.services.rxPreferred, r.plan.services.rxNonPreferred]);
  const pref = listing('Office visits, preferred brand drugs and preventive care');
  check('"preferred brand drugs": preferred only', tiers(pref) === j([cad(15), c(40), cad(80)]), tiers(pref));
  const brand = listing('Office visits, brand-name drugs and preventive care');
  check('"brand-name drugs": preferred and non-preferred', tiers(brand) === j([cad(15), c(40), c(80)]), tiers(brand));
  const nonPref = listing('Office visits, non-preferred brand drugs and preventive care');
  check('"non-preferred brand drugs": non-preferred only', tiers(nonPref) === j([cad(15), cad(40), c(80)]), tiers(nonPref));
  const all = listing('Office visits, prescription drugs and preventive care');
  check('bare "prescription drugs": every tier', tiers(all) === j([c(15), c(40), c(80)]), tiers(all));
  const tierN = listing('Office visits, Tier 1 drugs and preventive care');
  check('"Tier 1 drugs" with rows named by name only: nothing waived, a review item', tiers(tierN) === j([cad(15), cad(40), cad(80)]) && tierN.needsReview.some((n) => n.path === 'services.rxGeneric' && /which tier is which/.test(n.reason)), j(tierN.needsReview.filter((n) => /rx/.test(n.path))));
  const odd = listing('Office visits, select maintenance-free drugs and preventive care');
  check('other drug wording: nothing waived, a review item', tiers(odd) === j([cad(15), cad(40), cad(80)]) && odd.needsReview.some((n) => /does not say which drug tier/.test(n.reason)), tiers(odd));
  // Northwind names its drug rows "Tier 2 - Preferred brand drugs": "Tier 2 drugs" maps to that row.
  const ppoTier = parseSbcText(ppoText.replace(PRE_Q, 'Are there services covered before you meet your deductible? | Yes. Preventive care and Tier 2 drugs. |'));
  check('"Tier 2 drugs" when the rows say which tier is which: preferred only', j([ppoTier.plan.services.rxGeneric, ppoTier.plan.services.rxPreferred, ppoTier.plan.services.rxNonPreferred]) === j([cad(10), c(35), cad(70)]), j([ppoTier.plan.services.rxGeneric, ppoTier.plan.services.rxPreferred, ppoTier.plan.services.rxNonPreferred]));
  check('preventive drugs keep their flag (no tier waived)', textResults['bluepeak-hsa-3200.txt'].plan.preventiveRxBeforeDeductible === true && j(textResults['bluepeak-hsa-3200.txt'].plan.services.rxPreferred) === j(cad(40)));

  // Physician rows use their service's page-1 listing: outpatient surgery listed before the deductible,
  // facility "$300 copay" (no marker), surgeon "20% coinsurance" (no marker): neither is subject to the
  // deductible, so nothing goes to it (before the fix the surgeon row ignored the listing and its
  // fees were sent to the deductible).
  let v = epo.replace(PRE_Q, 'Are there services covered before you meet your deductible? | Yes. Office visits, urgent care, emergency room services, outpatient surgery, generic drugs and preventive care are covered before you meet your deductible. |');
  v = v.replace('| Facility fee (e.g., ambulatory surgery center) | $300 copay<br>Deductible does not apply |', '| Facility fee (e.g., ambulatory surgery center) | $300 copay |');
  v = v.replace(/(If you have outpatient surgery[^\n]*\n)\| Physician\/surgeon fees \| No charge \|/, '$1| Physician/surgeon fees | 20% coinsurance |');
  const surg = parseSbcText(v);
  check('physician row follows the page-1 listing: plain facility copay, no doctor fees to the deductible', j(surg.plan.services.outpatientSurgery) === j(c(300)), j(surg.plan.services.outpatientSurgery));

  // Mail order without a printed amount: three retail fills, the copay part of copay + coinsurance tripled too.
  const mail = parseSbcText(epo.replace('| Preferred brand drugs | $40 copay (30-day supply)<br>$80 copay (90-day supply via mail) |', '| Preferred brand drugs | $20 copay plus 20% coinsurance (30-day supply); deductible waived |'));
  check('mail order from copay + coinsurance: copay x 3, same coinsurance, flagged', j(mail.plan.mailOrder.rxPreferred) === j({ kind: 'copayPlusCoinsurance', copay: 60, rate: 0.2 }) && mail.needsReview.some((n) => n.path === 'mailOrder.rxPreferred'), j(mail.plan.mailOrder.rxPreferred));

  // Maternity rows: a plan whose SBC prints only the office-visit row still gets a full block, the missing rows reviewed.
  const partial = parseSbcText(epo.replace(/\| Childbirth\/delivery professional services \|[^\n]*\n/, '').replace(/\| Childbirth\/delivery facility services \|[^\n]*\n/, ''));
  check('only the pregnancy office-visit row: delivery rows take the hospital-stay rule, reviewed', j(partial.plan.maternity) === j({ officeVisits: c(0), deliveryFacility: c(1000), deliveryProfessional: co(0) }) && partial.needsReview.some((n) => n.path === 'maternity.deliveryFacility'), j(partial.plan.maternity));
  const vm = validatePlanDoc(JSON.parse(j(textResults['bluepeak-hsa-3200.txt'].plan)));
  check('a plan with pregnancy rows validates unchanged', vm.ok && j(vm.value.maternity) === j(textResults['bluepeak-hsa-3200.txt'].plan.maternity));
  const bad = validatePlanDoc({ ...JSON.parse(j(textResults['bluepeak-hsa-3200.txt'].plan)), maternity: { officeVisits: { kind: 'bogus' } } });
  check('malformed pregnancy rows are dropped with a warning (the plan stays valid)', bad.ok && bad.value.maternity === undefined && bad.warnings.some((w) => /pregnancy rows ignored/.test(w)), bad.ok ? j(bad.warnings) : j(bad.problems));
}

// ---------------------------------------------------------------------------
// 3. Synthetic PDFs through pdfjs
// ---------------------------------------------------------------------------

async function pdfTests() {
  console.log('\n== Synthetic PDFs (pdfjs extraction + layout)');
  let splitRows = 0;
  for (const fx of fixtures) {
    const doc = parseSbcPlainText(fs.readFileSync(path.join(FIX, fx.file), 'utf8'));
    // A short page forces several page breaks and rows split across them.
    // Also force a few rows (multi-line drug and office-visit cells) to break across pages.
    const multi = doc.services.map((r, i) => (r.inNetwork.split('\n').length >= 2 ? i : -1)).filter((i) => i >= 0);
    const { bytes, stats } = renderSbcPdf(doc, { bottom: 470, splitRows: [multi[0], multi[2], multi[multi.length - 1]].filter((x) => x !== undefined) });
    splitRows += stats.splitRows;
    let r: SbcParseResult | null = null;
    try {
      r = await importSbc(bytes);
    } catch (e) {
      check(`${fx.file} (pdf): import`, false, String(e));
      continue;
    }
    const expected = JSON.parse(j(textResults[fx.file].plan));
    const diffs = partialDiff(r.plan, expected);
    check(`${fx.file} (pdf, ${stats.pages} pages, ${stats.splitRows} split rows): same plan as the text path`, diffs.length === 0, diffs.join('\n        '));
    const a = r.needsReview.map((n) => n.path).sort();
    const b = textResults[fx.file].needsReview.map((n) => n.path).sort();
    check(`${fx.file} (pdf): same needsReview paths`, j(a) === j(b), `pdf ${j(a)}\n        text ${j(b)}`);
    check(`${fx.file} (pdf): same warnings`, j(r.warnings) === j(textResults[fx.file].warnings), j(r.warnings));
    check(`${fx.file} (pdf): same examples`, j(r.examples) === j(textResults[fx.file].examples), `${j(r.examples)}`);
    check(`${fx.file} (pdf): meta`, r.meta.planName === textResults[fx.file].meta.planName && !!r.meta.coveragePeriod, j(r.meta));
    check(`${fx.file} (pdf): same SBC details (lists, rows, limits, out-of-network)`, j(r.plan.sbc) === j(textResults[fx.file].plan.sbc), `pdf  ${j(r.plan.sbc)}\n        text ${j(textResults[fx.file].plan.sbc)}`);
  }
  check('rendered PDFs include rows split across a page break', splitRows > 0, `split rows: ${splitRows}`);

  // Same fixtures with no ruling lines at all: rows are grouped by text spacing (fallback).
  for (const fx of fixtures) {
    const doc = parseSbcPlainText(fs.readFileSync(path.join(FIX, fx.file), 'utf8'));
    const { bytes } = renderSbcPdf(doc, { rules: false });
    const r = await importSbc(bytes);
    const diffs = partialDiff(r.plan, JSON.parse(j(textResults[fx.file].plan)));
    check(`${fx.file} (pdf without rules): same plan as the text path`, diffs.length === 0, diffs.join('\n        '));
    check(`${fx.file} (pdf without rules): warns that rows were grouped by spacing`, r.warnings.some((w) => /no ruling lines/.test(w)));
    check(`${fx.file} (pdf without rules): same excluded / other covered lists`, j(r.plan.sbc?.excludedServices) === j(textResults[fx.file].plan.sbc?.excludedServices) && j(r.plan.sbc?.otherCoveredServices) === j(textResults[fx.file].plan.sbc?.otherCoveredServices));
  }

  try {
    await importSbc(new TextEncoder().encode('hello, not a pdf').buffer);
    check('not a PDF -> NOT_A_PDF', false, 'no error');
  } catch (e) {
    check('not a PDF -> NOT_A_PDF', e instanceof SbcExtractError && e.code === 'NOT_A_PDF', String(e));
  }
  try {
    await importSbc(renderTextlessPdf());
    check('PDF without text layer -> NO_TEXT_LAYER', false, 'no error');
  } catch (e) {
    check('PDF without text layer -> NO_TEXT_LAYER', e instanceof SbcExtractError && e.code === 'NO_TEXT_LAYER', String(e));
  }
  // Caller's buffer must stay usable (pdfjs transfers what it is given).
  const doc = parseSbcPlainText(fs.readFileSync(path.join(FIX, fixtures[0].file), 'utf8'));
  const { bytes } = renderSbcPdf(doc);
  const buf = bytes.buffer.slice(0) as ArrayBuffer;
  await importSbc(buf);
  check('caller ArrayBuffer is not detached', buf.byteLength === bytes.length);
}

// ---------------------------------------------------------------------------
// 4. Optional real-document regression
// ---------------------------------------------------------------------------

async function localTests() {
  const dir = process.env.SBC_LOCAL_DIR || path.join(__dirname, '..', '..', 'local', 'sbc');
  if (!fs.existsSync(dir)) return;
  const pdfs = fs.readdirSync(dir).filter((f) => /\.pdf$/i.test(f)).sort();
  if (!pdfs.length) return;
  console.log(`\n== Local SBC regression (${dir}, ${pdfs.length} PDFs)`);
  for (const f of pdfs) {
    let r: SbcParseResult;
    try {
      r = await importSbc(fs.readFileSync(path.join(dir, f)));
    } catch (e) {
      check(`${f}: import`, false, String(e));
      continue;
    }
    check(`${f}: import (${r.fields.length} fields, ${r.needsReview.length} to review, ${r.warnings.length} warnings)`, true);
    const expFile = path.join(dir, f.replace(/\.pdf$/i, '.expected.json'));
    if (!fs.existsSync(expFile)) continue;
    const expected = JSON.parse(fs.readFileSync(expFile, 'utf8'));
    const flatten = (o: Record<string, unknown>, pre = ''): [string, unknown][] =>
      Object.keys(o).reduce<[string, unknown][]>((acc, k) => {
        const v = o[k];
        const p = pre ? `${pre}.${k}` : k;
        if (v && typeof v === 'object' && !Array.isArray(v) && !('kind' in (v as object)) && (pre === '' || pre === 'tier1')) return acc.concat(flatten(v as Record<string, unknown>, p));
        if (v && typeof v === 'object' && !Array.isArray(v) && !('kind' in (v as object))) return acc.concat(flatten(v as Record<string, unknown>, p));
        acc.push([p, v]);
        return acc;
      }, []);
    const reviewPaths = new Set(r.needsReview.map((n) => n.path));
    for (const [p, want] of flatten(expected)) {
      const got = p.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), r.plan);
      const flagged = reviewPaths.has(p) || reviewPaths.has(p.split('.').slice(0, 2).join('.'));
      check(`${f}: ${p}${flagged ? ' [needsReview]' : ''}`, j(got) === j(want), `got ${j(got)}, want ${j(want)}`);
    }
  }
}

(async () => {
  try {
    await pdfTests();
    await localTests();
  } catch (e) {
    check('test harness', false, e instanceof Error ? e.stack || e.message : String(e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) {
    console.log('Failed:\n  ' + failures.join('\n  '));
    process.exit(1);
  }
})();
