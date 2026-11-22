'use client';

// First visit only (the fictional sample is showing and the visitor hasn't dismissed this):
// say what the page is and offer the three ways to start. Returning visitors never see it.

import { useEffect, useState } from 'react';
import { useWorkspaceStore } from '@/lib/workspaceStore';
import { usePlanEditor } from './PlanEditor';

const KEY = 'health-plan-compare.intro-dismissed';

export default function FirstRunIntro() {
  const { source, hydrated } = useWorkspaceStore();
  const { openNewPlan } = usePlanEditor();
  const [dismissed, setDismissed] = useState(true);

  useEffect(() => {
    try {
      setDismissed(window.localStorage.getItem(KEY) === '1');
    } catch {
      setDismissed(false);
    }
  }, []);

  if (!hydrated || source !== 'sample' || dismissed) return null;

  const dismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(KEY, '1');
    } catch {
      // Private mode: it just shows again next time.
    }
  };

  return (
    <section aria-labelledby="intro-title" className="mb-6 rounded-card bg-accent-700 px-5 py-5 text-white sm:px-7 sm:py-6" data-testid="first-run">
      <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0 max-w-prose">
          <h2 id="intro-title" className="font-display text-xl sm:text-2xl">
            These are fictional sample plans. Put yours in to get a real answer.
          </h2>
          <p className="mt-2 text-sm text-accent-100">
            Four steps: your plans, who&rsquo;s covered, what you pay per paycheck, and taxes. No need to describe anyone&rsquo;s health. Everything stays in this browser. Importing each plan&rsquo;s Summary of Benefits and Coverage (SBC) PDF fills in almost everything for you.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="btn bg-white text-accent-800 hover:bg-accent-50"
            onClick={() => document.querySelector<HTMLInputElement>('[data-testid="sbc-file-input"]')?.click()}
          >
            Import plan PDFs
          </button>
          <button type="button" className="btn border border-white/60 text-white hover:bg-white/10" onClick={openNewPlan}>
            Enter a plan by hand
          </button>
          <button type="button" className="btn text-accent-100 underline underline-offset-2 hover:text-white" onClick={dismiss}>
            Keep exploring the sample
          </button>
        </div>
      </div>
    </section>
  );
}
