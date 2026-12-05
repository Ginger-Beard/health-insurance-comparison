// Validation for documents read from storage, files or the network. No external library:
// each reader walks an `unknown`, collects human-readable problems with a path
// ("planSet.plans[2].services.pcp: ..."), and fills tolerant defaults for optional parts.

import { FORMERLY_UNAVAILABLE_STATES, taxData } from './tax';
import { defaultOptions, defaultTaxOptions, emptyUsage } from './defaults';
import { migratedEstimateMode } from './estimateMode';
import { migratePrices, validAnchor } from './priceBasis';
import { ageBandForAge, checkTierConsistency, DEFAULT_AGE } from './household';
import { blockById, MAX_RATE_PER_YEAR } from './riskBlocks';
import { defaultHsaChoice, hsaHolderAge, hsaLegalLimit } from './hsa';
import { limitEnteredFor } from './planInputs';
import {
  AGE_BANDS,
  HSA_CHOICES,
  AGE_LIMITS,
  LIMIT_KEYS,
  MATERNITY_KEYS,
  COVERAGE_TIERS,
  COVERED_AS,
  NUMERIC_USAGE_KEYS,
  PLAN_TYPES,
  PRICE_KEYS,
  PRICE_LEVELS,
  READABLE_SCHEMA_VERSIONS,
  ESTIMATE_MODES,
  RISK_LEVELS,
  RX_MAIL_KEYS,
  SBC_EXAMPLE_KEYS,
  SCHEMA_VERSION,
  SERVICE_KEYS,
} from './schema';
import type {
  AgeBand,
  CoveredAs,
  EstimateMode,
  CostShare,
  CoverageTier,
  HsaChoice,
  Household,
  LimitKey,
  MaternityShares,
  NetworkPriceDetail,
  NetworkPricePart,
  NetworkPrices,
  NetworkPriceSource,
  Person,
  PersonBlock,
  PersonUsage,
  PlanDoc,
  PlanSet,
  PlanType,
  PriceAssumptions,
  PriceBasis,
  PriceLevel,
  RiskEvent,
  RiskLevel,
  RxMailKey,
  SbcDetails,
  SbcExampleKey,
  SbcOutOfNetwork,
  SbcRow,
  ServiceKey,
  TaxOptions,
  Workspace,
  WorkspaceOptions,
} from './schema';

export type ValidationResult<T> = { ok: true; value: T; warnings: string[] } | { ok: false; problems: string[] };

class Ctx {
  problems: string[] = [];
  warnings: string[] = [];
  problem(path: string, msg: string): void {
    this.problems.push(path ? `${path}: ${msg}` : msg);
  }
  warn(path: string, msg: string): void {
    this.warnings.push(path ? `${path}: ${msg}` : msg);
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const join = (path: string, key: string | number) =>
  typeof key === 'number' ? `${path}[${key}]` : path ? `${path}.${key}` : key;
const describe = (v: unknown) =>
  v === undefined ? 'missing' : v === null ? 'null' : Array.isArray(v) ? 'a list' : typeof v === 'string' ? `"${v}"` : String(v);

function obj(ctx: Ctx, v: unknown, path: string): Record<string, unknown> | null {
  if (isObj(v)) return v;
  ctx.problem(path, `expected an object, got ${describe(v)}`);
  return null;
}

function str(ctx: Ctx, v: unknown, path: string, fallback?: string): string {
  if (typeof v === 'string' && v.trim() !== '') return v;
  if (v === undefined && fallback !== undefined) return fallback;
  ctx.problem(path, `expected a non-empty text value, got ${describe(v)}`);
  return fallback ?? '';
}

function num(ctx: Ctx, v: unknown, path: string, opts: { fallback?: number; min?: number; max?: number } = {}): number {
  const { fallback, min = 0, max } = opts;
  if (v === undefined && fallback !== undefined) return fallback;
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    ctx.problem(path, `expected a number, got ${describe(v)}`);
    return fallback ?? 0;
  }
  if (v < min) ctx.problem(path, `must be at least ${min}, got ${v}`);
  if (max !== undefined && v > max) ctx.problem(path, `must be at most ${max}, got ${v}`);
  return v;
}

function bool(ctx: Ctx, v: unknown, path: string, fallback?: boolean): boolean {
  if (typeof v === 'boolean') return v;
  if (v === undefined && fallback !== undefined) return fallback;
  ctx.problem(path, `expected true or false, got ${describe(v)}`);
  return fallback ?? false;
}

function oneOf<T extends string>(ctx: Ctx, v: unknown, path: string, allowed: readonly T[], fallback?: T): T {
  if (typeof v === 'string' && (allowed as readonly string[]).includes(v)) return v as T;
  if (v === undefined && fallback !== undefined) return fallback;
  ctx.problem(path, `expected one of ${allowed.map((a) => `"${a}"`).join(', ')}, got ${describe(v)}`);
  return fallback ?? allowed[0];
}

/** Reads any readable version and returns the current one (older documents are upgraded on read). */
function version(ctx: Ctx, v: unknown, path: string): typeof SCHEMA_VERSION {
  if (v === undefined) return SCHEMA_VERSION;
  if (typeof v === 'number' && READABLE_SCHEMA_VERSIONS.includes(v)) return SCHEMA_VERSION;
  if (typeof v === 'number' && v > SCHEMA_VERSION) {
    ctx.problem(path, `version ${v} was made by a newer version of this app (this one reads version ${SCHEMA_VERSION})`);
  } else {
    ctx.problem(path, `unknown schema version ${describe(v)}`);
  }
  return SCHEMA_VERSION;
}

function tierRecord(ctx: Ctx, v: unknown, path: string, fallback?: Record<CoverageTier, number>): Record<CoverageTier, number> {
  if (v === undefined && fallback) return { ...fallback };
  const o = obj(ctx, v, path);
  const out = {} as Record<CoverageTier, number>;
  for (const t of COVERAGE_TIERS) out[t] = o ? num(ctx, o[t], join(path, t)) : 0;
  return out;
}

// ---------------------------------------------------------------------------
// Plans
// ---------------------------------------------------------------------------

function costShare(ctx: Ctx, v: unknown, path: string): CostShare {
  const o = obj(ctx, v, path);
  if (!o) return { kind: 'copay', amount: 0 };
  const rate = (key: string) => num(ctx, o[key], join(path, key), { max: 1 });
  const amount = (key: string) => num(ctx, o[key], join(path, key));
  // Version 8: doctorFees ({ rate }: doctor fees go to the deductible). Malformed: dropped with a warning.
  const share = (): { deductibleShare?: number; doctorFees?: { rate: number } } => {
    const out: { deductibleShare?: number; doctorFees?: { rate: number } } =
      o.deductibleShare === undefined ? {} : { deductibleShare: num(ctx, o.deductibleShare, join(path, 'deductibleShare'), { max: 1 }) };
    if (o.doctorFees !== undefined) {
      const df = o.doctorFees as { rate?: unknown } | null;
      if (isObj(df) && typeof df.rate === 'number' && Number.isFinite(df.rate) && df.rate >= 0 && df.rate <= 1) out.doctorFees = { rate: df.rate };
      else ctx.warn(join(path, 'doctorFees'), `expected { rate: 0 to 1 }, got ${describe(o.doctorFees)}; ignored`);
    }
    return out;
  };
  switch (o.kind) {
    case 'copay':
      return { kind: 'copay', amount: amount('amount'), ...share() };
    case 'coinsurance':
      return { kind: 'coinsurance', rate: rate('rate') };
    case 'copayAfterDeductible':
      return { kind: 'copayAfterDeductible', amount: amount('amount') };
    case 'copayPlusCoinsurance':
      return { kind: 'copayPlusCoinsurance', copay: amount('copay'), rate: rate('rate') };
    case 'perDayCopay': {
      const maxDays = num(ctx, o.maxDays, join(path, 'maxDays'), { min: 1 });
      const perYear = o.perYear === undefined ? {} : { perYear: bool(ctx, o.perYear, join(path, 'perYear')) };
      return { kind: 'perDayCopay', amount: amount('amount'), maxDays, ...perYear, ...share() };
    }
    case 'specialty':
      return {
        kind: 'specialty',
        rate: rate('rate'),
        maxPerFill: amount('maxPerFill'),
        afterDeductible: bool(ctx, o.afterDeductible, join(path, 'afterDeductible')),
      };
    case 'notCovered':
      return { kind: 'notCovered' };
    default:
      ctx.problem(
        join(path, 'kind'),
        `unknown cost-share kind ${describe(o.kind)} (expected copay, coinsurance, copayAfterDeductible, copayPlusCoinsurance, perDayCopay, specialty or notCovered)`
      );
      return { kind: 'copay', amount: 0 };
  }
}

function readPlan(ctx: Ctx, v: unknown, path: string): PlanDoc | null {
  const o = obj(ctx, v, path);
  if (!o) return null;
  const servicesObj = obj(ctx, o.services, join(path, 'services'));
  const services = {} as Record<ServiceKey, CostShare>;
  for (const k of SERVICE_KEYS) services[k] = costShare(ctx, servicesObj?.[k], join(join(path, 'services'), k));
  const mailObj = obj(ctx, o.mailOrder, join(path, 'mailOrder'));
  const mailOrder = {} as Record<RxMailKey, CostShare>;
  for (const k of RX_MAIL_KEYS) mailOrder[k] = costShare(ctx, mailObj?.[k], join(join(path, 'mailOrder'), k));

  let tier1: PlanDoc['tier1'];
  if (o.tier1 !== undefined && o.tier1 !== null) {
    const t = obj(ctx, o.tier1, join(path, 'tier1'));
    if (t) tier1 = { pcp: costShare(ctx, t.pcp, join(path, 'tier1.pcp')), specialist: costShare(ctx, t.specialist, join(path, 'tier1.specialist')) };
  }

  let notes: string[] = [];
  if (o.notes !== undefined) {
    if (Array.isArray(o.notes) && o.notes.every((n) => typeof n === 'string')) notes = o.notes as string[];
    else ctx.problem(join(path, 'notes'), 'expected a list of text notes');
  }

  const premiumPerPaycheck = tierRecord(ctx, o.premiumPerPaycheck, join(path, 'premiumPerPaycheck'));
  const plan: PlanDoc = {
    id: str(ctx, o.id, join(path, 'id')),
    name: str(ctx, o.name, join(path, 'name')),
    type: oneOf<PlanType>(ctx, o.type, join(path, 'type'), PLAN_TYPES, 'Other'),
    hsaEligible: bool(ctx, o.hsaEligible, join(path, 'hsaEligible'), false),
    hasOutOfNetworkCoverage: bool(ctx, o.hasOutOfNetworkCoverage, join(path, 'hasOutOfNetworkCoverage'), false),
    deductibleIndividual: num(ctx, o.deductibleIndividual, join(path, 'deductibleIndividual')),
    deductibleFamily: num(ctx, o.deductibleFamily, join(path, 'deductibleFamily')),
    oopMaxIndividual: num(ctx, o.oopMaxIndividual, join(path, 'oopMaxIndividual')),
    oopMaxFamily: num(ctx, o.oopMaxFamily, join(path, 'oopMaxFamily')),
    familyAccumulation: oneOf(ctx, o.familyAccumulation, join(path, 'familyAccumulation'), ['embedded', 'aggregate'] as const, 'embedded'),
    premiumPerPaycheck,
    premiumEntered: readPremiumEntered(ctx, o.premiumEntered, join(path, 'premiumEntered'), premiumPerPaycheck),
    limitsEntered: {} as Record<LimitKey, boolean>,
    employerHSA: tierRecord(ctx, o.employerHSA, join(path, 'employerHSA'), { employee: 0, employeeSpouse: 0, employeeChildren: 0, family: 0 }),
    services,
    mailOrder,
    notes,
  };
  plan.limitsEntered = readLimitsEntered(ctx, o.limitsEntered, join(path, 'limitsEntered'), plan);
  if (o.maternity !== undefined && o.maternity !== null) {
    const m = readMaternity(ctx, o.maternity, join(path, 'maternity'));
    if (m) plan.maternity = m;
  }
  if (typeof o.insurer === 'string' && o.insurer.trim()) plan.insurer = o.insurer.trim();
  if (typeof o.network === 'string') plan.network = o.network;
  if (tier1) plan.tier1 = tier1;
  if (o.preventiveRxBeforeDeductible !== undefined && bool(ctx, o.preventiveRxBeforeDeductible, join(path, 'preventiveRxBeforeDeductible'), false)) plan.preventiveRxBeforeDeductible = true;
  if (o.grandfathered !== undefined && bool(ctx, o.grandfathered, join(path, 'grandfathered'), false)) plan.grandfathered = true;
  if (o.employerHsaMinPerPaycheck !== undefined && o.employerHsaMinPerPaycheck !== null) {
    const mo = obj(ctx, o.employerHsaMinPerPaycheck, join(path, 'employerHsaMinPerPaycheck'));
    if (mo) {
      const own: Partial<Record<CoverageTier, number>> = {};
      for (const t of COVERAGE_TIERS) {
        const val = mo[t];
        if (val === undefined || val === null) continue;
        if (typeof val === 'number' && Number.isFinite(val) && val >= 0) own[t] = val;
        else ctx.warn(join(join(path, 'employerHsaMinPerPaycheck'), t), `expected a number of at least 0, got ${describe(val)}; ignored`);
      }
      if (Object.keys(own).length) plan.employerHsaMinPerPaycheck = own;
    }
  }
  // Employer account money on a plan that is not HSA-eligible (an HRA) only reimburses care, so it is not counted.
  if (!plan.hsaEligible && COVERAGE_TIERS.some((t) => plan.employerHSA[t] > 0)) {
    ctx.warn(join(path, 'employerHSA'), 'employer account money on a plan that is not HSA-eligible is not counted');
  }
  if (o.sbc !== undefined && o.sbc !== null) {
    const sbc = readSbc(ctx, o.sbc, join(path, 'sbc'));
    if (sbc) plan.sbc = sbc;
  }
  if (o.networkPrices !== undefined && o.networkPrices !== null) {
    const np = readNetworkPrices(ctx, o.networkPrices, join(path, 'networkPrices'));
    if (np) plan.networkPrices = np;
  }
  return plan;
}

/**
 * Version 6: which tiers' premiums were entered. Missing (older documents) or malformed entries
 * fall back to "entered when above 0"; $0 counts as entered only when the document says so.
 */
function readPremiumEntered(ctx: Ctx, v: unknown, path: string, premiums: Record<CoverageTier, number>): Record<CoverageTier, boolean> {
  const out = {} as Record<CoverageTier, boolean>;
  let o: Record<string, unknown> | null = null;
  if (isObj(v)) o = v;
  else if (v !== undefined && v !== null) ctx.warn(path, `expected an object of true/false by tier, got ${describe(v)}; ignored`);
  for (const t of COVERAGE_TIERS) {
    const val = o?.[t];
    if (typeof val === 'boolean') out[t] = val;
    else {
      if (o && val !== undefined) ctx.warn(join(path, t), `expected true or false, got ${describe(val)}; ignored`);
      out[t] = premiums[t] > 0;
    }
  }
  return out;
}

/**
 * Version 9: which deductibles and out-of-pocket maximums were entered. Missing (older documents)
 * or malformed entries fall back to `limitEnteredFor`'s rule: a deductible counts as entered, an
 * out-of-pocket maximum when it is above 0.
 */
function readLimitsEntered(ctx: Ctx, v: unknown, path: string, plan: PlanDoc): Record<LimitKey, boolean> {
  const out = {} as Record<LimitKey, boolean>;
  let o: Record<string, unknown> | null = null;
  if (isObj(v)) o = v;
  else if (v !== undefined && v !== null) ctx.warn(path, `expected an object of true/false by limit, got ${describe(v)}; ignored`);
  for (const k of LIMIT_KEYS) {
    const val = o?.[k];
    if (typeof val === 'boolean') out[k] = val;
    else {
      if (o && val !== undefined) ctx.warn(join(path, k), `expected true or false, got ${describe(val)}; ignored`);
      out[k] = limitEnteredFor({ [k]: plan[k] } as Pick<PlanDoc, LimitKey>, k);
    }
  }
  return out;
}

/** Version 9: the plan's own pregnancy rows. Malformed: the whole block is dropped with a warning (the plan is then priced as before). */
function readMaternity(ctx: Ctx, v: unknown, path: string): MaternityShares | undefined {
  if (!isObj(v)) {
    ctx.warn(path, `expected an object, got ${describe(v)}; pregnancy rows ignored`);
    return undefined;
  }
  const sub = new Ctx();
  const out = {} as MaternityShares;
  for (const k of MATERNITY_KEYS) out[k] = costShare(sub, v[k], join(path, k));
  if (sub.problems.length) {
    ctx.warn(path, `${sub.problems.join('; ')}; pregnancy rows ignored`);
    return undefined;
  }
  ctx.warnings.push(...sub.warnings);
  return out;
}

// ---------------------------------------------------------------------------
// Network prices (looked up by the user's browser; never a hard failure)
// ---------------------------------------------------------------------------

const PRICE_KEY_SET = new Set<string>(PRICE_KEYS);
const finiteNonNeg = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

function readNetworkPart(v: unknown): NetworkPricePart | null {
  if (!isObj(v) || !nonEmpty(v.code) || typeof v.label !== 'string') return null;
  const source = v.source === 'hospital' ? 'hospital' : v.source === 'professional' ? 'professional' : null;
  if (!source) return null;
  const part: NetworkPricePart = {
    code: v.code.trim(),
    label: v.label,
    weight: finiteNonNeg(v.weight) ? v.weight : 1,
    units: finiteNonNeg(v.units) && v.units > 0 ? v.units : 1,
    source,
  };
  if (nonEmpty(v.specialty)) part.specialty = v.specialty;
  if (finiteNonNeg(v.median)) part.median = v.median;
  if (finiteNonNeg(v.providerGroups)) part.providerGroups = v.providerGroups;
  return part;
}

/**
 * Read `plan.networkPrices`. Prices only count when they are non-negative numbers for known
 * price keys; a missing or malformed `source` drops the whole block (prices without
 * provenance are never used); malformed details or reference rows are dropped with a warning.
 */
function readNetworkPrices(ctx: Ctx, v: unknown, path: string): NetworkPrices | undefined {
  if (!isObj(v)) {
    ctx.warn(path, `expected an object, got ${describe(v)}; network prices ignored`);
    return undefined;
  }
  const s = v.source;
  if (
    !isObj(s) ||
    s.provider !== 'ratecommons' ||
    !nonEmpty(s.baseUrl) ||
    !nonEmpty(s.payer) ||
    !nonEmpty(s.product) ||
    !nonEmpty(s.state) ||
    (s.setting !== 'hospital' && s.setting !== 'independent') ||
    !nonEmpty(s.fetchedAt)
  ) {
    ctx.warn(join(path, 'source'), 'missing or incomplete (provider, baseUrl, payer, product, state, setting, fetchedAt); network prices ignored');
    return undefined;
  }
  const source: NetworkPriceSource = {
    provider: 'ratecommons',
    baseUrl: s.baseUrl,
    payer: s.payer,
    product: s.product,
    state: s.state,
    setting: s.setting,
    fetchedAt: s.fetchedAt,
  };
  if (nonEmpty(s.dataBuilt)) source.dataBuilt = s.dataBuilt;

  const values: Partial<PriceAssumptions> = {};
  if (isObj(v.values)) {
    for (const [k, val] of Object.entries(v.values)) {
      if (!PRICE_KEY_SET.has(k)) ctx.warn(join(join(path, 'values'), k), 'unknown price ignored');
      else if (!finiteNonNeg(val)) ctx.warn(join(join(path, 'values'), k), `expected a number of at least 0, got ${describe(val)}; ignored`);
      else values[k as keyof PriceAssumptions] = val;
    }
  } else if (v.values !== undefined) ctx.warn(join(path, 'values'), 'expected an object; ignored');

  const details: NetworkPrices['details'] = {};
  if (isObj(v.details)) {
    for (const [k, d] of Object.entries(v.details)) {
      const dp = join(join(path, 'details'), k);
      if (!PRICE_KEY_SET.has(k)) {
        ctx.warn(dp, 'unknown price ignored');
        continue;
      }
      if (!isObj(d) || typeof d.applied !== 'boolean' || typeof d.method !== 'string' || !Array.isArray(d.parts)) {
        ctx.warn(dp, 'expected { applied, method, parts }; ignored');
        continue;
      }
      const parts = d.parts.map(readNetworkPart).filter((x): x is NetworkPricePart => x !== null);
      if (parts.length < d.parts.length) ctx.warn(join(dp, 'parts'), `${d.parts.length - parts.length} malformed part(s) ignored`);
      const detail: NetworkPriceDetail = { applied: d.applied, method: d.method, parts };
      for (const f of ['value', 'p25', 'p75', 'providerGroups', 'hospitals', 'medicare'] as const) if (finiteNonNeg(d[f])) detail[f] = d[f] as number;
      if (nonEmpty(d.flagged)) detail.flagged = d.flagged;
      details[k as keyof PriceAssumptions] = detail;
    }
  } else if (v.details !== undefined) ctx.warn(join(path, 'details'), 'expected an object; ignored');

  // A value only stands when its detail (if any) says it is applied and not flagged.
  for (const k of Object.keys(values) as (keyof PriceAssumptions)[]) {
    const d = details[k];
    if (d && (!d.applied || d.flagged)) {
      ctx.warn(join(join(path, 'values'), k), 'not marked as applied (or flagged); ignored');
      delete values[k];
    }
  }

  const out: NetworkPrices = { values, source, details };
  if (Array.isArray(v.reference)) {
    const ref = v.reference.filter(
      (r): r is { key: string; label: string; value: number; note: string } => isObj(r) && nonEmpty(r.key) && nonEmpty(r.label) && finiteNonNeg(r.value) && typeof r.note === 'string'
    );
    if (ref.length < v.reference.length) ctx.warn(join(path, 'reference'), `${v.reference.length - ref.length} malformed row(s) ignored`);
    if (ref.length) out.reference = ref.map((r) => ({ key: r.key, label: r.label, value: r.value, note: r.note }));
  } else if (v.reference !== undefined) ctx.warn(join(path, 'reference'), 'expected a list; ignored');
  return out;
}

// ---------------------------------------------------------------------------
// SBC details (informational; never a hard failure)
// ---------------------------------------------------------------------------

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

/** A list of text items. Non-text entries are dropped with a warning; a non-list drops the field. */
function textList(ctx: Ctx, v: unknown, path: string): string[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v)) {
    ctx.warn(path, 'expected a list of text items; ignored');
    return undefined;
  }
  const out = v.filter(nonEmpty).map((s) => s.trim());
  if (out.length < v.length) ctx.warn(path, `${v.length - out.length} item(s) that are not text were ignored`);
  return out;
}

function optAmount(ctx: Ctx, v: unknown, path: string, max?: number): number | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && (max === undefined || v <= max)) return v;
  ctx.warn(path, `expected a number${max !== undefined ? ` from 0 to ${max}` : ' of at least 0'}, got ${describe(v)}; ignored`);
  return undefined;
}

/**
 * Read `plan.sbc`. Everything in it is informational, so a malformed part is dropped with a
 * warning instead of making the whole document invalid.
 */
function readSbc(ctx: Ctx, v: unknown, path: string): SbcDetails | undefined {
  if (!isObj(v)) {
    ctx.warn(path, `expected an object, got ${describe(v)}; SBC details ignored`);
    return undefined;
  }
  const out: SbcDetails = { otherRows: [] };

  if (v.outOfNetwork !== undefined && v.outOfNetwork !== null) {
    const p = join(path, 'outOfNetwork');
    const o = v.outOfNetwork;
    if (!isObj(o) || typeof o.covered !== 'boolean') {
      ctx.warn(p, 'expected an object with "covered": true or false; ignored');
    } else {
      const oon: SbcOutOfNetwork = { covered: o.covered };
      if (o.emergencyCovered !== undefined) {
        if (typeof o.emergencyCovered === 'boolean') oon.emergencyCovered = o.emergencyCovered;
        else ctx.warn(join(p, 'emergencyCovered'), `expected true or false, got ${describe(o.emergencyCovered)}; ignored`);
      }
      for (const k of ['deductibleIndividual', 'deductibleFamily', 'oopMaxIndividual', 'oopMaxFamily'] as const) {
        const n = optAmount(ctx, o[k], join(p, k));
        if (n !== undefined) oon[k] = n;
      }
      const rate = optAmount(ctx, o.typicalCoinsurance, join(p, 'typicalCoinsurance'), 1);
      if (rate !== undefined) oon.typicalCoinsurance = rate;
      if (nonEmpty(o.note)) oon.note = o.note.trim();
      out.outOfNetwork = oon;
    }
  }

  const lists = ['notInOopLimit', 'coveredBeforeDeductible', 'excludedServices', 'otherCoveredServices'] as const;
  for (const k of lists) {
    const l = textList(ctx, v[k], join(path, k));
    if (l) out[k] = l;
  }

  if (v.otherRows !== undefined && v.otherRows !== null) {
    const p = join(path, 'otherRows');
    if (!Array.isArray(v.otherRows)) ctx.warn(p, 'expected a list of rows; ignored');
    else {
      v.otherRows.forEach((r, i) => {
        if (!isObj(r) || !nonEmpty(r.label) || typeof r.inNetwork !== 'string') {
          ctx.warn(join(p, i), 'expected { label, inNetwork } text; row ignored');
          return;
        }
        const row: SbcRow = { label: r.label.trim(), inNetwork: r.inNetwork.trim() };
        if (nonEmpty(r.outOfNetwork)) row.outOfNetwork = r.outOfNetwork.trim();
        if (nonEmpty(r.limits)) row.limits = r.limits.trim();
        out.otherRows.push(row);
      });
    }
  }

  if (v.limits !== undefined && v.limits !== null) {
    const p = join(path, 'limits');
    if (!Array.isArray(v.limits)) ctx.warn(p, 'expected a list; ignored');
    else {
      const limits: NonNullable<SbcDetails['limits']> = [];
      v.limits.forEach((l, i) => {
        if (isObj(l) && typeof l.service === 'string' && (SERVICE_KEYS as readonly string[]).includes(l.service) && nonEmpty(l.text)) {
          limits.push({ service: l.service as ServiceKey, text: l.text.trim() });
        } else ctx.warn(join(p, i), 'expected { service, text } with a known service; ignored');
      });
      out.limits = limits;
    }
  }

  if (v.examples !== undefined && v.examples !== null) {
    const p = join(path, 'examples');
    if (!Array.isArray(v.examples)) ctx.warn(p, 'expected a list; ignored');
    else {
      const examples: NonNullable<SbcDetails['examples']> = [];
      v.examples.forEach((e, i) => {
        const ok =
          isObj(e) &&
          typeof e.key === 'string' &&
          (SBC_EXAMPLE_KEYS as readonly string[]).includes(e.key) &&
          typeof e.youPay === 'number' &&
          Number.isFinite(e.youPay) &&
          e.youPay >= 0 &&
          typeof e.totalCost === 'number' &&
          Number.isFinite(e.totalCost) &&
          e.totalCost >= 0;
        if (ok) examples.push({ key: e.key as SbcExampleKey, youPay: e.youPay as number, totalCost: e.totalCost as number });
        else ctx.warn(join(p, i), 'expected { key: baby|diabetes|fracture, youPay, totalCost }; ignored');
      });
      out.examples = examples;
    }
  }
  return out;
}

function readPlanSet(ctx: Ctx, v: unknown, path: string): PlanSet | null {
  const o = obj(ctx, v, path);
  if (!o) return null;
  const plansPath = join(path, 'plans');
  const plans: PlanDoc[] = [];
  if (!Array.isArray(o.plans)) {
    ctx.problem(plansPath, `expected a list of plans, got ${describe(o.plans)}`);
  } else {
    if (o.plans.length === 0) ctx.problem(plansPath, 'the plan set has no plans');
    if (o.plans.length > MAX_PLANS) ctx.problem(plansPath, `at most ${MAX_PLANS} plans are supported, got ${o.plans.length}`);
    o.plans.forEach((p, i) => {
      const plan = readPlan(ctx, p, join(plansPath, i));
      if (plan) plans.push(plan);
    });
    const seen = new Set<string>();
    plans.forEach((p, i) => {
      if (p.id && seen.has(p.id)) ctx.problem(join(join(plansPath, i), 'id'), `duplicate plan id "${p.id}"`);
      seen.add(p.id);
    });
  }
  return {
    schemaVersion: version(ctx, o.schemaVersion, join(path, 'schemaVersion')),
    name: str(ctx, o.name, join(path, 'name'), 'Untitled plan set'),
    planYear: num(ctx, o.planYear, join(path, 'planYear'), { fallback: new Date().getFullYear(), min: 1900, max: 3000 }),
    paychecksPerYear: num(ctx, o.paychecksPerYear, join(path, 'paychecksPerYear'), { fallback: 24, min: 1, max: 366 }),
    plans,
  };
}

export const MAX_PLANS = 8;

// ---------------------------------------------------------------------------
// Household
// ---------------------------------------------------------------------------

function usage(ctx: Ctx, v: unknown, path: string, partial: true): Partial<PersonUsage>;
function usage(ctx: Ctx, v: unknown, path: string, partial: false): PersonUsage;
function usage(ctx: Ctx, v: unknown, path: string, partial: boolean): Partial<PersonUsage> | PersonUsage {
  const out: Partial<PersonUsage> = partial ? {} : emptyUsage();
  if (v === undefined && !partial) return out;
  const o = obj(ctx, v, path);
  if (!o) return out;
  for (const k of NUMERIC_USAGE_KEYS) {
    if (o[k] !== undefined) out[k] = num(ctx, o[k], join(path, k));
  }
  if (o.pregnancy !== undefined) out.pregnancy = bool(ctx, o.pregnancy, join(path, 'pregnancy'));
  const known = new Set<string>([...NUMERIC_USAGE_KEYS, 'pregnancy']);
  for (const k of Object.keys(o)) if (!known.has(k)) ctx.warn(join(path, k), 'unknown care field ignored');
  return out;
}

/** Optional map of non-negative numbers (odds overrides). Anything else is dropped with a warning. */
function oddsMap(ctx: Ctx, v: unknown, path: string): Record<string, number> | undefined {
  if (v === undefined) return undefined;
  const o = obj(ctx, v, path);
  if (!o) return undefined;
  const out: Record<string, number> = {};
  for (const [k, val] of Object.entries(o)) out[k] = capRate(ctx, num(ctx, val, join(path, k), { min: 0 }), join(path, k));
  return out;
}

/** A 'rate' (times a year) above `MAX_RATE_PER_YEAR` is clamped to it with a warning. */
function capRate(ctx: Ctx, value: number, path: string): number {
  if (value <= MAX_RATE_PER_YEAR) return value;
  ctx.warn(path, `more than ${MAX_RATE_PER_YEAR} times a year (${value}); ${MAX_RATE_PER_YEAR} used`);
  return MAX_RATE_PER_YEAR;
}

function readBlocks(ctx: Ctx, v: unknown, path: string): PersonBlock[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) {
    ctx.problem(path, `expected a list of care patterns, got ${describe(v)}`);
    return [];
  }
  const out: PersonBlock[] = [];
  v.forEach((b, i) => {
    const bp = join(path, i);
    const o = obj(ctx, b, bp);
    if (!o) return;
    const blockId = str(ctx, o.blockId, join(bp, 'blockId'));
    if (blockId && !blockById(blockId)) ctx.warn(bp, `unknown care pattern "${blockId}" will be ignored`);
    const block: PersonBlock = { blockId };
    const odds = oddsMap(ctx, o.odds, join(bp, 'odds'));
    if (odds) block.odds = odds;
    out.push(block);
  });
  return out;
}

function readHousehold(ctx: Ctx, v: unknown, path: string): Household | null {
  const o = obj(ctx, v, path);
  if (!o) return null;
  const tier = oneOf<CoverageTier>(ctx, o.tier, join(path, 'tier'), COVERAGE_TIERS);
  const peoplePath = join(path, 'people');
  const people: Person[] = [];
  if (!Array.isArray(o.people)) {
    ctx.problem(peoplePath, `expected a list of people, got ${describe(o.people)}`);
  } else {
    o.people.forEach((p, i) => {
      const pp = join(peoplePath, i);
      const po = obj(ctx, p, pp);
      if (!po) return;
      // Version 4: age + coveredAs; ageBand is derived from age. Older people have only ageBand.
      const hasAge = po.age !== undefined;
      const storedBand = hasAge && po.ageBand === undefined ? undefined : oneOf<AgeBand>(ctx, po.ageBand, join(pp, 'ageBand'), AGE_BANDS);
      let age = hasAge ? num(ctx, po.age, join(pp, 'age'), { min: 0, max: 120 }) : DEFAULT_AGE[storedBand ?? 'adult'];
      if (hasAge && !Number.isInteger(age)) {
        ctx.problem(join(pp, 'age'), `expected a whole number of years, got ${age}`);
        age = Math.round(age);
      }
      const coveredAs = oneOf<CoveredAs>(ctx, po.coveredAs, join(pp, 'coveredAs'), COVERED_AS, (storedBand ?? ageBandForAge(age)) === 'adult' ? 'adult' : 'child');
      const limits = AGE_LIMITS[coveredAs];
      if (age < limits.min || age > limits.max) {
        ctx.problem(join(pp, 'age'), coveredAs === 'adult' ? `the employee or spouse must be ${limits.min} to ${limits.max}, got ${age}` : `a covered child must be ${limits.min} to ${limits.max}, got ${age}`);
      }
      const person: Person = {
        id: str(ctx, po.id, join(pp, 'id')),
        name: str(ctx, po.name, join(pp, 'name'), `Person ${i + 1}`),
        age,
        coveredAs,
        ageBand: ageBandForAge(age),
        usage: usage(ctx, po.usage, join(pp, 'usage'), false),
        riskLevel: oneOf<RiskLevel>(ctx, po.riskLevel, join(pp, 'riskLevel'), RISK_LEVELS, 'typical'),
        blocks: readBlocks(ctx, po.blocks, join(pp, 'blocks')),
      };
      const baselineOdds = oddsMap(ctx, po.baselineOdds, join(pp, 'baselineOdds'));
      if (baselineOdds) person.baselineOdds = baselineOdds;
      if (!hasAge || (po.ageAssumed !== undefined && bool(ctx, po.ageAssumed, join(pp, 'ageAssumed')))) person.ageAssumed = true;
      // Version 8: expecting a baby (adults only; on a covered child it is dropped with a warning).
      if (po.expectingBaby !== undefined && bool(ctx, po.expectingBaby, join(pp, 'expectingBaby'), false)) {
        if (coveredAs === 'adult') person.expectingBaby = true;
        else ctx.warn(join(pp, 'expectingBaby'), 'only the employee or spouse can be marked as expecting a baby; ignored');
      }
      people.push(person);
    });
    const seen = new Set<string>();
    people.forEach((p, i) => {
      if (p.id && seen.has(p.id)) ctx.problem(join(join(peoplePath, i), 'id'), `duplicate person id "${p.id}"`);
      seen.add(p.id);
    });
    if (people.length === o.people.length) {
      const mismatch = checkTierConsistency(tier, people);
      if (mismatch) ctx.problem(path, mismatch);
    }
  }
  return { schemaVersion: version(ctx, o.schemaVersion, join(path, 'schemaVersion')), tier, people };
}

// ---------------------------------------------------------------------------
// Prices, options, tax, risks
// ---------------------------------------------------------------------------

/**
 * Version 2: `priceBasis` { anchorVisit?, overrides }. Version 1 had a flat `prices` object:
 * values equal to the old built-in defaults are dropped (the survey figures apply) and any other
 * value becomes an override, so hand-entered prices are never lost.
 */
function readPriceBasis(ctx: Ctx, basis: unknown, legacy: unknown): PriceBasis {
  if (basis === undefined) {
    if (legacy === undefined) return { overrides: {} };
    const o = obj(ctx, legacy, 'prices');
    if (!o) return { overrides: {} };
    const overrides = migratePrices(o);
    const kept = Object.keys(overrides).length;
    ctx.warn('prices', `older price format: ${kept === 0 ? 'every price was a built-in default, so the survey prices apply' : `${kept} price${kept === 1 ? '' : 's'} you changed kept as your own figure${kept === 1 ? '' : 's'}; the rest now come from the survey`}`);
    return { overrides };
  }
  const o = obj(ctx, basis, 'priceBasis');
  if (!o) return { overrides: {} };
  const out: PriceBasis = { overrides: {} };
  if (o.anchorVisit !== undefined && o.anchorVisit !== null) {
    if (validAnchor(o.anchorVisit)) out.anchorVisit = o.anchorVisit;
    else ctx.problem('priceBasis.anchorVisit', `expected a positive number, got ${describe(o.anchorVisit)}`);
  }
  const ov = o.overrides === undefined ? {} : obj(ctx, o.overrides, 'priceBasis.overrides');
  if (ov) {
    for (const k of PRICE_KEYS) {
      if (ov[k] === undefined || ov[k] === null) continue;
      out.overrides[k] = num(ctx, ov[k], join('priceBasis.overrides', k));
    }
    for (const k of Object.keys(ov)) if (!(PRICE_KEYS as readonly string[]).includes(k)) ctx.warn(join('priceBasis.overrides', k), 'unknown price; ignored');
  }
  return out;
}

function readPriceLevel(ctx: Ctx, v: unknown): PriceLevel {
  if (v === undefined || v === null) return 'typical';
  return oneOf(ctx, v, 'priceLevel', PRICE_LEVELS, 'typical');
}

function readOptions(ctx: Ctx, v: unknown, path: string): WorkspaceOptions {
  if (v === undefined) return { ...defaultOptions };
  const o = obj(ctx, v, path);
  if (!o) return { ...defaultOptions };
  return {
    tier1Providers: bool(ctx, o.tier1Providers, join(path, 'tier1Providers'), defaultOptions.tier1Providers),
    mailOrder: bool(ctx, o.mailOrder, join(path, 'mailOrder'), defaultOptions.mailOrder),
  };
}

function taxMode(ctx: Ctx, o: Record<string, unknown>, path: string): TaxOptions['mode'] {
  if (o.mode === undefined || o.mode === null) {
    // Older files only had the three manual rates: keep using them rather than switching to estimates.
    return o.federalRate !== undefined || o.stateRate !== undefined || o.payrollRate !== undefined ? 'manual' : defaultTaxOptions.mode;
  }
  if (o.mode === 'estimate' || o.mode === 'manual') return o.mode;
  ctx.problem(join(path, 'mode'), `expected "estimate" or "manual", got ${describe(o.mode)}`);
  return defaultTaxOptions.mode;
}

function filingStatus(ctx: Ctx, v: unknown, path: string, fallback: TaxOptions['filingStatus']): TaxOptions['filingStatus'] {
  if (v === undefined || v === null) return fallback;
  if (v === 'single' || v === 'marriedJoint' || v === 'headOfHousehold') return v;
  ctx.problem(path, `expected "single", "marriedJoint" or "headOfHousehold", got ${describe(v)}`);
  return fallback;
}

function stateCode(ctx: Ctx, v: unknown, path: string): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'string' && taxData.states.some((s) => s.code === v)) return v;
  ctx.problem(path, `unknown state ${describe(v)}; use a two-letter state or DC code, or null`);
  return null;
}

/**
 * `sourceVersion`: the document's schemaVersion as saved. Before version 5 some states had no bundled
 * figures and estimate mode used the typed `stateRate` for them; such a workspace keeps that rate
 * (`useEnteredStateRate: true`) until the user switches to the bundled figures.
 */
function readTax(ctx: Ctx, v: unknown, path: string, sourceVersion?: unknown): TaxOptions {
  const d = defaultTaxOptions;
  if (v === undefined) return { ...d, employerHsaMinPerPaycheck: { ...d.employerHsaMinPerPaycheck } };
  const o = obj(ctx, v, path);
  if (!o) return { ...d };
  const out = readTaxFields(ctx, o, path);
  // Version 6: documents without a choice keep their typed HSA amount ('custom').
  if (o.hsaChoice === undefined || o.hsaChoice === null) out.hsaChoice = 'custom';
  else out.hsaChoice = oneOf<HsaChoice>(ctx, o.hsaChoice, join(path, 'hsaChoice'), HSA_CHOICES, 'custom');
  const older = typeof sourceVersion === 'number' && sourceVersion < 5;
  if (older && o.useEnteredStateRate === undefined) {
    out.useEnteredStateRate = out.mode === 'estimate' && out.state !== null && FORMERLY_UNAVAILABLE_STATES.includes(out.state) && out.stateRate > 0;
  }
  return out;
}

function readTaxFields(ctx: Ctx, o: Record<string, unknown>, path: string): TaxOptions {
  const d = defaultTaxOptions;
  return {
    enabled: bool(ctx, o.enabled, join(path, 'enabled'), d.enabled),
    mode: taxMode(ctx, o, path),
    income: num(ctx, o.income, join(path, 'income'), { fallback: d.income }),
    ...(o.ownWages === undefined || o.ownWages === null ? {} : { ownWages: num(ctx, o.ownWages, join(path, 'ownWages')) }),
    ...(o.retirementDeferrals === undefined || o.retirementDeferrals === null ? {} : { retirementDeferrals: num(ctx, o.retirementDeferrals, join(path, 'retirementDeferrals')) }),
    ...(o.onMedicare === undefined || o.onMedicare === null ? {} : { onMedicare: bool(ctx, o.onMedicare, join(path, 'onMedicare'), false) }),
    ...(o.premiumsAfterTax === undefined || o.premiumsAfterTax === null ? {} : { premiumsAfterTax: bool(ctx, o.premiumsAfterTax, join(path, 'premiumsAfterTax'), false) }),
    filingStatus: filingStatus(ctx, o.filingStatus, join(path, 'filingStatus'), d.filingStatus),
    state: stateCode(ctx, o.state, join(path, 'state')),
    federalRate: num(ctx, o.federalRate, join(path, 'federalRate'), { fallback: d.federalRate, max: 100 }),
    stateRate: num(ctx, o.stateRate, join(path, 'stateRate'), { fallback: d.stateRate, max: 100 }),
    payrollRate: num(ctx, o.payrollRate, join(path, 'payrollRate'), { fallback: d.payrollRate, max: 100 }),
    localRate: num(ctx, o.localRate, join(path, 'localRate'), { fallback: d.localRate ?? 0, max: 100 }),
    useEnteredStateRate: bool(ctx, o.useEnteredStateRate, join(path, 'useEnteredStateRate'), d.useEnteredStateRate ?? false),
    hsaContribution: num(ctx, o.hsaContribution, join(path, 'hsaContribution'), { fallback: d.hsaContribution }),
    fsaContribution: num(ctx, o.fsaContribution, join(path, 'fsaContribution'), { fallback: d.fsaContribution }),
    employerHsaMinPerPaycheck: tierRecord(ctx, o.employerHsaMinPerPaycheck, join(path, 'employerHsaMinPerPaycheck'), d.employerHsaMinPerPaycheck),
  };
}

function readRisks(ctx: Ctx, v: unknown, path: string): RiskEvent[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) {
    ctx.problem(path, `expected a list of risk events, got ${describe(v)}`);
    return [];
  }
  const out: RiskEvent[] = [];
  const seen = new Set<string>();
  v.forEach((r, i) => {
    const rp = join(path, i);
    const o = obj(ctx, r, rp);
    if (!o) return;
    const kind = oneOf(ctx, o.kind, join(rp, 'kind'), ['chance', 'rate'] as const);
    const ev: RiskEvent = {
      id: str(ctx, o.id, join(rp, 'id')),
      personId: str(ctx, o.personId, join(rp, 'personId')),
      label: str(ctx, o.label, join(rp, 'label')),
      kind,
      value: kind === 'chance' ? num(ctx, o.value, join(rp, 'value'), { max: 100 }) : capRate(ctx, num(ctx, o.value, join(rp, 'value')), join(rp, 'value')),
      usage: usage(ctx, o.usage, join(rp, 'usage'), true),
    };
    if (ev.id && seen.has(ev.id)) ctx.problem(join(rp, 'id'), `duplicate risk id "${ev.id}"`);
    seen.add(ev.id);
    out.push(ev);
  });
  return out;
}

// ---------------------------------------------------------------------------
// Public entry points
// ---------------------------------------------------------------------------

function finish<T>(ctx: Ctx, value: T | null): ValidationResult<T> {
  if (ctx.problems.length > 0 || value === null) {
    return { ok: false, problems: ctx.problems.length ? ctx.problems : ['not a valid document'] };
  }
  return { ok: true, value, warnings: ctx.warnings };
}

/** Validate one plan (e.g. the output of an SBC import or a plan editor). */
export function validatePlanDoc(input: unknown): ValidationResult<PlanDoc> {
  const ctx = new Ctx();
  return finish(ctx, readPlan(ctx, input, ''));
}

export function validatePlanSet(input: unknown): ValidationResult<PlanSet> {
  const ctx = new Ctx();
  return finish(ctx, readPlanSet(ctx, input, ''));
}

/**
 * Validate a workspace read from storage, an imported file or the network. Returns a typed
 * workspace (with defaults filled in for missing prices, options, tax and risks) or a list
 * of problems such as `planSet.plans[1].services.pcp.kind: unknown cost-share kind "flat"`.
 */
export function validateWorkspace(
  input: unknown
): { ok: true; workspace: Workspace; warnings: string[] } | { ok: false; problems: string[] } {
  const ctx = new Ctx();
  const o = isObj(input) ? input : null;
  if (!o) {
    ctx.problem('', `a workspace must be a JSON object, got ${describe(input)}`);
    return { ok: false, problems: ctx.problems };
  }
  const schemaVersion = version(ctx, o.schemaVersion, 'schemaVersion');
  const planSet = o.planSet === undefined ? (ctx.problem('planSet', 'missing'), null) : readPlanSet(ctx, o.planSet, 'planSet');
  const household = o.household === undefined ? (ctx.problem('household', 'missing'), null) : readHousehold(ctx, o.household, 'household');
  const priceBasis = readPriceBasis(ctx, o.priceBasis, o.prices);
  const priceLevel = readPriceLevel(ctx, o.priceLevel);
  const options = readOptions(ctx, o.options, 'options');
  const tax = readTax(ctx, o.tax, 'tax', o.schemaVersion);
  const risks = readRisks(ctx, o.risks, 'risks');
  if (household && o.tax === undefined) tax.hsaChoice = defaultHsaChoice(tax, household.tier, planSet?.plans ?? []);
  if (household && planSet) {
    const limit = hsaLegalLimit(household.tier, planSet.planYear, hsaHolderAge(household.people)).total;
    const dollars = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
    // Your own HSA contribution can't exceed the legal limit (plus the age-55 catch-up); each plan
    // then lowers it by its own employer money when priced (`resolveHsa`).
    if (tax.hsaContribution > limit) {
      ctx.warn('tax.hsaContribution', `${dollars(tax.hsaContribution)} is more than the most you can put in your HSA for this coverage (${dollars(limit)}); lowered to that`);
      tax.hsaContribution = limit;
    }
    // Employer HSA money above the legal limit is counted only up to it.
    planSet.plans.forEach((p, i) => {
      const e = p.employerHSA[household.tier] || 0;
      if (p.hsaEligible && e > limit) {
        ctx.warn(`planSet.plans[${i}].employerHSA.${household.tier}`, `employer HSA money of ${dollars(e)} is above the legal limit for this coverage (${dollars(limit)}); only ${dollars(limit)} is counted`);
      }
    });
  }
  if (household) {
    const ids = new Set(household.people.map((p) => p.id));
    const orphans = risks.filter((r) => r.personId && !ids.has(r.personId)).length;
    if (orphans > 0) ctx.warn('risks', `${orphans} event(s) are for people not in the household and will be ignored`);
  }
  // Version 3 turned the everyday hospital-stay odds from a percent chance into stays per year.
  if (household && typeof o.schemaVersion === 'number' && o.schemaVersion < 3) {
    let converted = 0;
    for (const p of household.people) {
      if (p.baselineOdds && p.baselineOdds.hospital !== undefined) {
        p.baselineOdds = { ...p.baselineOdds, hospital: Math.round((p.baselineOdds.hospital / 100) * 1e5) / 1e5 };
        converted++;
      }
    }
    if (converted > 0) ctx.warn('household', `hospital-stay odds you set are now counted as stays per year (a ${'percent'} chance of one stay becomes the same share of a stay); ${converted} ${converted === 1 ? 'person' : 'people'} updated`);
  }
  let stated: EstimateMode | undefined;
  if (o.estimateMode !== undefined && o.estimateMode !== null) stated = oneOf<EstimateMode>(ctx, o.estimateMode, 'estimateMode', ESTIMATE_MODES, 'population');
  const estimateMode = household ? migratedEstimateMode(stated, { household, risks, priceBasis }) : 'population';
  if (household && stated === undefined && estimateMode === 'detailed') {
    ctx.warn('estimateMode', 'saved before the simpler population estimate existed and holds care details, so it opens in the detailed estimate (your numbers are unchanged)');
  }
  const res = finish(ctx, planSet && household ? { schemaVersion, estimateMode, planSet, household, priceBasis, priceLevel, options, tax, risks } : null);
  return res.ok ? { ok: true, workspace: res.value, warnings: res.warnings } : res;
}
