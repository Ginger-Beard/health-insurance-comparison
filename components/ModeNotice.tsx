'use client';

// Shown only in the detailed estimate: one line saying where the numbers come from, with a button
// to switch to the simpler population estimate. Detailed inputs are kept, so switching back later
// restores the same numbers.

import { useWorkspaceStore } from '@/lib/workspaceStore';

export default function ModeNotice() {
  const { workspace, dispatch } = useWorkspaceStore();
  if (workspace.estimateMode !== 'detailed') return null;
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-card border border-line bg-white px-4 py-2.5 text-sm text-gray-700" data-testid="mode-notice" role="status">
      <span>Using the detailed estimate: the care, odds and prices described under &ldquo;Advanced&rdquo;.</span>
      <button type="button" className="font-medium text-accent-700 underline underline-offset-2" onClick={() => dispatch({ type: 'setEstimateMode', mode: 'population' })}>
        Switch to the simpler estimate
      </button>
    </p>
  );
}
