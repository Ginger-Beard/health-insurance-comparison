'use client';

// "Network prices": the user-started lookup of each plan's negotiated prices from RateCommons,
// a free public service not run by this project. Nothing is fetched until the user clicks
// "Look up negotiated prices from RateCommons", and the disclosure next to that button says
// exactly what is sent and to whom. Results are shown in full (every code, specialty, count and
// the method) before and after they are applied.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { buildNetworkPrices, setApplied, settingTotal } from '@/lib/networkPrices/derive';
import type { RawLookup } from '@/lib/networkPrices/derive';
import { payerForInsurer, payerLabel } from '@/lib/networkPrices/insurers';
import { fetchNetworkData, findNetworks, LookupError, lookupErrorMessage } from '@/lib/networkPrices/lookup';
import type { FoundNetworks, Progress } from '@/lib/networkPrices/lookup';
import { planNetworkText } from '@/lib/networkPrices/matcher';
import { RATECOMMONS_BASE_URL, rateCommons } from '@/lib/networkPrices/ratecommons';
import { NOT_AVAILABLE, SERVICE_MAP } from '@/lib/networkPrices/serviceMap';
import type { Setting } from '@/lib/networkPrices/serviceMap';
import { formatCurrency } from '@/lib/format';
import type { NetworkPrices, PlanDoc, PriceAssumptions } from '@/lib/schema';
import { taxData } from '@/lib/tax';
import { LOOKED_UP_NOT_USED, networkUsage } from '@/lib/aboutEstimate';
import { useResolvedPrices, useWorkspaceStore } from '@/lib/workspaceStore';
import Chevron from './ui/Chevron';
import Spinner from './ui/Spinner';

const SETTING_KEY = 'health-plan-compare.networkPrices.setting.v1';
const CHOICE_KEY = 'health-plan-compare.networkPrices.choices.v1';
const SHORT_LIST = 6;

export const DISCLOSURE =
  'This looks up prices from RateCommons (ratecommons.org), a free public service not run by this project. It sends your plan’s insurer, the network you pick, your state and a list of billing codes. Your household, your premiums and everything else stay in this browser.';

const stateName = (code: string | null | undefined) => (code ? taxData.states.find((s) => s.code === code)?.name ?? code : '');
const day = (iso: string | undefined) => (iso ? iso.slice(0, 10) : '');

function readJson<T>(key: string, fallback: T): T {
  try {
    const t = window.localStorage.getItem(key);
    return t ? (JSON.parse(t) as T) : fallback;
  } catch {
    return fallback;
  }
}
function writeJson(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Not remembered; nothing else depends on it.
  }
}

// ---------------------------------------------------------------------------
// State shared by the card, the plan list's import offer and the plan cards
// ---------------------------------------------------------------------------

type Phase = 'idle' | 'finding' | 'picking' | 'fetching' | 'review' | 'error';

interface Session {
  phase: Phase;
  found?: FoundNetworks;
  selected?: string;
  showAll?: boolean;
  progress?: Progress;
  raw?: RawLookup;
  pending?: NetworkPrices;
  error?: string;
}

interface NetworkPricesApi {
  sessions: Record<string, Session>;
  setting: Setting;
  setSetting: (s: Setting) => void;
  start: (planId: string) => void;
  select: (planId: string, product: string) => void;
  showAll: (planId: string) => void;
  fetchPrices: (planId: string) => void;
  cancel: (planId: string) => void;
  togglePending: (planId: string, key: keyof PriceAssumptions, on: boolean) => void;
  applyPending: (planId: string) => void;
  discard: (planId: string) => void;
  /** The plan most recently added from an SBC import (offered a lookup in the plan list). */
  justImported: string | null;
  noteImported: (planId: string | null) => void;
}

const Ctx = createContext<NetworkPricesApi | null>(null);

export function useNetworkPrices(): NetworkPricesApi {
  const api = useContext(Ctx);
  if (!api) throw new Error('useNetworkPrices must be used inside <NetworkPricesProvider>');
  return api;
}

export function NetworkPricesProvider({ children }: { children: ReactNode }) {
  const { workspace, dispatch } = useWorkspaceStore();
  const wsRef = useRef(workspace);
  wsRef.current = workspace;
  const [sessions, setSessions] = useState<Record<string, Session>>({});
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const [setting, setSettingState] = useState<Setting>('hospital');
  const settingRef = useRef(setting);
  settingRef.current = setting;
  const [justImported, setJustImported] = useState<string | null>(null);
  const controllers = useRef<Record<string, AbortController>>({});

  useEffect(() => {
    const s = readJson<string>(SETTING_KEY, 'hospital');
    if (s === 'independent' || s === 'hospital') setSettingState(s);
  }, []);

  const patch = useCallback((planId: string, p: Partial<Session> | null) => {
    setSessions((prev) => {
      if (p === null) {
        const { [planId]: _gone, ...rest } = prev;
        return rest;
      }
      return { ...prev, [planId]: { ...(prev[planId] ?? { phase: 'idle' }), ...p } };
    });
  }, []);

  const setSetting = useCallback((s: Setting) => {
    setSettingState(s);
    writeJson(SETTING_KEY, s);
    // Results waiting for review are re-worked from the answers already received (no new requests).
    setSessions((prev) => {
      const next = { ...prev };
      for (const [id, sess] of Object.entries(prev)) {
        if (sess.phase === 'review' && sess.raw) next[id] = { ...sess, pending: buildNetworkPrices(sess.raw, s).networkPrices };
      }
      return next;
    });
  }, []);

  const begin = (planId: string) => {
    controllers.current[planId]?.abort();
    const c = new AbortController();
    controllers.current[planId] = c;
    return c;
  };

  const fail = (planId: string, e: unknown) => {
    if (e instanceof LookupError && e.kind === 'cancelled') patch(planId, { phase: 'idle', error: undefined, progress: undefined });
    else patch(planId, { phase: 'error', error: lookupErrorMessage(e), progress: undefined });
  };

  const start = useCallback(
    (planId: string) => {
      const ws = wsRef.current;
      const plan = ws.planSet.plans.find((p) => p.id === planId);
      if (!plan) return;
      const payer = payerForInsurer(plan.insurer);
      const state = ws.tax.state;
      if (!payer) {
        patch(planId, { phase: 'error', error: 'This plan’s insurer is not one RateCommons covers, so there is nothing to look up. Nothing was sent.' });
        return;
      }
      if (!state) {
        patch(planId, { phase: 'error', error: 'Choose the state where you get care first. Nothing was sent.' });
        return;
      }
      const c = begin(planId);
      patch(planId, { phase: 'finding', error: undefined, found: undefined, pending: undefined, raw: undefined, showAll: false });
      findNetworks(rateCommons(), { payer, state, stateName: stateName(state), planText: planNetworkText(plan) }, c.signal)
        .then((found) => {
          if (c.signal.aborted) return;
          const choices = readJson<Record<string, string>>(CHOICE_KEY, {});
          const remembered = choices[`${planId}|${payer}|${state}`];
          const previous = plan.networkPrices?.source.payer === payer && plan.networkPrices.source.state === state ? plan.networkPrices.source.product : undefined;
          const has = (p?: string) => !!p && found.products.some((x) => x.product === p);
          const selected = has(remembered) ? remembered : has(previous) ? previous : found.products[0].product;
          const index = found.products.findIndex((x) => x.product === selected);
          patch(planId, { phase: 'picking', found, selected, showAll: index >= SHORT_LIST });
        })
        .catch((e) => fail(planId, e));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [patch]
  );

  const fetchPrices = useCallback(
    (planId: string) => {
      const sess = sessionsRef.current[planId];
      if (!sess?.found || !sess.selected) return;
      const { found, selected } = sess;
      const c = begin(planId);
      patch(planId, { phase: 'fetching', progress: { done: 0, total: 0 }, error: undefined });
      fetchNetworkData(
        rateCommons(),
        { payer: found.payer, state: found.state, product: selected, dataBuilt: found.dataBuilt, resolveRows: found.resolveRows, baseUrl: RATECOMMONS_BASE_URL },
        c.signal,
        (progress) => {
          if (!c.signal.aborted) patch(planId, { progress });
        }
      )
        .then((raw) => {
          if (c.signal.aborted) return;
          const choices = readJson<Record<string, string>>(CHOICE_KEY, {});
          choices[`${planId}|${found.payer}|${found.state}`] = selected;
          writeJson(CHOICE_KEY, choices);
          patch(planId, { phase: 'review', raw, pending: buildNetworkPrices(raw, settingRef.current).networkPrices, progress: undefined });
        })
        .catch((e) => fail(planId, e));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [patch]
  );

  const cancel = useCallback(
    (planId: string) => {
      controllers.current[planId]?.abort();
      patch(planId, { phase: 'idle', progress: undefined, found: undefined, error: undefined });
    },
    [patch]
  );

  const api = useMemo<NetworkPricesApi>(
    () => ({
      sessions,
      setting,
      setSetting,
      start,
      select: (planId, product) => patch(planId, { selected: product }),
      showAll: (planId) => patch(planId, { showAll: true }),
      fetchPrices,
      cancel,
      togglePending: (planId, key, on) => {
        const p = sessionsRef.current[planId]?.pending;
        if (p) patch(planId, { pending: setApplied(p, key, on) });
      },
      applyPending: (planId) => {
        const p = sessionsRef.current[planId]?.pending;
        if (!p) return;
        dispatch({ type: 'setNetworkPrices', planId, networkPrices: p });
        patch(planId, null);
      },
      discard: (planId) => patch(planId, null),
      justImported,
      noteImported: setJustImported,
    }),
    [sessions, setting, setSetting, start, fetchPrices, cancel, patch, dispatch, justImported]
  );

  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}

// ---------------------------------------------------------------------------
// The button and its disclosure (always shown together)
// ---------------------------------------------------------------------------

export function LookupButton({ plan, onStarted }: { plan: PlanDoc; onStarted?: () => void }) {
  const { start, sessions } = useNetworkPrices();
  const busy = ['finding', 'fetching'].includes(sessions[plan.id]?.phase ?? 'idle');
  return (
    <div className="flex flex-col sm:flex-row sm:items-start gap-2 min-w-0" data-testid="np-lookup">
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          start(plan.id);
          onStarted?.();
        }}
        aria-label={`Look up negotiated prices from RateCommons for ${plan.name}`}
        className="btn-primary shrink-0"
      >
        Look up negotiated prices from RateCommons
      </button>
      <p className="text-xs text-gray-600 min-w-0 break-words" data-testid="np-disclosure">
        {DISCLOSURE}{' '}
        <a href={RATECOMMONS_BASE_URL} target="_blank" rel="noopener noreferrer" className="link">
          About RateCommons
        </a>
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Results table
// ---------------------------------------------------------------------------

const range = (a?: number, b?: number) => (a !== undefined && b !== undefined ? `${formatCurrency(a)}–${formatCurrency(b)}` : '—');

function ResultsTable({
  np,
  assumed,
  planName,
  onToggle,
}: {
  np: NetworkPrices;
  assumed: PriceAssumptions;
  planName: string;
  onToggle: (key: keyof PriceAssumptions, on: boolean) => void;
}) {
  return (
    <div className="mt-2 min-w-0">
      <div className="overflow-x-auto min-w-0 border border-gray-200 rounded">
        <table className="w-full min-w-[640px] text-xs" data-testid="np-table">
          <thead className="bg-gray-50 text-gray-600">
            <tr>
              <th scope="col" className="text-left font-medium px-2 py-1.5">Service</th>
              <th scope="col" className="text-right font-medium px-2 py-1.5">Assumed</th>
              <th scope="col" className="text-right font-medium px-2 py-1.5">Network price</th>
              <th scope="col" className="text-right font-medium px-2 py-1.5">Middle half</th>
              <th scope="col" className="text-right font-medium px-2 py-1.5">Based on</th>
              <th scope="col" className="text-right font-medium px-2 py-1.5">Medicare</th>
              <th scope="col" className="text-center font-medium px-2 py-1.5">Use</th>
            </tr>
          </thead>
          <tbody>
            {SERVICE_MAP.map((spec) => {
              const d = np.details[spec.key];
              if (!d) return null;
              const hosp = spec.parts.every((p) => p.hospital) ? settingTotal(d, 'hospital') : undefined;
              const indep = spec.parts.every((p) => p.hospital) ? settingTotal(d, 'professional') : undefined;
              const isSetting = spec.parts.every((p) => p.hospital);
              return [
                <tr key={spec.key} data-testid={`np-row-${spec.key}`} className="border-t border-gray-100 align-top">
                  <th scope="row" className="text-left font-medium text-gray-800 px-2 py-1.5">
                    {spec.label}
                    {isSetting && (
                      <span className="block font-normal text-gray-500" data-testid={`np-setting-${spec.key}`}>
                        Hospital {hosp !== undefined ? formatCurrency(hosp) : 'n/a'} · Independent {indep !== undefined ? formatCurrency(indep) : 'n/a'}
                      </span>
                    )}
                  </th>
                  <td className="text-right px-2 py-1.5 text-gray-600">{formatCurrency(assumed[spec.key])}</td>
                  <td className="text-right px-2 py-1.5" data-testid={`np-value-${spec.key}`}>
                    {d.value !== undefined ? <span className={d.applied ? 'font-semibold text-gray-900' : 'text-gray-500 line-through'}>{formatCurrency(d.value)}</span> : <span className="text-gray-500">none</span>}
                    <span className={`block ${d.flagged ? 'text-amber-700' : d.applied ? 'text-green-700' : 'text-gray-500'}`}>
                      {d.flagged ? 'not applied' : d.applied ? 'applied' : 'off'}
                    </span>
                  </td>
                  <td className="text-right px-2 py-1.5 text-gray-600">{range(d.p25, d.p75)}</td>
                  <td className="text-right px-2 py-1.5 text-gray-600">
                    {d.hospitals !== undefined ? `${d.hospitals} hospitals` : d.providerGroups !== undefined ? `${d.providerGroups} provider groups` : '—'}
                  </td>
                  <td className="text-right px-2 py-1.5 text-gray-600">{d.medicare !== undefined ? formatCurrency(d.medicare) : spec.key === 'labXray' ? 'none for labs' : '—'}</td>
                  <td className="text-center px-2 py-1.5">
                    <input
                      type="checkbox"
                      className="h-4 w-4"
                      checked={d.applied}
                      disabled={!!d.flagged || d.value === undefined}
                      onChange={(e) => onToggle(spec.key, e.target.checked)}
                      aria-label={`Use the network price for ${spec.label} on ${planName}`}
                    />
                  </td>
                </tr>,
                <tr key={`${spec.key}-how`} className="align-top">
                  <td colSpan={7} className="px-2 pb-2">
                    {d.flagged && (
                      <p className="text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1 mb-1" data-testid={`np-flag-${spec.key}`}>
                        {d.flagged} The assumed price is kept.
                      </p>
                    )}
                    <details className="text-gray-600">
                      <summary className="cursor-pointer select-none">How this was worked out</summary>
                      <p className="mt-1 break-words">{d.method}</p>
                      <ul className="list-disc ml-5 mt-1 space-y-0.5">
                        {d.parts.map((p, i) => (
                          <li key={i} className="break-words">
                            Code {p.code} ({p.label}){p.units > 1 ? ` × ${p.units} units` : ''}, {p.source === 'hospital' ? 'hospitals’ posted rates' : `clinicians${p.specialty ? `: ${p.specialty}` : ''}`}:{' '}
                            {p.median !== undefined ? `median ${formatCurrency(p.median)}` : 'no usable figure'}
                            {p.providerGroups !== undefined ? `, ${p.providerGroups} provider groups` : ''}
                            {p.weight < 1 ? `, weight ${Math.round(p.weight * 100)}%` : ''}
                          </li>
                        ))}
                      </ul>
                    </details>
                  </td>
                </tr>,
              ];
            })}
          </tbody>
        </table>
      </div>
      {np.reference && np.reference.length > 0 && (
        <div className="mt-2 text-xs text-gray-700 rounded border border-gray-200 bg-gray-50 p-2" data-testid="np-reference">
          <p className="font-medium">For reference only (not used in any total)</p>
          <ul className="list-disc ml-5 mt-0.5 space-y-0.5">
            {np.reference.map((r) => (
              <li key={r.key} className="break-words">
                {r.label}: <span className="font-medium">{formatCurrency(r.value)}</span>. <span className="text-gray-500">{r.note}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="mt-2 text-xs text-gray-500">
        Not available from this source, so these stay assumptions: {NOT_AVAILABLE.map((n) => n.label.toLowerCase()).join(', ')}.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// One plan in the card
// ---------------------------------------------------------------------------

function PlanLookup({ plan }: { plan: PlanDoc }) {
  const { workspace, dispatch } = useWorkspaceStore();
  const assumedPrices = useResolvedPrices();
  const api = useNetworkPrices();
  const sess = api.sessions[plan.id] ?? { phase: 'idle' as Phase };
  const payer = payerForInsurer(plan.insurer);
  const np = plan.networkPrices;
  const usage = networkUsage(plan, workspace.estimateMode, workspace.planSet.planYear);
  const applied = usage.used.length;
  const notUsed = usage.lookedUpOnly.length;
  const btn = 'btn-quiet';

  return (
    <li className="rounded-control border border-line p-3 sm:p-4 min-w-0" data-testid={`np-plan-${plan.id}`} aria-label={`Network prices for ${plan.name}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 min-w-0">
        <h4 className="font-semibold text-gray-800 break-words min-w-0">{plan.name}</h4>
        <span className="text-xs text-gray-500">
          {plan.insurer ? `Insurer: ${plan.insurer}` : 'No insurer entered'}
          {plan.network ? `; network: ${plan.network}` : ''}
        </span>
      </div>
      <p className="text-xs text-gray-600 mt-0.5" data-testid="np-status">
        {np
          ? `Using network prices for ${applied} service${applied === 1 ? '' : 's'} from ${np.source.product} (${stateName(np.source.state)}, tests and scans at ${np.source.setting === 'hospital' ? 'a hospital' : 'an independent lab or imaging centre'}), looked up ${day(np.source.fetchedAt)}.${notUsed ? ` ${notUsed} more ${notUsed === 1 ? 'was' : 'were'} ${LOOKED_UP_NOT_USED}.` : ''}`
          : 'Using the assumed prices.'}
      </p>
      {np && np.source.setting !== api.setting && (
        <p className="text-xs text-gray-600 mt-0.5">These prices assume tests and scans {np.source.setting === 'hospital' ? 'at a hospital' : 'at an independent lab or imaging centre'}. Look up again to use your new answer (saved answers are reused).</p>
      )}

      {!plan.insurer && <p className="mt-2 text-xs text-gray-600">Add the insurer with Edit under Your Plans to look up this network&rsquo;s prices.</p>}
      {plan.insurer && !payer && <p className="mt-2 text-xs text-gray-600">RateCommons does not cover {plan.insurer}, so this plan keeps the assumed prices.</p>}

      {payer && (sess.phase === 'idle' || sess.phase === 'error') && (
        <div className="mt-2">
          <LookupButton plan={plan} />
          {sess.phase === 'error' && sess.error && (
            <p role="alert" className="mt-2 text-xs text-red-800 bg-red-50 border border-red-200 rounded px-2 py-1" data-testid="np-error">
              {sess.error}
            </p>
          )}
        </div>
      )}

      {sess.phase === 'finding' && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-gray-700" role="status">
          <Spinner />
          Finding {payerLabel(payer ?? '')} networks in {stateName(workspace.tax.state)}…
          <button type="button" className={btn} onClick={() => api.cancel(plan.id)}>
            Cancel
          </button>
        </div>
      )}

      {sess.phase === 'picking' && sess.found && (
        <fieldset className="mt-2 min-w-0">
          <legend className="text-sm font-medium text-gray-800">Which of these is your network?</legend>
          <p className="text-xs text-gray-500 mb-1">
            Networks with {payerLabel(sess.found.payer)} providers in {stateName(sess.found.state)}, best match for &ldquo;{planNetworkText(plan)}&rdquo; first.
          </p>
          <div className="space-y-1">
            {(sess.showAll ? sess.found.products : sess.found.products.slice(0, SHORT_LIST)).map((p, i) => (
              <label key={p.product} className="flex items-start gap-2 text-sm text-gray-700">
                <input type="radio" name={`np-pick-${plan.id}`} className="mt-0.5 h-4 w-4" checked={sess.selected === p.product} onChange={() => api.select(plan.id, p.product)} />
                <span className="min-w-0 break-words">
                  {p.product} <span className="text-xs text-gray-500">({p.providerGroups.toLocaleString('en-US')} provider groups)</span>
                  {i === 0 && p.score > 0 && <span className="ml-1 text-xs text-green-700">best match</span>}
                </span>
              </label>
            ))}
          </div>
          {!sess.showAll && sess.found.products.length > SHORT_LIST && (
            <button type="button" className="mt-1 text-xs underline text-blue-700" onClick={() => api.showAll(plan.id)}>
              Show all {sess.found.products.length} networks
            </button>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className="btn-primary" onClick={() => api.fetchPrices(plan.id)}>
              Get prices for this network
            </button>
            <button type="button" className={btn} onClick={() => api.cancel(plan.id)}>
              Cancel
            </button>
          </div>
        </fieldset>
      )}

      {sess.phase === 'fetching' && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-gray-700" role="status" data-testid="np-progress">
          <Spinner />
          Looking up prices: {sess.progress?.done ?? 0} of {sess.progress?.total || '…'}
          <button type="button" className={btn} onClick={() => api.cancel(plan.id)}>
            Cancel
          </button>
        </div>
      )}

      {sess.phase === 'review' && sess.pending && (
        <div className="mt-2">
          <p className="text-sm text-gray-800">
            Prices for <span className="font-medium">{sess.pending.source.product}</span> in {stateName(sess.pending.source.state)}. Nothing is used until you choose &ldquo;Use these prices&rdquo;.
          </p>
          <ResultsTable np={sess.pending} assumed={assumedPrices} planName={plan.name} onToggle={(k, on) => api.togglePending(plan.id, k, on)} />
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className="btn-primary" onClick={() => api.applyPending(plan.id)}>
              Use these prices
            </button>
            <button type="button" className={btn} onClick={() => api.discard(plan.id)}>
              Discard
            </button>
          </div>
        </div>
      )}

      {np && sess.phase !== 'review' && (
        <div className="mt-2">
          <ResultsTable
            np={np}
            assumed={assumedPrices}
            planName={plan.name}
            onToggle={(k, on) => dispatch({ type: 'setNetworkPrices', planId: plan.id, networkPrices: setApplied(np, k, on) })}
          />
          <button type="button" className={`${btn} mt-2`} onClick={() => dispatch({ type: 'setNetworkPrices', planId: plan.id, networkPrices: null })}>
            Clear network prices
          </button>
        </div>
      )}
    </li>
  );
}

// ---------------------------------------------------------------------------
// The card
// ---------------------------------------------------------------------------

export function StateOfCareField() {
  const { workspace, dispatch } = useWorkspaceStore();
  return (
    <label className="block text-xs text-gray-600 min-w-0">
      <span className="block mb-0.5 font-medium">State where you get care</span>
      <select
        value={workspace.tax.state ?? ''}
        onChange={(e) => dispatch({ type: 'setTax', patch: { state: e.target.value || null } })}
        className="w-full sm:w-64 min-w-0 border border-gray-300 rounded px-2 py-1 text-sm bg-white"
      >
        <option value="">Not selected</option>
        {taxData.states.map((st) => (
          <option key={st.code} value={st.code}>
            {st.name}
          </option>
        ))}
      </select>
      <span className="block mt-0.5 text-gray-500">The same setting as the state in Taxes.</span>
    </label>
  );
}

export default function NetworkPricesCard() {
  const { workspace } = useWorkspaceStore();
  const { setting, setSetting, sessions } = useNetworkPrices();
  const plans = workspace.planSet.plans;
  const anySupported = plans.some((p) => payerForInsurer(p.insurer));
  const withPrices = plans.filter((p) => p.networkPrices).length;
  const active = Object.values(sessions).some((x) => x.phase !== 'idle');
  const [open, setOpen] = useState(false);
  // A lookup started elsewhere (the offer after an import) opens the section so its progress shows.
  useEffect(() => {
    if (active) setOpen(true);
  }, [active]);

  const summary = withPrices > 0
    ? `${withPrices} of ${plans.length} plan${plans.length === 1 ? '' : 's'} using looked-up network prices.`
    : anySupported
      ? 'Not used yet. Your plans’ insurer is covered, so a lookup is possible.'
      : 'Not used. None of your plans has an insurer the lookup covers yet.';

  return (
    <section id="network-prices" aria-labelledby="np-title" className="card min-w-0 scroll-mt-4">
      <h2 className="m-0" aria-labelledby="np-title">
        <button
          type="button"
          aria-expanded={open}
          aria-controls="np-panel"
          onClick={() => setOpen(!open)}
          className="flex w-full items-start justify-between gap-3 rounded-card px-4 py-4 text-left hover:bg-gray-50 sm:px-6"
        >
          <span className="min-w-0">
            <span id="np-title" className="block text-lg font-semibold text-ink">
              Network prices
            </span>
            <span className="mt-0.5 block text-sm font-normal text-gray-700">{summary}</span>
            <span className="mt-0.5 block text-xs font-normal text-gray-600">Optional: replace the survey prices with what each plan&rsquo;s network has negotiated. Only looked up when you ask.</span>
          </span>
          <span className="mt-1">
            <Chevron open={open} />
          </span>
        </button>
      </h2>
      {open && (
        <div id="np-panel" className="px-4 pb-5 sm:px-6">
          <p className="text-sm text-gray-700">
            Replace the assumed prices for office visits, therapy, tests and scans with what each plan&rsquo;s network has negotiated in your state, from public price files. The lookup only
            happens when you start it.
          </p>
          <div className="mt-4 grid min-w-0 gap-4 sm:grid-cols-2">
            <StateOfCareField />
            <fieldset className="min-w-0">
              <legend className="field-label">Where do you usually get tests and scans?</legend>
              {(
                [
                  ['hospital', 'At a hospital'],
                  ['independent', 'At an independent lab or imaging centre'],
                ] as const
              ).map(([v, label]) => (
                <label key={v} className="flex min-h-[2rem] items-center gap-2 text-sm text-gray-800">
                  <input type="radio" name="np-setting" className="h-4 w-4" checked={setting === v} onChange={() => setSetting(v)} />
                  {label}
                </label>
              ))}
              <span className="block text-xs text-gray-600">Hospital rates are often two to three times higher, so hospital is the cautious default.</span>
            </fieldset>
          </div>
          {!anySupported && (
            <p className="note-info mt-4">
              None of your plans has an insurer RateCommons covers yet. Add the insurer to a plan (Edit, under Your plans), or import its SBC, to look up its network&rsquo;s prices.
            </p>
          )}
          <ul className="mt-4 min-w-0 space-y-3">
            {plans.map((p) => (
              <PlanLookup key={p.id} plan={p} />
            ))}
          </ul>
          <p className="mt-4 text-xs text-gray-600" data-testid="np-attribution">
            Network prices from RateCommons (ratecommons.org), compiled from insurers&rsquo; Transparency in Coverage files and hospitals&rsquo; price files. Not affiliated with this project.
            Billing codes are shown as numbers with descriptions written by this project.
          </p>
          <p className="mt-2 text-xs text-gray-600" data-testid="np-links">
            Want more detail than this lookup gives? On{' '}
            <a href={RATECOMMONS_BASE_URL} target="_blank" rel="noopener noreferrer" className="link">
              RateCommons
            </a>{' '}
            you can look up a specific doctor or hospital, see which networks they are in, and compare what a procedure costs at different providers. That happens on their site; this page
            sends nothing when you follow the link.
          </p>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// After an SBC import: offer the lookup in the plan list
// ---------------------------------------------------------------------------

export function ImportedLookupOffer() {
  const { workspace } = useWorkspaceStore();
  const { justImported, noteImported } = useNetworkPrices();
  const plan = workspace.planSet.plans.find((p) => p.id === justImported);
  if (!plan || !payerForInsurer(plan.insurer) || plan.networkPrices) return null;
  return (
    <div className="mt-3 rounded-control bg-accent-50 p-3 text-sm text-accent-900 min-w-0" data-testid="np-import-offer">
      <div className="flex justify-between gap-2">
        <p className="font-medium min-w-0 break-words">
          Added &ldquo;{plan.name}&rdquo;. Its insurer is {payerLabel(payerForInsurer(plan.insurer)!)}: you can look up this network&rsquo;s negotiated prices.
        </p>
        <button type="button" className="text-xs underline shrink-0" onClick={() => noteImported(null)}>
          Dismiss
        </button>
      </div>
      <div className="mt-2">
        <LookupButton
          plan={plan}
          onStarted={() => {
            noteImported(null);
            document.getElementById('network-prices')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }}
        />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Plan card row and Assumed-prices markers
// ---------------------------------------------------------------------------

/** Collapsed "Network prices" row on a plan card. */
export function PlanNetworkRow({ plan, assumed }: { plan: PlanDoc; assumed: PriceAssumptions }) {
  const [open, setOpen] = useState(false);
  const np = plan.networkPrices;
  const ws = useWorkspaceStore().workspace;
  const keys = np ? (Object.keys(np.values) as (keyof PriceAssumptions)[]) : [];
  const usage = networkUsage(plan, ws.estimateMode, ws.planSet.planYear);
  const label = (k: keyof PriceAssumptions) => SERVICE_MAP.find((s) => s.key === k)?.label ?? k;
  return (
    <div className="rounded-control border border-line text-xs text-gray-700" data-testid="plan-network-row">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex min-h-[2.25rem] w-full items-center gap-1.5 rounded-control px-2 py-1.5 text-left hover:bg-gray-50">
        <Chevron open={open} />
        <span className="min-w-0 break-words">
          Network prices: {np ? `${usage.used.length} used from ${np.source.product}${usage.lookedUpOnly.length ? `, ${usage.lookedUpOnly.length} looked up only` : ''}` : 'none (assumed prices)'}
        </span>
      </button>
      {open && (
        <div className="px-2 pb-2 space-y-1">
          {np ? (
            <>
              <p>
                From RateCommons (ratecommons.org) for {np.source.product}, {stateName(np.source.state)}, looked up {day(np.source.fetchedAt)}
                {np.source.dataBuilt ? ` (service data built ${day(np.source.dataBuilt)})` : ''}. Tests and scans at {np.source.setting === 'hospital' ? 'a hospital' : 'an independent lab or imaging centre'}.
              </p>
              <p>
                <a href={RATECOMMONS_BASE_URL} target="_blank" rel="noopener noreferrer" className="link">
                  Shop prices for a procedure or look up a doctor on RateCommons
                </a>
              </p>
              <ul className="list-disc ml-5 space-y-0.5">
                {keys.map((k) => (
                  <li key={k}>
                    {label(k)}: network price {formatCurrency(np.values[k]!)} (assumed {formatCurrency(assumed[k])})
                    {usage.lookedUpOnly.includes(k) ? <span className="text-gray-500">: {LOOKED_UP_NOT_USED}</span> : null}
                  </li>
                ))}
              </ul>
              {Object.entries(np.details)
                .filter(([, d]) => d && d.flagged)
                .map(([k, d]) => (
                  <p key={k} className="text-amber-800">
                    {label(k as keyof PriceAssumptions)}: {d!.flagged}
                  </p>
                ))}
              <p className="text-gray-500">Every other price on this plan is the assumed one. Details and on/off switches are under Network prices.</p>
            </>
          ) : (
            <p className="text-gray-500">This plan uses the assumed prices. See Network prices to look up what its network has negotiated.</p>
          )}
        </div>
      )}
    </div>
  );
}

/** Which plans override each assumed price: key -> [{ name, value }]. */
export function networkOverrides(plans: readonly PlanDoc[]): Partial<Record<keyof PriceAssumptions, { name: string; value: number }[]>> {
  const out: Partial<Record<keyof PriceAssumptions, { name: string; value: number }[]>> = {};
  for (const p of plans) {
    for (const [k, v] of Object.entries(p.networkPrices?.values ?? {}) as [keyof PriceAssumptions, number][]) {
      (out[k] ??= []).push({ name: p.name, value: v });
    }
  }
  return out;
}
