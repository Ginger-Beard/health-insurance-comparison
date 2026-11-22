'use client';

// Collapsible section with a one-line summary of its current state. The whole header row is the
// toggle button (a large touch target); its accessible name is the title followed by the summary.
// Content is only rendered while open.

import { useId, useState } from 'react';
import type { ReactNode } from 'react';
import Chevron from './Chevron';

export default function Disclosure({
  title,
  summary,
  hint,
  children,
  defaultOpen = false,
  headingLevel = 3,
  id,
  variant = 'card',
  testId,
}: {
  title: string;
  /** One line describing the current state, shown under the title while collapsed and open. */
  summary?: ReactNode;
  /** Optional second line: why this section matters. */
  hint?: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  headingLevel?: 2 | 3 | 4;
  id?: string;
  /** 'card': its own bordered card. 'row': a divided row inside a card. 'inline': quiet, for nested detail. */
  variant?: 'card' | 'row' | 'inline';
  testId?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const panel = useId();
  const titleId = useId();
  const H = `h${headingLevel}` as 'h2' | 'h3' | 'h4';
  const outer =
    variant === 'card' ? 'card scroll-mt-20' : variant === 'row' ? 'border-t border-line first:border-t-0 min-w-0 scroll-mt-20' : 'min-w-0';
  const pad = variant === 'inline' ? 'px-0 py-2' : variant === 'row' ? 'px-4 py-3 sm:px-5' : 'px-4 py-4 sm:px-6';
  const titleClass =
    variant === 'card' ? 'text-lg font-semibold text-ink' : variant === 'row' ? 'text-base font-semibold text-ink' : 'text-sm font-medium text-accent-700';
  return (
    <section id={id} className={outer} data-testid={testId}>
      <H className="m-0" aria-labelledby={titleId}>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panel}
          onClick={() => setOpen(!open)}
          className={`flex w-full min-w-0 items-start justify-between gap-3 text-left hover:bg-gray-50 ${variant === 'card' ? 'rounded-card' : 'rounded-control'} ${pad}`}
        >
          <span className="min-w-0">
            <span id={titleId} className={`block ${titleClass}`}>
              {title}
            </span>
            {summary && <span className="mt-0.5 block text-sm font-normal text-gray-700 break-words">{summary}</span>}
            {hint && <span className="mt-0.5 block text-xs font-normal text-gray-600 break-words">{hint}</span>}
          </span>
          <span className="mt-1">
            <Chevron open={open} />
          </span>
        </button>
      </H>
      {open && (
        <div id={panel} className={variant === 'inline' ? 'pb-2 min-w-0' : variant === 'row' ? 'px-4 pb-4 sm:px-5 min-w-0' : 'px-4 pb-5 sm:px-6 min-w-0'}>
          {children}
        </div>
      )}
    </section>
  );
}
