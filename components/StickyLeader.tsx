'use client';

// Phones and tablets. Two pieces that keep the answer in reach while the setup fills the screen:
//  - PhoneAnswer: the verdict sentence (or the "add the premium" prompt) above the steps, so a
//    first-time visitor sees the answer without scrolling; the full results stay below the setup.
//  - StickyLeader: a compact bar at the bottom while neither the answer nor the results are on
//    screen, with a jump to the results.
// Both say exactly what the verdict says (same `useResults`), and neither ranks plans while a
// premium, deductible or out-of-pocket maximum is missing. Hidden on wide screens, where the results sit beside the setup.

import { useEffect, useState } from 'react';
import { joinNames } from '@/lib/aboutEstimate';
import { formatCurrency } from '@/lib/format';
import { goToMissingInputs } from './resultsNav';
import { useResults } from './useResults';

/** The bar's first line: who is ahead, worded by how close the plans are. */
function leaderLine(r: ReturnType<typeof useResults>): { title: string; sub: string; color?: string } | null {
  const { verdict, plans } = r;
  const lead = plans.find((p) => p.id === verdict.leaderId);
  if (!lead) return null;
  const next = plans.find((p) => p.id !== lead.id);
  const sub = `about ${formatCurrency(lead.typical)} in a typical year`;
  if (!next) return { title: lead.short, sub, color: lead.color };
  if (verdict.closeness === 'tie') return { title: `${lead.short} and ${next.short} about even`, sub, color: lead.color };
  if (verdict.closeness === 'close') return { title: `${lead.short} slightly ahead`, sub, color: lead.color };
  return { title: `${lead.short} likely costs least`, sub, color: lead.color };
}

export function PhoneAnswer() {
  const results = useResults();
  const { missing, premiumsOnly, prompt, verdict } = results;
  return (
    <section aria-label="The answer so far" className="card mb-4 px-4 py-4 lg:hidden" id="phone-answer" data-testid="phone-answer">
      {missing.length > 0 ? (
        <>
          <p className="font-display text-lg leading-snug text-ink">{prompt}</p>
          <button type="button" className="btn-primary mt-3" onClick={goToMissingInputs}>
            {premiumsOnly ? `Enter the premium${missing.length === 1 ? '' : 's'}` : 'Enter the missing figures'}
          </button>
        </>
      ) : (
        <>
          <p className="font-display text-lg leading-snug text-ink" data-testid="phone-answer-headline">
            {verdict.headline}
          </p>
          <a href="#results" className="mt-2 inline-block text-sm font-medium text-accent-700 underline underline-offset-2">
            See the figures and what would change this
          </a>
        </>
      )}
    </section>
  );
}

export default function StickyLeader() {
  const results = useResults();
  const [answerVisible, setAnswerVisible] = useState(true);

  useEffect(() => {
    const els = ['results', 'phone-answer'].map((id) => document.getElementById(id)).filter((e): e is HTMLElement => !!e);
    if (els.length === 0 || typeof IntersectionObserver === 'undefined') return;
    const seen = new Map<Element, boolean>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) seen.set(e.target, e.isIntersecting);
        setAnswerVisible(Array.from(seen.values()).some(Boolean));
      },
      { rootMargin: '0px 0px -40px 0px' }
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);

  const { missing, premiumsOnly } = results;
  const line = missing.length > 0 ? null : leaderLine(results);
  if (missing.length === 0 && !line) return null;

  return (
    <div
      className={`fixed inset-x-0 bottom-0 z-30 border-t border-line bg-white/95 px-4 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2 shadow-overlay backdrop-blur lg:hidden ${
        answerVisible ? 'pointer-events-none translate-y-full opacity-0' : 'translate-y-0 opacity-100'
      } transition-all duration-200`}
      aria-hidden={answerVisible}
      data-testid="sticky-leader"
    >
      <div className="mx-auto flex max-w-3xl items-center justify-between gap-3">
        {line ? (
          <div className="flex min-w-0 items-center gap-2">
            <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: line.color }} aria-hidden="true" />
            <p className="min-w-0 text-sm leading-tight text-ink">
              <span className="block truncate font-semibold">{line.title}</span>
              <span className="text-xs text-gray-600 tnum">{line.sub}</span>
            </p>
          </div>
        ) : (
          <p className="min-w-0 text-sm leading-tight text-ink">
            <span className="block truncate font-semibold">{premiumsOnly ? 'Premium missing' : 'Figures missing'}</span>
            <span className="block truncate text-xs text-gray-600">Add {premiumsOnly ? 'it' : 'them'} for {joinNames(missing)} to compare</span>
          </p>
        )}
        {line ? (
          <a href="#results" className="btn-primary shrink-0" tabIndex={answerVisible ? -1 : 0}>
            See results
          </a>
        ) : (
          <button type="button" className="btn-primary shrink-0" tabIndex={answerVisible ? -1 : 0} onClick={goToMissingInputs}>
            {premiumsOnly ? 'Add premium' : 'Add figures'}
          </button>
        )}
      </div>
    </div>
  );
}
