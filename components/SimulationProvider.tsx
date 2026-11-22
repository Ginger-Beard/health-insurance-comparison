'use client';

// Runs the Monte Carlo simulation once per workspace change and shares it with every part of the
// page that leads with simulated figures (verdict, summary, odds charts, plan cards, phone bar).
// The simulation reads a deferred copy of the workspace, so typing stays responsive and `stale`
// says when the figures on screen are a step behind the inputs.
//
// Population estimate (the default): one run of lib/populationSim.ts, which replays survey years;
// `population` holds its extra outputs (cheapest plan by slice, example years) and both levels
// point at the same run (there is no typical/high switch in this estimate).
//
// Detailed estimate: it runs at both price levels (typical and high bills) with the same seed. The
// random generator is consumed only by the risk rolls, never by prices, so both runs see exactly
// the same simulated years and differ only in what the care costs. `sim` is the level the user
// picked; the verdict also reads the other level for its robustness sentence.

import { createContext, useContext, useDeferredValue, useMemo } from 'react';
import type { ReactNode } from 'react';
import { calcOptionsFor } from '@/lib/comparison';
import { pricesAt, workspacePriceBook } from '@/lib/priceBasis';
import type { PriceLevel } from '@/lib/schema';
import { planColor, shortPlanNames } from '@/lib/planDisplay';
import { allRisks, effectivePeople } from '@/lib/riskBlocks';
import { simulateWorkspacePopulation } from '@/lib/populationSim';
import type { PopulationResult } from '@/lib/populationSim';
import type { EstimateMode } from '@/lib/schema';
import { simulate } from '@/lib/simulation';
import type { SimulationResult } from '@/lib/simulation';
import { useWorkspace } from '@/lib/workspaceStore';

export interface PlanMeta {
  /** Plan ids in plan-set order. */
  ids: string[];
  /** Chart colour by plan id (by position in the plan set). */
  color: Record<string, string>;
  /** Short label by plan id ("Copay EPO"). */
  name: Record<string, string>;
}

interface SimulationState {
  /** The simulation at the price level the user picked. */
  sim: SimulationResult;
  /** Both levels, priced on the same simulated years. */
  byLevel: Record<PriceLevel, SimulationResult>;
  /** The level `sim` is at (of the deferred workspace). */
  level: PriceLevel;
  meta: PlanMeta;
  /** True while the figures shown are from the previous inputs. */
  stale: boolean;
  /** The estimate the figures come from (of the deferred workspace). */
  mode: EstimateMode;
  /** Population estimate only: its extra outputs; null in the detailed estimate. */
  population: PopulationResult | null;
}

const SimulationContext = createContext<SimulationState | null>(null);

export function SimulationProvider({ children }: { children: ReactNode }) {
  const live = useWorkspace();
  const ws = useDeferredValue(live);
  const mode = ws.estimateMode;
  const population = useMemo(
    () => (mode === 'population' ? simulateWorkspacePopulation(ws) : null),
    [mode, ws.household, ws.planSet, ws.options, ws.tax] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const detailed = useMemo(() => {
    if (mode !== 'detailed') return null;
    const people = effectivePeople(ws.household);
    const events = allRisks({ household: ws.household, risks: ws.risks });
    const book = workspacePriceBook(ws);
    const run = (level: PriceLevel) =>
      simulate(ws.planSet.plans, people, events, pricesAt(book, level), calcOptionsFor(ws), ws.tax, undefined, undefined, undefined, ws.planSet.planYear);
    return { typical: run('typical'), high: run('high') };
    // The level choice does not change either run.
  }, [mode, ws.household, ws.risks, ws.planSet, ws.options, ws.tax, ws.priceBasis]); // eslint-disable-line react-hooks/exhaustive-deps
  const byLevel = useMemo<Record<PriceLevel, SimulationResult>>(
    () => (population ? { typical: population, high: population } : detailed!),
    [population, detailed]
  );
  const level: PriceLevel = population ? 'typical' : ws.priceLevel;
  const sim = byLevel[level];
  const meta = useMemo<PlanMeta>(() => {
    const plans = ws.planSet.plans;
    return {
      ids: plans.map((p) => p.id),
      color: Object.fromEntries(plans.map((p, i) => [p.id, planColor(i)])),
      name: shortPlanNames(plans),
    };
  }, [ws.planSet.plans]);
  const value = useMemo(() => ({ sim, byLevel, level, meta, stale: ws !== live, mode, population }), [sim, byLevel, level, meta, ws, live, mode, population]);
  return <SimulationContext.Provider value={value}>{children}</SimulationContext.Provider>;
}

export function useSimulation(): SimulationState {
  const v = useContext(SimulationContext);
  if (!v) throw new Error('useSimulation must be used inside <SimulationProvider>');
  return v;
}
