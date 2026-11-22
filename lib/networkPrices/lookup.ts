// The two steps of a user-started lookup, on top of the client (ratecommons.ts) and the pure
// rules (derive.ts, matcher.ts). No React here.
//
//  1. findNetworks: status (which insurers the service has, and its data-build date), then one
//     clinician-rate query for a common office-visit code in the user's state grouped by network,
//     with no network filter. The networks it returns are the ones with providers in that state.
//  2. fetchNetworkData: every query the service map needs for the network the user picked.
//     Plans on the same insurer + network + state reuse the cached answers.

import { payerLabel } from './insurers';
import { rankProducts, type RankedProduct } from './matcher';
import { isUnreachable, RATECOMMONS_SITE, RateCommonsError, type DistributionRow, type RateCommonsClient } from './ratecommons';
import { fallbackQueries, lookupQueries, queryId, RESOLVE_QUERY, type Query, type RawLookup } from './derive';

export type LookupErrorKind = 'unreachable' | 'unsupported' | 'noData' | 'cancelled' | 'failed';

export class LookupError extends Error {
  kind: LookupErrorKind;
  constructor(kind: LookupErrorKind, message: string) {
    super(message);
    this.name = 'LookupError';
    this.kind = kind;
  }
}

export const UNREACHABLE_MESSAGE =
  `Could not reach RateCommons (${RATECOMMONS_SITE}). The service may be down or busy, or your network may block it: ` +
  'some DNS filters and workplace networks block newly registered domains. Nothing was changed; the calculator keeps using the assumed prices.';

/** A plain-English message for any failure during a lookup. */
export function lookupErrorMessage(e: unknown): string {
  if (e instanceof LookupError) return e.message;
  if (e instanceof RateCommonsError) {
    if (e.kind === 'cancelled') return 'Lookup cancelled. Nothing was changed.';
    if (isUnreachable(e)) return UNREACHABLE_MESSAGE;
    return `RateCommons could not answer (${e.message}). Nothing was changed; the calculator keeps using the assumed prices.`;
  }
  return 'The lookup failed unexpectedly. Nothing was changed; the calculator keeps using the assumed prices.';
}

function rethrow(e: unknown): never {
  if (e instanceof LookupError) throw e;
  if (e instanceof RateCommonsError) {
    if (e.kind === 'cancelled') throw new LookupError('cancelled', lookupErrorMessage(e));
    if (isUnreachable(e)) throw new LookupError('unreachable', UNREACHABLE_MESSAGE);
  }
  throw new LookupError('failed', lookupErrorMessage(e));
}

export interface FoundNetworks {
  payer: string;
  state: string;
  products: RankedProduct[];
  dataBuilt?: string;
  /** Rows of the resolve query (they also hold the first primary-care figure). */
  resolveRows: DistributionRow[];
  /** Payer ids the service has data for. */
  supportedPayers: string[];
}

export async function findNetworks(
  client: RateCommonsClient,
  args: { payer: string; state: string; stateName?: string; planText: string },
  signal?: AbortSignal
): Promise<FoundNetworks> {
  try {
    const status = await client.status(signal);
    const supportedPayers = Object.keys(status.payers);
    if (!supportedPayers.includes(args.payer)) {
      throw new LookupError(
        'unsupported',
        `RateCommons does not have prices for ${payerLabel(args.payer)} at the moment${supportedPayers.length ? ` (it has ${supportedPayers.map(payerLabel).join(', ')})` : ''}. Nothing was changed.`
      );
    }
    const built = status.payers[args.payer]?.built;
    const rows = await client.marketDistribution(
      { code: RESOLVE_QUERY.code, state: args.state, payer: args.payer, specialty: RESOLVE_QUERY.kind === 'distribution' ? RESOLVE_QUERY.specialty : undefined, group_by: 'product', place: 'office' },
      signal
    );
    const seen = new Set<string>();
    const products = rows
      .filter((r) => typeof r.product === 'string' && r.product.trim() && !seen.has(r.product) && seen.add(r.product))
      .map((r) => ({ product: r.product, providerGroups: typeof r.provider_groups === 'number' ? r.provider_groups : 0 }));
    if (products.length === 0) {
      throw new LookupError('noData', `RateCommons has no ${payerLabel(args.payer)} networks with published rates in ${args.stateName ?? args.state}. Nothing was changed.`);
    }
    return {
      payer: args.payer,
      state: args.state,
      products: rankProducts(args.planText, products),
      dataBuilt: typeof built === 'string' ? built : undefined,
      resolveRows: rows,
      supportedPayers,
    };
  } catch (e) {
    return rethrow(e);
  }
}

export interface Progress {
  done: number;
  total: number;
}

/** Every answer needed for one network. Errors the service reports for a single code are kept (that service gets flagged); an unreachable service or a cancel stops the lookup. */
export async function fetchNetworkData(
  client: RateCommonsClient,
  args: { payer: string; state: string; product: string; dataBuilt?: string; resolveRows: DistributionRow[]; baseUrl: string; now?: () => Date },
  signal?: AbortSignal,
  onProgress?: (p: Progress) => void
): Promise<RawLookup> {
  const raw: RawLookup = {
    payer: args.payer,
    product: args.product,
    state: args.state,
    fetchedAt: (args.now ? args.now() : new Date()).toISOString(),
    baseUrl: args.baseUrl,
    ...(args.dataBuilt ? { dataBuilt: args.dataBuilt } : {}),
    distribution: { [queryId(RESOLVE_QUERY)]: args.resolveRows },
    hospital: {},
  };
  const inner = new AbortController();
  const onAbort = () => inner.abort();
  signal?.addEventListener('abort', onAbort);
  const progress = { done: 0, total: 0 };
  const run = async (q: Query) => {
    try {
      if (q.kind === 'distribution') {
        raw.distribution[queryId(q)] = await client.marketDistribution(
          { code: q.code, state: args.state, payer: args.payer, network: args.product, specialty: q.specialty, group_by: 'product', place: q.place },
          inner.signal
        );
      } else {
        raw.hospital[queryId(q)] = await client.hospitalMarket({ code: q.code, state: args.state, payer: args.payer }, inner.signal);
      }
    } catch (e) {
      if (e instanceof RateCommonsError && (e.kind === 'cancelled' || isUnreachable(e))) {
        inner.abort();
        throw e;
      }
      const message = e instanceof Error ? e.message : String(e);
      if (q.kind === 'distribution') raw.distribution[queryId(q)] = { error: message };
      else raw.hospital[queryId(q)] = { error: message };
    } finally {
      progress.done += 1;
      onProgress?.({ ...progress });
    }
  };
  const batch = async (qs: Query[]) => {
    progress.total += qs.length;
    onProgress?.({ ...progress });
    // The client keeps at most two requests in flight; the rest wait in its queue.
    const results = await Promise.allSettled(qs.map(run));
    const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) throw failed.reason;
  };
  try {
    if (signal?.aborted) throw new RateCommonsError('cancelled', 'Cancelled.');
    await batch(lookupQueries());
    const more = fallbackQueries(raw);
    if (more.length) await batch(more);
    return raw;
  } catch (e) {
    // Prefer reporting a cancel over the knock-on errors it causes.
    if (signal?.aborted) rethrow(new RateCommonsError('cancelled', 'Cancelled.'));
    return rethrow(e);
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}
