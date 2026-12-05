'use client';

import { useRef, useState } from 'react';
import type { DragEvent } from 'react';
import type { SbcParseResult } from '@/lib/sbc';
import { checkCoverageExamples } from '@/lib/sbc/examples';
import type { ExampleCheck } from '@/lib/sbc/examples';
import { useWorkspaceStore } from '@/lib/workspaceStore';
import { SERVICE_LABELS, slugify, usePlanEditor } from './PlanEditor';
import type { ReviewNote } from './PlanEditor';
import { useNetworkPrices } from './NetworkPrices';
import Spinner from './ui/Spinner';
import { payerForInsurer } from '@/lib/networkPrices/insurers';
import { hsaEligibleConfidently, proposePlanName } from '@/lib/planNaming';
import { LIMIT_KEYS } from '@/lib/schema';
import type { LimitKey, PlanDoc } from '@/lib/schema';
import { limitEnteredFor } from '@/lib/planInputs';
import { hdhpMinimumsFor } from '@/lib/tax';
import { MAX_PLANS } from '@/lib/validate';

const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
/** A limit as read, or a plain word when the SBC answer could not be read. */
const limitText = (p: PlanDoc, k: LimitKey) => (limitEnteredFor(p, k) ? money(p[k]) : 'not read');

const EXAMPLE_LABELS: Record<string, string> = {
  baby: 'Having a baby',
  diabetes: 'Managing diabetes',
  fracture: 'Simple fracture',
};

const NOT_AN_SBC_MESSAGE =
  'This PDF does not look like a Summary of Benefits and Coverage (SBC). An SBC is the standard 4-to-8 page document every health plan must provide. It has an "Important Questions" table and a "Common Medical Event" table, plus three coverage examples. Ask HR or your insurer for it, or find it on the open-enrollment page or the insurer\'s website. Or enter the plan by hand with "Add a plan".';

function friendlyError(e: unknown): string {
  const code = (e as { code?: string } | null)?.code;
  switch (code) {
    case 'NO_TEXT_LAYER':
      return "This PDF has no text layer (it looks scanned). Enter the plan by hand with 'Add a plan'.";
    case 'ENCRYPTED':
      return 'This PDF is password protected. Save an unprotected copy and try again, or enter the plan by hand with "Add a plan".';
    case 'NOT_A_PDF':
      return "That file is not a PDF. Choose the plan's SBC as a PDF file.";
    case 'NOT_AN_SBC':
      return NOT_AN_SBC_MESSAGE;
    default:
      return 'Could not read this PDF. It may be damaged or in an unusual format. Enter the plan by hand with "Add a plan".';
  }
}

let workerSrc: string | undefined;
/** The worker is bundled by webpack as a static asset, so it is served from this site (honours basePath). */
function getWorkerSrc(): string {
  if (!workerSrc) workerSrc = new URL('pdfjs-dist/legacy/build/pdf.worker.min.js', import.meta.url).toString();
  return workerSrc;
}

function ImportSummary({ result, notes, position, total, fileName, check }: { result: SbcParseResult; notes: number; position: number; total: number; fileName: string; check: ExampleCheck }) {
  const read = result.fields.length;
  const p = result.plan;
  return (
    <div className="mb-4 rounded-control bg-accent-50 p-3 text-sm text-accent-900" data-testid="import-summary">
      {total > 1 && (
        <p className="mb-1 text-xs font-semibold" data-testid="import-position">
          Plan {position} of {total}: {fileName}
        </p>
      )}
      <p className="font-medium">
        Read {read} field{read === 1 ? '' : 's'} from the SBC; {notes === 0 ? 'nothing needs' : `${notes} need${notes === 1 ? 's' : ''}`} your review.
      </p>
      <dl className="mt-2 grid grid-cols-2 gap-2" data-testid="import-limits">
        <div className="rounded-control bg-white px-2.5 py-1.5">
          <dt className="text-xs text-gray-600">Deductible</dt>
          <dd className="font-semibold tnum text-ink" data-testid="import-deductible">
            {limitText(p, 'deductibleIndividual')} individual / {limitText(p, 'deductibleFamily')} family
          </dd>
        </div>
        <div className="rounded-control bg-white px-2.5 py-1.5">
          <dt className="text-xs text-gray-600">Out-of-pocket maximum</dt>
          <dd className="font-semibold tnum text-ink" data-testid="import-oop">
            {limitText(p, 'oopMaxIndividual')} individual / {limitText(p, 'oopMaxFamily')} family
          </dd>
        </div>
      </dl>
      <p className="mt-1 text-xs">
        Check these against the SBC&rsquo;s first page; everything else builds on them.
        {LIMIT_KEYS.some((k) => !limitEnteredFor(p, k)) ? ' A figure that could not be read is marked below: enter it there, or later in step 3. The plans are compared once it is in.' : ''}
      </p>
      <p className={`mt-2 text-xs ${check.allWithin ? 'text-green-800' : 'font-medium text-caution-900'}`} data-testid="import-example-check">
        {check.line}
      </p>
      <p className="mt-0.5 text-xs">An SBC never lists premiums or employer HSA deposits, so add those below.</p>
      {result.meta.insurer && (
        <p className="mt-0.5 text-xs" data-testid="sbc-insurer">
          Insurer: {result.meta.insurer}
          {result.meta.network ? `; network: ${result.meta.network}` : ''}.
          {payerForInsurer(result.meta.insurer) ? ' After you add this plan you can look up its network’s negotiated prices from RateCommons. Nothing is sent unless you click that button.' : ''}
        </p>
      )}
      {result.warnings.length > 0 && (
        <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs text-caution-900">
          {result.warnings.map((w, i) => (
            <li key={i} className="break-words">
              {w}
            </li>
          ))}
        </ul>
      )}
      {result.unmatchedRows.length > 0 && (
        <details className="mt-2 text-xs">
          <summary className="cursor-pointer font-medium">Rows on the SBC this calculator doesn&rsquo;t model ({result.unmatchedRows.length})</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {result.unmatchedRows.map((r, i) => (
              <li key={i} className="break-words">
                {r.label}
                {r.sourceText ? <span className="text-accent-800">: {r.sourceText}</span> : null}
              </li>
            ))}
          </ul>
        </details>
      )}
      {result.examples.length > 0 && (
        <details className="mt-1 text-xs">
          <summary className="cursor-pointer font-medium">The insurer&rsquo;s own coverage examples ({result.examples.length})</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {result.examples.map((ex) => (
              <li key={ex.key}>
                {EXAMPLE_LABELS[ex.key] ?? ex.key}: you pay {money(ex.youPay)}
              </li>
            ))}
          </ul>
          <p className="mt-0.5 text-accent-800">These come from the SBC itself, not from this calculator.</p>
        </details>
      )}
    </div>
  );
}

const DROPPED_NOTES = new Set(['premiumPerPaycheck', 'employerHSA']);

/** Button (and drop target) that reads one or more SBC PDFs in the browser and opens the plan editor for each in turn. */
export default function SbcImportButton({ disabled }: { disabled?: boolean }) {
  const { workspace } = useWorkspaceStore();
  const { openPlanEditor } = usePlanEditor();
  const { noteImported } = useNetworkPrices();
  const inputRef = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const wsRef = useRef(workspace);
  wsRef.current = workspace;
  const busy = progress !== null;

  const openReview = (queue: { file: File; result: SbcParseResult }[], i: number) => {
    if (i >= queue.length) return;
    const { file, result } = queue[i];
    const ws = wsRef.current;
    const plans = ws.planSet.plans;
    if (plans.length >= MAX_PLANS) {
      setErrors((e) => [...e, `${file.name}: not added, because you can compare at most ${MAX_PLANS} plans.`]);
      return;
    }
    const draft = JSON.parse(JSON.stringify(result.plan)) as PlanDoc;
    let reviewNotes: ReviewNote[] = result.needsReview
      .filter((r) => !DROPPED_NOTES.has(r.path))
      .map((r) => ({ path: r.path, label: r.label, reason: r.reason, sourceText: r.sourceText }));

    // A name that reads like the network's, or duplicates a loaded plan, becomes "<type> <deductible>".
    const parsedName = draft.name && draft.name !== 'Imported plan' ? draft.name : result.meta.planName;
    const proposal = proposePlanName(parsedName, draft, plans.map((p) => p.name), result.meta.network);
    draft.name = proposal.name;
    if (proposal.reason) {
      reviewNotes = reviewNotes.filter((n) => n.path !== 'name');
      reviewNotes.unshift({ path: 'name', label: 'Plan name', reason: `${proposal.reason} Suggested a name from the plan type and deductible; change it if you like.`, ...(parsedName ? { sourceText: parsedName } : {}) });
    }
    // Plan type stated on the SBC itself ("Plan Type: PPO") and matching the guess: nothing to confirm.
    if (result.meta.planType && result.meta.planType.toUpperCase().includes(draft.type)) reviewNotes = reviewNotes.filter((n) => n.path !== 'type');
    // HSA eligibility inferred confidently: an HDHP meeting the IRS minimums with visits after the deductible.
    if (hsaEligibleConfidently(draft, hdhpMinimumsFor(ws.planSet.planYear))) {
      draft.hsaEligible = true;
      reviewNotes = reviewNotes.filter((n) => n.path !== 'hsaEligible');
    }

    const ids = new Set(plans.map((p) => p.id));
    const base = slugify(draft.name);
    let id = base;
    for (let n = 2; ids.has(id); n += 1) id = `${base}-${n}`;
    draft.id = id;

    // The insurer's three coverage examples repriced on the plan as read: when one comes out too far
    // off, the rows it uses are marked for review.
    const check = checkCoverageExamples(draft, result.examples);
    if (!check.allWithin && check.worst) {
      const w = check.worst;
      for (const k of w.services) {
        const path = `services.${k}`;
        if (reviewNotes.some((n) => n.path === path)) continue;
        reviewNotes.push({ path, label: SERVICE_LABELS[k], reason: `Used in the insurer’s example for ${w.label}, which comes out ${money(Math.abs(w.difference))} different from this calculator. Check this row against the SBC.` });
      }
    }

    openPlanEditor(draft, {
      mode: 'new',
      importMode: true,
      reviewNotes,
      summary: <ImportSummary result={result} notes={reviewNotes.length} position={i + 1} total={queue.length} fileName={file.name} check={check} />,
      replaceSample: true,
      onSaved: (plan) => noteImported(plan.id),
      // Next file once this one is saved or skipped (after the store has the saved plan).
      onClosed: () => setTimeout(() => openReview(queue, i + 1), 0),
    });
  };

  const handleFiles = async (files: File[]) => {
    if (busy || disabled || files.length === 0) return;
    setErrors([]);
    setProgress({ done: 0, total: files.length });
    const queue: { file: File; result: SbcParseResult }[] = [];
    const problems: string[] = [];
    try {
      const { importSbc } = await import('@/lib/sbc');
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        setProgress({ done: i, total: files.length });
        try {
          queue.push({ file, result: await importSbc(await file.arrayBuffer(), { workerSrc: getWorkerSrc() }) });
        } catch (e) {
          problems.push(files.length > 1 ? `${file.name}: ${friendlyError(e)}` : friendlyError(e));
        }
      }
    } catch (e) {
      problems.push(friendlyError(e));
    } finally {
      setProgress(null);
      if (inputRef.current) inputRef.current.value = '';
    }
    setErrors(problems);
    openReview(queue, 0);
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const fs = Array.from(e.dataTransfer.files ?? []);
    if (fs.length) void handleFiles(fs);
  };

  return (
    <div
      className={`min-w-0 rounded-control ${dragging ? 'ring-2 ring-accent-400 ring-offset-2' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      <input
        ref={inputRef}
        type="file"
        accept="application/pdf,.pdf"
        multiple
        className="hidden"
        data-testid="sbc-file-input"
        onChange={(e) => void handleFiles(Array.from(e.target.files ?? []))}
      />
      <button type="button" disabled={disabled || busy} onClick={() => inputRef.current?.click()} aria-busy={busy} className="btn-primary">
        {busy ? (
          <>
            <Spinner />
            {progress && progress.total > 1 ? `Reading ${progress.done + 1} of ${progress.total}…` : 'Reading PDF…'}
          </>
        ) : (
          'Import from SBC (PDF)'
        )}
      </button>
      {errors.length > 0 && (
        <div role="alert" className="mt-2 max-w-md rounded-control border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
          {errors.length === 1 ? (
            <p>{errors[0]}</p>
          ) : (
            <ul className="list-disc space-y-1 pl-4">
              {errors.map((e, i) => (
                <li key={i}>{e}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
