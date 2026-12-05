'use client';

import { useEffect, useState } from 'react';
import { profileTableFor } from '@/data/profiles';
import { childCount, coveredAsOf, expecting, MAX_CHILDREN, personAge, tierHasChildren, tierWithChildren } from '@/lib/household';
import { beyondSurveyAge, CARE_HELP, CARE_LABELS } from '@/lib/populationSim';
import { RISK_LEVEL_LABELS, RISK_LEVEL_MULTIPLIER } from '@/lib/riskBlocks';
import { AGE_LIMITS, COVERAGE_TIERS, coverageTierLabels, RISK_LEVELS } from '@/lib/schema';
import type { Person, RiskLevel } from '@/lib/schema';
import { useWorkspaceStore } from '@/lib/workspaceStore';
import Disclosure from './ui/Disclosure';
import Step from './ui/Step';

/**
 * One person's age: a compact whole-number field. A value inside the person's slot limits
 * (employee/spouse 18-120, covered child 0-25) is applied as typed; anything else is pulled into
 * range when the field loses focus.
 */
function AgeField({ person, showExpecting }: { person: Person; showExpecting: boolean }) {
  const { dispatch } = useWorkspaceStore();
  const age = personAge(person);
  const slot = coveredAsOf(person);
  const { min, max } = AGE_LIMITS[slot];
  const [draft, setDraft] = useState(String(age));
  useEffect(() => setDraft(String(age)), [age]);
  const commit = (raw: string, final: boolean) => {
    const n = Number(raw);
    const valid = raw.trim() !== '' && Number.isInteger(n) && n >= min && n <= max;
    if (valid) {
      if (n !== age || person.ageAssumed) dispatch({ type: 'updatePerson', personId: person.id, patch: { age: n } });
    } else if (final) {
      const fixed = raw.trim() === '' || !Number.isFinite(n) ? age : Math.min(max, Math.max(min, Math.round(n)));
      if (fixed !== age || person.ageAssumed) dispatch({ type: 'updatePerson', personId: person.id, patch: { age: fixed } });
      setDraft(String(fixed));
    }
  };
  // One expecting adult at a time, moved in one step (no child is added in between).
  const setExpecting = (on: boolean) => dispatch({ type: 'setExpecting', personId: on ? person.id : null });
  return (
    <div className="min-w-0 rounded-control border border-line px-2 py-1" data-testid={`person-age-${person.id}`}>
    <div className="flex min-w-0 items-center justify-between gap-2">
      <span className="min-w-0 truncate text-sm text-ink" title={person.name}>
        {person.name}
      </span>
      <label className="flex shrink-0 items-center gap-1.5 text-xs text-gray-600">
        Age
        <input
          id={`age-${person.id}`}
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          step={1}
          aria-label={`Age of ${person.name}`}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            commit(e.target.value, false);
          }}
          onBlur={(e) => commit(e.target.value, true)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit((e.target as HTMLInputElement).value, true);
          }}
          onFocus={(e) => e.target.select()}
          className="h-9 w-14 border px-1.5 text-center text-sm tnum"
        />
      </label>
    </div>
    {showExpecting && slot === 'adult' && (
      <label className="flex min-h-[2.25rem] items-center gap-2 text-xs text-gray-700">
        <input type="checkbox" className="h-4 w-4" checked={!!person.expectingBaby} onChange={(e) => setExpecting(e.target.checked)} data-testid={`expecting-${person.id}`} />
        Expecting a baby this plan year
      </label>
    )}
    </div>
  );
}

/** Detailed estimate: what the same control does to the everyday odds. */
const DETAILED_HELP: Record<RiskLevel, string> = {
  light: `Everyday odds × ${RISK_LEVEL_MULTIPLIER.light}.`,
  typical: 'Everyday odds as listed under “What might happen”.',
  heavy: `Everyday odds × ${RISK_LEVEL_MULTIPLIER.heavy}.`,
  veryHeavy: `Everyday odds × ${RISK_LEVEL_MULTIPLIER.veryHeavy}.`,
};

/** One person's expected care: four choices, one control for both estimates. */
function ExpectedCare({ person, detailed }: { person: Person; detailed: boolean }) {
  const { dispatch } = useWorkspaceStore();
  const level = person.riskLevel;
  return (
    <fieldset className="min-w-0" data-testid={`expected-care-${person.id}`}>
      <legend className="mb-1 text-sm font-medium text-ink">{person.name}</legend>
      <div className="grid grid-cols-2 gap-1 rounded-control border border-gray-300 p-0.5 sm:grid-cols-4" role="radiogroup" aria-label={`Expected care for ${person.name}`}>
        {RISK_LEVELS.map((l) => (
          <button
            key={l}
            type="button"
            role="radio"
            aria-checked={level === l}
            onClick={() => dispatch({ type: 'updatePerson', personId: person.id, patch: { riskLevel: l } })}
            className={`min-h-[2.25rem] rounded-[6px] px-2 text-xs font-medium sm:text-sm ${level === l ? 'bg-accent-600 text-white' : 'text-gray-700 hover:bg-gray-100'}`}
          >
            {CARE_LABELS[l]}
          </button>
        ))}
      </div>
      <p className="mt-1 text-xs text-gray-600">{detailed ? `${RISK_LEVEL_LABELS[level]}: ${DETAILED_HELP[level]}` : CARE_HELP[level]}</p>
    </fieldset>
  );
}

/** Step 2: coverage level, how many children, everyone's age, and (optional) expected care. */
export default function CoveragePanel() {
  const { workspace, dispatch } = useWorkspaceStore();
  const { household } = workspace;
  const tier = household.tier;
  const kids = childCount(household);
  // While an adult is expecting, a children tier may list no child yet (the baby is the child).
  const minKids = tierHasChildren(tier) && expecting(household.people) ? 0 : 1;
  const setKids = (n: number) => dispatch({ type: 'setChildCount', count: Math.min(MAX_CHILDREN, Math.max(minKids, Number.isFinite(n) ? n : minKids)) });
  const profiles = profileTableFor(workspace.planSet.planYear);
  const oldest = profiles.ageBands[profiles.ageBands.length - 1];
  const over = household.people.filter((p) => beyondSurveyAge(profiles, personAge(p)));
  const assumed = household.people.some((p) => p.ageAssumed);
  const unusual = household.people.filter((p) => p.riskLevel !== 'typical');
  const detailed = workspace.estimateMode === 'detailed';
  const baby = !detailed && expecting(household.people);
  const nudgeTier = tierWithChildren(tier);

  return (
    <Step n={2} title="Who’s covered" status={`${coverageTierLabels[tier]}${tierHasChildren(tier) && kids > 0 ? `, ${kids} ${kids === 1 ? 'child' : 'children'}` : ''}; ${household.people.length === 1 ? 'age' : 'ages'} ${household.people.map((p) => personAge(p)).join(', ')}${baby ? '; expecting a baby' : ''}.`} id="step-coverage">
      <div className="grid grid-cols-2 gap-2" role="group" aria-label="Coverage level">
        {COVERAGE_TIERS.map((t) => (
          <button
            key={t}
            type="button"
            aria-pressed={tier === t}
            onClick={() => dispatch({ type: 'setTier', tier: t })}
            className={`min-h-[2.75rem] rounded-control border px-3 py-2 text-sm font-medium transition-colors ${
              tier === t ? 'border-accent-600 bg-accent-600 text-white' : 'border-gray-300 bg-white text-gray-700 hover:border-accent-400 hover:bg-accent-50'
            }`}
          >
            {coverageTierLabels[t]}
          </button>
        ))}
      </div>
      {tierHasChildren(tier) && (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
          <label htmlFor="children-count" className="text-sm font-medium text-gray-700">
            Number of children
          </label>
          <div className="flex items-center">
            <button type="button" className="btn-quiet btn-sm h-10 w-10 rounded-r-none px-0" aria-label="One fewer child" onClick={() => setKids(kids - 1)} disabled={kids <= minKids}>
              −
            </button>
            <input
              id="children-count"
              type="number"
              min={minKids}
              max={MAX_CHILDREN}
              value={kids}
              onChange={(e) => setKids(parseInt(e.target.value))}
              onFocus={(e) => e.target.select()}
              className="h-10 w-14 rounded-none border border-x-0 px-2 text-center text-sm tnum"
            />
            <button type="button" className="btn-quiet btn-sm h-10 w-10 rounded-l-none px-0" aria-label="One more child" onClick={() => setKids(kids + 1)} disabled={kids >= MAX_CHILDREN}>
              +
            </button>
          </div>
          {minKids === 0 && (
            <span className="text-xs text-gray-600" data-testid="children-without-baby">
              Not counting the baby{kids === 0 ? ': 0 if this is your first' : ''}.
            </span>
          )}
        </div>
      )}
      <div className="mt-3 grid min-w-0 grid-cols-1 gap-2 min-[400px]:grid-cols-2" role="group" aria-label="Ages" data-testid="person-ages">
        {household.people.map((p) => (
          <AgeField key={p.id} person={p} showExpecting={!detailed} />
        ))}
      </div>
      {baby && !tierHasChildren(tier) && (
        <div className="note-info mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" data-testid="baby-tier-nudge">
          <span>
            Adding the baby usually moves you to {coverageTierLabels[nudgeTier]}. Until you switch, the estimate leaves the baby out.
          </span>
          <button type="button" className="btn-secondary btn-sm" onClick={() => dispatch({ type: 'setTier', tier: nudgeTier })}>
            Switch
          </button>
        </div>
      )}
      {baby && tierHasChildren(tier) && (
        <p className="mt-1 text-xs text-gray-600" data-testid="baby-included">
          The baby is counted as a covered person from birth, with their own care in the estimate.
        </p>
      )}
      {tierHasChildren(tier) && <p className="mt-1 text-xs text-gray-600">A child can stay on a parent’s plan until 26: enter an adult child as a child, with their real age.</p>}
      {over.length > 0 && (
        <p className="note-info mt-2 text-xs" data-testid="age-65-note">
          The estimate covers people under 65 with employer coverage, so for {over.map((p) => p.name).join(' and ')} it uses the {oldest.label} group.
        </p>
      )}
      {assumed && (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-700" data-testid="ages-assumed">
          <span>This workspace had no ages, so typical ones are filled in. Add ages for a closer estimate: spending rises with age.</span>
          <button type="button" className="btn-quiet btn-sm" onClick={() => dispatch({ type: 'confirmAges' })}>
            Keep these ages
          </button>
        </div>
      )}
      <div className="-mx-1 mt-3 border-t border-line pt-1">
        <Disclosure
          variant="inline"
          headingLevel={3}
          title="Does anyone expect more or less care than most people their age? (optional)"
          summary={
            unusual.length === 0
              ? 'Everyone: about the same as most people their age.'
              : unusual.map((p) => `${p.name}: ${CARE_LABELS[p.riskLevel].toLowerCase()}`).join('; ') + '.'
          }
          testId="expected-care"
        >
          <p className="mb-3 text-xs text-gray-600">
            {detailed
              ? 'In the detailed estimate this scales each person’s everyday odds.'
              : 'This narrows the survey years drawn for that person to people of the same age with lighter or heavier spending. Describe how much care, never a condition.'}
          </p>
          <div className="space-y-3">
            {household.people.map((p) => (
              <ExpectedCare key={p.id} person={p} detailed={detailed} />
            ))}
          </div>
        </Disclosure>
      </div>
    </Step>
  );
}
