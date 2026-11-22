'use client';

import { useRef, useState } from 'react';
import { shortPlanNames } from '@/lib/planDisplay';
import { useWorkspaceStore } from '@/lib/workspaceStore';

const sourceLabel = {
  sample: 'Showing the fictional sample plans.',
  browser: 'Restored from this browser.',
  'local-file': 'Loaded from your local preset.',
  import: 'Imported from a file.',
} as const;

export default function Header() {
  const { workspace, source, hydrated, exportWorkspace, importWorkspace, loadSample, reset } = useWorkspaceStore();
  const fileInput = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState<{ kind: 'error' | 'ok'; lines: string[] } | null>(null);

  const { planSet } = workspace;
  const short = shortPlanNames(planSet.plans);
  const subtitle = `${planSet.name}: ${planSet.plans.map((p) => short[p.id]).join(' vs ')}`;

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    const result = await importWorkspace(file);
    if (result.ok) {
      setMessage({ kind: 'ok', lines: [`Imported ${file.name}.`, ...result.warnings] });
    } else {
      setMessage({ kind: 'error', lines: [`Could not import ${file.name}:`, ...result.problems] });
    }
    if (fileInput.current) fileInput.current.value = '';
  };

  const action = 'rounded-control px-2.5 py-1.5 text-sm text-gray-700 hover:bg-gray-200/60 hover:text-ink min-h-[2.25rem]';

  return (
    <header className="pb-6 pt-6 sm:pt-8">
      <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-ink sm:text-3xl">Health Plan Cost Comparison</h1>
          <p className="mt-1 text-sm text-gray-600 break-words sm:text-base" suppressHydrationWarning>
            {subtitle}
          </p>
        </div>
        <div className="flex flex-col items-start gap-1 md:items-end">
          <div className="-ml-2.5 flex flex-wrap items-center gap-x-1 md:ml-0 md:-mr-2.5" role="group" aria-label="Your saved data">
            <button className={action} onClick={exportWorkspace}>
              Export
            </button>
            <button className={action} onClick={() => fileInput.current?.click()}>
              Import
            </button>
            <input ref={fileInput} type="file" accept="application/json,.json" className="hidden" onChange={(e) => onFile(e.target.files?.[0])} />
            <button
              className={action}
              onClick={() => {
                if (window.confirm('Replace everything with the fictional sample plans and household?')) {
                  loadSample();
                  setMessage(null);
                }
              }}
            >
              Load sample
            </button>
            <button
              className={`${action} text-red-700 hover:text-red-800`}
              onClick={() => {
                if (window.confirm('Forget what is saved in this browser and start over?')) {
                  reset();
                  setMessage(null);
                }
              }}
            >
              Reset
            </button>
          </div>
          <p className="text-xs text-gray-600" data-testid="workspace-source" suppressHydrationWarning>
            {hydrated ? sourceLabel[source] : ' '}
          </p>
        </div>
      </div>

      {message && (
        <div
          role={message.kind === 'error' ? 'alert' : 'status'}
          className={`mt-4 max-w-2xl rounded-control border px-4 py-3 text-sm ${
            message.kind === 'error' ? 'border-red-200 bg-red-50 text-red-800' : 'border-green-200 bg-green-50 text-green-800'
          }`}
        >
          <div className="flex justify-between gap-2">
            <p className="font-semibold">{message.lines[0]}</p>
            <button className="shrink-0 text-xs underline" onClick={() => setMessage(null)}>
              Dismiss
            </button>
          </div>
          {message.lines.length > 1 && (
            <ul className="ml-5 mt-1 list-disc space-y-0.5 break-words">
              {message.lines.slice(1, 21).map((line, i) => (
                <li key={i}>{line}</li>
              ))}
              {message.lines.length > 21 && <li>…and {message.lines.length - 21} more</li>}
            </ul>
          )}
        </div>
      )}
    </header>
  );
}
