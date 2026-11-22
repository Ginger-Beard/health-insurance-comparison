// Turns the price service's answers into per-plan network prices. Pure and unit-tested
// (tests/network/run.ts): no fetching here, only arithmetic on responses already received.
//
// Rules (never invent a value):
//  - the figure for a code is the median for the chosen network (product); p25/p75, the number
//    of provider groups or hospitals, and Medicare's amount are recorded alongside;
//  - fewer than 5 provider groups (3 hospitals), an empty answer, or a median outside the
//    service's Medicare band (0.5x-6x for clinician services, 0.15x-15x for scans, echo and any
//    hospital-posted test rate; skipped where Medicare has no amount) -> not applied: the
//    service is flagged with a plain-English reason and the assumed price stays.

import type { NetworkPriceDetail, NetworkPricePart, NetworkPrices, PriceAssumptions } from '../schema';
import type { DistributionRow, HospitalCode, HospitalStats } from './ratecommons';
import {
  ER_REFERENCE,
  MIN_HOSPITALS,
  MIN_PROVIDER_GROUPS,
  RESOLVE_PART,
  SCAN_BAND,
  SERVICE_MAP,
  serviceSpec,
  type CodePart,
  type Setting,
} from './serviceMap';

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export type Place = 'office' | 'facility';

export type Query = { kind: 'distribution'; code: string; specialty?: string; place: Place } | { kind: 'hospital'; code: string };

export const queryId = (q: Query): string => (q.kind === 'distribution' ? `d:${q.code}:${q.specialty ?? ''}:${q.place}` : `h:${q.code}`);

/** The query that lists the networks with providers in a state (no network filter). Its rows also give the first primary-care figure. */
export const RESOLVE_QUERY: Query = { kind: 'distribution', code: RESOLVE_PART.code, specialty: RESOLVE_PART.specialty, place: 'office' };

/**
 * Every query a lookup for one network needs, deduplicated, in a stable order. The resolve
 * query is not included (it is made once, before the network is picked). Hospital queries do
 * not depend on the network, so they are shared by every network of the same insurer.
 */
export function lookupQueries(): Query[] {
  const out = new Map<string, Query>();
  const add = (q: Query) => {
    const id = queryId(q);
    if (id !== queryId(RESOLVE_QUERY) && !out.has(id)) out.set(id, q);
  };
  for (const spec of SERVICE_MAP) {
    for (const part of spec.parts) {
      const specialties = part.specialties?.length ? part.specialties : [undefined];
      for (const specialty of specialties) add({ kind: 'distribution', code: part.code, specialty, place: 'office' });
      // The fallback specialty is only needed when the others fail; it is fetched lazily (see lookup.ts).
      if (part.hospital) add({ kind: 'hospital', code: part.code });
    }
  }
  add({ kind: 'hospital', code: ER_REFERENCE.code });
  add({ kind: 'distribution', code: ER_REFERENCE.code, specialty: ER_REFERENCE.doctorSpecialty, place: 'facility' });
  return Array.from(out.values());
}

/** Fallback-specialty queries, needed only when none of a part's specialties is usable. */
export function fallbackQueries(raw: RawLookup): Query[] {
  const out: Query[] = [];
  for (const spec of SERVICE_MAP) {
    for (const part of spec.parts) {
      if (!part.fallbackSpecialty) continue;
      const tried = (part.specialties ?? []).map((sp) => evalDistribution(raw, part.code, sp, 'office', spec.medicareBand));
      if (!tried.some((t) => t.ok)) out.push({ kind: 'distribution', code: part.code, specialty: part.fallbackSpecialty, place: 'office' });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Raw answers
// ---------------------------------------------------------------------------

export type Answer<T> = T | { error: string };

export interface RawLookup {
  payer: string;
  product: string;
  state: string;
  fetchedAt: string;
  dataBuilt?: string;
  baseUrl: string;
  /** Keyed by `queryId`. Distribution rows (grouped by product) or the error the service gave. */
  distribution: Record<string, Answer<DistributionRow[]>>;
  hospital: Record<string, Answer<HospitalCode[]>>;
}

const isError = (a: unknown): a is { error: string } => !!a && typeof a === 'object' && !Array.isArray(a) && typeof (a as { error?: unknown }).error === 'string';

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** The row for exactly this network (labels compared without case or extra spaces). */
export function pickRow(rows: readonly DistributionRow[], product: string): DistributionRow | undefined {
  const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  return rows.find((r) => typeof r.product === 'string' && norm(r.product) === norm(product));
}

const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const times = (n: number) => `${Number(n.toFixed(2))}×`;

// ---------------------------------------------------------------------------
// One code
// ---------------------------------------------------------------------------

export interface CodeFigure {
  ok: boolean;
  median?: number;
  p25?: number;
  p75?: number;
  count?: number;
  medicare?: number;
  reason?: string;
  /** For hospital figures: whether the all-insurer median was used. */
  allPayers?: boolean;
}

/** Medicare's amount for a code, from any clinician-rate answer that has it for this network. */
export function medicareFor(raw: RawLookup, code: string): number | undefined {
  for (const [id, ans] of Object.entries(raw.distribution)) {
    if (!id.startsWith(`d:${code}:`) || isError(ans)) continue;
    const m = num(pickRow(ans, raw.product)?.medicare);
    if (m !== undefined && m > 0) return m;
  }
  return undefined;
}

function medicareCheck(median: number, medicare: number | undefined, band: [number, number]): string | undefined {
  if (medicare === undefined || medicare <= 0) return undefined;
  const ratio = median / medicare;
  if (ratio < band[0] || ratio > band[1]) {
    return `the median (${money(median)}) is ${times(ratio)} Medicare's ${money(medicare)}, outside the ${times(band[0])}–${times(band[1])} range treated as believable`;
  }
  return undefined;
}

/** A clinician-rate figure for one code and specialty on the chosen network. */
export function evalDistribution(raw: RawLookup, code: string, specialty: string | undefined, place: Place, band: [number, number]): CodeFigure {
  const ans = raw.distribution[queryId({ kind: 'distribution', code, specialty, place })];
  const who = specialty ? ` (${specialty})` : '';
  if (ans === undefined) return { ok: false, reason: `code ${code}${who} was not looked up` };
  if (isError(ans)) return { ok: false, reason: `the service returned an error for code ${code}${who} (${ans.error})` };
  const row = pickRow(ans, raw.product);
  if (!row) return { ok: false, reason: `no published rates for code ${code}${who} on this network in ${raw.state}` };
  const median = num(row.median);
  const count = num(row.provider_groups);
  const medicare = num(row.medicare) ?? undefined;
  const base = { median, p25: num(row.p25), p75: num(row.p75), count, medicare: medicare && medicare > 0 ? medicare : undefined };
  if (median === undefined || median <= 0) return { ...base, ok: false, reason: `no median published for code ${code}${who}` };
  if ((count ?? 0) < MIN_PROVIDER_GROUPS) {
    return { ...base, ok: false, reason: `only ${count ?? 0} provider group${count === 1 ? '' : 's'} publish a rate for code ${code}${who} (at least ${MIN_PROVIDER_GROUPS} needed)` };
  }
  const bad = medicareCheck(median, base.medicare, band);
  if (bad) return { ...base, ok: false, reason: `code ${code}${who}: ${bad}` };
  return { ...base, ok: true };
}

/** Hospitals' posted rate for one code for this insurer (all insurers' median when fewer than 3 hospitals posted one for it). */
export function evalHospital(raw: RawLookup, code: string, medicare: number | undefined): CodeFigure {
  const ans = raw.hospital[queryId({ kind: 'hospital', code })];
  if (ans === undefined) return { ok: false, reason: `hospital rates for code ${code} were not looked up` };
  if (isError(ans)) return { ok: false, reason: `the service returned an error for hospital rates for code ${code} (${ans.error})` };
  const entry = ans.find((c) => c && c.code === code);
  if (!entry) return { ok: false, reason: `no hospital in ${raw.state} posts a rate for code ${code}` };
  const usable = (s: HospitalStats | null | undefined) => !!s && (num(s.median) ?? 0) > 0 && (num(s.hospitals) ?? 0) >= MIN_HOSPITALS;
  const carrier = entry.by_carrier?.[raw.payer] ?? null;
  let stats: HospitalStats | null | undefined = carrier;
  let allPayers = false;
  if (!usable(carrier)) {
    stats = entry.negotiated_per_hospital_median;
    allPayers = true;
  }
  if (!stats || num(stats.median) === undefined || (num(stats.median) ?? 0) <= 0) {
    return { ok: false, reason: `no hospital in ${raw.state} posts a negotiated rate for code ${code}` };
  }
  const median = num(stats.median)!;
  const count = num(stats.hospitals) ?? 0;
  const base = { median, p25: num(stats.p25), p75: num(stats.p75), count, medicare, allPayers };
  if (count < MIN_HOSPITALS) {
    return { ...base, ok: false, reason: `only ${count} hospital${count === 1 ? '' : 's'} post${count === 1 ? 's' : ''} a rate for code ${code} (at least ${MIN_HOSPITALS} needed)` };
  }
  const bad = medicareCheck(median, medicare, SCAN_BAND);
  if (bad) return { ...base, ok: false, reason: `hospital rate for code ${code}: ${bad}` };
  return { ...base, ok: true };
}

// ---------------------------------------------------------------------------
// One part (a code, possibly averaged over specialties)
// ---------------------------------------------------------------------------

export interface PartFigure extends CodeFigure {
  part: CodePart;
  source: 'professional' | 'hospital';
  /** Specialties whose medians were averaged. */
  specialties: string[];
  units: number;
}

export function evalProfessionalPart(raw: RawLookup, part: CodePart, band: [number, number]): PartFigure {
  const units = part.units ?? 1;
  const list = part.specialties?.length ? part.specialties : [undefined];
  const tried = list.map((sp) => ({ sp, f: evalDistribution(raw, part.code, sp, 'office', band) }));
  let usable = tried.filter((t) => t.f.ok);
  if (usable.length === 0 && part.fallbackSpecialty) {
    const fb = evalDistribution(raw, part.code, part.fallbackSpecialty, 'office', band);
    if (fb.ok) usable = [{ sp: part.fallbackSpecialty, f: fb }];
  }
  if (usable.length === 0) {
    const first = tried[0].f;
    return { ...first, ok: false, part, source: 'professional', specialties: [], units, reason: tried.map((t) => t.f.reason).filter(Boolean).join('; ') };
  }
  const mean = (pick: (f: CodeFigure) => number | undefined) => {
    const vals = usable.map((u) => pick(u.f));
    return vals.every((v) => v !== undefined) ? vals.reduce((a, b) => a + b!, 0) / vals.length : undefined;
  };
  return {
    ok: true,
    part,
    source: 'professional',
    specialties: usable.map((u) => u.sp).filter((s): s is string => !!s),
    units,
    median: mean((f) => f.median),
    p25: mean((f) => f.p25),
    p75: mean((f) => f.p75),
    count: usable.reduce((s, u) => s + (u.f.count ?? 0), 0),
    medicare: usable[0].f.medicare,
  };
}

export function evalHospitalPart(raw: RawLookup, part: CodePart): PartFigure {
  const f = evalHospital(raw, part.code, medicareFor(raw, part.code));
  return { ...f, part, source: 'hospital', specialties: [], units: part.units ?? 1 };
}

// ---------------------------------------------------------------------------
// One service
// ---------------------------------------------------------------------------

/** Weighted sum of the parts (equal weights: a mean), or undefined when any part lacks the figure. */
function combine(parts: PartFigure[], pick: (p: PartFigure) => number | undefined): number | undefined {
  const w = 1 / parts.length;
  let total = 0;
  for (const p of parts) {
    const v = pick(p);
    if (v === undefined) return undefined;
    total += w * p.units * v;
  }
  return total;
}

function partRecord(p: PartFigure, weight: number): NetworkPricePart {
  const out: NetworkPricePart = { code: p.part.code, label: p.part.label, weight, units: p.units, source: p.source };
  if (p.specialties.length) out.specialty = p.specialties.join(', ');
  else if (p.source === 'professional' && p.part.specialties?.length) out.specialty = p.part.specialties.join(', ');
  if (p.ok && p.median !== undefined) out.median = Math.round(p.median * 100) / 100;
  if (p.source === 'professional' && p.count !== undefined) out.providerGroups = p.count;
  return out;
}

const round2 = (n: number | undefined) => (n === undefined ? undefined : Math.round(n * 100) / 100);

function describeParts(parts: PartFigure[]): string {
  return parts
    .map((p) => {
      const who = p.source === 'hospital' ? 'hospitals’ posted rate' : p.specialties.length ? p.specialties.join(' / ') : 'all clinicians';
      const units = p.units > 1 ? ` × ${p.units} units` : '';
      const count = p.count !== undefined ? ` (${p.count} ${p.source === 'hospital' ? 'hospitals' : 'provider groups'}${p.allPayers ? ', all insurers' : ''})` : '';
      return p.ok && p.median !== undefined ? `${p.part.code} ${who}: median ${money(p.median)}${units}${count}` : `${p.part.code} ${who}: not usable`;
    })
    .join('; ');
}

export interface ServiceResult {
  detail: NetworkPriceDetail;
  /** The figure for each setting, when the service has both. */
  hospitalValue?: number;
  independentValue?: number;
}

export function evalService(raw: RawLookup, key: (typeof SERVICE_MAP)[number]['key'], setting: Setting): ServiceResult {
  const spec = serviceSpec(key);
  const pro = spec.parts.map((p) => evalProfessionalPart(raw, p, spec.medicareBand));
  const hasHospital = spec.parts.every((p) => p.hospital);
  const hosp = hasHospital ? spec.parts.map((p) => evalHospitalPart(raw, p)) : null;
  const allOk = (ps: PartFigure[]) => ps.every((p) => p.ok);
  const independentValue = allOk(pro) ? combine(pro, (p) => p.median) : undefined;
  const hospitalValue = hosp && allOk(hosp) ? combine(hosp, (p) => p.median) : undefined;
  const useHospital = !!hosp && setting === 'hospital';
  let chosen = useHospital ? hosp! : pro;
  let value = useHospital ? hospitalValue : independentValue;
  const w = 1 / spec.parts.length;
  let parts: NetworkPricePart[] = [...pro.map((p) => partRecord(p, w)), ...(hosp ? hosp.map((p) => partRecord(p, w)) : [])];
  let method = spec.summary;
  if (hosp) {
    method += ` Tests and scans: ${useHospital ? 'hospital rates applied' : 'independent lab or imaging centre rates applied'} (your answer to “Where do you usually get tests and scans?”).`;
    if (useHospital) method += ' Hospital figures are the facility charge; a radiologist or pathologist may bill a separate fee.';
  }
  let flagged: string | undefined;
  if (value === undefined) {
    const failing = chosen.find((p) => !p.ok);
    flagged = failing?.reason ?? 'no usable data';
  }

  // Urgent care: fall back to another service's code when the flat rate is unusable.
  if (value === undefined && spec.fallbackTo) {
    const fbSpec = serviceSpec(spec.fallbackTo.key);
    const fbPart = fbSpec.parts.find((p) => p.code === spec.fallbackTo!.code)!;
    const fb = evalProfessionalPart(raw, fbPart, fbSpec.medicareBand);
    if (fb.ok && fb.median !== undefined) {
      method += ` Used ${fbPart.code} instead: ${spec.fallbackTo.why} (${flagged}).`;
      chosen = [fb];
      value = fb.median * fb.units;
      parts = [...parts, partRecord(fb, 1)];
      flagged = undefined;
    }
  }

  method += ` Codes: ${describeParts(chosen)}.`;
  if (hosp) method += ` ${useHospital ? 'Independent lab or imaging centre' : 'Hospital'} figures for comparison: ${describeParts(useHospital ? pro : hosp)}.`;

  const counts = chosen.map((p) => p.count).filter((c): c is number => c !== undefined);
  const medicare = combine(chosen, (p) => p.medicare);
  const detail: NetworkPriceDetail = {
    applied: value !== undefined && !flagged,
    parts,
    method,
  };
  if (value !== undefined) detail.value = round2(value);
  const p25 = value !== undefined ? combine(chosen, (p) => p.p25) : undefined;
  const p75 = value !== undefined ? combine(chosen, (p) => p.p75) : undefined;
  if (p25 !== undefined) detail.p25 = round2(p25);
  if (p75 !== undefined) detail.p75 = round2(p75);
  if (counts.length) {
    if (chosen[0].source === 'hospital') detail.hospitals = Math.min(...counts);
    else detail.providerGroups = Math.min(...counts);
  }
  if (medicare !== undefined) detail.medicare = round2(medicare);
  if (flagged) detail.flagged = `Not applied: ${flagged}.`;
  return { detail, hospitalValue: round2(hospitalValue), independentValue: round2(independentValue) };
}

// ---------------------------------------------------------------------------
// Whole lookup
// ---------------------------------------------------------------------------

export function buildReference(raw: RawLookup): NonNullable<NetworkPrices['reference']> {
  const out: NonNullable<NetworkPrices['reference']> = [];
  const fac = evalHospital(raw, ER_REFERENCE.code, undefined);
  if (fac.ok && fac.median !== undefined) {
    out.push({
      key: 'erFacility',
      label: ER_REFERENCE.facilityLabel,
      value: Math.round(fac.median),
      note: `${ER_REFERENCE.note} Median of ${fac.count} hospitals’ posted rates${fac.allPayers ? ' (all insurers)' : ''}${fac.p25 !== undefined && fac.p75 !== undefined ? `; middle half ${money(fac.p25)}–${money(fac.p75)}` : ''}.`,
    });
  }
  const doc = evalDistribution(raw, ER_REFERENCE.code, ER_REFERENCE.doctorSpecialty, 'facility', [0.5, 6]);
  if (doc.ok && doc.median !== undefined) {
    out.push({
      key: 'erDoctor',
      label: ER_REFERENCE.doctorLabel,
      value: Math.round(doc.median),
      note: `${ER_REFERENCE.note} Median for emergency-medicine clinicians, ${doc.count} provider groups${doc.p25 !== undefined && doc.p75 !== undefined ? `; middle half ${money(doc.p25)}–${money(doc.p75)}` : ''}.`,
    });
  }
  return out;
}

export interface DerivedLookup {
  networkPrices: NetworkPrices;
  /** Hospital and independent figures for the setting-dependent services, for the results table. */
  bySetting: Partial<Record<keyof PriceAssumptions, { hospital?: number; independent?: number }>>;
}

/** Network prices for one plan from a finished lookup. Unflagged figures start applied. */
export function buildNetworkPrices(raw: RawLookup, setting: Setting): DerivedLookup {
  const details: NetworkPrices['details'] = {};
  const values: Partial<PriceAssumptions> = {};
  const bySetting: DerivedLookup['bySetting'] = {};
  for (const spec of SERVICE_MAP) {
    const r = evalService(raw, spec.key, setting);
    details[spec.key] = r.detail;
    if (r.detail.applied && r.detail.value !== undefined) values[spec.key] = r.detail.value;
    if (spec.parts.every((p) => p.hospital)) bySetting[spec.key] = { hospital: r.hospitalValue, independent: r.independentValue };
  }
  const reference = buildReference(raw);
  const networkPrices: NetworkPrices = {
    values,
    source: {
      provider: 'ratecommons',
      baseUrl: raw.baseUrl,
      payer: raw.payer,
      product: raw.product,
      state: raw.state,
      setting,
      fetchedAt: raw.fetchedAt,
      ...(raw.dataBuilt ? { dataBuilt: raw.dataBuilt } : {}),
    },
    details,
    ...(reference.length ? { reference } : {}),
  };
  return { networkPrices, bySetting };
}

/** Turn one service's network price on or off (only an unflagged figure can be on). */
export function setApplied(np: NetworkPrices, key: keyof PriceAssumptions, on: boolean): NetworkPrices {
  const d = np.details[key];
  if (!d) return np;
  const can = on && !d.flagged && d.value !== undefined;
  const details = { ...np.details, [key]: { ...d, applied: can } };
  const values = { ...np.values };
  if (can) values[key] = d.value!;
  else delete values[key];
  return { ...np, details, values };
}

/** Hospital and independent totals recorded in a detail's parts (undefined when a part has no figure). */
export function settingTotal(detail: NetworkPriceDetail, source: 'professional' | 'hospital'): number | undefined {
  const parts = detail.parts.filter((p) => p.source === source);
  // The urgent-care fallback part has weight 1 and is not a setting figure.
  if (parts.length === 0) return undefined;
  let total = 0;
  for (const p of parts) {
    if (p.median === undefined) return undefined;
    total += p.weight * p.units * p.median;
  }
  return Math.round(total * 100) / 100;
}
