'use client';

// The one line used wherever a correction is invited (tax notes, "About this estimate"): a link to
// the project's GitHub, instead of pointing users at files in the repository.

import { REPO_URL } from '@/lib/projectLinks';

export default function CorrectionsLink({ lead = 'Spotted a mistake?', className = '' }: { lead?: string; className?: string }) {
  return (
    <span className={className} data-testid="corrections-link">
      {lead}{' '}
      <a href={REPO_URL} target="_blank" rel="noopener noreferrer" className="text-accent-700 underline underline-offset-2">
        Issues and corrections are welcome on the project&apos;s GitHub<span className="sr-only"> (opens in a new tab)</span>
      </a>
      , and a star helps.
    </span>
  );
}
