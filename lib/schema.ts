// Portable documents the app loads and saves. Nothing here is specific to an employer,
// an insurer or a household: real plans and real people only ever live in the user's
// browser or in JSON files they export.
//
// This file holds types and a few key lists only. Defaults live in `lib/defaults.ts`,
// validation in `lib/validate.ts`, household helpers in `lib/household.ts`.

/**
 * Version 2 replaced the workspace's flat `prices` with `priceBasis` + `priceLevel` (survey-based
 * typical/high prices with optional overrides). Version 1 documents are still read: see
 * `migratePrices` in lib/priceBasis.ts.
 *
 * Version 3 added `Workspace.estimateMode` ('population' | 'detailed') and the 'veryHeavy'
 * expected-care level. Older documents without `estimateMode` load in 'detailed' when they hold
 * detailed inputs (see `hasDetailedInputs` in lib/estimateMode.ts), else 'population'.
 *
 * Version 4 added `Person.age` (whole years) and `Person.coveredAs` (the tier slot: employee or
 * spouse vs covered child). `ageBand` is now always derived from `age`. Older people get an age
 * from their band (adult 40, child 9, infant 0), `coveredAs` from their band, and
 * `ageAssumed: true` so the UI can ask once for real ages.
 *
 * Version 5 added `tax.localRate` (default 0) and `tax.useEnteredStateRate`. Every state now has
 * bundled tax figures; an older estimate-mode workspace that typed a state rate for a state that
 * had none keeps that rate (`useEnteredStateRate: true`) until the user switches.
 *
 * Version 6 added `tax.hsaChoice` (how much of your own money goes into the HSA: 'none',
 * 'minimum', 'max' or 'custom') and `PlanDoc.premiumEntered` (which tiers' premiums the user has
 * actually entered; $0 is a valid premium). Older documents keep their typed HSA amount as
 * 'custom', and a tier's premium counts as entered when it is above 0.
 *
 * Version 7 added the optional `tax.ownWages` (the employee's own pay, asked only of married
 * couples filing jointly above the Social Security wage base). Older documents have none and keep
 * the earlier behaviour (household income treated as one earner's wages).
 *
 * Version 8 added three optional fields, all absent in older documents (which behave as before):
 * `CostShare.doctorFees` on copay and per-day-copay shares (doctor fees go to the deductible, the
 * doctor part of the bill taken from the survey at pricing time), `PlanDoc.preventiveRxBeforeDeductible`
 * (the plan pays listed preventive medicines before the deductible) and `Person.expectingBaby`
 * (an adult expecting a baby this plan year; the employee + children and family tiers may then
 * list no child yet, the baby being the child).
 *
 * Version 9 added the `CostShare` kind 'notCovered' (care the plan does not cover: the full bill is
 * yours, outside the deductible and every out-of-pocket cap), `PlanDoc.limitsEntered` (which of the
 * deductibles and out-of-pocket maximums were actually entered or read; one that was not blocks the
 * comparison instead of counting as $0) and the optional `PlanDoc.maternity` block (the SBC's own
 * pregnancy rows). Older documents have none of them: a deductible counts as entered, an
 * out-of-pocket maximum counts as entered when it is above 0 (see `limitEnteredFor`), and plans
 * without `maternity` are priced as before.
 *
 * Version 10 added five optional fields, all absent in older documents (which behave as before):
 * `PlanDoc.grandfathered` (the plan is exempt from the federal out-of-pocket limits, which the
 * engine otherwise applies on top of the plan's own maximums), `PlanDoc.employerHsaMinPerPaycheck`
 * (the plan's own minimum own HSA contribution for its employer money, per tier; absent = the
 * workspace's `tax.employerHsaMinPerPaycheck`), `tax.retirementDeferrals` (401(k)/403(b) deferrals
 * from pay, added back for Social Security and Medicare only), `tax.onMedicare` (the HSA holder is
 * on Medicare during the plan year: no HSA contributions) and `tax.premiumsAfterTax` (the employer
 * takes premiums out after tax: no pre-tax saving on them).
 */
export const SCHEMA_VERSION = 10;

/** Schema versions this app can read. */
export const READABLE_SCHEMA_VERSIONS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

// ---------------------------------------------------------------------------
// Coverage tiers
// ---------------------------------------------------------------------------

export type CoverageTier = 'employee' | 'employeeSpouse' | 'employeeChildren' | 'family';

export const COVERAGE_TIERS: readonly CoverageTier[] = ['employee', 'employeeSpouse', 'employeeChildren', 'family'];

export const coverageTierLabels: Record<CoverageTier, string> = {
  employee: 'Employee Only',
  employeeSpouse: 'Employee + Spouse',
  employeeChildren: 'Employee + Child(ren)',
  family: 'Employee + Family',
};

// ---------------------------------------------------------------------------
// Plans
// ---------------------------------------------------------------------------

/**
 * A copay plan whose SBC charges the facility a copay outside the deductible but sends the
 * physician/surgeon fees to the deductible. The doctor part of the bill goes toward the deductible
 * and, after it, `rate` of it is yours (0 = no charge, the usual case). Which part of the bill is
 * doctor fees comes from the survey (`doctorFeeShare` in the price table) at pricing time, so a
 * refreshed table updates saved plans; a typed `deductibleShare` on the cost share wins.
 */
export interface DoctorFees {
  rate: number;
}

/** How a plan charges for one unit of a service. */
export type CostShare =
  /**
   * Flat copay; the deductible does not apply to it. amount 0 = no charge.
   * `deductibleShare` (copay and perDayCopay): fraction of the bill that is doctor/surgeon fees, as
   * the user typed it; the doctor part goes to the deductible (then `doctorFees.rate` of it, else no
   * charge). `doctorFees` without `deductibleShare`: the survey's share is used (see `DoctorFees`).
   */
  | { kind: 'copay'; amount: number; deductibleShare?: number; doctorFees?: DoctorFees }
  /** You pay the full allowed price until the deductible is met, then `rate` of it. rate 0 = no charge after deductible. */
  | { kind: 'coinsurance'; rate: number }
  /** You pay the full allowed price until the deductible is met, then a flat copay (typical HDHP prescriptions). */
  | { kind: 'copayAfterDeductible'; amount: number }
  /** Flat copay plus a percentage of the rest; the deductible does not apply (typical PPO emergency room). */
  | { kind: 'copayPlusCoinsurance'; copay: number; rate: number }
  /** Copay per day up to a number of days. `perYear`: the day limit is per person per year, not per stay. */
  | { kind: 'perDayCopay'; amount: number; maxDays: number; perYear?: boolean; deductibleShare?: number; doctorFees?: DoctorFees }
  /** Percentage of the drug price with a per-fill maximum (specialty drugs). */
  | { kind: 'specialty'; rate: number; maxPerFill: number; afterDeductible: boolean }
  /**
   * The plan does not cover this care (version 9): you pay the full price, and it counts toward
   * neither the deductible nor any out-of-pocket maximum (the standard SBC answer to "What is not
   * included in the out-of-pocket limit?" lists "health care this plan doesn't cover").
   */
  | { kind: 'notCovered' };

export type CostShareKind = CostShare['kind'];

export const COST_SHARE_KINDS: readonly CostShareKind[] = [
  'copay',
  'coinsurance',
  'copayAfterDeductible',
  'copayPlusCoinsurance',
  'perDayCopay',
  'specialty',
  'notCovered',
];

export type ServiceKey =
  | 'pcp'
  | 'specialist'
  | 'telehealth'
  | 'urgentCare'
  | 'emergencyRoom'
  | 'inpatient'
  | 'outpatientSurgery'
  | 'mentalHealth'
  | 'physicalTherapy'
  | 'chiroAcupuncture'
  | 'labXray'
  | 'echo'
  | 'imaging'
  | 'rxGeneric'
  | 'rxPreferred'
  | 'rxNonPreferred'
  | 'rxSpecialty';

export const SERVICE_KEYS: readonly ServiceKey[] = [
  'pcp',
  'specialist',
  'telehealth',
  'urgentCare',
  'emergencyRoom',
  'inpatient',
  'outpatientSurgery',
  'mentalHealth',
  'physicalTherapy',
  'chiroAcupuncture',
  'labXray',
  'echo',
  'imaging',
  'rxGeneric',
  'rxPreferred',
  'rxNonPreferred',
  'rxSpecialty',
];

/** The four plan limits whose "entered" state is tracked (`PlanDoc.limitsEntered`). */
export type LimitKey = 'deductibleIndividual' | 'deductibleFamily' | 'oopMaxIndividual' | 'oopMaxFamily';

export const LIMIT_KEYS: readonly LimitKey[] = ['deductibleIndividual', 'deductibleFamily', 'oopMaxIndividual', 'oopMaxFamily'];

/** A plan's own pregnancy cost shares (see `PlanDoc.maternity`). */
export interface MaternityShares {
  officeVisits: CostShare;
  deliveryFacility: CostShare;
  deliveryProfessional: CostShare;
}

export const MATERNITY_KEYS: readonly (keyof MaternityShares)[] = ['officeVisits', 'deliveryFacility', 'deliveryProfessional'];

export type RxMailKey = 'rxGeneric' | 'rxPreferred' | 'rxNonPreferred';

export const RX_MAIL_KEYS: readonly RxMailKey[] = ['rxGeneric', 'rxPreferred', 'rxNonPreferred'];

export type PlanType = 'EPO' | 'PPO' | 'HDHP' | 'HMO' | 'POS' | 'Other';

export const PLAN_TYPES: readonly PlanType[] = ['EPO', 'PPO', 'HDHP', 'HMO', 'POS', 'Other'];

/** One medical plan, in-network rules only. */
export interface PlanDoc {
  /** Short unique slug within the plan set, e.g. "hsa-saver". */
  id: string;
  name: string;
  type: PlanType;
  hsaEligible: boolean;
  /** The insurer as printed on the plan's documents, e.g. "Northwind Health" (filled by the SBC importer or typed in). */
  insurer?: string;
  /** The provider network as printed on the plan's documents, e.g. "Wide Access Network". */
  network?: string;
  hasOutOfNetworkCoverage: boolean;
  deductibleIndividual: number;
  deductibleFamily: number;
  oopMaxIndividual: number;
  oopMaxFamily: number;
  /**
   * embedded: each person only has to meet the individual deductible / out-of-pocket max
   * inside the family ones. aggregate: the whole family amount must be met first.
   */
  familyAccumulation: 'embedded' | 'aggregate';
  /** Employee payroll deduction per paycheck, by coverage tier. */
  premiumPerPaycheck: Record<CoverageTier, number>;
  /**
   * Which tiers' premiums the user has entered (version 6). $0 is a valid premium, so a 0 only
   * counts once this says true. Absent (hand-built fixtures): a premium above 0 counts as entered.
   * The SBC importer sets every tier to false (an SBC has no premiums). See `premiumEnteredFor`.
   */
  premiumEntered?: Partial<Record<CoverageTier, boolean>>;
  /**
   * Which deductibles and out-of-pocket maximums were entered or read (version 9). A figure that
   * could not be read from an SBC is not entered (stored as 0, never priced): the comparison asks
   * for it instead. $0 is valid once entered (a plan may have no deductible). Absent flag (older
   * documents, hand-built fixtures): a deductible counts as entered, an out-of-pocket maximum when
   * it is above 0. See `limitEnteredFor` in lib/planInputs.ts.
   */
  limitsEntered?: Partial<Record<LimitKey, boolean>>;
  /**
   * The plan's own pregnancy rows (version 9), when its SBC prints them ("If you are pregnant":
   * office visits; childbirth/delivery professional services; childbirth/delivery facility
   * services). Present: prenatal visits use `officeVisits` and a delivery bill is split by the
   * survey's doctor part of a childbirth stay into a facility part (`deliveryFacility`) and a
   * professional part (`deliveryProfessional`), replacing the general hospital-stay rule and its
   * `doctorFees`. Absent: prenatal visits are free (preventive) and deliveries use the hospital-stay
   * rule, as before.
   */
  maternity?: MaternityShares;
  /**
   * Annual employer HSA contribution, by coverage tier. Counted only on HSA-eligible plans (and at
   * most up to the legal HSA limit); employer money on a plan that is not HSA-eligible (an HRA,
   * reachable only from an imported file) is not counted, because it only reimburses care.
   */
  employerHSA: Record<CoverageTier, number>;
  /**
   * HSA plans with employer money: the employee's own minimum contribution per paycheck this plan's
   * employer money requires, per tier (version 10). Absent tier or field: the workspace's
   * `tax.employerHsaMinPerPaycheck` for the tier (so older files behave the same).
   */
  employerHsaMinPerPaycheck?: Partial<Record<CoverageTier, number>>;
  /**
   * The plan is grandfathered (version 10): exempt from the federal out-of-pocket limits. Absent or
   * false: the engine caps the plan's maximums at the plan year's federal limits.
   */
  grandfathered?: boolean;
  services: Record<ServiceKey, CostShare>;
  /** Lower office copays for a preferred provider tier, when the plan has one. */
  tier1?: { pcp: CostShare; specialist: CostShare };
  /** 90-day mail-order copays (one fill covers three months). */
  mailOrder: Record<RxMailKey, CostShare>;
  /**
   * The plan pays listed preventive medicines before the deductible (its own share for the drug
   * tier, deductible waived), as HSA-qualified plans may under IRS Notice 2019-45. Set by the SBC
   * importer when "services covered before you meet your deductible" names preventive drugs; one
   * checkbox in the plan editor. The population estimate then prices the survey's preventive-list
   * fills that way; the plan's own list may differ.
   */
  preventiveRxBeforeDeductible?: boolean;
  /** Free-text caveats shown on the plan's card (assumptions, document disagreements, items to verify). */
  notes: string[];
  /**
   * What the plan's Summary of Benefits and Coverage says about things the calculator does not
   * price (out-of-network care, equipment, exclusions...). Purely informational: it is shown in
   * "About this estimate" and on the plan card, and never affects a cost. Filled by the SBC
   * importer; absent for plans entered by hand.
   */
  sbc?: SbcDetails;
  /**
   * Negotiated prices for this plan's network, looked up by the user's own browser from a
   * public price-transparency service when the user asked for it (see lib/networkPrices/).
   * `values` replaces the workspace's assumed price for that plan only; everything else in
   * here is provenance shown to the user. Never bundled in the repository.
   */
  networkPrices?: NetworkPrices;
}

/** Where a network price came from: the clinician-rate table or hospitals' own posted rates. */
export type NetworkPricePartSource = 'professional' | 'hospital';

/** One billing code that went into a network price. Labels are the project's own words. */
export interface NetworkPricePart {
  code: string;
  label: string;
  /** Share of this part in the service's price (e.g. 0.5 for a mean of two codes). */
  weight: number;
  /** Units billed per visit (e.g. 3 x 15-minute therapy units). */
  units: number;
  specialty?: string;
  source: NetworkPricePartSource;
  median?: number;
  providerGroups?: number;
}

export interface NetworkPriceDetail {
  /** Whether `value` is used in place of the assumed price. */
  applied: boolean;
  value?: number;
  p25?: number;
  p75?: number;
  providerGroups?: number;
  hospitals?: number;
  medicare?: number;
  parts: NetworkPricePart[];
  /** Plain-English description of how the value was worked out. */
  method: string;
  /** Set when the figure failed a sanity rule; the assumption is kept and this says why. */
  flagged?: string;
}

export interface NetworkPriceSource {
  provider: 'ratecommons';
  baseUrl: string;
  /** The service's payer id, e.g. "anthem". */
  payer: string;
  /** The service's own network (product) label, e.g. "Anthem National Access". */
  product: string;
  /** Two-letter state code. */
  state: string;
  /** Where tests and scans are assumed to happen. */
  setting: 'hospital' | 'independent';
  /** ISO timestamp of the lookup. */
  fetchedAt: string;
  /** The service's data-build timestamp for this payer, when it reported one. */
  dataBuilt?: string;
}

export interface NetworkPrices {
  values: Partial<PriceAssumptions>;
  source: NetworkPriceSource;
  details: Partial<Record<keyof PriceAssumptions, NetworkPriceDetail>>;
  /** Figures shown for reference only; never used in a calculation. */
  reference?: { key: string; label: string; value: number; note: string }[];
}

export type SbcExampleKey = 'baby' | 'diabetes' | 'fracture';

export const SBC_EXAMPLE_KEYS: readonly SbcExampleKey[] = ['baby', 'diabetes', 'fracture'];

export interface SbcOutOfNetwork {
  /** The plan pays for non-emergency out-of-network care. */
  covered: boolean;
  /** Emergency care from out-of-network providers is covered (the emergency room row is not "Not covered"). */
  emergencyCovered?: boolean;
  deductibleIndividual?: number;
  deductibleFamily?: number;
  oopMaxIndividual?: number;
  oopMaxFamily?: number;
  /** Most common coinsurance in the out-of-network column, as a fraction (0.4 = 40%). */
  typicalCoinsurance?: number;
  note?: string;
}

/** One SBC table row the calculator does not model, with the SBC's wording condensed to one line. */
export interface SbcRow {
  /** Normalised label, e.g. "Durable medical equipment", "Hospital stay: physician/surgeon fees". */
  label: string;
  inNetwork: string;
  outOfNetwork?: string;
  /** Visit/day caps and penalties from the "Limitations, Exceptions" column. */
  limits?: string;
}

export interface SbcDetails {
  outOfNetwork?: SbcOutOfNetwork;
  /** The SBC's answer to "What is not included in the out-of-pocket limit?", one item each. */
  notInOopLimit?: string[];
  /** The SBC's answer to "Are there services covered before you meet your deductible?", one item each. */
  coveredBeforeDeductible?: string[];
  otherRows: SbcRow[];
  /** "Services Your Plan Generally Does NOT Cover". */
  excludedServices?: string[];
  /** "Other Covered Services". */
  otherCoveredServices?: string[];
  /** Caps, penalties and conditions printed for services the calculator does model. */
  limits?: { service: ServiceKey; text: string }[];
  /** The SBC's own coverage examples. */
  examples?: { key: SbcExampleKey; youPay: number; totalCost: number }[];
}

/** The plans being compared, as offered by one employer for one plan year. */
export interface PlanSet {
  schemaVersion: typeof SCHEMA_VERSION;
  name: string;
  planYear: number;
  /** 24 = semi-monthly, 26 = bi-weekly, 12 = monthly, 52 = weekly. */
  paychecksPerYear: number;
  plans: PlanDoc[];
}

// ---------------------------------------------------------------------------
// Household
// ---------------------------------------------------------------------------

/** Expected (planned) care for one covered person over the year. Preventive care is free on every plan and is not entered. */
export interface PersonUsage {
  pcpVisits: number;
  specialistVisits: number;
  telehealthVisits: number;
  urgentCareVisits: number;
  emergencyRoomVisits: number;
  hospitalStays: number;
  hospitalDaysPerStay: number;
  outpatientSurgeries: number;
  mentalHealthVisits: number;
  physicalTherapyVisits: number;
  chiroAcupunctureVisits: number;
  labXrayCount: number;
  /** Echocardiograms and other ultrasounds: a diagnostic test, not MRI/CT-type imaging. */
  echoCount: number;
  imagingCount: number;
  /** Prescriptions filled per month, by tier. */
  genericRxPerMonth: number;
  preferredRxPerMonth: number;
  nonPreferredRxPerMonth: number;
  specialtyRxPerMonth: number;
  /** Adds a pregnancy + delivery bundle for this person. */
  pregnancy: boolean;
}

export type NumericUsageKey = Exclude<keyof PersonUsage, 'pregnancy'>;

export const NUMERIC_USAGE_KEYS: readonly NumericUsageKey[] = [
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

/**
 * Coarse age group used by the detailed estimate's everyday odds and care patterns: infant under 2,
 * child 2-17, adult 18 and over. Always derived from `Person.age` (see `ageBandForAge`).
 */
export type AgeBand = 'adult' | 'child' | 'infant';

export const AGE_BANDS: readonly AgeBand[] = ['adult', 'child', 'infant'];

/**
 * Which slot of the coverage tier a person fills: the employee or spouse ('adult', age 18+), or a
 * covered child ('child', age 0-25; plans must let children stay on a parent's plan until 26).
 * An adult child aged 18-25 on a parent's plan is a 'child' with their real age: tier counts treat
 * them as a child, both estimates treat them by age (adult odds, the 18-29 survey group).
 */
export type CoveredAs = 'adult' | 'child';

export const COVERED_AS: readonly CoveredAs[] = ['adult', 'child'];

/** Allowed ages per slot (whole years). 65+ is accepted; the population estimate uses its oldest group. */
export const AGE_LIMITS: Record<CoveredAs, { min: number; max: number }> = {
  adult: { min: 18, max: 120 },
  child: { min: 0, max: 25 },
};

/**
 * How much care a person expects compared with most people their age. One control for both
 * estimates: in the population estimate it narrows the survey years drawn for the person by
 * spending percentile (lib/populationSim.ts); in the detailed estimate it scales the everyday
 * odds (lib/riskBlocks.ts).
 */
export type RiskLevel = 'light' | 'typical' | 'heavy' | 'veryHeavy';

export const RISK_LEVELS: readonly RiskLevel[] = ['light', 'typical', 'heavy', 'veryHeavy'];

/**
 * How the app estimates costs. 'population': replay real people's years from the survey (the
 * default). 'detailed': the user describes care, care patterns and odds (lib/riskBlocks.ts).
 */
export type EstimateMode = 'population' | 'detailed';

export const ESTIMATE_MODES: readonly EstimateMode[] = ['population', 'detailed'];

/** An opt-in care pattern (see `lib/riskBlocks.ts`) selected for one person, with optional odds overrides keyed by the block's event key. */
export interface PersonBlock {
  blockId: string;
  odds?: Record<string, number>;
}

/** One covered person. `id` is stable (risk events point at it); `name` is a display label. */
export interface Person {
  id: string;
  name: string;
  /**
   * Age in whole years at the end of the plan year (0-120). Always set on documents read by
   * `validateWorkspace`; optional in the type so hand-built fixtures may omit it (then the band
   * default applies, see `personAge`).
   */
  age?: number;
  /** Tier slot; absent means 'adult' for an adult band, else 'child' (see `coveredAsOf`). */
  coveredAs?: CoveredAs;
  /** Coarse age group, derived from `age` (kept in sync by validation and the store). */
  ageBand: AgeBand;
  /** True when the age was assumed from an older workspace's age group, until edited or confirmed. */
  ageAssumed?: boolean;
  /** Planned care the user entered. Care from selected blocks is added on top when pricing; it is not stored here. */
  usage: PersonUsage;
  /** Scales the everyday odds. Default 'typical'. */
  riskLevel: RiskLevel;
  /** Selected care patterns. Default none. */
  blocks: PersonBlock[];
  /** Per-person overrides of the everyday odds, keyed by baseline event key (replaces the level-scaled value). */
  baselineOdds?: Record<string, number>;
  /**
   * Adults only: expecting a baby this plan year (population estimate: drawn from the birth-year
   * bins, and the baby is priced as a covered person when the tier covers children).
   */
  expectingBaby?: boolean;
}

/**
 * Who is covered. Consistency rules (enforced by `validateWorkspace` and kept by the store):
 * - employee: exactly 1 adult, no children
 * - employeeSpouse: exactly 2 adults, no children
 * - employeeChildren: 1 adult and 1-8 children (0 allowed while an adult is expecting a baby)
 * - family: 2 adults and 1-8 children (0 allowed while an adult is expecting a baby)
 * "Adult" and "child" are tier slots (`coveredAs`), not ages: a covered child may be 18-25.
 */
export interface Household {
  schemaVersion: typeof SCHEMA_VERSION;
  tier: CoverageTier;
  people: Person[];
}

// ---------------------------------------------------------------------------
// Prices, options, tax, risks
// ---------------------------------------------------------------------------

/**
 * What the insurer's negotiated ("allowed") price is assumed to be for each service.
 * They only matter where a plan makes you pay the full price before the deductible or a
 * percentage after it; flat copays ignore them.
 */
export interface PriceAssumptions {
  pcp: number;
  specialist: number;
  telehealth: number;
  urgentCare: number;
  emergencyRoom: number;
  inpatientPerDay: number;
  outpatientSurgery: number;
  mentalHealth: number;
  physicalTherapy: number;
  chiroAcupuncture: number;
  labXray: number;
  echo: number;
  imaging: number;
  rxGeneric: number;
  rxPreferred: number;
  rxNonPreferred: number;
  rxSpecialty: number;
  /** Hospital + doctor bill for a delivery (pregnancy bundle). */
  delivery: number;
}

export const PRICE_KEYS: readonly (keyof PriceAssumptions)[] = [
  'pcp',
  'specialist',
  'telehealth',
  'urgentCare',
  'emergencyRoom',
  'inpatientPerDay',
  'outpatientSurgery',
  'mentalHealth',
  'physicalTherapy',
  'chiroAcupuncture',
  'labXray',
  'echo',
  'imaging',
  'rxGeneric',
  'rxPreferred',
  'rxNonPreferred',
  'rxSpecialty',
  'delivery',
];

/** Which of the two survey price levels the results show. */
export type PriceLevel = 'typical' | 'high';

export const PRICE_LEVELS: readonly PriceLevel[] = ['typical', 'high'];

/**
 * What the user told us about prices. Everything else comes from the bundled survey tables
 * (lib/priceBasis.ts): a typical and a high value per price, for the region of the state chosen
 * under Taxes (national when none).
 */
export interface PriceBasis {
  /** "What did a regular doctor visit cost you before insurance?" Scales the visit-type prices. */
  anchorVisit?: number;
  /** The user's own figures; each wins over the survey and the anchor at both levels. */
  overrides: Partial<PriceAssumptions>;
}

/** Household-level toggles that change how plans charge. */
export interface WorkspaceOptions {
  /** Doctors are preferred "Tier 1" providers (lower PCP/specialist copays on plans that have `tier1`). */
  tier1Providers: boolean;
  /** Fill non-specialty prescriptions through 90-day mail order. */
  mailOrder: boolean;
}

/** See `TaxOptions.hsaChoice`. */
export type HsaChoice = 'none' | 'minimum' | 'max' | 'custom';

export const HSA_CHOICES: readonly HsaChoice[] = ['none', 'minimum', 'max', 'custom'];

/**
 * Tax settings. Premiums, payroll HSA contributions and FSA elections all come out of pay
 * before federal income tax, state income tax and payroll (Social Security + Medicare) tax.
 */
export interface TaxOptions {
  enabled: boolean;
  /** 'estimate' derives the rates from income, filing status and state; 'manual' uses the three rates below. */
  mode: 'estimate' | 'manual';
  /**
   * Household income in dollars (estimate mode). Treated as one earner's wages for income tax and
   * the additional Medicare tax; for Social Security too unless `ownWages` is given.
   */
  income: number;
  /**
   * The employee's own pay (estimate mode, version 7), whose payroll the pre-tax deductions come
   * out of: Social Security tax (and only it) is worked out on this amount against the wage base.
   * Asked only when filing jointly with household income above the wage base; absent = household
   * income (the earlier behaviour). Clamped to at most `income`.
   */
  ownWages?: number;
  /**
   * Yearly 401(k), 403(b) or similar elective deferrals from the employee's pay (estimate mode,
   * version 10). `income` is pay after them; Social Security and Medicare tax still apply to them,
   * so they are added back to the wages those two taxes are worked out on (income tax unchanged).
   * Asked only when it can change a result (see `asksRetirementDeferrals` in lib/tax.ts); absent = 0.
   */
  retirementDeferrals?: number;
  /**
   * The HSA account holder (the first adult) is on Medicare, including Part A, during the plan year
   * (version 10; asked only when that person is 65 or older and an HSA plan is compared). True: no
   * own HSA contribution and no employer HSA money on HSA plans. Absent = false.
   */
  onMedicare?: boolean;
  /**
   * The employer takes premiums out of pay after tax (version 10). True: premiums save no tax (HSA
   * contributions and FSA elections still do). Absent = false (premiums are pre-tax, Section 125).
   */
  premiumsAfterTax?: boolean;
  filingStatus: 'single' | 'marriedJoint' | 'headOfHousehold';
  /** Two-letter state/DC code, or null when not selected (estimate mode). */
  state: string | null;
  /**
   * Manual marginal rates as percentages, e.g. 22 for 22%. `stateRate` is also the state rate kept
   * for a workspace saved while its state had no bundled figures (see `useEnteredStateRate`).
   */
  federalRate: number;
  stateRate: number;
  payrollRate: number;
  /**
   * Local (city/county) income tax rate as a percentage, applied flat to premiums, HSA contributions
   * and the FSA election in both modes. Default 0. Added in schema version 5.
   */
  localRate?: number;
  /**
   * Estimate mode only: use `stateRate` as a flat state rate instead of the bundled schedule. Set by
   * the version-5 migration for workspaces that typed a rate for a state that then had no bundled
   * figures; cleared when the user switches to the bundled figures or picks another state.
   */
  useEnteredStateRate?: boolean;
  /**
   * How much of your own money goes into the HSA on HSA-eligible plans (version 6):
   * 'none' = nothing; 'minimum' = the employer's required minimum for the tier
   * (`employerHsaMinPerPaycheck` x paychecks; 0 when none is set); 'max' = the legal maximum for
   * the tier (plus the age-55 catch-up) minus the employer's credited money; 'custom' = the typed
   * `hsaContribution`. Absent means 'custom' (documents before version 6). Resolved by
   * `resolveHsa` in lib/hsa.ts, which every calculation uses.
   */
  hsaChoice?: HsaChoice;
  /** Your own annual HSA contribution as typed (used when `hsaChoice` is 'custom'), not counting the employer's. */
  hsaContribution: number;
  /** Annual healthcare FSA election used on plans that are not HSA-eligible. */
  fsaContribution: number;
  /**
   * Minimum employee HSA contribution per paycheck some employers require before they pay
   * their HSA contribution, by tier. 0 = no minimum (the UI shows no warning). A plan's own
   * `PlanDoc.employerHsaMinPerPaycheck` wins for that plan.
   */
  employerHsaMinPerPaycheck: Record<CoverageTier, number>;
}

/** Something that might happen to one person during the year (used by the odds simulation). */
export interface RiskEvent {
  id: string;
  /** `Person.id` this event applies to. Events for a person who isn't covered are ignored. */
  personId: string;
  label: string;
  /** 'chance' = happens at most once, `value` is the percent chance per year. 'rate' = can repeat, `value` is the average number of times per year. */
  kind: 'chance' | 'rate';
  value: number;
  /** Care added each time it happens. */
  usage: Partial<PersonUsage>;
}

// ---------------------------------------------------------------------------
// Workspace: the one document the app saves, exports and imports
// ---------------------------------------------------------------------------

export interface Workspace {
  schemaVersion: typeof SCHEMA_VERSION;
  /** Which estimate the results use (version 3). */
  estimateMode: EstimateMode;
  planSet: PlanSet;
  household: Household;
  /** Survey-based prices plus the user's anchor visit and overrides (resolved by lib/priceBasis.ts). */
  priceBasis: PriceBasis;
  /** Price level shown in the results (a display preference, saved with the workspace). */
  priceLevel: PriceLevel;
  options: WorkspaceOptions;
  tax: TaxOptions;
  /** Extra custom events on top of the ones generated from each person's risk level and care patterns. Default empty. */
  risks: RiskEvent[];
}
