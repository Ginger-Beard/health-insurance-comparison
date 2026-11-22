// Which billing codes stand for each of the calculator's services when looking up a network's
// negotiated prices. One commented table; every label is written by this project (bare code
// numbers only, never a code set's official descriptor text).
//
// How a service's price is formed from its parts (see derive.ts):
//  - each part is one code, optionally billed several units per visit;
//  - a part with several specialties takes the mean of the medians of the specialties that
//    return usable data (falling back to `fallbackSpecialty` when none does);
//  - the service price is the weighted sum of its parts (weights are equal shares: a mean);
//  - every part must be usable, otherwise the service is flagged and the assumption kept.
//
// Professional parts come from the clinician-rate table (`market_distribution`, office
// setting). Tests and scans also have a hospital version from hospitals' own posted rates
// (`hospital_market`); the user's "where do you get tests and scans" answer picks which one is
// applied, and both are shown.

import type { PriceAssumptions } from '../schema';

/** The services this source can price. Everything else stays an assumption. */
export type NetworkPriceKey = 'pcp' | 'specialist' | 'urgentCare' | 'mentalHealth' | 'physicalTherapy' | 'chiroAcupuncture' | 'labXray' | 'echo' | 'imaging';

export type Setting = 'hospital' | 'independent';

export interface CodePart {
  code: string;
  /** Our own short description. */
  label: string;
  /** Units per visit (default 1). */
  units?: number;
  /**
   * Clinician specialty filters. Empty / absent = no filter (only where a filter makes no
   * sense, e.g. lab tests, which are billed by laboratories rather than clinicians).
   * Several = mean of the medians of those that return usable data.
   */
  specialties?: string[];
  /** Tried when none of `specialties` returns usable data. */
  fallbackSpecialty?: string;
  /** Has a hospital-posted version (tests and scans). */
  hospital?: boolean;
}

export interface ServiceSpec {
  key: NetworkPriceKey;
  label: string;
  parts: CodePart[];
  /**
   * Allowed range of a median relative to the code's Medicare amount. Outside it the figure is
   * not applied. Skipped where Medicare has no amount (lab codes, some flat-rate codes).
   */
  medicareBand: [number, number];
  /** When the main part has no usable data, use this other service's figure instead (urgent care). */
  fallbackTo?: { key: NetworkPriceKey; code: string; why: string };
  /** Plain-English summary shown in "how this was worked out". */
  summary: string;
}

/** Clinician services: 0.5x to 6x Medicare. */
const PRO_BAND: [number, number] = [0.5, 6];
/** Scans and echocardiograms (and any hospital-posted test rate): 0.15x to 15x Medicare. */
export const SCAN_BAND: [number, number] = [0.15, 15];

export const MIN_PROVIDER_GROUPS = 5;
export const MIN_HOSPITALS = 3;

export const SERVICE_MAP: readonly ServiceSpec[] = [
  {
    key: 'pcp',
    label: 'Primary care visit',
    parts: [
      { code: '99213', label: 'Office visit, existing patient, moderate (level 3)', specialties: ['Family Medicine'] },
      { code: '99214', label: 'Office visit, existing patient, more involved (level 4)', specialties: ['Family Medicine'] },
    ],
    medicareBand: PRO_BAND,
    summary: 'Mean of the level-3 and level-4 office-visit medians for family-medicine clinicians.',
  },
  {
    key: 'specialist',
    label: 'Specialist visit',
    parts: [
      {
        code: '99214',
        label: 'Office visit, existing patient, more involved (level 4)',
        specialties: ['Cardiovascular Disease', 'Dermatology', 'Orthopaedic Surgery'],
        fallbackSpecialty: 'Internal Medicine',
      },
    ],
    medicareBand: PRO_BAND,
    summary: 'Level-4 office-visit median, averaged over three common specialties (heart, skin, bone and joint); internal medicine if none of them has enough data.',
  },
  {
    key: 'urgentCare',
    label: 'Urgent care visit',
    parts: [{ code: 'S9083', label: 'Urgent care centre visit, one flat fee', specialties: ['Family Medicine'] }],
    medicareBand: PRO_BAND,
    fallbackTo: { key: 'pcp', code: '99213', why: 'no usable flat urgent-care rate, so the level-3 office-visit figure is used' },
    summary: 'Flat urgent-care centre rate when the network publishes one, otherwise the level-3 primary-care office visit.',
  },
  {
    key: 'mentalHealth',
    label: 'Mental health visit',
    parts: [{ code: '90837', label: 'Talk therapy session, about an hour', specialties: ['Psychologist', 'Social Worker'] }],
    medicareBand: PRO_BAND,
    summary: 'One-hour therapy session median, averaged over psychologists and clinical social workers.',
  },
  {
    key: 'physicalTherapy',
    label: 'Physical therapy visit',
    parts: [{ code: '97110', label: 'Exercise therapy, each 15 minutes', units: 3, specialties: ['Physical Therapist'] }],
    medicareBand: PRO_BAND,
    summary: 'Therapeutic-exercise median for physical therapists, times three 15-minute units per visit.',
  },
  {
    key: 'chiroAcupuncture',
    label: 'Chiropractic / acupuncture visit',
    parts: [{ code: '98941', label: 'Chiropractic adjustment of 3 or 4 spine regions', specialties: ['Chiropractor'] }],
    medicareBand: PRO_BAND,
    summary: 'Spinal-adjustment median for chiropractors (acupuncture is not looked up).',
  },
  {
    key: 'labXray',
    label: 'Lab test / X-ray',
    parts: [
      { code: '85025', label: 'Routine blood count', hospital: true },
      { code: '80053', label: 'Broad blood chemistry test', hospital: true },
      { code: '71046', label: 'Chest X-ray, front and side', specialties: ['Radiology'], hospital: true },
    ],
    medicareBand: PRO_BAND,
    summary: 'Mean of two common blood tests and a chest X-ray. Lab rates are not filtered by specialty (laboratories, not clinicians, bill them).',
  },
  {
    key: 'echo',
    label: 'Echocardiogram / ultrasound',
    parts: [{ code: '93306', label: 'Heart ultrasound, full study', specialties: ['Cardiovascular Disease'], hospital: true }],
    medicareBand: SCAN_BAND,
    summary: 'Complete heart-ultrasound median.',
  },
  {
    key: 'imaging',
    label: 'MRI / CT scan',
    parts: [
      { code: '70551', label: 'Brain MRI, no dye', specialties: ['Radiology'], hospital: true },
      { code: '72148', label: 'Lower-back MRI, no dye', specialties: ['Radiology'], hospital: true },
      { code: '74177', label: 'CT of the belly and pelvis, with dye', specialties: ['Radiology'], hospital: true },
    ],
    medicareBand: SCAN_BAND,
    summary: 'Mean of two common MRIs and a common CT scan.',
  },
];

/** Shown for reference only and never applied: two parts of an emergency-room bill. */
export const ER_REFERENCE = {
  code: '99284',
  facilityLabel: 'Emergency room visit, high severity: hospital facility fee',
  doctorLabel: 'Emergency room visit, high severity: emergency doctor’s fee',
  doctorSpecialty: 'Emergency Medicine',
  note: 'For reference: these two parts of an ER bill, before tests and scans. The assumed emergency-room price is not changed.',
};

/** The code used to find which networks have providers in a state (the first `pcp` part). */
export const RESOLVE_PART = { code: '99213', specialty: 'Family Medicine' };

/** Services this source cannot price; the UI says so. */
export const NOT_AVAILABLE: readonly { key: keyof PriceAssumptions; label: string }[] = [
  { key: 'telehealth', label: 'Telehealth visits' },
  { key: 'emergencyRoom', label: 'Emergency room (shown for reference only)' },
  { key: 'inpatientPerDay', label: 'Hospital stays' },
  { key: 'outpatientSurgery', label: 'Outpatient surgery' },
  { key: 'delivery', label: 'Childbirth (delivery)' },
  { key: 'rxGeneric', label: 'Prescriptions (all tiers)' },
];

export const NOT_AVAILABLE_KEYS: readonly (keyof PriceAssumptions)[] = [
  'telehealth',
  'emergencyRoom',
  'inpatientPerDay',
  'outpatientSurgery',
  'delivery',
  'rxGeneric',
  'rxPreferred',
  'rxNonPreferred',
  'rxSpecialty',
];

export const serviceSpec = (key: NetworkPriceKey): ServiceSpec => SERVICE_MAP.find((s) => s.key === key)!;
