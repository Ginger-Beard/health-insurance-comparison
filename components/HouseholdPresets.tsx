'use client';

import { useState } from 'react';
import { householdPresets, presetHousehold } from '@/lib/householdPresets';
import { useWorkspaceStore } from '@/lib/workspaceStore';

/** "Load a Sample Scenario": replaces the household (tier + planned care) with a generic preset. */
export default function HouseholdPresets() {
  const { workspace, dispatch } = useWorkspaceStore();
  const [selected, setSelected] = useState('');
  const preset = householdPresets.find((p) => p.id === selected);

  return (
    <div className="mb-5 rounded-control bg-gray-50 p-3">
      <label className="field-label" htmlFor="household-preset">
        Load a sample scenario (replaces everyone&rsquo;s care)
      </label>
      <select
        id="household-preset"
        value={selected}
        onChange={(e) => {
          setSelected(e.target.value);
          const p = householdPresets.find((x) => x.id === e.target.value);
          if (p) dispatch({ type: 'setHousehold', household: presetHousehold(p, workspace.household.people) });
        }}
        className="w-full min-w-0 border px-2 py-2 text-sm"
      >
        <option value="">Choose a scenario…</option>
        {householdPresets.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      {preset && <p className="mt-2 text-xs text-gray-700">{preset.description}</p>}
    </div>
  );
}
