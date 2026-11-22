// A stand-in for the RateCommons API, used by the unit tests (as a fake fetch) and the e2e
// tests (served through Playwright route interception). Every number here is INVENTED for
// testing; nothing was copied from the real service. Response shapes follow the API contract
// recorded in docs/SOURCE_POLICIES.md / lib/networkPrices/ratecommons.ts.
//
// Built-in quirks the tests rely on:
//  - payers: anthem and aetna only (so "uhc" is unsupported);
//  - code 98941 (chiropractor) has only 3 provider groups -> flagged, never applied;
//  - S9083 is present (urgent care uses it);
//  - hospital rates are roughly three times the independent ones.

export const MOCK_BUILT = '2026-10-01T00:00:00Z';

export const MOCK_PRODUCTS: [product: string, providerGroups: number, multiplier: number][] = [
  ['Anthem National Access', 120, 1],
  ['Anthem National PPO', 90, 1.1],
  ['Anthem Metro Link', 30, 0.9],
  ['Anthem Ohio Select PPO', 12, 1.05],
];

/** code|specialty -> [median, medicare | null, provider groups] for the first product (multiplier 1). */
export const MOCK_PRO: Record<string, [number, number | null, number]> = {
  '99213|Family Medicine': [110, 90, 120],
  '99214|Family Medicine': [160, 130, 110],
  '99214|Cardiovascular Disease': [190, 130, 40],
  '99214|Dermatology': [170, 130, 30],
  '99214|Orthopaedic Surgery': [180, 130, 35],
  '99214|Internal Medicine': [150, 130, 80],
  'S9083|Family Medicine': [175, null, 25],
  '90837|Psychologist': [140, 150, 60],
  '90837|Social Worker': [120, 150, 70],
  '97110|Physical Therapist': [40, 30, 50],
  '98941|Chiropractor': [45, 40, 3],
  '85025|': [12, null, 200],
  '80053|': [18, null, 200],
  '71046|Radiology': [45, 30, 25],
  '93306|Cardiovascular Disease': [400, 220, 20],
  '70551|Radiology': [450, 280, 15],
  '72148|Radiology': [430, 270, 15],
  '74177|Radiology': [520, 330, 15],
  '99284|Emergency Medicine': [210, 170, 18],
};

/** code -> [carrier median, all-insurer median, hospitals posting a carrier rate]. */
export const MOCK_HOSPITAL: Record<string, [number, number, number]> = {
  '85025': [30, 28, 12],
  '80053': [45, 40, 12],
  '71046': [160, 150, 12],
  '93306': [1100, 1000, 10],
  '70551': [1300, 1200, 10],
  '72148': [1250, 1150, 10],
  '74177': [1500, 1400, 10],
  '99284': [1400, 1300, 14],
};

type Json = Record<string, unknown>;

const r2 = (n: number) => Math.round(n * 100) / 100;

function distribution(body: Json): Json {
  if (typeof body.code !== 'string' || typeof body.state !== 'string') return { ok: false, error: 'code and state are required' };
  if (body.payer !== 'anthem') return { ok: true, rows: [], seconds: 0.01 };
  const key = `${body.code}|${typeof body.specialty === 'string' ? body.specialty : ''}`;
  const base = MOCK_PRO[key];
  const network = typeof body.network === 'string' ? body.network.toLowerCase() : '';
  const products = MOCK_PRODUCTS.filter(([p]) => !network || p.toLowerCase().includes(network));
  if (!base) return { ok: true, rows: [], seconds: 0.01 };
  const [median, medicare, groups] = base;
  const rows = products.map(([product, productGroups, mult], i) => {
    const m = median * mult;
    const g = key === '99213|Family Medicine' ? productGroups : Math.max(1, Math.round(groups * (i === 0 ? 1 : 0.8)));
    return {
      payer: 'anthem',
      product,
      state: body.state,
      code: body.code,
      provider_groups: g,
      min: r2(m * 0.5),
      p10: r2(m * 0.7),
      p25: r2(m * 0.85),
      median: r2(m),
      p75: r2(m * 1.2),
      p90: r2(m * 1.5),
      max: r2(m * 2.5),
      mean: r2(m * 1.05),
      medicare,
      place: body.place ?? 'office',
      modifier: 'none',
      median_pct_of_medicare: medicare ? Math.round((m / medicare) * 100) : null,
    };
  });
  return { ok: true, rows, seconds: 0.02 };
}

function hospital(body: Json): Json {
  if (typeof body.code !== 'string' || typeof body.state !== 'string') return { ok: false, error: 'code and state are required' };
  const h = MOCK_HOSPITAL[body.code];
  const stats = (median: number, hospitals: number) => ({
    hospitals,
    min: r2(median * 0.4),
    p10: r2(median * 0.6),
    p25: r2(median * 0.8),
    median,
    p75: r2(median * 1.25),
    p90: r2(median * 1.6),
    max: r2(median * 3),
    mean: r2(median * 1.1),
  });
  const codes = h
    ? [
        {
          code: body.code,
          code_types: ['CPT'],
          hospitals_publishing: 30,
          negotiated_per_hospital_median: stats(h[1], 25),
          cash_price: stats(h[1] * 0.9, 20),
          gross_charge: stats(h[1] * 3, 30),
          by_carrier: body.payer === 'anthem' ? { anthem: stats(h[0], h[2]) } : {},
        },
      ]
    : [];
  return { ok: true, state: body.state, program: 'commercial', codes, notes: ['invented test data'], seconds: 0.02 };
}

/** The JSON body the mock answers for a request path and parsed JSON body. */
export function mockRateCommons(path: string, body: unknown): Json {
  const b = (body && typeof body === 'object' ? body : {}) as Json;
  switch (path) {
    case '/api/status':
      return {
        ok: true,
        data: 'https://example.invalid/data',
        payers: {
          anthem: { networks: MOCK_PRODUCTS.length, codes: 1000, built: MOCK_BUILT },
          aetna: { networks: 3, codes: 900, built: MOCK_BUILT },
        },
      };
    case '/api/tool/list_products':
      return { ok: true, rows: b.payer === 'anthem' ? MOCK_PRODUCTS.map(([product]) => ({ payer: 'anthem', product, networks: 1, plans: 0 })) : [], seconds: 0.01 };
    case '/api/tool/market_distribution':
      return distribution(b);
    case '/api/tool/hospital_market':
      return hospital(b);
    default:
      return { ok: false, error: `unknown tool ${path}` };
  }
}
