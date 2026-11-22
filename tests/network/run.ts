// Network-price tests. Run with:  npx tsx tests/network/run.ts
//
// Never contacts the real service: the client runs on a fake fetch that answers from
// tests/fixtures/ratecommons-mock.ts (invented numbers). Expected values are hand-derived
// from that mock; the arithmetic is in the comments.

import { applyTaxes, calculatePlanCost, effectivePrices } from '../../lib/calculator';
import type { CalcOptions } from '../../lib/calculator';
import { emptyUsage } from '../../lib/defaults';
import { networkPricesText } from '../../lib/aboutEstimate';
import { getSampleWorkspace } from '../../lib/sampleData';
import type { NetworkPrices, PlanDoc, PriceAssumptions } from '../../lib/schema';
import { PRICE_KEYS } from '../../lib/schema';
import { simulate } from '../../lib/simulation';
import { validatePlanDoc, validateWorkspace } from '../../lib/validate';
import { workspaceReducer } from '../../lib/workspaceStore';
import { buildNetworkPrices, evalService, fallbackQueries, lookupQueries, queryId, RESOLVE_QUERY, setApplied, settingTotal } from '../../lib/networkPrices/derive';
import type { RawLookup } from '../../lib/networkPrices/derive';
import { detectInsurer, payerForInsurer } from '../../lib/networkPrices/insurers';
import { fetchNetworkData, findNetworks, LookupError } from '../../lib/networkPrices/lookup';
import { matchScore, planNetworkText, rankProducts } from '../../lib/networkPrices/matcher';
import { CACHE_PREFIX, CACHE_TTL_MS, createRateCommonsClient, RateCommonsError, stableJson } from '../../lib/networkPrices/ratecommons';
import type { CacheStorage } from '../../lib/networkPrices/ratecommons';
import { ER_REFERENCE, NOT_AVAILABLE_KEYS, SERVICE_MAP } from '../../lib/networkPrices/serviceMap';
import { fixturePlans } from '../fixtures/plans';
import { mockRateCommons, MOCK_PRODUCTS } from '../fixtures/ratecommons-mock';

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
const near = (a: number | undefined, b: number, tol = 0.005) => a !== undefined && Math.abs(a - b) <= tol;
const j = (x: unknown) => JSON.stringify(x);
const section = (t: string) => console.log(`\n=== ${t} ===`);

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

class MemoryStorage implements CacheStorage {
  map = new Map<string, string>();
  getItem(k: string) {
    return this.map.has(k) ? this.map.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
}

interface FakeFetch {
  fetch: typeof fetch;
  calls: { url: string; body: unknown }[];
  maxActive: number;
}

/** A fake fetch answering from the mock after `delayMs`, with optional failure injection per call index. */
function fakeFetch(opts: { delayMs?: number; failAt?: (i: number, path: string) => 'network' | 'hang' | number | null } = {}): FakeFetch {
  const calls: { url: string; body: unknown }[] = [];
  let active = 0;
  const state = { maxActive: 0 };
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const i = calls.length;
    calls.push({ url, body });
    const path = new URL(url).pathname;
    active += 1;
    state.maxActive = Math.max(state.maxActive, active);
    try {
      const failure = opts.failAt?.(i, path) ?? null;
      if (failure === 'hang') {
        await new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
      }
      await new Promise((r) => setTimeout(r, opts.delayMs ?? 0));
      if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
      if (failure === 'network') throw new TypeError('Failed to fetch');
      if (typeof failure === 'number') return new Response('nope', { status: failure });
      return new Response(JSON.stringify(mockRateCommons(path, body)), { status: 200, headers: { 'content-type': 'application/json' } });
    } finally {
      active -= 1;
    }
  }) as typeof fetch;
  return {
    fetch: f,
    calls,
    get maxActive() {
      return state.maxActive;
    },
  } as FakeFetch;
}

const P: PriceAssumptions = {
  pcp: 150,
  specialist: 250,
  telehealth: 80,
  urgentCare: 200,
  emergencyRoom: 2500,
  inpatientPerDay: 4000,
  outpatientSurgery: 8000,
  mentalHealth: 150,
  physicalTherapy: 120,
  chiroAcupuncture: 75,
  labXray: 100,
  echo: 1200,
  imaging: 1500,
  rxGeneric: 20,
  rxPreferred: 300,
  rxNonPreferred: 450,
  rxSpecialty: 5000,
  delivery: 10000,
};

const sourceOf = (over: Partial<NetworkPrices['source']> = {}): NetworkPrices['source'] => ({
  provider: 'ratecommons',
  baseUrl: 'https://www.ratecommons.org',
  payer: 'anthem',
  product: 'Anthem National Access',
  state: 'OH',
  setting: 'hospital',
  fetchedAt: '2026-11-23T10:00:00.000Z',
  dataBuilt: '2026-10-01T00:00:00Z',
  ...over,
});

const withNetwork = (plan: PlanDoc, values: Partial<PriceAssumptions>, extra: Partial<NetworkPrices> = {}): PlanDoc => ({
  ...plan,
  id: `${plan.id}-net`,
  name: `${plan.name} (network)`,
  insurer: 'Anthem',
  network: 'National Access',
  networkPrices: {
    values,
    source: sourceOf(),
    details: Object.fromEntries(
      Object.entries(values).map(([k, v]) => [k, { applied: true, value: v, parts: [], method: 'test' }])
    ) as NetworkPrices['details'],
    ...extra,
  },
});

const opts = (tier: CalcOptions['tier'] = 'employee'): CalcOptions => ({ tier, tier1Providers: false, mailOrder: false, paychecksPerYear: 24 });
const person = (u: Partial<ReturnType<typeof emptyUsage>>, name = 'A') => ({ id: name, name, usage: { ...emptyUsage(), ...u } });

async function main() {
  // -------------------------------------------------------------------------
  section('Engine: a plan uses its own network price over the assumed one');
  // -------------------------------------------------------------------------
  {
    // Test HSA Saver (employee): pcp and labs are 10% after a $3,000 deductible.
    // 4 PCP visits + 2 labs. Assumed: 4 x 150 + 2 x 100 = 800, all under the deductible -> 800.
    // Network pcp 110: 4 x 110 + 2 x 100 = 640 -> 640. Labs keep the assumed 100.
    const hdhp = fixturePlans.hsa;
    const net = withNetwork(hdhp, { pcp: 110 });
    const people = [person({ pcpVisits: 4, labXrayCount: 2 })];
    const base = calculatePlanCost(hdhp, people, P, opts());
    const withNet = calculatePlanCost(net, people, P, opts());
    check('assumed prices: HDHP out-of-pocket = 800', near(base.totalOutOfPocket, 800), String(base.totalOutOfPocket));
    check('network pcp 110: HDHP out-of-pocket = 640', near(withNet.totalOutOfPocket, 640), String(withNet.totalOutOfPocket));
    const items = withNet.people[0].items;
    const pcp = items.find((i) => i.service === 'pcp')!;
    const lab = items.find((i) => i.service === 'labXray')!;
    check('pcp line says "network" at $110', pcp.priceSource === 'network' && pcp.unitPrice === 110 && near(pcp.allowedTotal, 440));
    check('lab line says "assumed" at $100', lab.priceSource === 'assumed' && lab.unitPrice === 100);
    check('plan without network prices: every line "assumed"', base.people[0].items.every((i) => i.priceSource === 'assumed'));
    // Copay plans ignore prices (while the price is above the copay): EPO pcp copay $30 x 4 = 120 either way.
    const epo = fixturePlans.epo;
    check('copay plan: network price changes nothing', near(calculatePlanCost(withNetwork(epo, { pcp: 60 }), people, P, opts()).totalOutOfPocket, calculatePlanCost(epo, people, P, opts()).totalOutOfPocket));
    // Invalid values are never used.
    const bad = withNetwork(hdhp, { pcp: -5 as number, labXray: Number.NaN });
    check('negative / NaN network values are ignored', near(calculatePlanCost(bad, people, P, opts()).totalOutOfPocket, 800));
    check('effectivePrices merges only the plan’s values', effectivePrices(net, P).pcp === 110 && effectivePrices(net, P).labXray === 100 && effectivePrices(hdhp, P) === P);

    // Comparison: only the plan with network prices moves.
    // The assumed primary-care price is pinned at 150 with the user's own figure, so the
    // arithmetic below does not depend on the bundled survey table.
    const ws = workspaceReducer(getSampleWorkspace(), { type: 'setPriceOverrides', patch: { pcp: 150 } });
    const sampleHdhp = ws.planSet.plans.find((p) => p.type === 'HDHP')!;
    const ws2 = workspaceReducer(ws, { type: 'setNetworkPrices', planId: sampleHdhp.id, networkPrices: withNetwork(sampleHdhp, { pcp: 60 }).networkPrices! });
    const { comparePlans } = await import('../../lib/comparison');
    const a = comparePlans(ws);
    const b = comparePlans(ws2);
    check('comparison: other plans unchanged', a.every((r, i) => r.plan.id === sampleHdhp.id || near(r.total, b[i].total)));
    // Sample HDHP family: 6 PCP visits in total, all under the deductible: 6 x (150 - 60) = 540 less.
    const ia = a.findIndex((r) => r.plan.id === sampleHdhp.id);
    const pcpVisits = ws.household.people.reduce((s, p) => s + p.usage.pcpVisits, 0);
    check(`comparison: sample HDHP out-of-pocket falls by ${pcpVisits} x (150 - 60)`, near(a[ia].result.totalOutOfPocket - b[ia].result.totalOutOfPocket, pcpVisits * 90), `${a[ia].result.totalOutOfPocket} -> ${b[ia].result.totalOutOfPocket}`);

    // Simulation with no risks: mean = deterministic cost, per plan, and the network plan differs.
    const simTax = { ...ws.tax, enabled: false };
    const sim = simulate([hdhp, net], people, [], P, opts(), simTax, 50);
    const det = (p: PlanDoc) => applyTaxes(p, calculatePlanCost(p, people, P, opts()), simTax).afterTaxNetCost;
    check('simulation picks up the network price (no-risk mean = deterministic)', near(sim.stats[net.id].mean, det(net)) && near(sim.stats[hdhp.id].mean, det(hdhp)));
    check('simulation: network plan cheaper by 160', near(sim.stats[hdhp.id].mean - sim.stats[net.id].mean, 160));

    // Reducer: set and clear.
    const cleared = workspaceReducer(ws2, { type: 'setNetworkPrices', planId: sampleHdhp.id, networkPrices: null });
    check('"Clear network prices" removes the block', !('networkPrices' in cleared.planSet.plans.find((p) => p.id === sampleHdhp.id)!));
    // Duplicate (plan list copies with JSON) keeps it, and validation keeps it.
    const dup = validatePlanDoc(JSON.parse(JSON.stringify(ws2.planSet.plans.find((p) => p.id === sampleHdhp.id))));
    check('duplicate copy keeps network prices', dup.ok && dup.value.networkPrices?.values.pcp === 60);
  }

  // -------------------------------------------------------------------------
  section('Validation tolerance and round-trip');
  // -------------------------------------------------------------------------
  {
    const good = withNetwork(fixturePlans.hsa, { pcp: 110, imaging: 1350 }, { reference: [{ key: 'erFacility', label: 'ER facility', value: 1400, note: 'reference' }] });
    const v = validatePlanDoc(JSON.parse(j(good)));
    check('valid block round-trips unchanged', v.ok && stableJson(v.value.networkPrices) === stableJson(good.networkPrices) && v.warnings.length === 0, v.ok ? j(v.warnings) : j(v.problems));
    check('insurer kept', v.ok && v.value.insurer === 'Anthem');

    const noSource = JSON.parse(j(good));
    delete noSource.networkPrices.source.product;
    const v2 = validatePlanDoc(noSource);
    check('incomplete source: block dropped with a warning, plan still valid', v2.ok && !v2.value.networkPrices && v2.warnings.some((w) => /networkPrices\.source/.test(w)));

    const messy = JSON.parse(j(good));
    messy.networkPrices.values.bogus = 5;
    messy.networkPrices.values.labXray = 'cheap';
    messy.networkPrices.values.echo = 900; // no detail: stands
    messy.networkPrices.details.pcp.parts = [{ code: '99213', label: 'x', weight: 0.5, units: 1, source: 'professional', median: 110 }, { nope: true }];
    messy.networkPrices.details.unknownKey = { applied: true, parts: [], method: '' };
    messy.networkPrices.details.imaging.applied = false; // values.imaging must then be dropped
    messy.networkPrices.reference.push({ key: 'x' });
    const v3 = validatePlanDoc(messy);
    check('malformed parts are dropped, never a hard failure', v3.ok);
    if (v3.ok) {
      const np = v3.value.networkPrices!;
      check('unknown price key and non-number value ignored', !('bogus' in np.values) && !('labXray' in np.values));
      check('value with no detail kept', np.values.echo === 900);
      check('value whose detail is not applied is dropped', !('imaging' in np.values));
      check('malformed part dropped, good part kept', np.details.pcp!.parts.length === 1);
      check('unknown detail key ignored', !('unknownKey' in np.details));
      check('malformed reference row dropped', np.reference!.length === 1);
      check('warnings say what was ignored', v3.warnings.length >= 5, j(v3.warnings));
    }
    const notObj = validatePlanDoc({ ...JSON.parse(j(good)), networkPrices: 'yes' });
    check('networkPrices not an object: ignored with a warning', notObj.ok && !notObj.value.networkPrices && notObj.warnings.length === 1);

    // Workspace export/import round-trip.
    const ws = getSampleWorkspace();
    ws.planSet.plans[0] = { ...withNetwork(ws.planSet.plans[0], { pcp: 120 }), id: ws.planSet.plans[0].id };
    const back = validateWorkspace(JSON.parse(JSON.stringify(ws)));
    check('workspace round-trip keeps insurer and network prices', back.ok && stableJson(back.workspace.planSet.plans[0].networkPrices) === stableJson(ws.planSet.plans[0].networkPrices) && back.workspace.planSet.plans[0].insurer === 'Anthem');
  }

  // -------------------------------------------------------------------------
  section('Service map shape');
  // -------------------------------------------------------------------------
  {
    const keys = SERVICE_MAP.map((s) => s.key);
    check('service keys are unique price keys', new Set(keys).size === keys.length && keys.every((k) => (PRICE_KEYS as readonly string[]).includes(k)));
    check('nothing in the map is also listed as not available', keys.every((k) => !NOT_AVAILABLE_KEYS.includes(k)));
    check('emergency room is never priced (reference only)', !keys.includes('emergencyRoom' as never) && ER_REFERENCE.code === '99284');
    check('every part has a code and our own label', SERVICE_MAP.every((s) => s.parts.length > 0 && s.parts.every((p) => /^[0-9A-Z]\d{3}[0-9A-Z]$/.test(p.code) && p.label.length > 3 && p.label.length < 60)));
    check('tests and scans have hospital versions', ['labXray', 'echo', 'imaging'].every((k) => SERVICE_MAP.find((s) => s.key === k)!.parts.every((p) => p.hospital)));
    check('clinician visits always use a specialty filter', ['pcp', 'specialist', 'urgentCare', 'mentalHealth', 'physicalTherapy', 'chiroAcupuncture', 'echo', 'imaging'].every((k) => SERVICE_MAP.find((s) => s.key === k)!.parts.every((p) => (p.specialties?.length ?? 0) > 0)));
    check('physical therapy bills 3 units', SERVICE_MAP.find((s) => s.key === 'physicalTherapy')!.parts[0].units === 3);
    check('scans and echo use the wide Medicare band', ['echo', 'imaging'].every((k) => j(SERVICE_MAP.find((s) => s.key === k)!.medicareBand) === j([0.15, 15])));
    const qs = lookupQueries();
    check('lookup queries are deduplicated and exclude the resolve query', new Set(qs.map(queryId)).size === qs.length && !qs.some((q) => queryId(q) === queryId(RESOLVE_QUERY)));
    // 99214 FM, 99214 x3 specialties, S9083, 90837 x2, 97110, 98941, 85025, 80053, 71046, 93306, 70551, 72148, 74177, ER doctor = 17 clinician queries;
    // hospital: 85025, 80053, 71046, 93306, 70551, 72148, 74177, 99284 = 8.
    check('query count: 17 clinician + 8 hospital', qs.filter((q) => q.kind === 'distribution').length === 17 && qs.filter((q) => q.kind === 'hospital').length === 8, j(qs.map(queryId)));
  }

  // -------------------------------------------------------------------------
  section('Responses -> prices (mock network "Anthem National Access")');
  // -------------------------------------------------------------------------
  const client0 = createRateCommonsClient({ fetchImpl: fakeFetch().fetch, storage: null });
  const found0 = await findNetworks(client0, { payer: 'anthem', state: 'OH', planText: 'National Access' });
  const raw = await fetchNetworkData(client0, { payer: 'anthem', state: 'OH', product: 'Anthem National Access', dataBuilt: found0.dataBuilt, resolveRows: found0.resolveRows, baseUrl: 'https://www.ratecommons.org', now: () => new Date('2026-11-23T10:00:00Z') });
  {
    const { networkPrices: np, bySetting } = buildNetworkPrices(raw, 'hospital');
    const d = np.details;
    // pcp: mean(99213 FM 110, 99214 FM 160) = 135; p25 mean(93.5, 136) = 114.75; p75 mean(132, 192) = 162; Medicare mean(90, 130) = 110.
    check('pcp = mean of 110 and 160 = 135', near(d.pcp!.value, 135) && d.pcp!.applied && np.values.pcp === 135);
    check('pcp middle half 114.75-162, Medicare 110, 110 provider groups (the smaller count)', near(d.pcp!.p25, 114.75) && near(d.pcp!.p75, 162) && near(d.pcp!.medicare, 110) && d.pcp!.providerGroups === 110, j(d.pcp));
    // specialist: mean(190, 170, 180) = 180; groups 40 + 30 + 35 = 105.
    check('specialist = mean over three specialties = 180', near(d.specialist!.value, 180) && d.specialist!.providerGroups === 105, j(d.specialist));
    check('urgent care uses the flat S9083 rate (175; no Medicare check)', near(d.urgentCare!.value, 175) && d.urgentCare!.applied);
    check('mental health = mean(140, 120) = 130', near(d.mentalHealth!.value, 130));
    check('physical therapy = 40 x 3 units = 120, Medicare 90', near(d.physicalTherapy!.value, 120) && near(d.physicalTherapy!.medicare, 90));
    check('chiropractic: 3 provider groups -> flagged, not applied', !d.chiroAcupuncture!.applied && /only 3 provider groups/.test(d.chiroAcupuncture!.flagged ?? '') && !('chiroAcupuncture' in np.values), d.chiroAcupuncture!.flagged);
    // Hospital setting: labs mean(30, 45, 160) = 78.33; echo 1100; imaging mean(1300, 1250, 1500) = 1350.
    check('labs (hospital) = mean(30, 45, 160) = 78.33, 12 hospitals', near(d.labXray!.value, 78.33) && d.labXray!.hospitals === 12, j(d.labXray));
    check('echo (hospital) = 1100', near(d.echo!.value, 1100));
    check('imaging (hospital) = 1350', near(d.imaging!.value, 1350));
    // Independent figures alongside: labs mean(12, 18, 45) = 25; echo 400; imaging mean(450, 430, 520) = 466.67.
    check('both settings reported for tests and scans', near(bySetting.labXray!.independent, 25) && near(bySetting.labXray!.hospital, 78.33) && near(bySetting.imaging!.independent, 466.67) && near(bySetting.echo!.independent, 400));
    check('settingTotal from stored parts matches', near(settingTotal(d.imaging!, 'professional'), 466.67) && near(settingTotal(d.imaging!, 'hospital'), 1350));
    check('labs: no Medicare figure (lab codes have none)', d.labXray!.medicare === undefined);
    check('ER is never a value; two reference rows (1400 facility, 210 doctor)', !('emergencyRoom' in np.values) && j(np.reference?.map((r) => [r.key, r.value])) === j([['erFacility', 1400], ['erDoctor', 210]]), j(np.reference));
    check('source records payer, product, state, setting, dates', j(np.source) === j(sourceOf()), j(np.source));
    check('every applied value equals its detail value', Object.entries(np.values).every(([k, v]) => d[k as keyof PriceAssumptions]!.value === v && d[k as keyof PriceAssumptions]!.applied));
    check('method lists the codes', /99213/.test(d.pcp!.method) && /99214/.test(d.pcp!.method) && /3 units/.test(d.physicalTherapy!.method));

    const ind = buildNetworkPrices(raw, 'independent').networkPrices;
    check('independent setting: labs 25, echo 400, imaging 466.67', near(ind.values.labXray, 25) && near(ind.values.echo, 400) && near(ind.values.imaging, 466.67), j(ind.values));
    check('independent setting: office visits unchanged', ind.values.pcp === 135 && ind.source.setting === 'independent');

    // setApplied
    const off = setApplied(np, 'pcp', false);
    check('turning a row off removes the value', !('pcp' in off.values) && off.details.pcp!.applied === false);
    check('turning it back on restores it', setApplied(off, 'pcp', true).values.pcp === 135);
    check('a flagged row cannot be turned on', !('chiroAcupuncture' in setApplied(np, 'chiroAcupuncture', true).values));
  }

  // Sanity rules on edited copies of the raw answers.
  {
    const clone = (): RawLookup => JSON.parse(j(raw));
    const dist = (r: RawLookup, id: string) => r.distribution[id] as { product: string; median: number; medicare: number | null; provider_groups: number }[];
    const own = (rows: { product: string }[]) => rows.find((x) => x.product === 'Anthem National Access')! as unknown as { median: number; medicare: number | null; provider_groups: number };

    let r = clone();
    own(dist(r, 'd:90837:Psychologist:office')).median = 1000; // 6.67x Medicare 150
    own(dist(r, 'd:90837:Social Worker:office')).median = 1000;
    let s = evalService(r, 'mentalHealth', 'hospital').detail;
    check('clinician median above 6x Medicare -> flagged', !s.applied && /6.67× Medicare/.test(s.flagged ?? ''), s.flagged);
    r = clone();
    own(dist(r, 'd:90837:Psychologist:office')).median = 70; // 0.47x
    s = evalService(r, 'mentalHealth', 'hospital').detail;
    check('one specialty below 0.5x Medicare is dropped, the other used (120)', s.applied && near(s.value, 120), j(s));
    r = clone();
    own(dist(r, 'd:70551:Radiology:office')).median = 4000; // 14.3x Medicare 280: still within 15x
    s = evalService(r, 'imaging', 'independent').detail;
    check('scan at 14.3x Medicare is still believable (wide band)', s.applied, s.flagged);
    own(dist(r, 'd:72148:Radiology:office')).median = 20; // 0.07x
    s = evalService(r, 'imaging', 'independent').detail;
    check('scan below 0.15x Medicare -> flagged (all parts needed)', !s.applied && /72148/.test(s.flagged ?? ''), s.flagged);
    r = clone();
    own(dist(r, 'd:85025::office')).median = 5000; // labs: Medicare null -> no Medicare check
    s = evalService(r, 'labXray', 'independent').detail;
    check('no Medicare figure: the Medicare test is skipped', s.applied);
    r = clone();
    r.distribution['d:97110:Physical Therapist:office'] = [];
    s = evalService(r, 'physicalTherapy', 'hospital').detail;
    check('empty answer -> flagged "no published rates"', !s.applied && /no published rates/.test(s.flagged ?? ''), s.flagged);
    r = clone();
    r.distribution['d:97110:Physical Therapist:office'] = { error: 'bad code' };
    s = evalService(r, 'physicalTherapy', 'hospital').detail;
    check('service error for a code -> flagged with the message', !s.applied && /bad code/.test(s.flagged ?? ''));
    r = clone();
    for (const sp of ['Cardiovascular Disease', 'Dermatology', 'Orthopaedic Surgery']) own(dist(r, `d:99214:${sp}:office`)).provider_groups = 2;
    check('no usable specialist specialty -> fallback query requested', j(fallbackQueries(r).map(queryId)) === j(['d:99214:Internal Medicine:office']));
    s = evalService(r, 'specialist', 'hospital').detail;
    check('fallback not yet fetched -> flagged', !s.applied);
    r.distribution['d:99214:Internal Medicine:office'] = mockRateCommons('/api/tool/market_distribution', { code: '99214', state: 'OH', payer: 'anthem', network: 'Anthem National Access', specialty: 'Internal Medicine' }).rows as never;
    s = evalService(r, 'specialist', 'hospital').detail;
    check('internal-medicine fallback used (150)', s.applied && near(s.value, 150), j(s));
    check('no fallback query when a specialty is usable', fallbackQueries(clone()).length === 0);
    r = clone();
    r.distribution['d:S9083:Family Medicine:office'] = [];
    s = evalService(r, 'urgentCare', 'hospital').detail;
    check('urgent care without S9083 falls back to 99213 (110)', s.applied && near(s.value, 110) && /99213/.test(s.method), j(s));
    r = clone();
    const h = (r.hospital['h:93306'] as { by_carrier: Record<string, { hospitals: number }> }[])[0];
    h.by_carrier.anthem.hospitals = 2;
    s = evalService(r, 'echo', 'hospital').detail;
    check('fewer than 3 hospitals for the insurer -> all insurers’ median (1000)', s.applied && near(s.value, 1000) && /all insurers/.test(s.method), j(s));
    (r.hospital['h:93306'] as { negotiated_per_hospital_median: { hospitals: number } }[])[0].negotiated_per_hospital_median.hospitals = 2;
    s = evalService(r, 'echo', 'hospital').detail;
    check('and fewer than 3 hospitals overall -> flagged', !s.applied && /only 2 hospitals/.test(s.flagged ?? ''), s.flagged);
    r = clone();
    (r.hospital['h:74177'] as { by_carrier: Record<string, { median: number }> }[])[0].by_carrier.anthem.median = 6000; // 18x Medicare 330
    s = evalService(r, 'imaging', 'hospital').detail;
    check('hospital rate above 15x Medicare -> flagged', !s.applied && /74177/.test(s.flagged ?? ''), s.flagged);
    r = clone();
    r.product = 'Anthem Nowhere Network';
    const none = buildNetworkPrices(r, 'independent').networkPrices;
    check('a network with no rows: nothing applied, every service flagged, nothing invented', Object.keys(none.values).length === 0 && SERVICE_MAP.every((sp) => !!none.details[sp.key]!.flagged), j(Object.fromEntries(SERVICE_MAP.map((sp) => [sp.key, none.details[sp.key]!.flagged ?? none.details[sp.key]!.value]))));
    // Hospitals post rates per insurer, not per network, so the hospital setting still has them.
    const noneHosp = buildNetworkPrices(r, 'hospital').networkPrices;
    check('...but hospital-posted test and scan rates do not depend on the network', j(Object.keys(noneHosp.values).sort()) === j(['echo', 'imaging', 'labXray']));
  }

  // -------------------------------------------------------------------------
  section('Network matcher');
  // -------------------------------------------------------------------------
  {
    const products = MOCK_PRODUCTS.map(([product, providerGroups]) => ({ product, providerGroups }));
    const top = (text: string, list = products) => rankProducts(text, list)[0].product;
    check('"National Access" -> Anthem National Access', top('National Access') === 'Anthem National Access');
    check('"National Access HDHP 3200" -> same (plan words ignored)', top('National Access HDHP 3200') === 'Anthem National Access');
    check('"MetroLink" -> Anthem Metro Link (run together)', top('MetroLink') === 'Anthem Metro Link');
    check('"Metro Link" -> Anthem Metro Link', top('Metro Link') === 'Anthem Metro Link');
    check('"PPO" -> Anthem National PPO, not Ohio Select PPO', top('Anthem PPO') === 'Anthem National PPO');
    // Pure matcher checks on carrier-free labels (initialisms both ways).
    const abbr = [{ product: 'National OAP', providerGroups: 100 }, { product: 'National PPO', providerGroups: 100 }];
    check('"Open Access Plus" -> OAP (initialism)', top('Open Access Plus', abbr) === 'National OAP');
    check('"OAP" -> OAP', top('OAP', abbr) === 'National OAP');
    const aetna = [
      { product: 'Aetna Wide Access Managed Choice', providerGroups: 300 },
      { product: 'Aetna Choice POS II', providerGroups: 250 },
      { product: 'Aetna National PPO', providerGroups: 400 },
    ];
    check('"Choice POS II" -> Aetna Choice POS II', top('Choice POS II', aetna) === 'Aetna Choice POS II');
    check('"Wide Access Managed Choice" -> that product', top('Aetna Wide Access Managed Choice POS', aetna) === 'Aetna Wide Access Managed Choice');
    check('"Exclusive Provider Organization" <-> "EPO"', matchScore('Exclusive Provider Organization', 'Acme EPO') > 0.5);
    const tie = rankProducts('Sample HSA Saver', [
      { product: 'Anthem Metro Link', providerGroups: 500 },
      { product: 'Anthem National PPO', providerGroups: 90 },
      { product: 'Anthem National Access', providerGroups: 120 },
    ]);
    check('no signal: national networks first, then more provider groups', j(tie.map((t) => t.product)) === j(['Anthem National Access', 'Anthem National PPO', 'Anthem Metro Link']) && tie.every((t) => t.score === 0));
    check('planNetworkText prefers the network line', planNetworkText({ network: 'National Access', name: 'Gold' }) === 'National Access' && planNetworkText({ name: 'Gold PPO' }) === 'Gold PPO');
  }

  // -------------------------------------------------------------------------
  section('Insurer -> payer id');
  // -------------------------------------------------------------------------
  {
    const cases: [string, string | null][] = [
      ['Cigna Health and Life Insurance Company', 'cigna'],
      ['CIGNA', 'cigna'],
      ['Aetna Life Insurance Company', 'aetna'],
      ['UnitedHealthcare Insurance Company', 'uhc'],
      ['United HealthCare Services, Inc.', 'uhc'],
      ['UHC', 'uhc'],
      ['Anthem Blue Cross and Blue Shield', 'anthem'],
      ['Blue Cross Blue Shield of Somewhere', 'bcbs'],
      ['BlueCross BlueShield', 'bcbs'],
      ['BCBS', 'bcbs'],
      ['Northwind Health Alliance', null],
      ['Bluepeak Health Cooperative', null],
      ['', null],
    ];
    for (const [text, want] of cases) check(`"${text}" -> ${want}`, payerForInsurer(text) === want, String(payerForInsurer(text)));
    check('detectInsurer: known carrier label from the sponsor', detectInsurer({ header: [], sponsor: 'Aetna Life Insurance Company', text: '' }) === 'Aetna');
    check('detectInsurer: invented sponsor kept as text', detectInsurer({ header: [], sponsor: 'Harborline Health Plan, Inc.', text: '' }) === 'Harborline Health Plan, Inc.');
    check('detectInsurer: an employer-like sponsor is not an insurer', detectInsurer({ header: [], sponsor: 'Example Widgets Co', text: '' }) === undefined);
  }

  // -------------------------------------------------------------------------
  section('Client: cache, limits, retry, timeout, cancel');
  // -------------------------------------------------------------------------
  {
    const storage = new MemoryStorage();
    let now = 1_000_000;
    const ff = fakeFetch({ delayMs: 5 });
    const c = createRateCommonsClient({ fetchImpl: ff.fetch, storage, now: () => now });
    await c.status();
    await c.status();
    check('second identical request is served from the cache', ff.calls.length === 1 && c.sent === 1);
    check('cache entry stored under the documented prefix', Array.from(storage.map.keys()).every((k) => k.startsWith(CACHE_PREFIX)) && storage.map.size === 1);
    const c2 = createRateCommonsClient({ fetchImpl: ff.fetch, storage, now: () => now });
    await c2.status();
    check('a new client (page reload) reuses localStorage', ff.calls.length === 1);
    await c2.marketDistribution({ code: '99213', state: 'OH', payer: 'anthem', group_by: 'product' });
    await c2.marketDistribution({ group_by: 'product', payer: 'anthem', state: 'OH', code: '99213' });
    check('cache key ignores argument order', ff.calls.length === 2);
    now += CACHE_TTL_MS + 1;
    await c2.status();
    check('after 30 days the entry is stale and fetched again', ff.calls.length === 3);

    const ff2 = fakeFetch({ delayMs: 20 });
    const c3 = createRateCommonsClient({ fetchImpl: ff2.fetch, storage: null });
    await Promise.all(['85025', '80053', '71046', '93306', '70551', '72148'].map((code) => c3.hospitalMarket({ code, state: 'OH', payer: 'anthem' })));
    check('at most 2 requests in flight', ff2.maxActive === 2 && ff2.calls.length === 6, `max ${ff2.maxActive}`);
    await Promise.all([c3.status(), c3.status(), c3.status()]);
    check('identical requests in flight share one fetch', ff2.calls.length === 7);

    const ff3 = fakeFetch({ failAt: (i) => (i === 0 ? 'network' : null) });
    const c4 = createRateCommonsClient({ fetchImpl: ff3.fetch, storage: null });
    await c4.status();
    check('one retry after a network error', ff3.calls.length === 2);
    const ff4 = fakeFetch({ failAt: () => 'network' });
    const c5 = createRateCommonsClient({ fetchImpl: ff4.fetch, storage: null });
    let err: unknown = null;
    await c5.status().catch((e) => (err = e));
    check('no more than one retry', ff4.calls.length === 2 && err instanceof RateCommonsError && err.kind === 'network');
    const ff5 = fakeFetch({ failAt: () => 503 });
    err = null;
    await createRateCommonsClient({ fetchImpl: ff5.fetch, storage: null }).status().catch((e) => (err = e));
    check('HTTP 503 retried once', ff5.calls.length === 2 && err instanceof RateCommonsError && err.kind === 'http');
    const ff6 = fakeFetch({ failAt: () => 404 });
    await createRateCommonsClient({ fetchImpl: ff6.fetch, storage: null }).status().catch(() => undefined);
    check('HTTP 404 not retried', ff6.calls.length === 1);
    const ff7 = fakeFetch();
    err = null;
    await createRateCommonsClient({ fetchImpl: ff7.fetch, storage: null }).marketDistribution({ state: 'OH' } as never).catch((e) => (err = e));
    check('ok:false is an API error, not retried', ff7.calls.length === 1 && err instanceof RateCommonsError && err.kind === 'api' && /required/.test((err as Error).message));
    const ff8 = fakeFetch({ failAt: () => 'hang' });
    err = null;
    await createRateCommonsClient({ fetchImpl: ff8.fetch, storage: null, timeoutMs: 30 }).status().catch((e) => (err = e));
    check('timeout (retried once, then reported)', ff8.calls.length === 2 && err instanceof RateCommonsError && err.kind === 'timeout');
    const ff9 = fakeFetch({ failAt: () => 'hang' });
    const ac = new AbortController();
    err = null;
    const p = createRateCommonsClient({ fetchImpl: ff9.fetch, storage: null }).status(ac.signal).catch((e) => (err = e));
    setTimeout(() => ac.abort(), 10);
    await p;
    check('cancel stops the request, no retry', ff9.calls.length === 1 && err instanceof RateCommonsError && err.kind === 'cancelled');
    const broken: CacheStorage = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('full');
      },
      removeItem: () => undefined,
    };
    const ff10 = fakeFetch();
    const c6 = createRateCommonsClient({ fetchImpl: ff10.fetch, storage: broken });
    await c6.status();
    await c6.status();
    check('storage that throws: still works, memory cache used', ff10.calls.length === 1);
    check('requests carry no credentials and go to the base URL', ff10.calls[0].url === 'https://www.ratecommons.org/api/status');
  }

  // -------------------------------------------------------------------------
  section('Lookup steps');
  // -------------------------------------------------------------------------
  {
    const ff = fakeFetch();
    const c = createRateCommonsClient({ fetchImpl: ff.fetch, storage: new MemoryStorage() });
    const found = await findNetworks(c, { payer: 'anthem', state: 'OH', planText: 'National Access' });
    check('findNetworks: status + one resolve query, best match first', ff.calls.length === 2 && found.products[0].product === 'Anthem National Access' && found.dataBuilt === '2026-10-01T00:00:00Z');
    check('resolve query has no network filter and uses a specialty', (ff.calls[1].body as Record<string, unknown>).network === undefined && (ff.calls[1].body as Record<string, unknown>).specialty === 'Family Medicine');
    const progress: number[] = [];
    await fetchNetworkData(c, { payer: 'anthem', state: 'OH', product: 'Anthem National Access', resolveRows: found.resolveRows, baseUrl: 'x' }, undefined, (pr) => progress.push(pr.done));
    const first = ff.calls.length;
    check('fetchNetworkData: 25 queries for one network', first === 2 + 25, String(first));
    check('progress counts up to the total', progress[progress.length - 1] === 25);
    check('every network query names the picked network', ff.calls.slice(2).filter((x) => x.url.endsWith('market_distribution')).every((x) => (x.body as Record<string, unknown>).network === 'Anthem National Access'));
    // A second plan on the same insurer + network + state: no new requests.
    const found2 = await findNetworks(c, { payer: 'anthem', state: 'OH', planText: 'Access' });
    await fetchNetworkData(c, { payer: 'anthem', state: 'OH', product: 'Anthem National Access', resolveRows: found2.resolveRows, baseUrl: 'x' });
    check('second plan on the same network reuses every answer', ff.calls.length === first);
    // A different network of the same insurer reuses the hospital answers (8) and status.
    await fetchNetworkData(c, { payer: 'anthem', state: 'OH', product: 'Anthem National PPO', resolveRows: found2.resolveRows, baseUrl: 'x' });
    check('another network re-asks only the 17 clinician queries', ff.calls.length === first + 17, String(ff.calls.length - first));

    let err: unknown = null;
    await findNetworks(c, { payer: 'uhc', state: 'OH', planText: '' }).catch((e) => (err = e));
    check('insurer missing from status -> "unsupported", names what is available', err instanceof LookupError && err.kind === 'unsupported' && /Anthem, Aetna/.test((err as Error).message), String(err));
    err = null;
    await findNetworks(c, { payer: 'aetna', state: 'OH', stateName: 'Ohio', planText: '' }).catch((e) => (err = e));
    check('no networks in the state -> "noData"', err instanceof LookupError && err.kind === 'noData' && /Ohio/.test((err as Error).message));
    err = null;
    await findNetworks(createRateCommonsClient({ fetchImpl: fakeFetch({ failAt: () => 'network' }).fetch, storage: null }), { payer: 'anthem', state: 'OH', planText: '' }).catch((e) => (err = e));
    check('unreachable -> message mentions DNS filters and that nothing changed', err instanceof LookupError && err.kind === 'unreachable' && /DNS filter/.test((err as Error).message) && /Nothing was changed/.test((err as Error).message));
    const ac = new AbortController();
    err = null;
    const slow = createRateCommonsClient({ fetchImpl: fakeFetch({ delayMs: 15 }).fetch, storage: null });
    const pr = fetchNetworkData(slow, { payer: 'anthem', state: 'OH', product: 'Anthem National Access', resolveRows: [], baseUrl: 'x' }, ac.signal).catch((e) => (err = e));
    setTimeout(() => ac.abort(), 20);
    await pr;
    check('cancel during fetchNetworkData -> "cancelled"', err instanceof LookupError && err.kind === 'cancelled', String(err));
  }

  // -------------------------------------------------------------------------
  section('About this estimate: network prices');
  // -------------------------------------------------------------------------
  {
    const a = withNetwork(fixturePlans.hsa, { pcp: 135, labXray: 78 });
    a.networkPrices!.details.chiroAcupuncture = { applied: false, parts: [], method: 'x', flagged: 'Not applied: only 3 provider groups.' };
    const text = networkPricesText([a, fixturePlans.epo]) ?? [];
    check('names the plan, source, date, build date, state and setting', /Test HSA Saver \(network\) uses network prices looked up by your browser from RateCommons \(ratecommons\.org\)/.test(text[0] ?? '') && /2026-11-23/.test(text[0]) && /2026-10-01/.test(text[0]) && /Ohio/.test(text[0]) && /at a hospital/.test(text[0]), text[0]);
    check('lists what stays an assumption and what was flagged', /primary care visits and lab tests and X-rays/.test(text[1] ?? '') && /telehealth/.test(text[1]) && /all prescriptions remain assumptions/.test(text[1]) && /chiropractic \/ acupuncture failed a sanity check/.test(text[1]), text[1]);
    check('names the plans on assumed prices', text[2] === 'Test Copay EPO uses the assumed prices.', text[2]);
    check('caveats', /not your own doctors' prices/.test(text[3] ?? '') && /owned by hospitals/.test(text[3]) && /this year's/.test(text[3]));
    check('null when no plan uses network prices', networkPricesText([fixturePlans.epo]) === null);
  }
}

main()
  .catch((e) => check('test harness', false, e instanceof Error ? e.stack || e.message : String(e)))
  .finally(() => {
    console.log(`\n${pass} passed, ${fail} failed`);
    if (fail) {
      console.log('Failed:\n  ' + failures.join('\n  '));
      process.exit(1);
    }
  });
