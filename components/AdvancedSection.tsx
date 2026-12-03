'use client';

// "Advanced: describe your care in detail": the detailed estimate's inputs, kept together in one
// collapsed section at the bottom of the setup column. Its first control is the estimate switch.
// Everything inside works as the detailed estimate always has: care patterns, exact visit and
// prescription counts, the odds editor, and assumed prices with the typical/high level and the
// anchor question. Self-contained: nothing outside this section depends on it.

import { useMemo } from 'react';
import { detailedEstimateAvailable, detailedInputs } from '@/lib/estimateMode';
import { hasUsage } from '@/lib/household';
import { workspaceRegion } from '@/lib/priceBasis';
import { allRisks } from '@/lib/riskBlocks';
import type { EstimateMode, Workspace } from '@/lib/schema';
import { useWorkspaceStore } from '@/lib/workspaceStore';
import HouseholdPanel from './HouseholdPanel';
import HouseholdPresets from './HouseholdPresets';
import { networkOverrides } from './NetworkPrices';
import { OddsEditor, oddsSummary } from './OddsSection';
import PricesPanel from './PricesPanel';
import Disclosure from './ui/Disclosure';

const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

const MODE_OPTIONS: { m: EstimateMode; label: string; help: string }[] = [
  { m: 'population', label: 'Survey years (simpler)', help: 'Replays real people’s years from the 2024 survey. No care details needed.' },
  { m: 'detailed', label: 'My care in detail', help: 'Uses the care, odds and prices you describe below.' },
];

export function EstimateModeSwitch() {
  const { workspace, dispatch } = useWorkspaceStore();
  const mode = workspace.estimateMode;
  return (
    <fieldset className="min-w-0" data-testid="estimate-mode">
      <legend className="field-label">Which estimate to show</legend>
      <div className="grid grid-cols-2 rounded-control border border-gray-300 p-0.5" role="radiogroup" aria-label="Which estimate to show">
        {MODE_OPTIONS.map(({ m, label }) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={mode === m}
            onClick={() => dispatch({ type: 'setEstimateMode', mode: m })}
            className={`min-h-[2.5rem] rounded-[6px] px-2 text-sm font-medium ${mode === m ? 'bg-accent-600 text-white' : 'text-gray-700 hover:bg-gray-100'}`}
          >
            {label}
          </button>
        ))}
      </div>
      <p className="mt-1 text-xs text-gray-600">{MODE_OPTIONS.find((o) => o.m === mode)?.help}</p>
    </fieldset>
  );
}

/** Typical or high bills for the detailed estimate (also above the results while it is in use). */
function PriceLevelSwitch() {
  const { workspace, dispatch } = useWorkspaceStore();
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2 text-xs">
      <span className="font-medium text-gray-700">Show</span>
      <div className="inline-flex rounded-control border border-line-strong p-0.5" role="group" aria-label="Price level (detailed estimate)">
        {(['typical', 'high'] as const).map((l) => (
          <button
            key={l}
            type="button"
            aria-pressed={workspace.priceLevel === l}
            onClick={() => dispatch({ type: 'setPriceLevel', level: l })}
            className={`rounded-[0.3rem] px-2.5 py-1 font-medium ${workspace.priceLevel === l ? 'bg-accent-600 text-white' : 'text-gray-700 hover:bg-gray-100'}`}
          >
            {l === 'typical' ? 'Typical bills' : 'High bills'}
          </button>
        ))}
      </div>
    </div>
  );
}

export default function AdvancedSection() {
  const { workspace: ws } = useWorkspaceStore();
  // Hidden while the detailed estimate is unavailable (the default; see lib/estimateMode.ts). The
  // population estimate reads none of these inputs: expected care, Tier 1 and mail order live elsewhere.
  const available = useMemo(() => detailedEstimateAvailable(), []);
  if (!available) return null;
  return <AdvancedInner ws={ws} />;
}

function AdvancedInner({ ws }: { ws: Workspace }) {
  const detailed = ws.estimateMode === 'detailed';
  const people = ws.household.people;
  const held = detailedInputs(ws);

  const patterns = people.reduce((n, p) => n + p.blocks.length, 0);
  const exact = people.filter((p) => hasUsage(p.usage)).length;
  const careSummary = [patterns > 0 ? `${patterns} care pattern${patterns === 1 ? '' : 's'}` : 'no care patterns', ...(exact > 0 ? [`exact counts for ${exact}`] : [])].join(', ') + '.';
  const events = allRisks(ws).length;
  const changed = Object.keys(ws.priceBasis.overrides).length;
  const replaced = Object.keys(networkOverrides(ws.planSet.plans)).length > 0;
  const priceSummary =
    [
      `Survey prices (${workspaceRegion(ws) ?? 'national'}), ${ws.priceLevel} bills`,
      ...(ws.priceBasis.anchorVisit !== undefined ? [`your visit cost ${money(ws.priceBasis.anchorVisit)}`] : []),
      ...(changed > 0 ? [`${changed} price${changed === 1 ? '' : 's'} of your own`] : []),
      ...(replaced ? ['some replaced by network prices'] : []),
    ].join('; ') + '.';

  return (
    <Disclosure
      title="Advanced: describe your care in detail"
      headingLevel={2}
      id="advanced"
      testId="advanced"
      defaultOpen={detailed}
      summary={
        detailed
          ? 'In use: the estimate comes from the care, odds and prices described here.'
          : held.length > 0
            ? `Not in use. Holds ${held.join(', ')}.`
            : 'Not in use. Optional: care patterns, exact counts, odds and prices.'
      }
      hint="The detailed estimate: describe expected care, odds and prices yourself instead of replaying survey years."
    >
      <div>
        <EstimateModeSwitch />
        {!detailed && <p className="note-info mt-3">Nothing below changes the results until you choose “My care in detail”.</p>}
        <div className="-mx-4 mt-3 border-t border-line sm:-mx-6">
          <Disclosure variant="row" title="Each person’s care" summary={careSummary} hint="Care patterns and exact visits and prescriptions, priced in every simulated year." testId="refine-care">
            <HouseholdPresets />
            <HouseholdPanel />
          </Disclosure>
          <Disclosure variant="row" title="What might happen (see and edit the odds)" summary={oddsSummary(people.length, events)} testId="odds-events">
            <OddsEditor />
          </Disclosure>
          <Disclosure variant="row" title="Assumed prices" summary={priceSummary} hint="What care costs before insurance, at a typical or high level. Matters most on high-deductible plans." testId="refine-prices">
            <PriceLevelSwitch />
            <PricesPanel />
          </Disclosure>
        </div>
      </div>
    </Disclosure>
  );
}
