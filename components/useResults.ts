'use client';

// One place that turns the simulation into what the results show: the verdict (or the plans whose
// premium is missing), and per plan the three figures used everywhere on the page:
//  - typical year: the median simulated year (`PopulationResult.typicalYear`; `p50` in the detailed estimate);
//  - bad year: the 1-in-10 year (`p90`);
//  - worst case: premiums plus the full in-network out-of-pocket maximum, minus employer HSA money credited.
// Shared by ComparisonSummary, StickyLeader and PhoneAnswer so they never disagree.

import { useMemo } from 'react';
import { hsaChoiceEffects, workspaceHsa } from '@/lib/comparison';
import type { PlanComparison } from '@/lib/comparison';
import { buildPopulationVerdict, buildVerdict, crossoverSentence, crossoversFor } from '@/lib/verdict';
import type { Verdict } from '@/lib/verdict';
import { hsaChangeSentence, missingPremiumNames, verdictHsaFor, verdictPlanExtras } from '@/lib/verdictInputs';
import type { PlanStats } from '@/lib/simulation';
import type { PriceLevel } from '@/lib/schema';
import { useComparison, useWorkspace } from '@/lib/workspaceStore';
import { useSimulation } from './SimulationProvider';

export interface PlanFigures {
  id: string;
  /** Full plan name and the short display name. */
  name: string;
  short: string;
  color: string;
  row: PlanComparison;
  stats: PlanStats;
  typical: number;
  bad: number;
  worst: number;
}

export interface Results {
  /** Plans whose premium for the tier has not been entered (full names). Non-empty: nothing is ranked. */
  missing: string[];
  verdict: Verdict;
  /** Plans with simulated figures, lowest average year first (the verdict's order). */
  plans: PlanFigures[];
  /** "What would change this" sentences: the HSA choice, where other plans come out ahead, other flips. */
  changes: string[];
}

export function useResults(): Results {
  const ws = useWorkspace();
  const comparison = useComparison();
  const { sim, byLevel, level, meta, population } = useSimulation();
  const taxOn = ws.tax.enabled;

  return useMemo<Results>(() => {
    const missing = missingPremiumNames(ws);
    const plans: PlanFigures[] = comparison
      .filter((r) => sim.stats[r.plan.id])
      .map((r) => {
        const id = r.plan.id;
        const s = sim.stats[id];
        const worst = population?.worstCase[id]?.total ?? (taxOn ? r.tax.afterTaxWorstCase : r.result.worstCase);
        return { id, name: r.plan.name, short: meta.name[id] ?? r.plan.name, color: meta.color[id], row: r, stats: s, typical: population?.typicalYear[id] ?? s.p50, bad: s.p90, worst };
      })
      .sort((a, b) => a.stats.mean - b.stats.mean);

    const firstHsa = plans.find((p) => p.row.plan.hsaEligible);
    const hsa = verdictHsaFor(ws, firstHsa?.id ?? null, firstHsa?.row.tax.hsaRate ?? 0);
    const vplans = plans.map((p) => ({
      id: p.id,
      name: p.short,
      hsaEligible: p.row.plan.hsaEligible,
      mean: p.stats.mean,
      p50: p.typical,
      p90: p.bad,
      winShare: p.stats.winShare,
      ...verdictPlanExtras(ws, p.row.plan),
    }));
    const otherLevel: PriceLevel = level === 'typical' ? 'high' : 'typical';
    const verdict = population
      ? buildPopulationVerdict({ runs: sim.runs, plans: vplans, cheapestBySlice: population.cheapestBySlice, hsa, missingPremiums: missing })
      : buildVerdict({
          runs: sim.runs,
          plans: vplans,
          hsa,
          level,
          missingPremiums: missing,
          other: {
            level: otherLevel,
            plans: plans.filter((p) => byLevel[otherLevel].stats[p.id]).map((p) => ({ id: p.id, name: p.short, mean: byLevel[otherLevel].stats[p.id].mean })),
          },
        });

    const changes: string[] = [];
    if (verdict.status === 'ok' && plans.length > 1) {
      const means = Object.fromEntries(plans.map((p) => [p.id, p.stats.mean]));
      const effects = hsaChoiceEffects(ws, means);
      if (effects) {
        const plan = ws.planSet.plans.find((p) => p.id === effects.planId);
        const line = plan
          ? hsaChangeSentence({
              effects,
              means,
              name: (id) => meta.name[id] ?? id,
              employerNominal: workspaceHsa(ws, plan).employerNominal,
              paychecksPerYear: ws.planSet.paychecksPerYear,
            })
          : null;
        if (line) changes.push(line);
      }
      if (population && verdict.leaderId) {
        for (const c of crossoversFor(verdict.leaderId, population.cheapestBySlice).slice(0, 2)) changes.push(crossoverSentence(meta.name[c.planId] ?? c.planId, c));
      }
      // The verdict's own flips, except its HSA one (the sentence above covers the HSA choice).
      for (const f of verdict.flips) if (!/into the HSA/.test(f)) changes.push(f);
      if (verdict.robustness) changes.push(verdict.robustness);
    }
    return { missing, verdict, plans, changes };
  }, [ws, comparison, sim, byLevel, level, meta, population, taxOn]);
}
