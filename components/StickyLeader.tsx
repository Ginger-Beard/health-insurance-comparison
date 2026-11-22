'use client';

// Phones and tablets: while the results are off screen (you are working through the setup), a
// compact bar at the bottom shows the current leader and jumps to the results. Hidden as soon as
// any part of the results is visible, and on wide screens where results sit beside the setup.

import { useEffect, useState } from 'react';
import { formatCurrency } from '@/lib/format';
import { useSimulation } from './SimulationProvider';

export default function StickyLeader() {
  const { sim, meta } = useSimulation();
  const [resultsVisible, setResultsVisible] = useState(true);

  useEffect(() => {
    const el = document.getElementById('results');
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => setResultsVisible(entries.some((e) => e.isIntersecting)), { rootMargin: '0px 0px -40px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const ids = meta.ids.filter((id) => sim.stats[id]);
  if (ids.length === 0) return null;
  const lead = [...ids].sort((a, b) => sim.stats[a].mean - sim.stats[b].mean)[0];

  return (
    <div
      className={`fixed inset-x-0 bottom-0 z-30 border-t border-line bg-white/95 px-4 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2 shadow-overlay backdrop-blur lg:hidden ${
        resultsVisible ? 'pointer-events-none translate-y-full opacity-0' : 'translate-y-0 opacity-100'
      } transition-all duration-200`}
      aria-hidden={resultsVisible}
      data-testid="sticky-leader"
    >
      <div className="mx-auto flex max-w-3xl items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: meta.color[lead] }} aria-hidden="true" />
          <p className="min-w-0 text-sm leading-tight text-ink">
            <span className="block truncate font-semibold">{ids.length > 1 ? `${meta.name[lead]} costs least` : meta.name[lead]}</span>
            <span className="text-xs text-gray-600 tnum">about {formatCurrency(sim.stats[lead].mean)} in an average year</span>
          </p>
        </div>
        <a href="#results" className="btn-primary shrink-0" tabIndex={resultsVisible ? -1 : 0}>
          See results
        </a>
      </div>
    </div>
  );
}
