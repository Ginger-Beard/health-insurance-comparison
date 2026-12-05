'use client';

// Person pills plus the planned-care inputs for the selected person.

import { useState } from 'react';
import { hasUsage } from '@/lib/household';
import { blocksForAge, describeUsage, MAX_RATE_PER_YEAR, personEvents, toggleBlockSelection } from '@/lib/riskBlocks';
import { serviceSummary } from '@/lib/planDisplay';
import type { NumericUsageKey, Person, PersonUsage, PlanDoc, ServiceKey } from '@/lib/schema';
import { useWorkspaceStore } from '@/lib/workspaceStore';
import CheckboxField from './ui/CheckboxField';
import Disclosure from './ui/Disclosure';
import NumberField from './ui/NumberField';
import OddsInput from './ui/OddsInput';

interface FieldSpec {
  field: NumericUsageKey;
  label: string;
  lead: string;
  service?: ServiceKey;
  min?: number;
}

const groups: { title: string; fields: FieldSpec[] }[] = [
  {
    title: 'Doctor visits',
    fields: [
      { field: 'pcpVisits', label: 'Primary care visits', lead: 'Sick visits and follow-ups with a regular doctor or pediatrician.', service: 'pcp' },
      { field: 'specialistVisits', label: 'Specialist visits', lead: 'Visits to a specialist (cardiologist, dermatologist, etc.).', service: 'specialist' },
      { field: 'telehealthVisits', label: 'Telehealth visits', lead: 'Virtual visits through the plan’s telehealth service.', service: 'telehealth' },
      { field: 'mentalHealthVisits', label: 'Mental health visits', lead: 'Outpatient therapy or psychiatry visits.', service: 'mentalHealth' },
      { field: 'physicalTherapyVisits', label: 'Physical therapy visits', lead: 'Outpatient physical therapy sessions.', service: 'physicalTherapy' },
      { field: 'chiroAcupunctureVisits', label: 'Chiropractic / acupuncture visits', lead: 'Chiropractic or acupuncture sessions.', service: 'chiroAcupuncture' },
    ],
  },
  {
    title: 'Urgent and emergency',
    fields: [
      { field: 'urgentCareVisits', label: 'Urgent care visits', lead: 'Walk-in urgent care center visits.', service: 'urgentCare' },
      { field: 'emergencyRoomVisits', label: 'Emergency room visits', lead: 'Emergency room visits that do not end in an admission.', service: 'emergencyRoom' },
    ],
  },
  {
    title: 'Hospital and surgery',
    fields: [
      { field: 'hospitalStays', label: 'Hospital stays', lead: 'Inpatient admissions.', service: 'inpatient' },
      { field: 'hospitalDaysPerStay', label: 'Days per stay', lead: 'Average number of nights in the hospital per stay.', min: 1 },
      { field: 'outpatientSurgeries', label: 'Outpatient surgeries', lead: 'Same-day procedures.', service: 'outpatientSurgery' },
    ],
  },
  {
    title: 'Tests',
    fields: [
      { field: 'labXrayCount', label: 'Lab tests and X-rays', lead: 'Separate lab draws or X-rays (not preventive screenings).', service: 'labXray' },
      { field: 'echoCount', label: 'Echocardiograms / ultrasounds', lead: 'Diagnostic test, not MRI/CT-type imaging.', service: 'echo' },
      { field: 'imagingCount', label: 'MRI / CT scans', lead: 'Advanced imaging.', service: 'imaging' },
    ],
  },
  {
    title: 'Prescriptions (fills per month)',
    fields: [
      { field: 'genericRxPerMonth', label: 'Generic', lead: 'Generic drug fills per month.', service: 'rxGeneric' },
      { field: 'preferredRxPerMonth', label: 'Preferred brand', lead: 'Preferred (formulary) brand fills per month.', service: 'rxPreferred' },
      { field: 'nonPreferredRxPerMonth', label: 'Non-preferred brand', lead: 'Non-preferred brand fills per month.', service: 'rxNonPreferred' },
      { field: 'specialtyRxPerMonth', label: 'Specialty', lead: 'Specialty drug fills per month.', service: 'rxSpecialty' },
    ],
  },
];

function tooltipFor(spec: FieldSpec, plans: readonly PlanDoc[]): string {
  return spec.service ? `${spec.lead} ${serviceSummary(plans, spec.service)}` : spec.lead;
}

type PersonPatch = Partial<Pick<Person, 'name' | 'age' | 'riskLevel' | 'blocks' | 'baselineOdds'>>;

/** The care-pattern checkboxes for one person (age group and expected care live in the coverage step). */
function PersonSetup({ person }: { person: Person }) {
  const { dispatch } = useWorkspaceStore();
  const patch = (p: PersonPatch) => dispatch({ type: 'updatePerson', personId: person.id, patch: p });
  const available = blocksForAge(person.ageBand);
  const events = personEvents(person);

  const toggle = (blockId: string, on: boolean) =>
    patch({ blocks: toggleBlockSelection(person.blocks, blockId, on) }); // ticking one unticks a block it cannot go with
  const setOdds = (blockId: string, key: string, value: number) =>
    patch({ blocks: person.blocks.map((b) => (b.blockId === blockId ? { ...b, odds: { ...b.odds, [key]: value } } : b)) });

  return (
    <div className="min-w-0 space-y-5">
      <fieldset className="min-w-0">
        <legend className="text-sm font-semibold text-ink">Care patterns</legend>
        <p className="mb-2 text-xs text-gray-600">Tick what fits. Describe the care, not the condition; nothing you enter leaves this browser.</p>
        <ul className="grid min-w-0 gap-x-4 gap-y-2.5">
          {available.map((block) => {
            const selected = person.blocks.find((b) => b.blockId === block.id);
            const planned = describeUsage(block.planned ?? {});
            return (
              <li key={block.id} className="min-w-0">
                <CheckboxField label={block.label} description={block.description} checked={!!selected} onChange={(on) => toggle(block.id, on)} />
                {selected && (planned || events.some((e) => e.blockId === block.id)) && (
                  <div className="ml-7 mt-1 space-y-1 border-l-2 border-accent-200 pl-3">
                    {planned && <p className="text-xs text-accent-800">adds: {planned} every year</p>}
                    {events
                      .filter((e) => e.blockId === block.id)
                      .map((e) => (
                        <div key={e.key} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-700">
                          <span className="min-w-0">{e.event.label}:</span>
                          <OddsInput
                            value={e.event.value}
                            step={e.event.kind === 'chance' ? '1' : '0.1'}
                            max={e.event.kind === 'chance' ? 100 : MAX_RATE_PER_YEAR}
                            label={`${e.event.label} odds`}
                            onChange={(v) => setOdds(block.id, e.key, v)}
                          />
                          <span className="text-gray-600">{e.event.kind === 'chance' ? '% chance this year' : 'times a year'}</span>
                        </div>
                      ))}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </fieldset>
    </div>
  );
}

/** Exact counts for one person: optional, collapsed, still priced whenever they hold values. */
function ExactCare({ person, plans }: { person: Person; plans: readonly PlanDoc[] }) {
  const { dispatch } = useWorkspaceStore();
  const update = (patch: Partial<PersonUsage>) => dispatch({ type: 'updateUsage', personId: person.id, patch });
  const held = [describeUsage(person.usage), person.usage.pregnancy ? 'pregnancy this year' : ''].filter(Boolean).join(', ');
  return (
    <div className="mt-4 border-t border-line pt-1">
      <Disclosure
        variant="inline"
        headingLevel={4}
        title="Enter exact visits and prescriptions (optional)"
        summary={held ? `Holds: ${held}.` : undefined}
        testId={`exact-care-${person.id}`}
      >
        <p className="note-info mb-4">
          Only if you know them. These are added to every simulated year on top of the care patterns. Preventive care (check-ups, well-child visits, screenings, vaccines) is usually free in-network, so leave it out.
        </p>
        <div className="min-w-0 space-y-5">
          {groups.map((g) => (
            <fieldset key={g.title} className="min-w-0">
              <legend className="mb-2 text-sm font-semibold text-ink">{g.title}</legend>
              <div className="grid grid-cols-2 gap-3">
                {g.fields
                  .filter((f) => f.field !== 'hospitalDaysPerStay' || person.usage.hospitalStays > 0)
                  .map((f) => (
                    <NumberField key={f.field} label={f.label} tooltip={tooltipFor(f, plans)} min={f.min ?? 0} value={person.usage[f.field]} onChange={(v) => update({ [f.field]: v })} />
                  ))}
              </div>
            </fieldset>
          ))}
          <CheckboxField
            label="Pregnancy / childbirth this year"
            tooltip="Adds a rough bundle for this person: one prenatal office copay, 10 labs/ultrasounds and a 2-day hospital delivery. The delivery price is editable under Assumed prices."
            checked={person.usage.pregnancy}
            onChange={(v) => update({ pregnancy: v })}
          />
        </div>
      </Disclosure>
    </div>
  );
}

export default function HouseholdPanel() {
  const { workspace } = useWorkspaceStore();
  const { people } = workspace.household;
  const plans = workspace.planSet.plans;
  const [activeId, setActiveId] = useState<string | null>(null);
  const person = people.find((p) => p.id === activeId) ?? people[0];
  if (!person) return null;

  return (
    <div className="min-w-0">
      <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Choose a person">
        {people.map((p) => {
          const active = p.id === person.id;
          const extra = p.blocks.length + (hasUsage(p.usage) ? 1 : 0);
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => setActiveId(p.id)}
              aria-pressed={active}
              className={`relative min-h-[2.5rem] rounded-full border px-4 text-sm font-medium transition-colors ${
                active ? 'border-accent-600 bg-accent-600 text-white' : 'border-gray-300 bg-white text-gray-700 hover:border-accent-400'
              }`}
            >
              {p.name}
              {extra > 0 && <span aria-hidden="true" className={`ml-1.5 inline-block h-1.5 w-1.5 rounded-full align-middle ${active ? 'bg-white' : 'bg-accent-500'}`} />}
            </button>
          );
        })}
      </div>

      <PersonSetup person={person} />
      <ExactCare key={person.id} person={person} plans={plans} />
    </div>
  );
}
