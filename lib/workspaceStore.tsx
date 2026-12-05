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
import { allowedEstimateMode } from './estimateMode';
import { defaultHsaChoice, hsaHolderAge } from './hsa';
import { childrenForTierSwitch, isChild, setExpectingIn, syncPeopleWithStash, withAge } from './household';
import type { PeopleSync } from './household';
import { premiumEnteredFor, validPremium } from './premiums';
import { limitsEnteredRecord, validLimit } from './planInputs';
import { pricesAt, workspacePriceBook } from './priceBasis';
import type { PriceBook } from './priceBasis';
import { blockById } from './riskBlocks';
import { getSampleWorkspace, holdsOnlySamplePlans, SAMPLE_PLAN_SET_NAME } from './sampleData';
import type {
  CoverageTier,
  EstimateMode,
  Household,
  LimitKey,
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
import { LIMIT_KEYS, SCHEMA_VERSION } from './schema';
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
  /** Switch tier. People who no longer fit go to the session stash; a tier that holds them again brings them back. */
  | { type: 'setTier'; tier: CoverageTier }
  /** Number of children (0 only while an adult is expecting). Removed children go to the stash; added ones come from it first. */
  | { type: 'setChildCount'; count: number }
  | { type: 'setHousehold'; household: Household }
  /**
   * Mark one adult as expecting a baby, or nobody (null), in one step: everyone else's flag is
   * cleared, moving it never adds or removes anyone, and clearing it on a children tier with no
   * child listed brings one child back (lib/household.ts `setExpectingIn`).
   */
  | { type: 'setExpecting'; personId: string | null }
  | { type: 'updatePerson'; personId: string; patch: Partial<Pick<Person, 'name' | 'age' | 'riskLevel' | 'blocks' | 'baselineOdds' | 'expectingBaby'>> }
  /** Keep the ages assumed for an older workspace (clears every `ageAssumed` flag). */
  | { type: 'confirmAges' }
  /** Drop every odds override (baseline and care-pattern odds) for everyone. */
  | { type: 'resetOdds' }
  | { type: 'updateUsage'; personId: string; patch: Partial<PersonUsage> }
  // Plans
  | { type: 'setPlanSet'; planSet: PlanSet }
  /**
   * Add a plan. `replaceSample`: when every plan is still a bundled sample plan, the new plan
   * replaces them (the first import or hand-added plan; see `withoutSamplePlans`).
   */
  | { type: 'addPlan'; plan: PlanDoc; replaceSample?: boolean }
  | { type: 'updatePlan'; planId: string; patch: Partial<Omit<PlanDoc, 'id'>> }
  | { type: 'removePlan'; planId: string }
  /**
   * Set a plan's premium or employer HSA money for a tier. A premium typed in (any number of at
   * least 0, including 0) marks the tier's premium as entered; null clears it back to "not entered
   * yet". Negative or non-numeric values are rejected (the workspace is left unchanged).
   */
  | { type: 'setPlanTierValue'; planId: string; field: 'premiumPerPaycheck' | 'employerHSA'; tier: CoverageTier; value: number | null }
  /**
   * Set a plan's deductible or out-of-pocket maximum. Any number of at least 0 (0 included) marks
   * it as entered; null clears it back to "not entered" (stored as 0, never priced).
   */
  | { type: 'setPlanLimit'; planId: string; key: LimitKey; value: number | null }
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

/**
 * A new household. Your HSA choice is kept as it is: 'none', 'minimum' and 'max' resolve per tier
 * (lib/hsa.ts), and a custom amount is only pulled down if it is above the new tier's limit
 * (`clampHsa`). Nothing is set to the legal maximum behind your back.
 */
function withTierChange(ws: Workspace, household: Household): Workspace {
  return { ...ws, household };
}

/** Which tiers' premiums are entered, as a full record (the plan's flags, else premium above 0). */
function enteredRecord(plan: PlanDoc): Record<CoverageTier, boolean> {
  return {
    employee: premiumEnteredFor(plan, 'employee'),
    employeeSpouse: premiumEnteredFor(plan, 'employeeSpouse'),
    employeeChildren: premiumEnteredFor(plan, 'employeeChildren'),
    family: premiumEnteredFor(plan, 'family'),
  };
}

/** A plan patch from the editor: invalid premiums are dropped; tiers whose premium changed count as entered unless the patch says otherwise. */
function patchPlan(p: PlanDoc, patch: Partial<Omit<PlanDoc, 'id'>>): PlanDoc {
  const next: PlanDoc = { ...p, ...patch, id: p.id };
  if (patch.premiumPerPaycheck) {
    const premiums = { ...p.premiumPerPaycheck };
    const entered = { ...enteredRecord(p), ...(patch.premiumEntered ?? {}) };
    for (const t of Object.keys(patch.premiumPerPaycheck) as CoverageTier[]) {
      const v = patch.premiumPerPaycheck[t];
      if (!validPremium(v)) continue;
      if (v !== p.premiumPerPaycheck[t] && patch.premiumEntered?.[t] === undefined) entered[t] = true;
      premiums[t] = v;
    }
    next.premiumPerPaycheck = premiums;
    next.premiumEntered = entered;
  }
  // A deductible or maximum that changed counts as entered unless the patch says otherwise.
  const limits = limitsEnteredRecord(p);
  let limitsChanged = false;
  for (const k of LIMIT_KEYS) {
    const v = patch[k];
    if (v !== undefined && v !== p[k] && patch.limitsEntered?.[k] === undefined && validLimit(v)) {
      limits[k] = true;
      limitsChanged = true;
    }
  }
  if (patch.limitsEntered || limitsChanged) next.limitsEntered = { ...limits, ...(patch.limitsEntered ?? {}) };
  return next;
}

/**
 * The workspace with the sample plans swapped for `plan`: the plan set gets a neutral name if it
 * still has the sample's, and the sample's employer-HSA minimum (a sample figure, not the user's)
 * is cleared when unchanged, with an HSA choice of 'minimum' going back to the default.
 */
function withoutSamplePlans(ws: Workspace, plan: PlanDoc): Workspace {
  const sampleTax = getSampleWorkspace().tax;
  const minUnchanged = JSON.stringify(ws.tax.employerHsaMinPerPaycheck) === JSON.stringify(sampleTax.employerHsaMinPerPaycheck);
  const zero = { employee: 0, employeeSpouse: 0, employeeChildren: 0, family: 0 };
  const tax = minUnchanged
    ? { ...ws.tax, employerHsaMinPerPaycheck: zero, hsaChoice: ws.tax.hsaChoice === 'minimum' ? defaultHsaChoice({ employerHsaMinPerPaycheck: zero }, ws.household.tier) : ws.tax.hsaChoice }
    : ws.tax;
  return {
    ...ws,
    tax,
    planSet: { ...ws.planSet, name: ws.planSet.name === SAMPLE_PLAN_SET_NAME ? 'My plans' : ws.planSet.name, plans: [{ ...plan, id: plan.id || 'plan' }] },
  };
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
  const max = maxOwnHSA(ws.planSet.plans, ws.household.tier, ws.planSet.planYear, hsaHolderAge(ws.household.people));
  return ws.tax.hsaContribution > max ? { ...ws, tax: { ...ws.tax, hsaContribution: max } } : ws;
}

/**
 * What the provider's reducer holds: the workspace document plus the household stash, the people a
 * tier switch or a smaller child count set aside this session, so choosing a tier that holds them
 * again brings back the same people (ids, ages, care, usage). The stash lives only in React state:
 * it is never part of the workspace, so it is not autosaved, exported or validated, and a reload,
 * import, Reset or new household clears it.
 */
export interface StoreState {
  workspace: Workspace;
  stash: Person[];
}

export function storeReducer(state: StoreState, action: WorkspaceAction): StoreState {
  const next = reduceStore(state, action);
  const workspace = clampHsa(next.workspace);
  return workspace === state.workspace && next.stash === state.stash ? state : { workspace, stash: next.stash };
}

/** The workspace reducer without a stash (tests, one-off transformations). */
export function workspaceReducer(ws: Workspace, action: WorkspaceAction): Workspace {
  return storeReducer({ workspace: ws, stash: [] }, action).workspace;
}

function withSync(ws: Workspace, sync: PeopleSync, tier: CoverageTier = ws.household.tier): StoreState {
  return { workspace: withTierChange(ws, { ...ws.household, tier, people: sync.people }), stash: sync.stash };
}

/** Household actions that add or remove people go through the stash; everything else is `reduce`. */
function reduceStore(state: StoreState, action: WorkspaceAction): StoreState {
  const { workspace: ws, stash } = state;
  const people = ws.household.people;
  switch (action.type) {
    case 'replace':
    case 'setHousehold':
      // A new document or household: nobody set aside earlier belongs to it.
      return { workspace: reduce(ws, action), stash: [] };
    case 'setTier':
      return withSync(ws, syncPeopleWithStash(people, action.tier, childrenForTierSwitch(people, stash), stash), action.tier);
    case 'setChildCount':
      return withSync(ws, syncPeopleWithStash(people, ws.household.tier, action.count, stash));
    case 'setExpecting': {
      const sync = setExpectingIn(people, ws.household.tier, action.personId, stash);
      return sync ? withSync(ws, sync) : state;
    }
    case 'updatePerson': {
      const updated = reduce(ws, action);
      // Unticking "expecting" on a children tier with no child listed adds one child back (the
      // tier rule), from the stash first.
      const ps = updated.household.people;
      const sync = syncPeopleWithStash(ps, updated.household.tier, ps.filter(isChild).length, stash);
      return sync.people.length !== ps.length ? withSync(updated, sync) : { workspace: updated, stash };
    }
    default:
      return { workspace: reduce(ws, action), stash };
  }
}

function reduce(ws: Workspace, action: WorkspaceAction): Workspace {
  switch (action.type) {
    case 'replace':
      // While the detailed estimate is unavailable every document opens in the population estimate
      // (its detailed inputs are kept untouched).
      return action.workspace.estimateMode === allowedEstimateMode(action.workspace.estimateMode)
        ? action.workspace
        : { ...action.workspace, estimateMode: allowedEstimateMode(action.workspace.estimateMode) };
    case 'update':
      return action.recipe(ws);

    case 'setTier':
    case 'setChildCount':
    case 'setExpecting':
      // Handled with the stash in `reduceStore`; without one here.
      return reduceStore({ workspace: ws, stash: [] }, action).workspace;
    case 'setHousehold':
      return withTierChange(ws, action.household);
    case 'updatePerson': {
      const { age, ...patch } = action.patch;
      const updated = mapPeople(ws, action.personId, (p) => {
        // A new age is kept to the person's slot (employee/spouse 18+, covered child 0-25); the
        // coarse band follows it and the "assumed" flag is cleared.
        const next = age !== undefined ? withAge({ ...p, ...patch }, age) : { ...p, ...patch };
        // Care patterns that don't apply to the new age band are dropped.
        if (next.ageBand !== p.ageBand) {
          next.blocks = next.blocks.filter((b) => blockById(b.blockId)?.appliesTo.includes(next.ageBand));
        }
        // "Expecting a baby" is kept only as true (absent otherwise), on adults only.
        if (!next.expectingBaby || isChild(next)) delete next.expectingBaby;
        return next;
      });
      // The tier rule (a child back when "expecting" is unticked) is applied in `reduceStore`.
      return updated;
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
      if (action.replaceSample && holdsOnlySamplePlans(ws.planSet)) return withoutSamplePlans(ws, { ...action.plan, premiumEntered: enteredRecord(action.plan) });
      if (ws.planSet.plans.length >= MAX_PLANS) return ws;
      const plan = { ...action.plan, id: uniquePlanId(action.plan.id, ws.planSet.plans), premiumEntered: enteredRecord(action.plan) };
      return { ...ws, planSet: { ...ws.planSet, plans: [...ws.planSet.plans, plan] } };
    }
    case 'updatePlan':
      return mapPlans(ws, action.planId, (p) => patchPlan(p, action.patch));
    case 'removePlan':
      if (ws.planSet.plans.length <= 1) return ws;
      return { ...ws, planSet: { ...ws.planSet, plans: ws.planSet.plans.filter((p) => p.id !== action.planId) } };
    case 'setNetworkPrices':
      return mapPlans(ws, action.planId, (p) => {
        const { networkPrices: _old, ...rest } = p;
        return action.networkPrices ? { ...rest, networkPrices: action.networkPrices } : rest;
      });
    case 'setPlanTierValue': {
      const { field, tier, value } = action;
      if (value === null) {
        if (field !== 'premiumPerPaycheck') return ws;
        return mapPlans(ws, action.planId, (p) => ({
          ...p,
          premiumPerPaycheck: { ...p.premiumPerPaycheck, [tier]: 0 },
          premiumEntered: { ...enteredRecord(p), [tier]: false },
        }));
      }
      if (!validPremium(value)) return ws;
      return mapPlans(ws, action.planId, (p) =>
        field === 'premiumPerPaycheck'
          ? { ...p, premiumPerPaycheck: { ...p.premiumPerPaycheck, [tier]: value }, premiumEntered: { ...enteredRecord(p), [tier]: true } }
          : { ...p, employerHSA: { ...p.employerHSA, [tier]: value } }
      );
    }

    case 'setPlanLimit': {
      const { key, value } = action;
      if (value !== null && !validLimit(value)) return ws;
      return mapPlans(ws, action.planId, (p) => ({ ...p, [key]: value ?? 0, limitsEntered: { ...limitsEnteredRecord(p), [key]: value !== null } }));
    }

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
      return { ...ws, estimateMode: allowedEstimateMode(action.mode) };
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
export type WorkspaceSource = 'sample' | 'browser' | 'local-file' | 'import' | 'yours';

/** `upgraded`: the file was saved by an older version of the app (an older schema version). */
export type ImportResult = { ok: true; warnings: string[]; upgraded: boolean } | { ok: false; problems: string[] };

/** What the first import or hand-added plan took away when it replaced the sample plans (for Undo). */
export interface SampleRemoval {
  plans: PlanDoc[];
  planSetName: string;
  tax: Workspace['tax'];
}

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
  /**
   * Add a plan from the editor. `replaceSample` (an SBC import or "Add a plan", not a duplicate):
   * when every plan is still a bundled sample plan, the new plan replaces them and
   * `sampleRemoval` is set so the page can say so and offer Undo.
   */
  addPlan: (plan: PlanDoc, opts?: { replaceSample?: boolean }) => void;
  /** Set right after the sample plans were replaced; null otherwise. */
  sampleRemoval: SampleRemoval | null;
  /** Put the sample plans back in front of your plans (as many as fit) and restore what was cleared with them. */
  undoSampleRemoval: () => void;
  dismissSampleRemoval: () => void;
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
  // The household stash sits next to the workspace, never inside it (see `StoreState`).
  const [{ workspace }, dispatch] = useReducer(storeReducer, undefined, (): StoreState => ({ workspace: getSampleWorkspace(), stash: [] }));
  const [hydrated, setHydrated] = useState(false);
  const [source, setSource] = useState<WorkspaceSource>('sample');
  const [defaultWorkspace, setDefaultWorkspace] = useState<Workspace>(getSampleWorkspace);
  const [sampleRemoval, setSampleRemoval] = useState<SampleRemoval | null>(null);
  const wsRef = useRef(workspace);
  wsRef.current = workspace;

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
    setSampleRemoval(null);
    const doc = data as { schemaVersion?: unknown; planSet?: { schemaVersion?: unknown } } | null;
    const version = doc?.schemaVersion ?? doc?.planSet?.schemaVersion;
    return { ok: true, warnings: result.warnings, upgraded: typeof version === 'number' && version < SCHEMA_VERSION };
  }, []);

  const loadSample = useCallback(() => {
    dispatch({ type: 'replace', workspace: getSampleWorkspace() });
    setSource('sample');
    setSampleRemoval(null);
  }, []);

  const addPlan = useCallback((plan: PlanDoc, opts?: { replaceSample?: boolean }) => {
    const ws = wsRef.current;
    if (opts?.replaceSample && holdsOnlySamplePlans(ws.planSet)) {
      setSampleRemoval({ plans: ws.planSet.plans, planSetName: ws.planSet.name, tax: ws.tax });
      setSource('yours');
    }
    dispatch({ type: 'addPlan', plan, replaceSample: opts?.replaceSample });
  }, []);

  const removalRef = useRef(sampleRemoval);
  removalRef.current = sampleRemoval;
  const undoSampleRemoval = useCallback(() => {
    const removal = removalRef.current;
    setSampleRemoval(null);
    if (!removal) return;
    dispatch({
      type: 'update',
      recipe: (ws) => {
        const mine = ws.planSet.plans;
        const room = Math.max(0, MAX_PLANS - mine.length);
        const back = removal.plans.filter((p) => !mine.some((m) => m.id === p.id)).slice(0, room);
        return { ...ws, tax: removal.tax, planSet: { ...ws.planSet, name: removal.planSetName, plans: [...back, ...mine] } };
      },
    });
  }, []);
  const dismissSampleRemoval = useCallback(() => setSampleRemoval(null), []);

  const reset = useCallback(() => {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
    setSampleRemoval(null);
    fetchLocalPreset().then((local) => {
      dispatch({ type: 'replace', workspace: local ?? getSampleWorkspace() });
      setSource(local ? 'local-file' : 'sample');
      if (local) setDefaultWorkspace(local);
    });
  }, []);

  const value = useMemo<WorkspaceStore>(
    () => ({ workspace, dispatch, hydrated, source, defaultWorkspace, exportWorkspace, importWorkspace, loadSample, reset, addPlan, sampleRemoval, undoSampleRemoval, dismissSampleRemoval }),
    [workspace, hydrated, source, defaultWorkspace, exportWorkspace, importWorkspace, loadSample, reset, addPlan, sampleRemoval, undoSampleRemoval, dismissSampleRemoval]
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
