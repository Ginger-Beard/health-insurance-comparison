// Shapes of the bundled survey tables (data/prices/<year>.json, data/utilization/<year>.json) and
// the lookup with suppression fallback: region -> national -> nothing (the caller then uses a
// labelled unsourced default). Pure; no React, no I/O.

export type CensusRegion = 'Northeast' | 'Midwest' | 'South' | 'West';

export const CENSUS_REGIONS: readonly CensusRegion[] = ['Northeast', 'Midwest', 'South', 'West'];

/** A shipped cell: an estimate, or a marker saying why it was suppressed (no numbers then). */
export interface SuppressedCell {
  suppressed: string;
}

export interface PriceCell {
  mean: number;
  median: number | null;
  p25: number | null;
  p75: number | null;
  /** Unweighted events (or stays, fills) behind the estimate; always 60 or more. */
  n: number;
  reliability: 'reliable';
}

export interface RateCell {
  estimate: number;
  se: number | null;
  /** Unweighted persons behind the estimate; always 60 or more. */
  n: number;
  reliability: 'reliable';
}

export interface Regional<C> {
  national: C | SuppressedCell;
  byRegion: Record<CensusRegion, C | SuppressedCell>;
}

interface TableHeader {
  dataYear: number;
  population: string;
  fileIds: string[];
  downloadedOn: string;
  source: string;
  citation: string;
  computedBy: string;
  suppression: string;
  dollars: string;
  generatedBy: string;
}

export interface PriceMeasure extends Regional<PriceCell> {
  description: string;
  mepsDomain: string;
}

export type PriceMeasureKey =
  | 'pcpVisit'
  | 'specialistVisit'
  | 'specialistVisitExclOncHem'
  | 'telehealthVisit'
  | 'mentalHealthVisit'
  | 'physicalTherapyVisit'
  | 'chiropractorVisit'
  | 'officeUltrasound'
  | 'hospitalOutpatientUltrasound'
  | 'officeMriCt'
  | 'hospitalOutpatientMriCt'
  | 'erVisitNotAdmitted'
  | 'outpatientSurgery'
  | 'inpatientStayNonChildbirth'
  | 'deliveryStay'
  | 'inpatientPaymentPerNight'
  | 'inpatientNightsPerStay'
  | 'rxFillLowCost'
  | 'rxFillMidCost';

/** One doctor-fee share cell: the separately billed doctor part of an event's total payment. */
export interface DoctorFeeCell {
  /** Payment-weighted mean share (the figure used). */
  share: number;
  medianShare: number | null;
  p25Share: number | null;
  p75Share: number | null;
  n: number;
  reliability: 'reliable';
}

/** The kinds of event the price table has a doctor-fee share for. */
export type DoctorFeeMeasureKey = 'erVisitNotAdmitted' | 'inpatientStayNonChildbirth' | 'deliveryStay' | 'outpatientSurgery' | 'hospitalOutpatientOther';

export interface DoctorFeeMeasure extends Regional<DoctorFeeCell> {
  description: string;
  mepsDomain: string;
}

export interface PriceTable extends TableHeader {
  units: string;
  measures: Partial<Record<PriceMeasureKey, PriceMeasure>>;
  /** Doctor part of facility bills (a lower bound: doctors employed by the facility bill through it). */
  doctorFeeShare?: { description: string; measures: Partial<Record<DoctorFeeMeasureKey, DoctorFeeMeasure>> };
}

/**
 * The doctor-fee share of a kind of event: the region's figure, else the national one (suppressed
 * regional cells fall back), else null.
 */
export const DOCTOR_FEE_MEASURES: readonly DoctorFeeMeasureKey[] = ['erVisitNotAdmitted', 'inpatientStayNonChildbirth', 'deliveryStay', 'outpatientSurgery', 'hospitalOutpatientOther'];

/** Every doctor-fee share for a region (national fallback); a measure with no figure is left out. */
export function doctorFeeShares(table: PriceTable, region: CensusRegion | null): Partial<Record<DoctorFeeMeasureKey, number>> {
  const out: Partial<Record<DoctorFeeMeasureKey, number>> = {};
  for (const m of DOCTOR_FEE_MEASURES) {
    const f = doctorFeeShareFor(table, m, region);
    if (f && Number.isFinite(f.cell.share) && f.cell.share >= 0 && f.cell.share <= 1) out[m] = f.cell.share;
  }
  return out;
}

export function doctorFeeShareFor(table: PriceTable, measure: DoctorFeeMeasureKey, region: CensusRegion | null): Found<DoctorFeeCell> | null {
  return lookupCell<DoctorFeeCell>(table.doctorFeeShare?.measures[measure], region);
}

export type UtilizationMeasureKey =
  | 'primaryCareSickVisits'
  | 'pcpSickVisitsDoctor'
  | 'erVisitsNotAdmitted'
  | 'shareWithNonChildbirthStay'
  | 'staysNonChildbirth'
  | 'shareWithOutpatientSurgery';

export interface UtilizationTable extends TableHeader {
  ageBands: Record<'infant' | 'child' | 'adult', string>;
  note: string;
  descriptions: Record<UtilizationMeasureKey, string>;
  bands: Record<'infant' | 'child' | 'adult', Partial<Record<UtilizationMeasureKey, Regional<RateCell>>>>;
  stays: { nightsPerNonChildbirthStay: PriceCell | SuppressedCell; description: string };
}

export const isSuppressed = (c: unknown): c is SuppressedCell => typeof c !== 'object' || c === null || 'suppressed' in c;

/** Where a looked-up cell came from. */
export type CellScope = 'region' | 'national';

export interface Found<C> {
  cell: C;
  scope: CellScope;
  /**
   * When a region was asked for but the national cell is used: why. 'not estimated' = the table
   * has no regional breakdown for this measure; 'suppressed' = the regional cell had too few cases
   * or was too uncertain.
   */
  regionMissing?: 'not estimated' | 'suppressed';
}

/**
 * The cell for a region, falling back to the national cell when the region's is suppressed or
 * no region applies; null when both are suppressed or the measure is missing.
 */
export function lookupCell<C>(m: Regional<C> | undefined, region: CensusRegion | null): Found<C> | null {
  if (!m) return null;
  let regionMissing: Found<C>['regionMissing'];
  if (region) {
    const r = m.byRegion?.[region];
    if (r && !isSuppressed(r)) return { cell: r as C, scope: 'region' };
    regionMissing = r && typeof r === 'object' && (r as SuppressedCell).suppressed !== 'not estimated' ? 'suppressed' : 'not estimated';
  }
  const n = m.national;
  if (n && !isSuppressed(n)) return regionMissing ? { cell: n as C, scope: 'national', regionMissing } : { cell: n as C, scope: 'national' };
  return null;
}

/** The newest year at or before `planYear`, else the earliest; the newest when no plan year is known. */
export function pickYear(years: readonly number[], planYear?: number): number {
  if (planYear === undefined || !Number.isFinite(planYear)) return years[years.length - 1];
  const y = Math.round(planYear);
  const earlier = years.filter((v) => v <= y);
  return earlier.length ? earlier[earlier.length - 1] : years[0];
}

// ---------------------------------------------------------------------------
// Year profiles (data/profiles/<year>.json, written by data/research/scripts/build_profiles.py)
// ---------------------------------------------------------------------------

/** The profile table's bill categories (see build_profiles.py for the survey definitions). */
export type ProfileBaseCategory =
  | 'preventive'
  | 'prenatal'
  | 'pcp'
  | 'specialist'
  | 'otherOffice'
  | 'telehealth'
  | 'mentalHealth'
  | 'physicalTherapy'
  | 'chiro'
  | 'imaging'
  | 'tests'
  | 'er'
  | 'inpatient'
  | 'delivery'
  | 'opSurgery'
  | 'opOther'
  | 'rxGenericLike'
  | 'rxBrandLike'
  | 'rxSpecialtyLike';

/**
 * Every category a bin may hold: the base categories plus the fills of each prescription cost band
 * that are on the preventive-medicine list (`<band>Listed`, see the table's `preventiveRx`).
 */
export type ProfileCategory = ProfileBaseCategory | 'rxGenericLikeListed' | 'rxBrandLikeListed' | 'rxSpecialtyLikeListed';

/** One item of a category: [events, dollars] or, for stays, [stays, dollars, nights], per person who had the care. */
export type ProfileItem = [number, number] | [number, number, number];

/**
 * A bin's category (table shape v2): [share, items]. share = weighted share of the bin's people who
 * had any such care (1 when fewer than `priceBands.minItemPeople` of them had it; the items are then
 * per person of the bin); items = one per price band (stays: per stay-length band), per person who
 * had the care. The mean per person of the bin is share x the items' sum.
 */
export type ProfileValue = [number, ProfileItem[]];

/** One bin: the year of at least `minBinSize` surveyed people with similar spending. */
export interface ProfileBin {
  /** The bin's range of its age band's spending percentiles (0-1). */
  pLo: number;
  pHi: number;
  /** People represented (survey weight). */
  weight: number;
  /** People surveyed. */
  n: number;
  values: Partial<Record<ProfileCategory, ProfileValue>>;
  /** Upper bins split by whether members had a hospital stay; absent when not split. */
  hospitalStay?: boolean;
}

/** Person-level figures a set of bins must reproduce (weighted means per person). */
export interface ProfileCheck {
  /** Respondents. */
  people: number;
  population: number;
  /** Weighted share of people with no payments at all. */
  zeroSpendingShare: number;
  zeroSpendingBin: boolean;
  /** Weighted share in the zero bin (no payments and no visits or fills). */
  zeroBinShare: number;
  bins: number;
  smallestBin: number;
  hospitalStayBins: number;
  meanTotal: number;
  /** Per base category (listed fills folded into their cost band): [events, dollars]. */
  means: Record<ProfileBaseCategory, [number, number]>;
}

/** One within-family rank correlation of band spending positions. */
export interface FamilyCorrelationCell {
  spearman: number;
  ci95: [number, number];
  pairs: number;
  families: number;
  /** 2 sin(pi x spearman / 6): the normal-copula correlation that gives this rank correlation. */
  copulaRho: number;
}

/** A special band: the years of a group the age bands do not single out. */
export interface ProfileSpecialBand {
  label: string;
  ages: [number, number];
  check: ProfileCheck;
  bins: ProfileBin[];
}

/** A profile age band's key, e.g. "30-44" (the build script decides the final set; see `ageBands`). */
export type ProfileBand = string;

/** One age band of the profile table: whole years `ageLo` to `ageHi` at the end of the survey year. */
export interface ProfileBandInfo {
  key: ProfileBand;
  ageLo: number;
  ageHi: number;
  /** Plain words, e.g. "30 to 44" or "under 2". */
  label: string;
  /** The coarse group the detailed estimate uses (infant under 2, child 2-17, adult 18-64). */
  group: 'infant' | 'child' | 'adult';
}

export interface ProfileTable {
  dataYear: number;
  population: string;
  fileIds: string[];
  downloadedOn: string;
  source: string;
  citation: string;
  computedBy: string;
  generatedBy: string;
  dollars: string;
  minBinSize: number;
  binning: string;
  valuesFormat: string;
  /** The age bands, youngest first, contiguous from 0 to the population's oldest age. */
  ageBands: ProfileBandInfo[];
  /** How the build script decided the bands, and any merges it made. */
  bandRule: string;
  bandMerges: string[];
  rxCostBands: { lowMax: number; middleMax: number; note: string };
  categories: Record<ProfileCategory, { service: string; label: string; preventiveList?: boolean }>;
  notIncluded: string;
  /** Person-level figures the bins must reproduce, per band. */
  checks: Record<ProfileBand, ProfileCheck>;
  shape: 'v2';
  priceBands: { visits: number[]; rxLow: number[]; rxMiddle: number[]; rxHigh: number[]; stayNights: number[]; minItemPeople: number; note: string };
  /** The medicine classes counted as the preventive-medicine list (`<band>Listed` categories). */
  preventiveRx: { toBeConfirmed: boolean; basis: string; assumption: string; excludedClasses: Record<string, string>; groups: Record<string, { label: string; classes: number[] }> };
  familyCorrelation: { adultAdult: FamilyCorrelationCell; adultChild: FamilyCorrelationCell; childChild: FamilyCorrelationCell; use: string };
  /** The years of women with a childbirth stay, and of babies born during the year. */
  specialBands: { birthMother: ProfileSpecialBand; newborn: ProfileSpecialBand };
  bands: Record<ProfileBand, ProfileBin[]>;
}
