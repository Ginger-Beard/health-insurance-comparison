import type {
  CostShare,
  CoverageTier,
  MaternityShares,
  PersonUsage,
  PlanDoc,
  PriceAssumptions,
  RxMailKey,
  ServiceKey,
  TaxOptions,
  WorkspaceOptions,
} from './schema';
import { HEALTHCARE_FSA_MAX, pregnancyBundle } from './defaults';
import { priceTableFor } from '../data/prices';
import { doctorFeeShares } from './surveyTables';
import type { DoctorFeeMeasureKey } from './surveyTables';
import { acaOopLimitsFor, estimateRates, preTaxSavings, taxLimitsFor } from './tax';
import type { TaxPart, TaxProfile } from './tax';
import { hsaLegalLimit, resolveHsa } from './hsa';
import type { HsaResolution, HsaSettings } from './hsa';

/** Everything besides the plan and the people that changes a plan's cost. */
export interface CalcOptions extends WorkspaceOptions {
  tier: CoverageTier;
  /** From the plan set: 24 = semi-monthly, 26 = bi-weekly, 12 = monthly. */
  paychecksPerYear: number;
  /**
   * Your HSA settings, so the engine can tell whether the employer's HSA money is credited (it
   * may require a minimum own contribution) and price your own contribution (clamped to the legal
   * maximum). `calcOptionsFor` always fills it; `simulate` and `simulatePopulation` fill it from
   * their tax options when absent. Without it (direct engine calls in tests) the employer money is
   * always credited and `applyTaxes` reads `tax.hsaContribution` as a custom amount, still clamped.
   */
  hsa?: HsaSettings & { planYear?: number; holderAge?: number };
  /**
   * The federal per-person out-of-pocket limit: the ACA self-only maximum annual limitation on cost
   * sharing. It caps the one person on a self-only tier and every person on any other tier
   * (aggregate plans too). undefined (the usual case): looked up for `hsa.planYear`
   * (`acaOopLimitsFor`: the plan year's figure, else the nearest bundled year's), except on a plan
   * marked grandfathered (`PlanDoc.grandfathered`: no federal cap). null: no such cap (tests, the
   * insurer's coverage examples). A number: that cap.
   */
  perPersonOopLimit?: number | null;
  /**
   * The federal household out-of-pocket limit on tiers other than self-only (the ACA
   * other-than-self-only limit). undefined: follows `perPersonOopLimit` (looked up when that is
   * undefined; none when it is null; twice it when it is a number, the statutory relation). null:
   * none. A number: that cap.
   */
  householdOopLimit?: number | null;
  /**
   * Doctor part of facility bills by kind of event (the survey's `doctorFeeShare`), used for cost
   * shares that send doctor fees to the deductible (`doctorFees`) without a typed share.
   * `calcOptionsFor` fills it for the workspace's region; when absent, the national figures of the
   * price table for `hsa.planYear` are used.
   */
  doctorFeeShares?: Partial<Record<DoctorFeeMeasureKey, number>>;
}

/** The doctor-fee shares the options resolve to (national figures when the options carry none). */
export function resolvedDoctorFeeShares(options: Pick<CalcOptions, 'doctorFeeShares' | 'hsa'>): Partial<Record<DoctorFeeMeasureKey, number>> {
  return options.doctorFeeShares ?? doctorFeeShares(priceTableFor(options.hsa?.planYear), null);
}

/** Which doctor-fee measure a service's facility bill uses (null: none). */
export function doctorFeeKeyFor(service: ServiceKey, category: Category): DoctorFeeMeasureKey | null {
  if (service === 'emergencyRoom') return 'erVisitNotAdmitted';
  if (service === 'inpatient') return category === 'maternity' || category === 'birth' ? 'deliveryStay' : 'inpatientStayNonChildbirth';
  if (service === 'outpatientSurgery') return 'outpatientSurgery';
  return null;
}

/**
 * The doctor part of one item's bill on a copay or per-day-copay share: the typed
 * `deductibleShare`, else the survey share when the share says doctor fees go to the deductible.
 * `rate` = what you pay of the doctor part after the deductible. `fromSurvey` marks a survey share.
 */
export function doctorPart(share: CostShare, key: DoctorFeeMeasureKey | null, shares: Partial<Record<DoctorFeeMeasureKey, number>>): { share: number; rate: number; fromSurvey: boolean } | null {
  if (share.kind !== 'copay' && share.kind !== 'perDayCopay') return null;
  const rate = Math.max(0, Math.min(1, share.doctorFees?.rate ?? 0));
  if (share.deductibleShare !== undefined && share.deductibleShare > 0) return { share: Math.min(1, share.deductibleShare), rate, fromSurvey: false };
  if (!share.doctorFees || !key) return null;
  const s = shares[key];
  return s !== undefined && s > 0 ? { share: Math.min(1, s), rate, fromSurvey: true } : null;
}

const finiteCap = (v: number | null | undefined): number => (v === null || v === undefined || !Number.isFinite(v) || v < 0 ? Infinity : v);

/**
 * The federal out-of-pocket caps the options resolve to for a plan (Infinity for none): per person
 * (ACA self-only limit) and per household on other than self-only tiers (ACA other-than-self-only
 * limit). A grandfathered plan has none unless the options give numbers.
 */
export function federalOopCaps(options: Pick<CalcOptions, 'perPersonOopLimit' | 'householdOopLimit' | 'hsa'>, plan?: Pick<PlanDoc, 'grandfathered'>): { person: number; household: number } {
  const exempt = !!plan?.grandfathered;
  const looked = exempt ? null : acaOopLimitsFor(options.hsa?.planYear);
  const pp = options.perPersonOopLimit;
  const person = pp === undefined ? finiteCap(looked?.selfOnly) : finiteCap(pp);
  const hh = options.householdOopLimit;
  const household =
    hh !== undefined ? finiteCap(hh) : pp === undefined ? finiteCap(looked?.otherThanSelfOnly) : pp === null ? Infinity : finiteCap(2 * pp);
  return { person, household };
}

/** The federal per-person cap the options resolve to (Infinity for none). */
export function perPersonOopCap(options: Pick<CalcOptions, 'perPersonOopLimit' | 'householdOopLimit' | 'hsa'>, plan?: Pick<PlanDoc, 'grandfathered'>): number {
  return federalOopCaps(options, plan).person;
}

/**
 * A plan's out-of-pocket limits for a tier once the federal limits apply: what each person can pay
 * at most (`person`) and what the household can pay at most (`household`). Self-only tier: both are
 * min(plan individual maximum, federal self-only limit). Other tiers: each person min(plan
 * individual maximum when the plan is embedded, federal self-only limit); the household
 * min(plan family maximum, federal other-than-self-only limit) and, with `people` given (> 0), no
 * more than people x the per-person cap (a small household cannot reach a larger family maximum).
 */
export function tierOopLimits(
  plan: Pick<PlanDoc, 'oopMaxIndividual' | 'oopMaxFamily' | 'familyAccumulation' | 'grandfathered'>,
  tier: CoverageTier,
  options: Pick<CalcOptions, 'perPersonOopLimit' | 'householdOopLimit' | 'hsa'>,
  people?: number
): { person: number; household: number } {
  const caps = federalOopCaps(options, plan);
  if (tier === 'employee') {
    const cap = Math.min(plan.oopMaxIndividual, caps.person);
    return { person: cap, household: cap };
  }
  const person = plan.familyAccumulation === 'aggregate' ? caps.person : Math.min(plan.oopMaxIndividual, caps.person);
  let household = Math.min(plan.oopMaxFamily, caps.household);
  if (people !== undefined && people > 0) household = Math.min(household, people * person);
  return { person, household };
}

/**
 * Average hospital stay length after stays are added: the stays already on file (`prevStays` of
 * `prevDays` nights) plus `addedStays` of `addedDays` nights (7 + 2 nights = 2 stays of 4.5; total
 * nights exact). With no stays on file the added length is used as is. The saved usage shape has
 * one stay length per person, so this average is what `hospitalDaysPerStay` holds; a per-stay day
 * cap is priced on each stay's own length from the in-memory `CalcUsage.stayNights` list
 * (`addStays`), and on this average only when there is no list (a fractional stay count).
 */
export function combineStayLength(prevStays: number, prevDays: number, addedStays: number, addedDays: number): number {
  if (!(addedStays > 0)) return prevDays;
  if (!(prevStays > 0)) return addedDays;
  return (prevStays * prevDays + addedStays * addedDays) / (prevStays + addedStays);
}

/** The most stays kept as a per-stay list; beyond it (never in practice) the average is used. */
const MAX_LISTED_STAYS = 365;

/**
 * A person's usage as the engine sees it: the saved `PersonUsage` plus, in memory only, the nights
 * of each hospital stay. Never saved or read from files (`validate.ts` reads only the saved keys).
 */
export interface CalcUsage extends PersonUsage {
  /**
   * Nights of each hospital stay, one entry per stay, filled by `addStays` when stays of different
   * lengths are added to a year (the simulation, care patterns). Used only while its length equals
   * `hospitalStays`; `hospitalDaysPerStay` then holds the average.
   */
  stayNights?: number[];
}

/**
 * Each stay's nights for a usage: the in-memory list when it matches the stay count, else
 * `hospitalStays` stays of `hospitalDaysPerStay` nights when the count is a whole number, else null
 * (a fractional count: only the average is known).
 */
export function stayList(u: CalcUsage): number[] | null {
  if (u.stayNights && u.stayNights.length === u.hospitalStays) return u.stayNights;
  const n = u.hospitalStays;
  if (Number.isInteger(n) && n >= 0 && n <= MAX_LISTED_STAYS) return new Array<number>(n).fill(u.hospitalDaysPerStay);
  return null;
}

/**
 * Add `times` x the stays of `added` (its `hospitalStays` of `hospitalDaysPerStay` nights, or its
 * own `stayNights` list) to `target` in place: the count, the average length (`combineStayLength`)
 * and, whenever every count is whole, the per-stay list, so each stay keeps its own length (a
 * planned 7-night stay plus a random 2-night stay is 7 and 2 nights, not 2 stays of 4.5). Without a
 * length in `added` the stays take the target's current length. Call it before any other code has
 * added `added.hospitalStays` to the target.
 */
export function addStays(target: CalcUsage, added: Partial<CalcUsage>, times = 1): void {
  const addedStays = (added.hospitalStays ?? 0) * times;
  if (!(addedStays > 0)) return;
  const before = target.hospitalStays;
  const avgBefore = target.hospitalDaysPerStay;
  const nights = added.hospitalDaysPerStay ?? avgBefore;
  const prev = stayList(target);
  let addedList: number[] | null = null;
  if (prev && Number.isInteger(addedStays) && before + addedStays <= MAX_LISTED_STAYS) {
    const own = added.stayNights && added.stayNights.length === added.hospitalStays && Number.isInteger(times) ? added.stayNights : null;
    addedList = own ? Array.from({ length: times }, () => own).flat() : new Array<number>(addedStays).fill(nights);
  }
  target.hospitalStays = before + addedStays;
  if (prev && addedList) {
    const list = [...prev, ...addedList];
    target.stayNights = list;
    target.hospitalDaysPerStay = list.reduce((s, n) => s + n, 0) / list.length;
  } else {
    delete target.stayNights;
    target.hospitalDaysPerStay = combineStayLength(before, avgBefore, addedStays, nights);
  }
}

const nightsText = (n: number) => String(Math.round(n * 10) / 10);

/** "7 and 2 days", "7, 2 and 3 days"; past four stays "23 days in all". */
function stayLengthsText(list: readonly number[]): string {
  if (list.length > 4) return `${nightsText(list.reduce((s, n) => s + n, 0))} days in all`;
  const words = list.map(nightsText);
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]} days`;
}

/** One covered person as the engine sees them. `Person` from the schema satisfies this. */
export interface CalcPerson {
  name: string;
  usage: CalcUsage;
}

export type Category = 'visits' | 'hospital' | 'diagnostics' | 'prescriptions' | 'maternity' | 'birth';

export const categoryLabels: Record<Category, string> = {
  visits: 'Office visits & therapy',
  hospital: 'Hospital, ER & surgery',
  diagnostics: 'Labs & imaging',
  prescriptions: 'Prescriptions',
  maternity: 'Maternity',
  birth: 'Childbirth and newborn care',
};

export interface LineItem {
  service: ServiceKey;
  category: Category;
  label: string;
  /** Number of visits / fills / stays in the year. */
  quantity: number;
  /** Plain-English description of how the plan charges for it. */
  rule: string;
  /** Total negotiated price of these services before insurance. */
  allowedTotal: number;
  /** What you pay, before any out-of-pocket-maximum cap. */
  cost: number;
  /** Part of `cost` that went toward the deductible. */
  deductiblePortion: number;
  /** Price per visit / fill / stay used for this line. */
  unitPrice: number;
  /** Which price was used: this plan's looked-up network price, or the workspace's assumed price. */
  priceSource: 'network' | 'assumed';
  /** Care the plan does not cover: `cost` is the full bill, outside the deductible and every cap. */
  notCovered?: boolean;
}

export interface PersonResult {
  name: string;
  items: LineItem[];
  deductiblePaid: number;
  /** Sum of the covered line items before the out-of-pocket maximum (care the plan does not cover is in `notCoveredCost`). */
  uncappedTotal: number;
  /** Care the plan does not cover: the full bills, never capped. */
  notCoveredCost: number;
  /**
   * After this person's own cap: the plan's individual out-of-pocket maximum (employee-only, or an
   * embedded family plan) and, on any multi-person tier, the ACA self-only limit (aggregate plans too).
   */
  total: number;
  hitIndividualOopMax: boolean;
}

export interface PlanResult {
  planId: string;
  premiumPerPaycheck: number;
  annualPremiums: number;
  people: PersonResult[];
  categoryTotals: Record<Category, number>;
  /** Deductible and out-of-pocket max that apply to this coverage tier. */
  deductibleLimit: number;
  oopMaxLimit: number;
  deductiblePaid: number;
  /** Sum of every covered line item before any cap (care the plan does not cover is in `notCoveredCost`). */
  uncappedOutOfPocket: number;
  /** How much the out-of-pocket maximums took off. */
  oopMaxSavings: number;
  /** What you pay for covered care, after the caps: never above the out-of-pocket maximum. */
  totalOutOfPocket: number;
  /**
   * Care the plan does not cover (`notCovered` cost shares): the full bills, outside the deductible
   * and every out-of-pocket cap, on top of `totalOutOfPocket`. Included in `netCost`.
   */
  notCoveredCost: number;
  hitFamilyOopMax: boolean;
  /** Coverage tier the result was priced for. */
  tier: CoverageTier;
  /** The plan's employer HSA (or HRA) money for the tier, as offered. */
  employerHSANominal: number;
  /**
   * Employer HSA money actually credited: the nominal amount up to the legal HSA limit on an HSA
   * plan, 0 when the employer's minimum own contribution is not met or the holder is on Medicare,
   * and 0 on a plan that is not HSA-eligible. This is the amount subtracted below ("employer HSA"
   * in every formula means this credited amount).
   */
  employerHSAContribution: number;
  /** Employer money you would forfeit by not meeting the employer's minimum (or because of Medicare). */
  employerHSAForfeited: number;
  /** How your own HSA contribution was resolved (null when the options carried no HSA settings). */
  hsa: HsaResolution | null;
  /** Premiums + out-of-pocket + care the plan does not cover − employer HSA money credited. */
  netCost: number;
  /** Net cost in a year with no care at all. */
  bestCase: number;
  /**
   * Net cost in a year that hits the out-of-pocket maximum: premiums + the maximum − employer HSA
   * money. The plan's contractual limit for covered in-network care; care the plan does not cover
   * comes on top (so netCost − notCoveredCost ≤ worstCase).
   */
  worstCase: number;
}

export interface RawItem {
  service: ServiceKey;
  category: Category;
  label: string;
  quantity: number;
  share: CostShare;
  unitPrice: number;
  /** Days per stay, for per-day copays. */
  days?: number;
  /**
   * Hospital stays of different lengths: the days of each stay (one entry per stay; `quantity` is
   * their count, `days` their average and `unitPrice` the average stay's price). Per-stay copays
   * and day caps are then applied to each stay's own bill (`perStaySum`).
   */
  stays?: number[];
  /** Overrides the plain-English rule shown for this item. */
  rule?: string;
  /** The price assumption this item's unit price came from. */
  priceKey: keyof PriceAssumptions;
  /** Whether the unit price is this plan's network price or an assumed one. */
  priceSource?: 'network' | 'assumed';
  /** Doctor part of the bill that goes to the deductible on a copay share (see `doctorPart`). */
  pro?: { share: number; rate: number; fromSurvey: boolean };
  /** The doctor-fee measure of the bill (default from the service, `doctorFeeKeyFor`). */
  doctorFeeKey?: DoctorFeeMeasureKey;
  /** The doctor part is already priced as its own item (a delivery under the plan's pregnancy rows): never add `doctorFees`. */
  noDoctorPart?: boolean;
}

/** The plain-words note added to a line whose doctor fees go to the deductible. */
export function doctorFeeNote(pro: { share: number; rate: number; fromSurvey: boolean }): string {
  const pctText = `${Math.round(pro.share * 100)}% of the bill`;
  const after = pro.rate > 0 ? `, then ${Math.round(pro.rate * 100)}%` : '';
  return pro.fromSurvey ? `doctor fees, about ${pctText}, toward the deductible${after}` : `doctor fees (${pctText}, as entered) toward the deductible${after}`;
}

/** Attach each copay item's doctor part and say so in its rule. */
function withDoctorParts(items: RawItem[], options: CalcOptions): RawItem[] {
  const shares = resolvedDoctorFeeShares(options);
  return items.map((item) => {
    if (item.noDoctorPart) return item;
    const pro = doctorPart(item.share, item.doctorFeeKey ?? doctorFeeKeyFor(item.service, item.category), shares);
    if (!pro) return item;
    return { ...item, pro, rule: `${item.rule ?? describeShare(item.share)}; ${doctorFeeNote(pro)}` };
  });
}

/**
 * A cost share with the deductible waived (listed preventive medicines on a plan that pays them
 * before the deductible): coinsurance becomes the same percentage from the first dollar, a copay
 * after the deductible a plain copay, a specialty share applies without the deductible.
 */
export function waiveDeductible(share: CostShare): CostShare {
  switch (share.kind) {
    case 'coinsurance':
      return { kind: 'copayPlusCoinsurance', copay: 0, rate: share.rate };
    case 'copayAfterDeductible':
      return { kind: 'copay', amount: share.amount };
    case 'specialty':
      return { ...share, afterDeductible: false };
    case 'copay':
      return { kind: 'copay', amount: share.amount };
    case 'perDayCopay': {
      const { deductibleShare: _d, doctorFees: _f, ...rest } = share;
      return rest;
    }
    default:
      return share;
  }
}

/** A cost share without its doctor-fee part (`deductibleShare`, `doctorFees`): used where the doctor part is priced separately. */
export function withoutDoctorFees(share: CostShare): CostShare {
  if (share.kind !== 'copay' && share.kind !== 'perDayCopay') return share;
  const { deductibleShare: _d, doctorFees: _f, ...rest } = share;
  return rest as CostShare;
}

/** The plain words for care the plan does not cover (rule shown on its line). */
export const NOT_COVERED_RULE = 'Not covered by this plan: you pay the full price';

const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const pct = (r: number) => `${Math.round(r * 100)}%`;

export function describeShare(share: CostShare): string {
  switch (share.kind) {
    case 'copay':
      return share.amount === 0 ? 'No charge' : `${money(share.amount)} copay`;
    case 'coinsurance':
      return share.rate === 0 ? 'No charge after deductible' : `${pct(share.rate)} after deductible`;
    case 'copayAfterDeductible':
      return `${money(share.amount)} copay after deductible`;
    case 'copayPlusCoinsurance':
      return `${money(share.copay)} copay + ${pct(share.rate)}`;
    case 'perDayCopay':
      return `${money(share.amount)} copay per day, up to ${share.maxDays} days${share.perYear ? ' per year' : ' per stay'}`;
    case 'specialty':
      return `${pct(share.rate)}${share.afterDeductible ? ' after deductible' : ''} (${money(share.maxPerFill)} max per fill)`;
    case 'notCovered':
      return NOT_COVERED_RULE;
  }
}

/**
 * Sum of `f(price, days)` over an item's stays (or visits): each stay's own bill and days when the
 * item lists stays of different lengths (`RawItem.stays`; a stay's bill is the average stay's price
 * scaled by its days), else `quantity` x `f(unitPrice, days)`.
 */
function perStaySum(item: RawItem, f: (price: number, days: number) => number): number {
  const avg = item.days ?? 1;
  if (item.stays && item.stays.length > 0 && avg > 0) return item.stays.reduce((s, d) => s + f((item.unitPrice * d) / avg, d), 0);
  return item.quantity * f(item.unitPrice, avg);
}

/** Split one item into: cost not subject to the deductible, amount subject to it, and what you'd owe on that amount once the deductible is met. */
function evaluate(
  item: RawItem,
  ctx: { inpatientDaysUsed: number }
): { fixed: number; deductibleSubject: number; afterDeductible: number } {
  const { share, quantity, unitPrice } = item;
  const allowed = quantity * unitPrice;
  switch (share.kind) {
    case 'copay': {
      // With a doctor-fee part, the copay is charged against the facility part of the bill only,
      // so copay + deductible portion can never exceed the bill itself.
      const proShare = item.pro?.share ?? 0;
      return {
        fixed: perStaySum(item, (price) => Math.min(share.amount, price * (1 - proShare))),
        deductibleSubject: allowed * proShare,
        afterDeductible: allowed * proShare * (item.pro?.rate ?? 0),
      };
    }
    case 'copayPlusCoinsurance': {
      return {
        fixed: perStaySum(item, (price) => {
          const copay = Math.min(share.copay, price);
          return copay + share.rate * (price - copay);
        }),
        deductibleSubject: 0,
        afterDeductible: 0,
      };
    }
    case 'perDayCopay': {
      const proShare = item.pro?.share ?? 0;
      const deductibleSubject = allowed * proShare;
      const afterDeductible = deductibleSubject * (item.pro?.rate ?? 0);
      // Copays are charged against the facility part of the bill only.
      const facilityPerStay = unitPrice * (1 - proShare);
      if (share.perYear) {
        // The day limit is shared by every stay this person has during the year.
        const totalDays = quantity * (item.days ?? 1);
        const billableDays = Math.min(totalDays, Math.max(0, share.maxDays - ctx.inpatientDaysUsed));
        ctx.inpatientDaysUsed += totalDays;
        return { fixed: Math.min(share.amount * billableDays, quantity * facilityPerStay), deductibleSubject, afterDeductible };
      }
      // The day cap applies to each stay's own length.
      const fixed = perStaySum(item, (price, days) => Math.min(share.amount * Math.min(days, share.maxDays), price * (1 - proShare)));
      return { fixed, deductibleSubject, afterDeductible };
    }
    case 'coinsurance':
      return { fixed: 0, deductibleSubject: allowed, afterDeductible: allowed * share.rate };
    case 'copayAfterDeductible':
      return { fixed: 0, deductibleSubject: allowed, afterDeductible: perStaySum(item, (price) => Math.min(share.amount, price)) };
    case 'specialty': {
      const perFill = Math.min(unitPrice * share.rate, share.maxPerFill);
      return share.afterDeductible
        ? { fixed: 0, deductibleSubject: allowed, afterDeductible: quantity * perFill }
        : { fixed: quantity * perFill, deductibleSubject: 0, afterDeductible: 0 };
    }
    case 'notCovered':
      // The whole bill is yours, but outside the deductible and every cap: priced apart (`priceItems`).
      return { fixed: 0, deductibleSubject: 0, afterDeductible: 0 };
  }
}

/** A plan's network prices that may be used: finite, non-negative numbers only. */
export function networkPriceValues(plan: PlanDoc): Partial<PriceAssumptions> {
  const out: Partial<PriceAssumptions> = {};
  const values = plan.networkPrices?.values;
  if (!values) return out;
  for (const [k, v] of Object.entries(values) as [keyof PriceAssumptions, unknown][]) {
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) out[k] = v;
  }
  return out;
}

/** The prices the engine uses for one plan: its network price where it has one, else the assumed price. */
export function effectivePrices(plan: PlanDoc, prices: PriceAssumptions): PriceAssumptions {
  const own = networkPriceValues(plan);
  return Object.keys(own).length ? { ...prices, ...own } : prices;
}

function buildItems(plan: PlanDoc, person: CalcUsage, prices: PriceAssumptions, options: CalcOptions): RawItem[] {
  const items: RawItem[] = [];
  const add = (
    service: ServiceKey,
    category: Category,
    label: string,
    quantity: number,
    unitPrice: number,
    extra: Partial<RawItem> = {}
  ) => {
    if (quantity > 0) {
      const priceKey: keyof PriceAssumptions =
        service === 'inpatient' ? (category === 'maternity' ? 'delivery' : 'inpatientPerDay') : service;
      items.push({ service, category, label, quantity, unitPrice, share: plan.services[service], priceKey, ...extra });
    }
  };

  const useTier1 = options.tier1Providers && plan.tier1;
  const pcpShare = useTier1 ? plan.tier1!.pcp : plan.services.pcp;
  const specialistShare = useTier1 ? plan.tier1!.specialist : plan.services.specialist;
  const tierSuffix = plan.tier1 ? (useTier1 ? ' (Tier 1 provider)' : ' (non-Tier 1 provider)') : '';

  add('pcp', 'visits', 'Primary care visits', person.pcpVisits, prices.pcp, {
    share: pcpShare,
    rule: describeShare(pcpShare) + tierSuffix,
  });
  add('specialist', 'visits', 'Specialist visits', person.specialistVisits, prices.specialist, {
    share: specialistShare,
    rule: describeShare(specialistShare) + tierSuffix,
  });
  add('telehealth', 'visits', 'Telehealth visits', person.telehealthVisits, prices.telehealth);
  add('urgentCare', 'visits', 'Urgent care visits', person.urgentCareVisits, prices.urgentCare);
  add('mentalHealth', 'visits', 'Mental health visits', person.mentalHealthVisits, prices.mentalHealth);
  add('physicalTherapy', 'visits', 'Physical therapy visits', person.physicalTherapyVisits, prices.physicalTherapy);
  add('chiroAcupuncture', 'visits', 'Chiropractic / acupuncture visits', person.chiroAcupunctureVisits, prices.chiroAcupuncture);

  add('emergencyRoom', 'hospital', 'Emergency room visits', person.emergencyRoomVisits, prices.emergencyRoom);
  // Stays of different lengths (the in-memory per-stay list) are one line priced stay by stay:
  // per-stay copays and day caps on each stay's own days, per-year caps and the bill on the total.
  // Each stay counts at least one day.
  const stayDays = person.stayNights && person.hospitalStays > 0 && person.stayNights.length === person.hospitalStays ? person.stayNights.map((n) => Math.max(1, n || 1)) : null;
  if (stayDays && stayDays.some((d) => d !== stayDays[0])) {
    const avg = stayDays.reduce((s, d) => s + d, 0) / stayDays.length;
    add('inpatient', 'hospital', `Hospital stays (${stayLengthsText(stayDays)})`, stayDays.length, prices.inpatientPerDay * avg, { days: avg, stays: stayDays });
  } else {
    const days = Math.max(1, (stayDays ? stayDays[0] : person.hospitalDaysPerStay) || 1);
    add('inpatient', 'hospital', `Hospital stays (${days} day${days === 1 ? '' : 's'} each)`, person.hospitalStays, prices.inpatientPerDay * days, { days });
  }
  add('outpatientSurgery', 'hospital', 'Outpatient surgeries', person.outpatientSurgeries, prices.outpatientSurgery);

  add('labXray', 'diagnostics', 'Lab tests & X-rays', person.labXrayCount, prices.labXray);
  add('echo', 'diagnostics', 'Echocardiograms / ultrasounds', person.echoCount, prices.echo);
  add('imaging', 'diagnostics', 'MRI / CT scans', person.imagingCount, prices.imaging);

  // Prescriptions: 12 retail fills a year, or 4 mail-order fills of a 90-day supply.
  const rx = (service: RxMailKey, label: string, perMonth: number, price: number) => {
    if (options.mailOrder) {
      const share = plan.mailOrder[service];
      add(service, 'prescriptions', `${label} (90-day mail order)`, perMonth * 4, price * 3, {
        share,
        rule: `${describeShare(share)} per 90-day supply`,
      });
    } else {
      add(service, 'prescriptions', label, perMonth * 12, price);
    }
  };
  rx('rxGeneric', 'Generic drugs', person.genericRxPerMonth, prices.rxGeneric);
  rx('rxPreferred', 'Preferred brand drugs', person.preferredRxPerMonth, prices.rxPreferred);
  rx('rxNonPreferred', 'Non-preferred brand drugs', person.nonPreferredRxPerMonth, prices.rxNonPreferred);
  add('rxSpecialty', 'prescriptions', 'Specialty drugs', person.specialtyRxPerMonth * 12, prices.rxSpecialty);

  if (person.pregnancy) {
    const m = plan.maternity;
    if (m) {
      // The plan's own pregnancy office-visit row.
      add('specialist', 'maternity', 'Prenatal care (billed as one office visit)', pregnancyBundle.specialistVisits, prices.specialist, {
        share: m.officeVisits,
        rule: `${describeShare(m.officeVisits)} (the plan's pregnancy office-visit row)`,
      });
    } else {
      add('specialist', 'maternity', 'Prenatal care (billed as one office copay)', pregnancyBundle.specialistVisits, prices.specialist, {
        share: specialistShare,
        rule: describeShare(specialistShare) + tierSuffix,
      });
    }
    add('labXray', 'maternity', 'Prenatal labs & ultrasounds', pregnancyBundle.labXrayCount, prices.labXray);
    const delivery: RawItem = {
      service: 'inpatient',
      category: 'maternity',
      label: `Delivery (${pregnancyBundle.deliveryDays}-day hospital stay)`,
      quantity: 1,
      unitPrice: prices.delivery,
      share: plan.services.inpatient,
      priceKey: 'delivery',
      days: pregnancyBundle.deliveryDays,
    };
    items.push(...(m ? splitDelivery(delivery, m, options) : [delivery]));
  }

  return items;
}

/**
 * A childbirth stay on a plan with its own pregnancy rows (`PlanDoc.maternity`): the bill is split
 * by the survey's doctor part of a childbirth stay (`doctorFeeShare.deliveryStay`, as the options
 * resolve it) into a facility part priced by `deliveryFacility` (per-admission and per-day copays
 * per stay) and a professional part priced by `deliveryProfessional`. The split replaces the
 * hospital-stay rule's doctor fees: neither part gets `doctorFees` or a typed doctor share.
 */
export function splitDelivery(item: RawItem, m: MaternityShares, options: Pick<CalcOptions, 'doctorFeeShares' | 'hsa'>): RawItem[] {
  const s = Math.max(0, Math.min(1, resolvedDoctorFeeShares(options).deliveryStay ?? 0));
  const facility = withoutDoctorFees(m.deliveryFacility);
  const professional = withoutDoctorFees(m.deliveryProfessional);
  const out: RawItem[] = [
    {
      ...item,
      label: `${item.label}: facility`,
      unitPrice: item.unitPrice * (1 - s),
      share: facility,
      rule: `${describeShare(facility)} (the plan's childbirth facility row)`,
      noDoctorPart: true,
    },
  ];
  if (s > 0) {
    const { days: _days, ...rest } = item;
    out.push({
      ...rest,
      label: `${item.label}: doctors (about ${Math.round(s * 100)}% of the bill)`,
      unitPrice: item.unitPrice * s,
      share: professional,
      rule: `${describeShare(professional)} (the plan's childbirth professional row)`,
      noDoctorPart: true,
    });
  }
  return out;
}

/**
 * Estimate one plan's cost for the year.
 *
 * Deductible model: each person's deductible-eligible bills are treated as spread evenly
 * through the year, so the share of each bill that falls before/after the deductible is
 * the same for every service. Family coverage follows `plan.familyAccumulation`: "embedded"
 * (each person has their own individual deductible and out-of-pocket max inside the family
 * ones) or "aggregate" (the family amounts apply to everyone together). The federal limits apply
 * on top of the plan's own (`tierOopLimits`): no one person pays more than the ACA self-only
 * maximum annual limitation on cost sharing, even on an aggregate plan, and no household more than
 * the other-than-self-only limit; what a person would owe above their cap does not count toward the
 * family maximum. A grandfathered plan is exempt.
 * Premium and employer HSA come from the plan for `options.tier`.
 */
export function calculatePlanCost(
  plan: PlanDoc,
  people: readonly CalcPerson[],
  prices: PriceAssumptions,
  options: CalcOptions
): PlanResult {
  // This plan's own network prices (when the user looked them up) replace the assumed ones.
  const networkKeys = new Set(Object.keys(networkPriceValues(plan)));
  const planPrices = effectivePrices(plan, prices);
  return priceItems(
    plan,
    people.map((person) => ({
      name: person.name,
      items: withDoctorParts(buildItems(plan, person.usage, planPrices, options), options).map((item) => ({
        ...item,
        priceSource: networkKeys.has(item.priceKey) ? ('network' as const) : ('assumed' as const),
      })),
    })),
    options
  );
}

// ---------------------------------------------------------------------------
// Bills path: a person's year given as a list of bills (used by the population estimate)
// ---------------------------------------------------------------------------

/** What a bill is charged as: one of the plan's services, or preventive care (no charge in-network). */
export type BillService = ServiceKey | 'preventive';

/** One kind of care in a person's year, already priced: how many events and what they cost in total. */
export interface Bill {
  service: BillService;
  /** Number of visits / fills / stays. May be fractional (a year averaged over several people). */
  quantity: number;
  /** Total negotiated price of these events before insurance. */
  allowedTotal: number;
  /** Hospital stays only: total nights across the stays. */
  nights?: number;
  /** Display grouping; default from the service. */
  category?: Category;
  /** Display label; default from the service. */
  label?: string;
  /** Where the price came from (default 'assumed'). */
  priceSource?: 'network' | 'assumed';
  /** Which doctor-fee share applies to this facility bill (default from the service). */
  doctorFeeKey?: DoctorFeeMeasureKey;
  /** A fill on the preventive-medicine list: before the deductible on plans that pay those first. */
  preventiveList?: boolean;
  /**
   * Pregnancy care: 'prenatal' (visits, preventive by default) or 'delivery' (a childbirth stay,
   * the mother's or the newborn's share of it). On a plan with its own pregnancy rows
   * (`PlanDoc.maternity`) these use them (see `splitDelivery`); otherwise they are priced as before.
   */
  maternity?: 'prenatal' | 'delivery';
}

export interface BillsPerson {
  name: string;
  bills: readonly Bill[];
}

const BILL_DEFAULTS: Record<BillService, { category: Category; label: string }> = {
  preventive: { category: 'visits', label: 'Preventive care' },
  pcp: { category: 'visits', label: 'Primary care visits' },
  specialist: { category: 'visits', label: 'Specialist visits' },
  telehealth: { category: 'visits', label: 'Telehealth visits' },
  urgentCare: { category: 'visits', label: 'Urgent care visits' },
  mentalHealth: { category: 'visits', label: 'Mental health visits' },
  physicalTherapy: { category: 'visits', label: 'Physical therapy visits' },
  chiroAcupuncture: { category: 'visits', label: 'Chiropractic / acupuncture visits' },
  emergencyRoom: { category: 'hospital', label: 'Emergency room visits' },
  inpatient: { category: 'hospital', label: 'Hospital stays' },
  outpatientSurgery: { category: 'hospital', label: 'Outpatient surgeries' },
  labXray: { category: 'diagnostics', label: 'Lab tests & X-rays' },
  echo: { category: 'diagnostics', label: 'Echocardiograms / ultrasounds' },
  imaging: { category: 'diagnostics', label: 'MRI / CT scans' },
  rxGeneric: { category: 'prescriptions', label: 'Generic drugs' },
  rxPreferred: { category: 'prescriptions', label: 'Preferred brand drugs' },
  rxNonPreferred: { category: 'prescriptions', label: 'Non-preferred brand drugs' },
  rxSpecialty: { category: 'prescriptions', label: 'Specialty drugs' },
};

/** Bills smaller than this many events are treated as this many (only rounding produces them). */
const MIN_BILL_QUANTITY = 0.001;

const NO_CHARGE: CostShare = { kind: 'copay', amount: 0 };

/**
 * Turn bills into the engine's items. The unit price of a bill is its total over its quantity,
 * so a plan's copays apply per event and its coinsurance to the total.
 *
 * Fractional stays: a stay bill with quantity q and n nights has q stays of d = max(1, n / q)
 * days each (0-night stays count as one day, as in the usage path). A per-stay copay is charged
 * q times; a per-day copay is charged on min(d, max days) days per stay, q times (or, with a
 * per-year day limit, on min(q x d, days left) days). So a fraction of a stay pays the same
 * fraction of one average stay's copays, and the total never exceeds the facility bill.
 * Mail order: generic and preferred fills become 90-day fills (a third as many, same total) at
 * the plan's mail-order rule.
 */
function billItems(plan: PlanDoc, bills: readonly Bill[], options: CalcOptions): RawItem[] {
  const useTier1 = options.tier1Providers && plan.tier1;
  const items: RawItem[] = [];
  for (const bill of bills) {
    const allowed = Math.max(0, bill.allowedTotal);
    if (!(allowed > 0) && !(bill.quantity > 0)) continue;
    const quantity = Math.max(MIN_BILL_QUANTITY, bill.quantity);
    const defaults = BILL_DEFAULTS[bill.service];
    const category = bill.category ?? defaults.category;
    const label = bill.label ?? defaults.label;
    const priceSource = bill.priceSource ?? 'assumed';
    if (bill.maternity === 'prenatal' && plan.maternity) {
      const share = plan.maternity.officeVisits;
      items.push({ service: 'specialist', category, label, quantity, unitPrice: allowed / quantity, share, priceKey: 'specialist', priceSource, rule: `${describeShare(share)} (the plan's pregnancy office-visit row)`, noDoctorPart: true });
      continue;
    }
    if (bill.service === 'preventive') {
      items.push({ service: 'pcp', category, label, quantity, unitPrice: allowed / quantity, share: NO_CHARGE, priceKey: 'pcp', priceSource, rule: 'No charge (preventive care in-network)' });
      continue;
    }
    const service = bill.service;
    let share = plan.services[service];
    let rule: string | undefined;
    if (useTier1 && (service === 'pcp' || service === 'specialist')) {
      share = plan.tier1![service];
      rule = `${describeShare(share)} (Tier 1 provider)`;
    }
    // Listed preventive medicines on a plan that pays them before the deductible.
    const waived = !!bill.preventiveList && !!plan.preventiveRxBeforeDeductible;
    const waivedNote = ' (preventive-list medicine, before the deductible)';
    if (options.mailOrder && (service === 'rxGeneric' || service === 'rxPreferred' || service === 'rxNonPreferred')) {
      const mail = waived ? waiveDeductible(plan.mailOrder[service]) : plan.mailOrder[service];
      const fills = quantity / 3;
      items.push({ service, category, label: `${label} (90-day mail order)`, quantity: fills, unitPrice: allowed / fills, share: mail, priceKey: service, priceSource, rule: `${describeShare(mail)} per 90-day supply${waived ? waivedNote : ''}` });
      continue;
    }
    if (waived) {
      share = waiveDeductible(share);
      rule = `${describeShare(share)}${waivedNote}`;
    }
    const days = service === 'inpatient' ? Math.max(1, (bill.nights ?? 0) / quantity) : undefined;
    const priceKey: keyof PriceAssumptions = service === 'inpatient' ? (category === 'maternity' || category === 'birth' ? 'delivery' : 'inpatientPerDay') : service;
    if (service === 'inpatient' && bill.maternity === 'delivery' && plan.maternity) {
      items.push(...splitDelivery({ service, category, label, quantity, unitPrice: allowed / quantity, share, priceKey, priceSource, days: days! }, plan.maternity, options));
      continue;
    }
    items.push({ service, category, label, quantity, unitPrice: allowed / quantity, share, priceKey, priceSource, ...(days !== undefined ? { days } : {}), ...(rule ? { rule } : {}), ...(bill.doctorFeeKey ? { doctorFeeKey: bill.doctorFeeKey } : {}) });
  }
  return items;
}

/**
 * Estimate one plan's cost for a year given as bills per person (the population estimate's
 * path). Same deductible, coinsurance, copay, per-day copay and out-of-pocket rules, family
 * accumulation, premiums and employer HSA as `calculatePlanCost`; only the input differs.
 */
export function calculatePlanCostFromBills(plan: PlanDoc, people: readonly BillsPerson[], options: CalcOptions): PlanResult {
  return priceItems(
    plan,
    people.map((p) => ({ name: p.name, items: withDoctorParts(billItems(plan, p.bills, options), options) })),
    options
  );
}

/** The shared engine: items per person -> a plan result. */
function priceItems(plan: PlanDoc, people: readonly { name: string; items: RawItem[] }[], options: CalcOptions): PlanResult {
  const premiumPerPaycheck = plan.premiumPerPaycheck[options.tier];
  const hsa = options.hsa
    ? resolveHsa(plan, options.hsa, { tier: options.tier, paychecksPerYear: options.paychecksPerYear, planYear: options.hsa.planYear, holderAge: options.hsa.holderAge })
    : null;
  const employerHSANominal = Math.max(0, plan.employerHSA[options.tier] || 0);
  // Without HSA settings (direct engine calls): HSA plans' employer money up to the legal limit,
  // none on plans that are not HSA-eligible (an HRA only reimburses care).
  const employerHSAContribution = hsa
    ? hsa.employerCredited
    : plan.hsaEligible
      ? Math.min(employerHSANominal, hsaLegalLimit(options.tier, options.hsa?.planYear).total)
      : 0;
  const isFamily = options.tier !== 'employee';
  const aggregate = isFamily && plan.familyAccumulation === 'aggregate';
  const deductibleLimit = isFamily ? plan.deductibleFamily : plan.deductibleIndividual;
  // The plan's limits with the federal limits applied (see `tierOopLimits`): each person's own cap
  // and the household's.
  const limits = tierOopLimits(plan, options.tier, options, people.length);
  const oopMaxLimit = limits.household;

  const evaluated = people.map((person) => {
    const items = person.items;
    const ctx = { inpatientDaysUsed: 0 };
    const parts = items.map((item) => evaluate(item, ctx));
    const subject = parts.reduce((sum, p) => sum + p.deductibleSubject, 0);
    const fixed = parts.reduce((sum, p) => sum + p.fixed, 0);
    return { person, items, parts, subject, fixed };
  });

  // Each person's own out-of-pocket cap. Employee-only: the plan's individual maximum, at most the
  // federal self-only limit. Any multi-person tier: the federal self-only limit, and on an embedded
  // plan also the plan's individual maximum (whichever is lower).
  const personCap = limits.person;

  // How much of the deductible each person pays.
  let deductiblePaid: number[];
  if (aggregate) {
    // The family deductible is shared pro rata, by each person's deductible-eligible bills but no
    // more than they can still pay below their own cap after their copays (the same bound as the
    // embedded case below). Without it, care added for someone already at their cap would take
    // a larger share of the family deductible, which costs them nothing, and lower everyone
    // else's share. Without an ACA cap the bound never binds, as before.
    const room = evaluated.map((e) => Math.min(e.subject, Math.max(0, personCap - e.fixed)));
    const totalRoom = room.reduce((a, b) => a + b, 0);
    const paid = Math.min(totalRoom, deductibleLimit);
    deductiblePaid = room.map((r) => (totalRoom > 0 ? (paid * r) / totalRoom : 0));
  } else {
    // A person's deductible credit can't exceed what they can still pay before their own
    // out-of-pocket max once their copays are counted. Without this bound, someone already
    // at the individual max (e.g. from copays) would "pay" deductible dollars that cost them
    // nothing and shrink everyone else's share of the family deductible, so adding care for
    // that person could lower the family's total cost.
    deductiblePaid = evaluated.map((e) =>
      Math.min(e.subject, plan.deductibleIndividual, Math.max(0, personCap - e.fixed))
    );
    const sum = deductiblePaid.reduce((a, b) => a + b, 0);
    if (isFamily && sum > deductibleLimit) {
      deductiblePaid = deductiblePaid.map((d) => (d * deductibleLimit) / sum);
    }
  }

  const categoryTotals: Record<Category, number> = { visits: 0, hospital: 0, diagnostics: 0, prescriptions: 0, maternity: 0, birth: 0 };

  const peopleResults: PersonResult[] = evaluated.map((e, i) => {
    const beforeFraction = e.subject > 0 ? deductiblePaid[i] / e.subject : 0;
    const afterFraction = 1 - beforeFraction;
    const items: LineItem[] = e.items.map((item, j) => {
      const part = e.parts[j];
      if (item.share.kind === 'notCovered') {
        const bill = item.quantity * item.unitPrice;
        return {
          service: item.service,
          category: item.category,
          label: item.label,
          quantity: item.quantity,
          rule: item.rule ?? NOT_COVERED_RULE,
          allowedTotal: bill,
          cost: bill,
          deductiblePortion: 0,
          unitPrice: item.unitPrice,
          priceSource: item.priceSource ?? 'assumed',
          notCovered: true,
        };
      }
      const deductiblePortion = part.deductibleSubject * beforeFraction;
      const cost = part.fixed + deductiblePortion + part.afterDeductible * afterFraction;
      categoryTotals[item.category] += cost;
      return {
        service: item.service,
        category: item.category,
        label: item.label,
        quantity: item.quantity,
        rule: item.rule ?? describeShare(item.share),
        allowedTotal: item.quantity * item.unitPrice,
        cost,
        deductiblePortion,
        unitPrice: item.unitPrice,
        priceSource: item.priceSource ?? 'assumed',
      };
    });
    const uncappedTotal = items.reduce((sum, it) => sum + (it.notCovered ? 0 : it.cost), 0);
    const notCoveredCost = items.reduce((sum, it) => sum + (it.notCovered ? it.cost : 0), 0);
    const individualCap = personCap;
    const total = Math.min(uncappedTotal, individualCap);
    return {
      name: e.person.name,
      items,
      deductiblePaid: deductiblePaid[i],
      uncappedTotal,
      notCoveredCost,
      total,
      hitIndividualOopMax: uncappedTotal >= individualCap,
    };
  });

  const uncappedOutOfPocket = peopleResults.reduce((sum, p) => sum + p.uncappedTotal, 0);
  const afterIndividualCaps = peopleResults.reduce((sum, p) => sum + p.total, 0);
  const totalOutOfPocket = Math.min(afterIndividualCaps, oopMaxLimit);
  const notCoveredCost = peopleResults.reduce((sum, p) => sum + p.notCoveredCost, 0);
  const annualPremiums = premiumPerPaycheck * options.paychecksPerYear;

  return {
    planId: plan.id,
    premiumPerPaycheck,
    annualPremiums,
    people: peopleResults,
    categoryTotals,
    deductibleLimit,
    oopMaxLimit,
    deductiblePaid: deductiblePaid.reduce((a, b) => a + b, 0),
    uncappedOutOfPocket,
    oopMaxSavings: uncappedOutOfPocket - totalOutOfPocket,
    totalOutOfPocket,
    notCoveredCost,
    hitFamilyOopMax: afterIndividualCaps >= oopMaxLimit,
    tier: options.tier,
    employerHSANominal,
    employerHSAContribution,
    employerHSAForfeited: hsa ? hsa.employerForfeited : 0,
    hsa,
    netCost: annualPremiums + totalOutOfPocket + notCoveredCost - employerHSAContribution,
    bestCase: annualPremiums - employerHSAContribution,
    worstCase: annualPremiums + oopMaxLimit - employerHSAContribution,
  };
}

export interface TaxResult {
  /** Combined rate on premiums (fraction). Same as `premiumRate`; kept for compatibility. */
  rate: number;
  /**
   * Effective saving rate on each item (saving / amount, fractions). In estimate mode they come from
   * the exact with/without calculation, so they can sit between two brackets' rates; they differ when
   * the state taxes one of the items. For a zero amount, the rate on its first dollar.
   */
  premiumRate: number;
  hsaRate: number;
  fsaRate: number;
  premiumTaxSavings: number;
  /** HSA-eligible plans only: tax saved on your own HSA contributions. */
  hsaTaxSavings: number;
  /** Plans that are not HSA-eligible: tax saved on the FSA election. */
  fsaTaxSavings: number;
  /** The amounts the savings were worked out on. */
  premiumAmount: number;
  hsaAmount: number;
  fsaAmount: number;
  /** Saving from each tax (estimate mode); null in manual mode, where typed rates are applied flat. */
  byTax: Record<TaxPart, number> | null;
  /** FSA money elected but not spent (use it or lose it). */
  fsaForfeited: number;
  totalTaxSavings: number;
  /** Net cost after tax savings and any FSA forfeiture. */
  afterTaxNetCost: number;
  afterTaxBestCase: number;
  afterTaxWorstCase: number;
}

/**
 * The marginal rates (percentages) the tax options resolve to, for display: estimated from income in
 * 'estimate' mode (state 0 when none is selected), or the typed-in numbers in 'manual' mode. `local`
 * is the optional local rate in both modes.
 */
export function effectiveRatePercents(tax: TaxOptions, planYear?: number, people?: number): { federal: number; state: number; payroll: number; local: number } {
  const local = Math.max(0, Math.min(100, tax.localRate ?? 0));
  if (tax.mode === 'estimate') {
    const e = estimateRates({ income: tax.income, filingStatus: tax.filingStatus, state: tax.state, planYear, people, stateRateOverride: stateOverride(tax), ownWages: tax.ownWages, retirementDeferrals: tax.retirementDeferrals });
    return { federal: e.federal * 100, state: e.state * 100, payroll: (e.socialSecurity + e.medicare) * 100, local };
  }
  return { federal: tax.federalRate, state: tax.stateRate, payroll: tax.payrollRate, local };
}

/** The flat state rate (fraction) kept for a migrated workspace, or null to use the bundled figures. */
export function stateOverride(tax: TaxOptions): number | null {
  return tax.mode === 'estimate' && tax.useEnteredStateRate ? tax.stateRate / 100 : null;
}

/** The tax profile `preTaxSavings` needs, from the tax options (estimate mode). */
export function taxProfile(tax: TaxOptions, planYear?: number, people?: number): TaxProfile {
  return {
    income: tax.income,
    filingStatus: tax.filingStatus,
    state: tax.state,
    planYear,
    people,
    localRate: Math.max(0, Math.min(100, tax.localRate ?? 0)) / 100,
    stateRateOverride: stateOverride(tax),
    ownWages: tax.ownWages,
    retirementDeferrals: tax.retirementDeferrals,
  };
}

/**
 * Layer pre-tax savings on top of a plan result.
 * - Premiums are pre-tax on every plan unless `tax.premiumsAfterTax` (then they save nothing);
 *   HSA-eligible plans add your own HSA contributions (not a cost:
 *   the money stays yours, only the tax saved counts); other plans add the healthcare FSA election,
 *   and anything elected beyond the year's out-of-pocket costs is forfeited.
 * - Estimate mode: the exact saving, tax(income) - tax(income - pre-tax amounts), for federal and
 *   state income tax (each state's own treatment of premiums, HSA contributions and FSA elections),
 *   Social Security and Medicare, plus the local rate flat on all three (see `preTaxSavings`).
 * - Manual mode: the typed rates (federal + state + payroll + local) applied flat to every amount.
 * With `tax.enabled` false every saving is zero and the after-tax figures equal the plain ones.
 */
export function applyTaxes(plan: PlanDoc, result: PlanResult, tax: TaxOptions, planYear?: number): TaxResult {
  // Premiums the employer takes out after tax save nothing (`tax.premiumsAfterTax`).
  const premiumAmount = tax.premiumsAfterTax ? 0 : result.annualPremiums;
  // Your own HSA money: as resolved by the engine (choice, employer minimum, legal cap), or, for a
  // result priced without HSA settings, the typed amount clamped to [0, legal limit - employer money].
  const hsaAmount = !plan.hsaEligible
    ? 0
    : result.hsa
      ? result.hsa.ownAnnual
      : resolveHsa(
          { hsaEligible: true, employerHSA: { employee: 0, employeeSpouse: 0, employeeChildren: 0, family: 0, [result.tier]: result.employerHSAContribution } },
          { hsaChoice: 'custom', hsaContribution: tax.hsaContribution, employerHsaMinPerPaycheck: { employee: 0, employeeSpouse: 0, employeeChildren: 0, family: 0 }, onMedicare: tax.onMedicare },
          { tier: result.tier, paychecksPerYear: 0, planYear }
        ).ownAnnual;
  const fsaAmount = plan.hsaEligible || !tax.enabled ? 0 : Math.max(0, Math.min(tax.fsaContribution, planYear === undefined ? HEALTHCARE_FSA_MAX : taxLimitsFor(planYear).healthFsaLimit));

  let premiumRate = 0;
  let hsaRate = 0;
  let fsaRate = 0;
  let premiumTaxSavings = 0;
  let hsaTaxSavings = 0;
  let fsaTaxSavings = 0;
  let byTax: Record<TaxPart, number> | null = null;
  if (tax.enabled && tax.mode === 'estimate') {
    const s = preTaxSavings(taxProfile(tax, planYear, result.people.length), { premiums: premiumAmount, hsa: hsaAmount, fsa: fsaAmount });
    premiumRate = s.itemRate.premiums;
    hsaRate = s.itemRate.hsa;
    fsaRate = s.itemRate.fsa;
    premiumTaxSavings = s.byItem.premiums;
    hsaTaxSavings = s.byItem.hsa;
    fsaTaxSavings = s.byItem.fsa;
    byTax = s.byPart;
  } else if (tax.enabled) {
    const { federal, state, payroll, local } = effectiveRatePercents(tax, planYear, result.people.length);
    const combined = Math.max(0, Math.min(100, federal + payroll + state + local)) / 100;
    premiumRate = hsaRate = fsaRate = combined;
    premiumTaxSavings = combined * premiumAmount;
    hsaTaxSavings = combined * hsaAmount;
    fsaTaxSavings = combined * fsaAmount;
  }
  const totalTaxSavings = premiumTaxSavings + hsaTaxSavings + fsaTaxSavings;
  const forfeited = (outOfPocket: number) => Math.max(0, fsaAmount - outOfPocket);

  return {
    rate: premiumRate,
    premiumRate,
    hsaRate,
    fsaRate,
    premiumTaxSavings,
    hsaTaxSavings,
    fsaTaxSavings,
    premiumAmount,
    hsaAmount,
    fsaAmount,
    byTax,
    // The FSA pays what you owe for care, covered or not (care a plan excludes is often an eligible expense).
    fsaForfeited: forfeited(result.totalOutOfPocket + result.notCoveredCost),
    totalTaxSavings,
    afterTaxNetCost: result.netCost - totalTaxSavings + forfeited(result.totalOutOfPocket + result.notCoveredCost),
    afterTaxBestCase: result.bestCase - totalTaxSavings + forfeited(0),
    afterTaxWorstCase: result.worstCase - totalTaxSavings + forfeited(result.oopMaxLimit),
  };
}
