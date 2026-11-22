import type { ReactNode } from 'react';

/** One numbered step of the setup (the three steps really are a sequence). */
export default function Step({
  n,
  title,
  status,
  children,
  id,
}: {
  n: number;
  title: string;
  /** One line on the step's current state. */
  status?: ReactNode;
  children: ReactNode;
  id?: string;
}) {
  const headingId = `step-${n}-title`;
  return (
    <section id={id} aria-labelledby={headingId} className="card scroll-mt-20 p-4 sm:p-5">
      <div className="mb-3 flex items-start gap-3">
        <span className="eyebrow-step mt-0.5" aria-hidden="true">
          {n}
        </span>
        <div className="min-w-0">
          <h2 id={headingId} className="text-lg font-semibold leading-tight text-ink">
            <span className="sr-only">Step {n}: </span>
            {title}
          </h2>
          {status && <p className="mt-0.5 text-sm text-gray-600">{status}</p>}
        </div>
      </div>
      {children}
    </section>
  );
}
