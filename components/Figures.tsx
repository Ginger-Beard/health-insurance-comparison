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

/**
 * One plain definition per figure. `taxOn`: the figures are after tax savings. `hsaPlan`: an HSA
 * plan is compared (the basis then says your own HSA money is not counted as a cost).
 */
export function figureHelp(key: FigureKey, taxOn: boolean, hsaPlan = false): string {
  const own = hsaPlan ? " This is your cost, not cash out of pocket: money you put in your own HSA stays yours and isn't counted." : '';
  const basis = `Premiums plus your share of the care, minus any employer HSA money${taxOn ? ', after tax savings' : ''}.${own}`;
  switch (key) {
    case 'typical':
      return `The middle of the simulated years: half cost less, half cost more. ${basis}`;
    case 'bad':
      return `A year worse than 9 in 10: only 1 simulated year in 10 costs more. ${basis}`;
    case 'worst':
      return `The plan's contractual limit for covered in-network care: premiums plus the plan's out-of-pocket maximum (at most the federal limit, and no more than your household can reach), minus employer HSA money${taxOn ? ', after tax savings' : ''}. Uncovered and out-of-network care are extra.`;
  }
}

/** A figure's label with its definition behind a help button. */
export function FigureLabel({ figure, taxOn, align = 'auto', className = '', hsaPlan = false }: { figure: FigureKey; taxOn: boolean; align?: 'auto' | 'start' | 'end'; className?: string; hsaPlan?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-0.5 ${className}`}>
      {FIGURE_LABELS[figure]}
      <HelpTip label={FIGURE_LABELS[figure].toLowerCase()} align={align}>
        {figureHelp(figure, taxOn, hsaPlan)}
      </HelpTip>
    </span>
  );
}
