'use client';

import { coverageTierLabels } from '@/lib/schema';
import { planColor } from '@/lib/planDisplay';
import { holdsOnlySamplePlans } from '@/lib/sampleData';
import { MAX_PLANS } from '@/lib/validate';
import { useWorkspaceStore } from '@/lib/workspaceStore';
import { NumInput } from './CostShareInput';
import { usePlanEditor } from './PlanEditor';
import SbcImportButton from './SbcImportButton';
import { ImportedLookupOffer } from './NetworkPrices';
import Step from './ui/Step';

const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

/** Step 1: the plans being compared, with import / add / edit / duplicate / remove. */
export default function PlanSetPanel() {
  const { workspace, dispatch, sampleRemoval, undoSampleRemoval, dismissSampleRemoval } = useWorkspaceStore();
  const { openNewPlan, openEditPlan, openPlanEditor } = usePlanEditor();
  const { planSet } = workspace;
  const tier = workspace.household.tier;
  const family = tier !== 'employee';
  const canRemove = planSet.plans.length > 1;
  const canAdd = planSet.plans.length < MAX_PLANS;
  const n = planSet.plans.length;

  const setSet = (patch: Partial<typeof planSet>) => dispatch({ type: 'setPlanSet', planSet: { ...planSet, ...patch } });

  const duplicate = (planId: string) => {
    const plan = planSet.plans.find((p) => p.id === planId);
    if (!plan) return;
    const copy = JSON.parse(JSON.stringify(plan));
    copy.name = `${plan.name} (copy)`;
    copy.id = '';
    openPlanEditor(copy, { mode: 'new' });
  };

  const remove = (planId: string, name: string) => {
    if (!canRemove) return;
    if (window.confirm(`Remove "${name}" from the comparison?`)) dispatch({ type: 'removePlan', planId });
  };

  return (
    <Step n={1} title="Your plans" status={`${n} plan${n === 1 ? '' : 's'} to compare${n < 2 ? '. Add at least one more.' : '.'}${holdsOnlySamplePlans(planSet) ? ' Your first plan replaces the sample plans.' : ''}`} id="step-plans">
      <ul className="-mx-1 mb-4 divide-y divide-line min-w-0">
        {planSet.plans.map((plan, i) => (
          <li key={plan.id} className="flex min-w-0 gap-3 px-1 py-2.5">
            <span className="mt-1.5 h-3 w-3 shrink-0 rounded-full" style={{ background: planColor(i) }} aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-baseline justify-between gap-2">
                <span className="min-w-0 break-words text-sm font-semibold text-ink">{plan.name}</span>
                <span className="shrink-0 rounded bg-gray-100 px-1.5 py-0.5 text-[11px] font-medium text-gray-700">{plan.type}</span>
              </div>
              <p className="mt-0.5 text-xs text-gray-600">
                {money(family ? plan.deductibleFamily : plan.deductibleIndividual)} deductible, {money(family ? plan.oopMaxFamily : plan.oopMaxIndividual)} out-of-pocket max
                <span className="sr-only"> ({coverageTierLabels[tier]})</span>
              </p>
              <div className="-ml-2 mt-1 flex flex-wrap gap-x-1">
                <button type="button" className="btn-quiet btn-sm border-transparent" onClick={() => openEditPlan(plan.id)} aria-label={`Edit ${plan.name}`}>
                  Edit
                </button>
                <button type="button" className="btn-quiet btn-sm border-transparent" onClick={() => duplicate(plan.id)} disabled={!canAdd} aria-label={`Duplicate ${plan.name}`}>
                  Duplicate
                </button>
                <button type="button" className="btn-danger-quiet btn-sm" onClick={() => remove(plan.id, plan.name)} disabled={!canRemove} aria-label={`Remove ${plan.name}`}>
                  Remove
                </button>
              </div>
            </div>
          </li>
        ))}
      </ul>

      {sampleRemoval && (
        <p className="note-info mb-4 flex flex-wrap items-center gap-x-3 gap-y-1" role="status" data-testid="sample-removed">
          <span>Sample plans removed, so only your plans are compared.</span>
          <button type="button" className="font-medium text-accent-700 underline underline-offset-2" onClick={undoSampleRemoval}>
            Undo
          </button>
          <button type="button" className="text-xs text-gray-600 underline underline-offset-2" onClick={dismissSampleRemoval}>
            Dismiss
          </button>
        </p>
      )}

      <div className="flex flex-wrap items-start gap-2">
        <SbcImportButton disabled={!canAdd} />
        <button type="button" onClick={openNewPlan} disabled={!canAdd} className="btn-secondary">
          Add a plan
        </button>
      </div>
      <p className="mt-2 text-xs text-gray-600">Choose one or several SBC PDFs at once. They are read in your browser and never uploaded.</p>
      {!canAdd && <p className="mt-2 text-xs text-gray-600">You can compare up to {MAX_PLANS} plans. Remove one to add another.</p>}
      <ImportedLookupOffer />

      <div className="mt-4 grid min-w-0 grid-cols-[minmax(0,1fr)_6.5rem] gap-3 border-t border-line pt-4">
        <div className="min-w-0">
          <label htmlFor="planset-name" className="field-label">
            Plan set name (e.g. your employer)
          </label>
          <input
            id="planset-name"
            type="text"
            value={planSet.name}
            onChange={(e) => setSet({ name: e.target.value })}
            className="w-full min-w-0 border px-2.5 py-2 text-sm"
          />
        </div>
        <NumInput label="Plan year" value={planSet.planYear} step="1" onChange={(v) => setSet({ planYear: Math.round(v) })} />
      </div>
    </Step>
  );
}
