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
