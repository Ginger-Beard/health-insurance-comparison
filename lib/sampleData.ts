// The bundled, fictional sample workspace ("Sample Employer 2027").

import raw from '../data/sample-workspace.json';
import type { Workspace } from './schema';
import { validateWorkspace } from './validate';

function load(): Workspace {
  const res = validateWorkspace(raw);
  if (!res.ok) {
    throw new Error(`data/sample-workspace.json is invalid:\n${res.problems.join('\n')}`);
  }
  return res.workspace;
}

const sample: Workspace = load();

/** A fresh deep copy of the sample workspace (safe to mutate). */
export function getSampleWorkspace(): Workspace {
  return JSON.parse(JSON.stringify(sample)) as Workspace;
}

/**
 * Whether a plan is one of the bundled sample plans, unchanged in identity: same id and same name
 * as in the sample. A sample plan the user renamed counts as theirs. Used to replace the sample
 * on the first import or hand-added plan.
 */
export function isSamplePlan(plan: { id: string; name: string }): boolean {
  return sample.planSet.plans.some((p) => p.id === plan.id && p.name === plan.name);
}

/** True when every plan in the set is a bundled sample plan (and there is at least one). */
export function holdsOnlySamplePlans(planSet: { plans: readonly { id: string; name: string }[] }): boolean {
  return planSet.plans.length > 0 && planSet.plans.every(isSamplePlan);
}

/** The sample plan set's name (a workspace still carrying it gets a neutral name once the sample plans go). */
export const SAMPLE_PLAN_SET_NAME = sample.planSet.name;
