'use client';

// The three figures shown per plan everywhere on the page (summary, plan cards), with one short
// definition each. Change the wording here only.

import HelpTip from './ui/HelpTip';

export type FigureKey = 'typical' | 'bad' | 'worst';

export const FIGURE_LABELS: Record<FigureKey, string> = {
  typical: 'Typical year',
  bad: 'Bad year',
  worst: 'Worst case',
};

/** One plain definition per figure. `taxOn`: the figures are after tax savings. */
export function figureHelp(key: FigureKey, taxOn: boolean): string {
  const basis = `Premiums plus your share of the care, minus any employer HSA money${taxOn ? ', after tax savings' : ''}.`;
  switch (key) {
    case 'typical':
      return `The middle of the simulated years: half cost less, half cost more. ${basis}`;
    case 'bad':
      return `A year worse than 9 in 10: only 1 simulated year in 10 costs more. ${basis}`;
    case 'worst':
      return `The most you would pay in a year for covered in-network care: premiums plus the full out-of-pocket maximum, minus employer HSA money${taxOn ? ', after tax savings' : ''}. Out-of-network care and things the plan does not cover are extra.`;
  }
}

/** A figure's label with its definition behind a help button. */
export function FigureLabel({ figure, taxOn, align = 'auto', className = '' }: { figure: FigureKey; taxOn: boolean; align?: 'auto' | 'start' | 'end'; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-0.5 ${className}`}>
      {FIGURE_LABELS[figure]}
      <HelpTip label={FIGURE_LABELS[figure].toLowerCase()} align={align}>
        {figureHelp(figure, taxOn)}
      </HelpTip>
    </span>
  );
}
