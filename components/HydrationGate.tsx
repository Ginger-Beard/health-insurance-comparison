'use client';

// Until the saved workspace (or local preset) has been read, show a quiet skeleton instead of the
// sample's numbers, so a returning user never sees someone else's figures flash by.

import type { ReactNode } from 'react';
import { useWorkspaceStore } from '@/lib/workspaceStore';

export function HydrationGate({ children }: { children: ReactNode }) {
  const { hydrated } = useWorkspaceStore();
  if (hydrated) return <>{children}</>;
  return (
    <div aria-busy="true" aria-label="Loading your plans" role="status" className="grid gap-6 lg:grid-cols-[minmax(0,25rem)_minmax(0,1fr)] lg:gap-8">
      <span className="sr-only">Loading your plans…</span>
      <div className="space-y-4" aria-hidden="true">
        {[180, 120, 160].map((h, i) => (
          <div key={i} className="card p-5">
            <div className="skeleton h-5 w-40" />
            <div className="skeleton mt-4 w-full" style={{ height: h }} />
          </div>
        ))}
      </div>
      <div className="space-y-6" aria-hidden="true">
        <div className="card p-6">
          <div className="skeleton h-8 w-3/4" />
          <div className="skeleton mt-3 h-4 w-1/2" />
          <div className="skeleton mt-6 h-40 w-full" />
        </div>
        <div className="card p-6">
          <div className="skeleton h-5 w-48" />
          <div className="skeleton mt-4 h-56 w-full" />
        </div>
      </div>
    </div>
  );
}
