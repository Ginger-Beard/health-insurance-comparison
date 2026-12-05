'use client';

// Small page jumps used by the results: to the premium fields (step 3) and to the expected-care
// control (step 2). Plain DOM, no state.

/** Scroll to step 3 and focus the first premium field that still needs a value. */
export function goToPremiums(): void {
  const step = document.getElementById('step-premiums');
  if (!step) return;
  step.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const field = step.querySelector<HTMLInputElement>('input[data-missing="true"]') ?? step.querySelector<HTMLInputElement>('input');
  field?.focus({ preventScroll: true });
}

/**
 * Jump to whatever is still missing: the premium fields in step 3, where a deductible or
 * out-of-pocket maximum that was not entered also has its own field.
 */
export function goToMissingInputs(): void {
  goToPremiums();
}

/** Open the "expected care" control in step 2 (if collapsed) and scroll to it. */
export function goToExpectedCare(): void {
  const section = document.querySelector<HTMLElement>('[data-testid="expected-care"]');
  if (!section) return;
  const toggle = section.querySelector<HTMLButtonElement>('button[aria-expanded]');
  if (toggle && toggle.getAttribute('aria-expanded') !== 'true') toggle.click();
  section.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
