'use client';

// Workspace state for the whole app: a React context + reducer holding one `Workspace`.
//
// Startup order (after mount, so server and first client render both use the sample and
// hydration never mismatches):
//   1. localStorage (STORAGE_KEY), if present and valid
//   2. /local/workspace.json (a gitignored, user-private preset in public/local/), if it exists
//   3. the bundled sample (data/sample-workspace.json)
// Every change is autosaved to localStorage (debounced, errors ignored).

import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { Dispatch, ReactNode } from 'react';
import { comparePlans, maxOwnHSA, PlanComparison } from './comparison';
import { isChild, syncPeople, withAge } from './household';
import { pricesAt, workspacePriceBook } from './priceBasis';
import type { PriceBook } from './priceBasis';
import { blockById } from './riskBlocks';
import { getSampleWorkspace } from './sampleData';
import type {
  CoverageTier,
  EstimateMode,
  Household,
  NetworkPrices,
  Person,
  PersonUsage,
  PlanDoc,
  PlanSet,
  PriceAssumptions,
  PriceLevel,
  RiskEvent,
  TaxOptions,
  Workspace,
  WorkspaceOptions,
} from './schema';
import { MAX_PLANS, validateWorkspace } from './validate';

export const STORAGE_KEY = 'health-plan-compare.workspace.v1';
export const LOCAL_PRESET_URL = `${process.env.NEXT_PUBLIC_BASE_PATH || ''}/local/workspace.json`;

// ---------------------------------------------------------------------------
// Reducer
// ---------------------------------------------------------------------------

export type WorkspaceAction =
  /** Replace the whole workspace (import, load sample, reset). */
  | { type: 'replace'; workspace: Workspace }
  /** Escape hatch for later features: any pure transformation of the workspace. */
  | { type: 'update'; recipe: (ws: Workspace) => Workspace }
  // Household
  | { type: 'setTier'; tier: CoverageTier }
  | { type: 'setChildCount'; count: number }
  | { type: 'setHousehold'; household: Household }
  | { type: 'updatePerson'; personId: string; patch: Partial<Pick<Person, 'name' | 'age' | 'riskLevel' | 'blocks' | 'baselineOdds'>> }
  /** Keep the ages assumed for an older workspace (clears every `ageAssumed` flag). */
  | { type: 'confirmAges' }
  /** Drop every odds override (baseline and care-pattern odds) for everyone. */
  | { type: 'resetOdds' }
  | { type: 'updateUsage'; personId: string; patch: Partial<PersonUsage> }
  // Plans
  | { type: 'setPlanSet'; planSet: PlanSet }
  | { type: 'addPlan'; plan: PlanDoc }
  | { type: 'updatePlan'; planId: string; patch: Partial<Omit<PlanDoc, 'id'>> }
  | { type: 'removePlan'; planId: string }
  | { type: 'setPlanTierValue'; planId: string; field: 'premiumPerPaycheck' | 'employerHSA'; tier: CoverageTier; value: number }
  /** Store a plan's looked-up network prices, or remove them (null). */
  | { type: 'setNetworkPrices'; planId: string; networkPrices: NetworkPrices | null }
  // Everything else
  /** Set (number) or clear (null) the user's own figure for some prices. */
  | { type: 'setPriceOverrides'; patch: Partial<Record<keyof PriceAssumptions, number | null>> }
  /** The anchor question; null clears it. */
  | { type: 'setAnchorVisit'; value: number | null }
  /** Drop the anchor and every price override (survey prices again). */
  | { type: 'resetPrices' }
  | { type: 'setPriceLevel'; level: PriceLevel }
  /** Population or detailed estimate. Detailed inputs are kept either way, so switching back restores the same numbers. */
  | { type: 'setEstimateMode'; mode: EstimateMode }
  | { type: 'setOptions'; patch: Partial<WorkspaceOptions> }
  | { type: 'setTax'; patch: Partial<TaxOptions> }
  | { type: 'setRisks'; risks: RiskEvent[] }
  | { type: 'updateRisk'; id: string; patch: Partial<Omit<RiskEvent, 'id'>> };

/** When the tier changes, today's behaviour: start your own HSA contribution at the most allowed. */
function withTierChange(ws: Workspace, household: Household): Workspace {
  if (household.tier === ws.household.tier) return { ...ws, household };
  return { ...ws, household, tax: { ...ws.tax, hsaContribution: maxOwnHSA(ws.planSet.plans, household.tier, ws.planSet.planYear) } };
}

function uniquePlanId(id: string, plans: PlanDoc[]): string {
  const used = new Set(plans.map((p) => p.id));
  if (!used.has(id)) return id;
  for (let i = 2; ; i++) if (!used.has(`${id}-${i}`)) return `${id}-${i}`;
}

function mapPlans(ws: Workspace, planId: string, fn: (p: PlanDoc) => PlanDoc): Workspace {
  return { ...ws, planSet: { ...ws.planSet, plans: ws.planSet.plans.map((p) => (p.id === planId ? fn(p) : p)) } };
}

function mapPeople(ws: Workspace, personId: string, fn: (p: Person) => Person): Workspace {
  return { ...ws, household: { ...ws.household, people: ws.household.people.map((p) => (p.id === personId ? fn(p) : p)) } };
}

/**
 * Your own HSA contribution can't exceed the IRS limit minus the employer's deposit. The plans'
 * employer amounts can change after the contribution was set (plan editor, plan costs, import),
 * so pull a now-too-high contribution back down rather than counting tax savings on it.
 */
function clampHsa(ws: Workspace): Workspace {
  const max = maxOwnHSA(ws.planSet.plans, ws.household.tier, ws.planSet.planYear);
  return ws.tax.hsaContribution > max ? { ...ws, tax: { ...ws.tax, hsaContribution: max } } : ws;
}

export function workspaceReducer(ws: Workspace, action: WorkspaceAction): Workspace {
  return clampHsa(reduce(ws, action));
}

function reduce(ws: Workspace, action: WorkspaceAction): Workspace {
  switch (action.type) {
    case 'replace':
      return action.workspace;
    case 'update':
      return action.recipe(ws);

    case 'setTier': {
      const kids = ws.household.people.filter(isChild).length;
      const people = syncPeople(ws.household.people, action.tier, kids);
      return withTierChange(ws, { ...ws.household, tier: action.tier, people });
    }
    case 'setChildCount':
      return { ...ws, household: { ...ws.household, people: syncPeople(ws.household.people, ws.household.tier, action.count) } };
    case 'setHousehold':
      return withTierChange(ws, action.household);
    case 'updatePerson': {
      const { age, ...patch } = action.patch;
      return mapPeople(ws, action.personId, (p) => {
        // A new age is kept to the person's slot (employee/spouse 18+, covered child 0-25); the
        // coarse band follows it and the "assumed" flag is cleared.
        const next = age !== undefined ? withAge({ ...p, ...patch }, age) : { ...p, ...patch };
        // Care patterns that don't apply to the new age band are dropped.
        if (next.ageBand !== p.ageBand) {
          next.blocks = next.blocks.filter((b) => blockById(b.blockId)?.appliesTo.includes(next.ageBand));
        }
        return next;
      });
    }
    case 'confirmAges':
      return {
        ...ws,
        household: {
          ...ws.household,
          people: ws.household.people.map((p) => {
            const { ageAssumed: _dropped, ...rest } = p;
            return rest;
          }),
        },
      };
    case 'resetOdds':
      return {
        ...ws,
        household: {
          ...ws.household,
          people: ws.household.people.map((p) => {
            const { baselineOdds: _dropped, ...rest } = p;
            return { ...rest, blocks: p.blocks.map((b) => ({ blockId: b.blockId })) };
          }),
        },
      };
    case 'updateUsage':
      return mapPeople(ws, action.personId, (p) => ({ ...p, usage: { ...p.usage, ...action.patch } }));

    case 'setPlanSet':
      return { ...ws, planSet: action.planSet };
    case 'addPlan': {
      if (ws.planSet.plans.length >= MAX_PLANS) return ws;
      const plan = { ...action.plan, id: uniquePlanId(action.plan.id, ws.planSet.plans) };
      return { ...ws, planSet: { ...ws.planSet, plans: [...ws.planSet.plans, plan] } };
    }
    case 'updatePlan':
      return mapPlans(ws, action.planId, (p) => ({ ...p, ...action.patch, id: p.id }));
    case 'removePlan':
      if (ws.planSet.plans.length <= 1) return ws;
      return { ...ws, planSet: { ...ws.planSet, plans: ws.planSet.plans.filter((p) => p.id !== action.planId) } };
    case 'setNetworkPrices':
      return mapPlans(ws, action.planId, (p) => {
        const { networkPrices: _old, ...rest } = p;
        return action.networkPrices ? { ...rest, networkPrices: action.networkPrices } : rest;
      });
    case 'setPlanTierValue':
      return mapPlans(ws, action.planId, (p) => ({ ...p, [action.field]: { ...p[action.field], [action.tier]: action.value } }));

    case 'setPriceOverrides': {
      const overrides = { ...ws.priceBasis.overrides };
      for (const [k, v] of Object.entries(action.patch) as [keyof PriceAssumptions, number | null | undefined][]) {
        if (v === null || v === undefined || !Number.isFinite(v) || v < 0) delete overrides[k];
        else overrides[k] = v;
      }
      return { ...ws, priceBasis: { ...ws.priceBasis, overrides } };
    }
    case 'setAnchorVisit': {
      const { anchorVisit: _old, ...rest } = ws.priceBasis;
      return { ...ws, priceBasis: action.value !== null && Number.isFinite(action.value) && action.value > 0 ? { ...rest, anchorVisit: action.value } : rest };
    }
    case 'resetPrices':
      return { ...ws, priceBasis: { overrides: {} } };
    case 'setPriceLevel':
      return { ...ws, priceLevel: action.level };
    case 'setEstimateMode':
      return { ...ws, estimateMode: action.mode };
    case 'setOptions':
      return { ...ws, options: { ...ws.options, ...action.patch } };
    case 'setTax': {
      // Picking another state drops a rate kept from before that state had bundled figures.
      const stateChanged = action.patch.state !== undefined && action.patch.state !== ws.tax.state;
      return { ...ws, tax: { ...ws.tax, ...(stateChanged ? { useEnteredStateRate: false } : {}), ...action.patch } };
    }
    case 'setRisks':
      return { ...ws, risks: action.risks };
    case 'updateRisk':
      return { ...ws, risks: ws.risks.map((r) => (r.id === action.id ? { ...r, ...action.patch, id: r.id } : r)) };
  }
}

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

/** Where the current workspace came from. */
export type WorkspaceSource = 'sample' | 'browser' | 'local-file' | 'import';

export type ImportResult = { ok: true; warnings: string[] } | { ok: false; problems: string[] };

export interface WorkspaceStore {
  workspace: Workspace;
  dispatch: Dispatch<WorkspaceAction>;
  /** False until the startup load (storage / local preset) has finished. */
  hydrated: boolean;
  source: WorkspaceSource;
  /** What Reset goes back to: the local preset if one exists, else the sample. */
  defaultWorkspace: Workspace;
  exportWorkspace: () => void;
  importWorkspace: (file: File) => Promise<ImportResult>;
  loadSample: () => void;
  /** Forget the saved workspace and go back to `defaultWorkspace`. */
  reset: () => void;
}

const StoreContext = createContext<WorkspaceStore | null>(null);

async function fetchLocalPreset(): Promise<Workspace | null> {
  try {
    const res = await fetch(LOCAL_PRESET_URL, { cache: 'no-store' });
    if (!res.ok) return null; // 404 = no private preset; stay silent
    const result = validateWorkspace(await res.json());
    if (result.ok) return result.workspace;
    console.warn(`${LOCAL_PRESET_URL} is not a valid workspace:\n${result.problems.join('\n')}`);
  } catch {
    // Network error or not JSON: treat as absent.
  }
  return null;
}

function readStored(): Workspace | null {
  try {
    const text = window.localStorage.getItem(STORAGE_KEY);
    if (!text) return null;
    const result = validateWorkspace(JSON.parse(text));
    return result.ok ? result.workspace : null;
  } catch {
    return null;
  }
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'workspace';
}

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [workspace, dispatch] = useReducer(workspaceReducer, undefined, getSampleWorkspace);
  const [hydrated, setHydrated] = useState(false);
  const [source, setSource] = useState<WorkspaceSource>('sample');
  const [defaultWorkspace, setDefaultWorkspace] = useState<Workspace>(getSampleWorkspace);

  // Startup load.
  useEffect(() => {
    let cancelled = false;
    const stored = readStored();
    if (stored) {
      dispatch({ type: 'replace', workspace: stored });
      setSource('browser');
      setHydrated(true);
    }
    fetchLocalPreset().then((local) => {
      if (cancelled) return;
      if (local) setDefaultWorkspace(local);
      if (!stored) {
        if (local) {
          dispatch({ type: 'replace', workspace: local });
          setSource('local-file');
        }
        setHydrated(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Debounced autosave once the startup load is done.
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!hydrated) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(workspace));
      } catch {
        // Storage full, disabled or private mode: the app still works, it just won't remember.
      }
    }, 400);
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    };
  }, [workspace, hydrated]);

  const exportWorkspace = useCallback(() => {
    const blob = new Blob([JSON.stringify(workspace, null, 2) + '\n'], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slug(workspace.planSet.name)}-workspace.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [workspace]);

  const importWorkspace = useCallback(async (file: File): Promise<ImportResult> => {
    let data: unknown;
    try {
      data = JSON.parse(await file.text());
    } catch (e) {
      return { ok: false, problems: [`${file.name} is not valid JSON (${e instanceof Error ? e.message : String(e)})`] };
    }
    const result = validateWorkspace(data);
    if (!result.ok) return { ok: false, problems: result.problems };
    dispatch({ type: 'replace', workspace: result.workspace });
    setSource('import');
    return { ok: true, warnings: result.warnings };
  }, []);

  const loadSample = useCallback(() => {
    dispatch({ type: 'replace', workspace: getSampleWorkspace() });
    setSource('sample');
  }, []);

  const reset = useCallback(() => {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
    fetchLocalPreset().then((local) => {
      dispatch({ type: 'replace', workspace: local ?? getSampleWorkspace() });
      setSource(local ? 'local-file' : 'sample');
      if (local) setDefaultWorkspace(local);
    });
  }, []);

  const value = useMemo<WorkspaceStore>(
    () => ({ workspace, dispatch, hydrated, source, defaultWorkspace, exportWorkspace, importWorkspace, loadSample, reset }),
    [workspace, hydrated, source, defaultWorkspace, exportWorkspace, importWorkspace, loadSample, reset]
  );

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

export function useWorkspaceStore(): WorkspaceStore {
  const store = useContext(StoreContext);
  if (!store) throw new Error('useWorkspaceStore must be used inside <WorkspaceProvider>');
  return store;
}

export function useWorkspace(): Workspace {
  return useWorkspaceStore().workspace;
}

export function useWorkspaceDispatch(): Dispatch<WorkspaceAction> {
  return useWorkspaceStore().dispatch;
}

/** Every plan priced for the current workspace, in plan-set order (memoized). */
export function useComparison(): PlanComparison[] {
  const ws = useWorkspace();
  return useMemo(() => comparePlans(ws), [ws]);
}

/** Every price at both levels with its provenance, for the current workspace (memoized). */
export function usePriceBook(): PriceBook {
  const ws = useWorkspace();
  return useMemo(() => workspacePriceBook(ws), [ws.priceBasis, ws.tax.state, ws.planSet.planYear]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** The assumed prices at the level the user picked (before any plan's network prices). */
export function useResolvedPrices(): PriceAssumptions {
  const book = usePriceBook();
  const level = useWorkspace().priceLevel;
  return useMemo(() => pricesAt(book, level), [book, level]);
}
