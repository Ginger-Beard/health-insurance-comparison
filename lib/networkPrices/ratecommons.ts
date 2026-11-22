// Typed client for the RateCommons public API (https://www.ratecommons.org): a free service,
// not run by this project, that publishes negotiated prices compiled from insurers'
// Transparency in Coverage files and hospitals' price files.
//
// Only ever called after the user clicks "Look up negotiated prices". Rules:
//  - at most 2 requests in flight (the service is one volunteer's, on small hosting);
//  - 60 s timeout per call, one retry on a network error, timeout or HTTP 5xx, nothing more;
//  - cancellable through an AbortSignal;
//  - every successful response cached in localStorage for 30 days, keyed by the request
//    (the service asks callers to cache); identical requests in flight share one fetch.
// No browser globals are touched at import time, so this module also runs under Node tests.

export const RATECOMMONS_BASE_URL = 'https://www.ratecommons.org';
export const RATECOMMONS_SITE = 'ratecommons.org';
export const CACHE_PREFIX = 'health-plan-compare.ratecommons.v1:';
export const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const TIMEOUT_MS = 60_000;
export const MAX_IN_FLIGHT = 2;

// ---------------------------------------------------------------------------
// Response shapes (only the fields the app reads)
// ---------------------------------------------------------------------------

export interface PayerStatus {
  networks?: number;
  codes?: number;
  built?: string;
  [extra: string]: unknown;
}

export interface StatusResponse {
  ok: true;
  data?: string;
  payers: Record<string, PayerStatus>;
}

export interface ProductRow {
  payer: string;
  product: string;
  networks?: number;
  plans?: number;
}

export interface DistributionRow {
  payer?: string;
  product: string;
  state?: string;
  code?: string;
  provider_groups?: number | null;
  min?: number | null;
  p10?: number | null;
  p25?: number | null;
  median?: number | null;
  p75?: number | null;
  p90?: number | null;
  max?: number | null;
  mean?: number | null;
  medicare?: number | null;
  place?: string;
  modifier?: string;
  median_pct_of_medicare?: number | null;
}

export interface HospitalStats {
  hospitals?: number | null;
  min?: number | null;
  p10?: number | null;
  p25?: number | null;
  median?: number | null;
  p75?: number | null;
  p90?: number | null;
  max?: number | null;
  mean?: number | null;
}

export interface HospitalCode {
  code: string;
  code_types?: string[];
  hospitals_publishing?: number;
  negotiated_per_hospital_median?: HospitalStats | null;
  cash_price?: HospitalStats | null;
  gross_charge?: HospitalStats | null;
  by_carrier?: Record<string, HospitalStats | null> | null;
}

export interface DistributionArgs {
  code: string;
  state: string;
  payer?: string;
  network?: string;
  specialty?: string;
  group_by?: 'product';
  billing_class?: string;
  place?: 'office' | 'facility' | 'any';
  modifier?: string;
}

export interface HospitalArgs {
  code: string;
  state: string;
  payer?: string;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type RateCommonsErrorKind = 'network' | 'timeout' | 'http' | 'api' | 'shape' | 'cancelled';

export class RateCommonsError extends Error {
  kind: RateCommonsErrorKind;
  status?: number;
  constructor(kind: RateCommonsErrorKind, message: string, status?: number) {
    super(message);
    this.name = 'RateCommonsError';
    this.kind = kind;
    this.status = status;
  }
}

/** True for failures that mean "could not reach the service" (worth one retry, and the DNS-filter hint). */
export const isUnreachable = (e: unknown) => e instanceof RateCommonsError && (e.kind === 'network' || e.kind === 'timeout' || (e.kind === 'http' && (e.status ?? 0) >= 500));

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

/** The subset of `Storage` the cache needs. */
export interface CacheStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface ClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  /** Defaults to window.localStorage when available. `null` = memory cache only. */
  storage?: CacheStorage | null;
  now?: () => number;
  timeoutMs?: number;
  maxInFlight?: number;
}

export interface RateCommonsClient {
  status(signal?: AbortSignal): Promise<StatusResponse>;
  listProducts(payer: string, signal?: AbortSignal): Promise<ProductRow[]>;
  marketDistribution(args: DistributionArgs, signal?: AbortSignal): Promise<DistributionRow[]>;
  hospitalMarket(args: HospitalArgs, signal?: AbortSignal): Promise<HospitalCode[]>;
  /** Number of requests actually sent over the network (cache hits excluded). */
  readonly sent: number;
  /** Whether a request would be answered from the cache. */
  isCached(path: string, body?: unknown): boolean;
}

/** Stable JSON: object keys sorted, undefined dropped. */
export function stableJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`)
    .join(',')}}`;
}

export function cacheKey(baseUrl: string, path: string, body?: unknown): string {
  return `${CACHE_PREFIX}${baseUrl}${path}${body === undefined ? '' : ` ${stableJson(body)}`}`;
}

function defaultStorage(): CacheStorage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

const apiMessage = (data: unknown): string => {
  if (data && typeof data === 'object') {
    const d = data as Record<string, unknown>;
    for (const k of ['error', 'message', 'detail']) if (typeof d[k] === 'string' && d[k]) return d[k] as string;
  }
  return 'the service reported an error';
};

export function createRateCommonsClient(options: ClientOptions = {}): RateCommonsClient {
  const baseUrl = (options.baseUrl ?? RATECOMMONS_BASE_URL).replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  const now = options.now ?? (() => Date.now());
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  const maxInFlight = Math.max(1, options.maxInFlight ?? MAX_IN_FLIGHT);
  const memory = new Map<string, { t: number; data: unknown }>();
  const pending = new Map<string, Promise<unknown>>();
  let active = 0;
  const queue: (() => void)[] = [];
  let sent = 0;

  const readCache = (key: string): unknown | undefined => {
    const fresh = (e: { t: number; data: unknown } | undefined) => (e && now() - e.t < CACHE_TTL_MS ? e.data : undefined);
    const m = fresh(memory.get(key));
    if (m !== undefined) return m;
    if (!storage) return undefined;
    try {
      const text = storage.getItem(key);
      if (!text) return undefined;
      const entry = JSON.parse(text) as { t: number; data: unknown };
      const data = fresh(entry);
      if (data === undefined) {
        storage.removeItem(key);
        return undefined;
      }
      memory.set(key, entry);
      return data;
    } catch {
      return undefined;
    }
  };

  const writeCache = (key: string, data: unknown) => {
    const entry = { t: now(), data };
    memory.set(key, entry);
    if (!storage) return;
    try {
      storage.setItem(key, JSON.stringify(entry));
    } catch {
      // Storage full or disabled: the memory cache still serves this session.
    }
  };

  /** Waits for a free slot (at most `maxInFlight` requests at once). */
  const acquire = (signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) return reject(new RateCommonsError('cancelled', 'Cancelled.'));
      const go = () => {
        if (signal?.aborted) {
          next();
          return reject(new RateCommonsError('cancelled', 'Cancelled.'));
        }
        active += 1;
        resolve();
      };
      if (active < maxInFlight) go();
      else queue.push(go);
    });
  const next = () => {
    const fn = queue.shift();
    if (fn) fn();
  };
  const release = () => {
    active -= 1;
    next();
  };

  const once = async (path: string, body: unknown, signal?: AbortSignal): Promise<unknown> => {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort);
    try {
      sent += 1;
      let res: Response;
      try {
        res = await fetchImpl(`${baseUrl}${path}`, {
          method: body === undefined ? 'GET' : 'POST',
          headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: controller.signal,
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
        });
      } catch (e) {
        if (signal?.aborted) throw new RateCommonsError('cancelled', 'Cancelled.');
        if (timedOut) throw new RateCommonsError('timeout', `No answer within ${Math.round(timeoutMs / 1000)} seconds.`);
        throw new RateCommonsError('network', e instanceof Error ? e.message : String(e));
      }
      if (!res.ok) throw new RateCommonsError('http', `HTTP ${res.status}`, res.status);
      let data: unknown;
      try {
        data = await res.json();
      } catch {
        if (signal?.aborted) throw new RateCommonsError('cancelled', 'Cancelled.');
        if (timedOut) throw new RateCommonsError('timeout', `No answer within ${Math.round(timeoutMs / 1000)} seconds.`);
        throw new RateCommonsError('shape', 'The answer was not JSON.');
      }
      if (!data || typeof data !== 'object' || (data as { ok?: unknown }).ok !== true) {
        throw new RateCommonsError('api', apiMessage(data));
      }
      return data;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  };

  const request = async (path: string, body: unknown, signal?: AbortSignal): Promise<unknown> => {
    const key = cacheKey(baseUrl, path, body);
    const cached = readCache(key);
    if (cached !== undefined) return cached;
    if (signal?.aborted) throw new RateCommonsError('cancelled', 'Cancelled.');
    const shared = pending.get(key);
    if (shared) return shared;
    const p = (async () => {
      await acquire(signal);
      try {
        let data: unknown;
        try {
          data = await once(path, body, signal);
        } catch (e) {
          if (!isUnreachable(e) || signal?.aborted) throw e;
          data = await once(path, body, signal); // the one retry
        }
        writeCache(key, data);
        return data;
      } finally {
        release();
      }
    })();
    pending.set(key, p);
    try {
      return await p;
    } finally {
      pending.delete(key);
    }
  };

  const shape = (ok: boolean, what: string) => {
    if (!ok) throw new RateCommonsError('shape', `Unexpected answer from ${what}.`);
  };

  return {
    get sent() {
      return sent;
    },
    isCached(path: string, body?: unknown) {
      return readCache(cacheKey(baseUrl, path, body)) !== undefined;
    },
    async status(signal) {
      const d = (await request('/api/status', undefined, signal)) as StatusResponse;
      shape(!!d.payers && typeof d.payers === 'object', 'status');
      return d;
    },
    async listProducts(payer, signal) {
      const d = (await request('/api/tool/list_products', { payer }, signal)) as { rows?: ProductRow[] };
      shape(Array.isArray(d.rows), 'list_products');
      return d.rows!;
    },
    async marketDistribution(args, signal) {
      const d = (await request('/api/tool/market_distribution', args, signal)) as { rows?: DistributionRow[] };
      shape(Array.isArray(d.rows), 'market_distribution');
      return d.rows!;
    },
    async hospitalMarket(args, signal) {
      const d = (await request('/api/tool/hospital_market', args, signal)) as { codes?: HospitalCode[] };
      shape(Array.isArray(d.codes), 'hospital_market');
      return d.codes!;
    },
  };
}

let shared: RateCommonsClient | null = null;
/** The app's one client (shared limiter and caches). */
export function rateCommons(): RateCommonsClient {
  if (!shared) shared = createRateCommonsClient();
  return shared;
}
