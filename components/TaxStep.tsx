'use client';

// Step 4: taxes and HSA, kept visible because pre-tax premiums and HSA money can change which
// plan wins. Compact: income, filing status, state, your HSA contribution and (only when a plan is
// not HSA-eligible) the FSA election; manual rates sit behind a small link.

import { useWorkspace } from '@/lib/workspaceStore';
import { taxData } from '@/lib/tax';
import TaxPanel from './TaxPanel';
import Step from './ui/Step';

const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const filing = { single: 'single', marriedJoint: 'married filing jointly', headOfHousehold: 'head of household' } as const;

export default function TaxStep() {
  const { tax } = useWorkspace();
  const stateName = tax.state ? taxData.states.find((s) => s.code === tax.state)?.name : null;
  const local = (tax.localRate ?? 0) > 0 ? `, ${tax.localRate}% local` : '';
  const status = !tax.enabled
    ? 'Not counting tax savings.'
    : tax.mode === 'estimate'
      ? `${money(tax.income)} income, ${filing[tax.filingStatus]}${stateName ? `, ${stateName}` : ', no state chosen'}${local}.`
      : `${tax.federalRate}% federal, ${tax.stateRate}% state, ${tax.payrollRate}% payroll${local}.`;
  return (
    <Step n={4} title="Taxes and HSA" status={status} id="step-taxes">
      <TaxPanel compact />
    </Step>
  );
}
