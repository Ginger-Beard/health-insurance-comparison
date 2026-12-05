'use client';

// Plan editor modal + the context that opens it.
//
// Mount <PlanEditorProvider> once inside <WorkspaceProvider>. Anything below it can call
//   const { openPlanEditor, openNewPlan, openEditPlan } = usePlanEditor();
//   openPlanEditor(draftPlanDoc, { reviewNotes: [{ path, label, reason, sourceText }] });
// `path` uses the same dotted form as validatePlanDoc problems, e.g. "deductibleIndividual",
// "premiumPerPaycheck.family", "services.pcp", "tier1.specialist", "mailOrder.rxGeneric".
// A note highlights the field at exactly that path (and anything under it).

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useWorkspaceStore } from '@/lib/workspaceStore';
import { COVERAGE_TIERS, MATERNITY_KEYS, PLAN_TYPES, RX_MAIL_KEYS, SERVICE_KEYS, coverageTierLabels } from '@/lib/schema';
import type { CoverageTier, CostShare, LimitKey, MaternityShares, PlanDoc, PlanType, RxMailKey, SbcDetails, ServiceKey } from '@/lib/schema';
import { withoutDoctorFees } from '@/lib/calculator';
import { limitEnteredFor, limitsEnteredRecord } from '@/lib/planInputs';
import { premiumEnteredFor } from '@/lib/premiums';
import OptionalMoneyInput from './ui/OptionalMoneyInput';
import { MAX_PLANS, validatePlanDoc } from '@/lib/validate';
import { SBC_EXAMPLE_LABELS, SERVICE_SHORT_LABELS, outOfNetworkText } from '@/lib/aboutEstimate';
import { payerForInsurer, payerLabel } from '@/lib/networkPrices/insurers';
import CostShareInput, { NumInput } from './CostShareInput';
import FederalLimitNote from './FederalLimitNote';

// ---------------------------------------------------------------------------
// Public types and helpers
// ---------------------------------------------------------------------------

export interface ReviewNote {
  /** Dotted field path, e.g. "services.pcp" or "deductibleFamily". */
  path: string;
  /** Human name of the field shown to the user. */
  label: string;
  reason: string;
  sourceText?: string;
}

export interface OpenPlanEditorMeta {
  reviewNotes?: ReviewNote[];
  /** 'edit' updates the plan with the same id; 'new' adds it. Default: 'edit' if a plan with draft.id exists, else 'new'. */
  mode?: 'new' | 'edit';
  /** Optional content shown at the top of the editor body (e.g. an import summary). */
  summary?: ReactNode;
  /** Called with the saved plan after a successful save. */
  onSaved?: (plan: PlanDoc) => void;
  /** Called whenever the editor closes (after a save, Cancel, Escape or the backdrop). */
  onClosed?: () => void;
  /** An SBC import: show only the fields that need attention, with the rest one click away. */
  importMode?: boolean;
  /** A new plan of the user's own (an SBC import or "Add a plan", not a duplicate): replaces the sample plans while only they are loaded. */
  replaceSample?: boolean;
}

export interface PlanEditorApi {
  openPlanEditor: (draft: PlanDoc, meta?: OpenPlanEditorMeta) => void;
  /** Open the editor on a blank plan. */
  openNewPlan: () => void;
  /** Open the editor on an existing plan by id. */
  openEditPlan: (planId: string) => void;
}

const zeroTiers = (): Record<CoverageTier, number> => ({ employee: 0, employeeSpouse: 0, employeeChildren: 0, family: 0 });

/** A blank plan with everything zeroed (flat $0 copays). `id` is filled in on save. */
export function blankPlan(): PlanDoc {
  const services = {} as Record<ServiceKey, CostShare>;
  for (const k of SERVICE_KEYS) services[k] = { kind: 'copay', amount: 0 };
  const mailOrder = {} as Record<RxMailKey, CostShare>;
  for (const k of RX_MAIL_KEYS) mailOrder[k] = { kind: 'copay', amount: 0 };
  return {
    id: '',
    name: 'New plan',
    type: 'PPO',
    hsaEligible: false,
    hasOutOfNetworkCoverage: false,
    deductibleIndividual: 0,
    deductibleFamily: 0,
    oopMaxIndividual: 0,
    oopMaxFamily: 0,
    familyAccumulation: 'embedded',
    premiumPerPaycheck: zeroTiers(),
    employerHSA: zeroTiers(),
    services,
    mailOrder,
    notes: [],
  };
}

export function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'plan';
}

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

export const SERVICE_LABELS: Record<ServiceKey, string> = {
  pcp: 'Primary care visit',
  specialist: 'Specialist visit',
  telehealth: 'Telehealth visit',
  urgentCare: 'Urgent care visit',
  emergencyRoom: 'Emergency room visit',
  inpatient: 'Hospital stay',
  outpatientSurgery: 'Outpatient surgery',
  mentalHealth: 'Mental health visit',
  physicalTherapy: 'Physical therapy visit',
  chiroAcupuncture: 'Chiropractic / acupuncture visit',
  labXray: 'Lab tests & X-rays',
  echo: 'Echocardiogram / ultrasound',
  imaging: 'MRI / CT / PET scan',
  rxGeneric: 'Generic drugs (30-day retail)',
  rxPreferred: 'Preferred brand drugs (30-day retail)',
  rxNonPreferred: 'Non-preferred brand drugs (30-day retail)',
  rxSpecialty: 'Specialty drugs',
};

export const MATERNITY_LABELS: Record<keyof MaternityShares, string> = {
  officeVisits: 'Pregnancy: office visits (prenatal care)',
  deliveryFacility: 'Childbirth: facility (hospital)',
  deliveryProfessional: 'Childbirth: professional (doctors)',
};

/** A starting point for a plan's own pregnancy rows: free prenatal visits, the delivery on the hospital-stay rule. */
export function defaultMaternity(plan: PlanDoc): MaternityShares {
  const stay = plan.services.inpatient;
  const doctorRate = (stay.kind === 'copay' || stay.kind === 'perDayCopay') && stay.doctorFees ? stay.doctorFees.rate : null;
  return {
    officeVisits: { kind: 'copay', amount: 0 },
    deliveryFacility: withoutDoctorFees(stay),
    deliveryProfessional: doctorRate !== null ? { kind: 'coinsurance', rate: doctorRate } : withoutDoctorFees(stay),
  };
}

const MAIL_LABELS: Record<RxMailKey, string> = {
  rxGeneric: 'Generic drugs (90-day mail order)',
  rxPreferred: 'Preferred brand drugs (90-day mail order)',
  rxNonPreferred: 'Non-preferred brand drugs (90-day mail order)',
};

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------

interface OpenState {
  key: number;
  draft: PlanDoc;
  mode: 'new' | 'edit';
  reviewNotes: ReviewNote[];
  summary?: ReactNode;
  onSaved?: (plan: PlanDoc) => void;
  onClosed?: () => void;
  importMode?: boolean;
  replaceSample?: boolean;
}

const PlanEditorContext = createContext<PlanEditorApi | null>(null);

export function usePlanEditor(): PlanEditorApi {
  const api = useContext(PlanEditorContext);
  if (!api) throw new Error('usePlanEditor must be used inside <PlanEditorProvider>');
  return api;
}

export function PlanEditorProvider({ children }: { children: ReactNode }) {
  const { workspace } = useWorkspaceStore();
  const [open, setOpen] = useState<OpenState | null>(null);
  const counter = useRef(0);
  const plansRef = useRef(workspace.planSet.plans);
  plansRef.current = workspace.planSet.plans;

  const openPlanEditor = useCallback((draft: PlanDoc, meta?: OpenPlanEditorMeta) => {
    const exists = !!draft.id && plansRef.current.some((p) => p.id === draft.id);
    counter.current += 1;
    setOpen({
      key: counter.current,
      draft: clone(draft),
      mode: meta?.mode ?? (exists ? 'edit' : 'new'),
      reviewNotes: meta?.reviewNotes ?? [],
      summary: meta?.summary,
      onSaved: meta?.onSaved,
      onClosed: meta?.onClosed,
      importMode: meta?.importMode,
      replaceSample: meta?.replaceSample,
    });
  }, []);
  const openNewPlan = useCallback(() => openPlanEditor(blankPlan(), { mode: 'new', replaceSample: true }), [openPlanEditor]);
  const openEditPlan = useCallback(
    (planId: string) => {
      const plan = plansRef.current.find((p) => p.id === planId);
      if (plan) openPlanEditor(plan, { mode: 'edit' });
    },
    [openPlanEditor]
  );

  const api = useMemo(() => ({ openPlanEditor, openNewPlan, openEditPlan }), [openPlanEditor, openNewPlan, openEditPlan]);

  return (
    <PlanEditorContext.Provider value={api}>
      {children}
      {open && (
        <PlanEditorDialog
          key={open.key}
          initial={open}
          onClose={() => {
            setOpen(null);
            open.onClosed?.();
          }}
        />
      )}
    </PlanEditorContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// Dialog
// ---------------------------------------------------------------------------

interface Problem {
  path: string;
  msg: string;
}

function parseProblem(s: string): Problem {
  const i = s.indexOf(': ');
  return i < 0 ? { path: '', msg: s } : { path: s.slice(0, i), msg: s.slice(i + 2) };
}

const related = (a: string, b: string) => a === b || a.startsWith(b + '.') || b.startsWith(a + '.') || a.startsWith(b + '[') ;

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]:not([tabindex="-1"])';

function PlanEditorDialog({ initial, onClose }: { initial: OpenState; onClose: () => void }) {
  const { workspace, dispatch, addPlan } = useWorkspaceStore();
  const [draft, setDraft] = useState<PlanDoc>(initial.draft);
  const [dismissed, setDismissed] = useState<Set<number>>(new Set());
  const [attempted, setAttempted] = useState(false);
  const [showTier1, setShowTier1] = useState(!!initial.draft.tier1);
  const [showMaternity, setShowMaternity] = useState(!!initial.draft.maternity);
  const [showAll, setShowAll] = useState(!initial.importMode);
  const tier = workspace.household.tier;
  const dialogRef = useRef<HTMLDivElement>(null);
  const keyHandler = useRef<(e: KeyboardEvent) => void>(() => {});
  const bodyRef = useRef<HTMLDivElement>(null);
  const notes = initial.reviewNotes;
  const isNew = initial.mode === 'new';
  const titleId = 'plan-editor-title';

  // Focus handling and scroll lock.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialogRef.current?.querySelector<HTMLElement>('input,select')?.focus();
    // Listen on the document, not the dialog: after a click on plain text inside the dialog the
    // focus is on <body>, and Escape / Tab must still work.
    const onDocKeyDown = (e: KeyboardEvent) => keyHandler.current(e);
    document.addEventListener('keydown', onDocKeyDown);
    return () => {
      document.removeEventListener('keydown', onDocKeyDown);
      document.body.style.overflow = prevOverflow;
      previous?.focus?.();
    };
  }, []);

  const onKeyDown = (e: { key: string; shiftKey: boolean; preventDefault(): void; stopPropagation(): void }) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== 'Tab' || !dialogRef.current) return;
    const items = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null);
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || !dialogRef.current.contains(active))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !dialogRef.current.contains(active))) {
      e.preventDefault();
      first.focus();
    }
  };

  keyHandler.current = onKeyDown;

  // The document we would save.
  const prepared = useMemo((): PlanDoc => {
    const p = clone(draft);
    p.id = p.id || slugify(p.name);
    p.name = p.name.trim();
    const net = p.network?.trim();
    if (net) p.network = net;
    else delete p.network;
    const ins = p.insurer?.trim();
    if (ins) p.insurer = ins;
    else delete p.insurer;
    if (!showTier1) delete p.tier1;
    if (!showMaternity) delete p.maternity;
    if (!p.hsaEligible) p.employerHSA = zeroTiers();
    p.notes = p.notes.map((n) => n.trim()).filter(Boolean);
    return p;
  }, [draft, showTier1, showMaternity]);

  const problems = useMemo<Problem[]>(() => {
    if (!attempted) return [];
    const result = validatePlanDoc(prepared);
    const list = result.ok ? [] : result.problems.map(parseProblem);
    if (isNew && workspace.planSet.plans.length >= MAX_PLANS) list.push({ path: '', msg: `You can compare at most ${MAX_PLANS} plans. Remove one first.` });
    return list;
  }, [attempted, prepared, isNew, workspace.planSet.plans.length]);

  const dismissMatching = (path: string) => {
    if (notes.length === 0) return;
    setDismissed((prev) => {
      let next: Set<number> | null = null;
      notes.forEach((n, i) => {
        if (!prev.has(i) && related(n.path, path)) {
          next = next ?? new Set(prev);
          next.add(i);
        }
      });
      return next ?? prev;
    });
  };

  const edit = (path: string, fn: (d: PlanDoc) => PlanDoc) => {
    dismissMatching(path);
    setDraft((d) => fn(d));
  };
  const setField = <K extends keyof PlanDoc>(key: K, value: PlanDoc[K]) => edit(key as string, (d) => ({ ...d, [key]: value }));

  const live = notes.map((n, i) => ({ n, i })).filter(({ i }) => !dismissed.has(i));
  const flagged = (path: string) => live.some(({ n }) => related(n.path, path));
  const fieldProblems = (path: string) => problems.filter((p) => related(p.path, path));
  const ring = (path: string) => (flagged(path) ? 'bg-caution-50 ring-2 ring-caution-300 rounded-control p-2' : '');

  const reviewBox = (path: string) =>
    live
      .filter(({ n }) => n.path === path)
      .map(({ n, i }) => (
        <div key={i} className="mt-1.5 rounded-control border border-caution-200 bg-white p-2 text-xs text-caution-900">
          <p className="font-medium">{n.reason}</p>
          {n.sourceText && <p className="mt-1 italic break-words">From the document: &ldquo;{n.sourceText}&rdquo;</p>}
          <label className="mt-1.5 flex items-center gap-2">
            <input type="checkbox" checked={false} onChange={() => setDismissed((s) => new Set(s).add(i))} className="h-4 w-4" />
            Looks right
          </label>
        </div>
      ));

  const errorBox = (path: string, exact = false) =>
    fieldProblems(path)
      .filter((p) => !exact || p.path === path)
      .map((p, i) => (
        <p key={i} role="alert" className="mt-1 text-xs text-red-700">
          {p.msg}
        </p>
      ));

  const hasError = (path: string) => fieldProblems(path).length > 0;

  // Import review: only what needs attention is shown until "Show every field".
  const alwaysShown = ['name', `premiumPerPaycheck.${tier}`, ...(draft.hsaEligible ? [`employerHSA.${tier}`] : [])];
  const visible = (path: string) =>
    showAll || alwaysShown.includes(path) || notes.some((n) => related(n.path, path)) || problems.some((p) => related(p.path, path));
  const anyVisible = (paths: string[]) => paths.some(visible);
  const acceptRest = () => setDismissed(new Set(notes.map((_, i) => i)));

  const save = () => {
    setAttempted(true);
    const result = validatePlanDoc(prepared);
    if (!result.ok) {
      requestAnimationFrame(() => bodyRef.current?.scrollTo({ top: 0, behavior: 'smooth' }));
      return;
    }
    if (isNew && workspace.planSet.plans.length >= MAX_PLANS) {
      requestAnimationFrame(() => bodyRef.current?.scrollTo({ top: 0, behavior: 'smooth' }));
      return;
    }
    const plan = result.value;
    if (isNew) {
      addPlan(plan, { replaceSample: initial.replaceSample });
    } else {
      const { id, ...rest } = plan;
      dispatch({ type: 'updatePlan', planId: id, patch: { ...rest, tier1: plan.tier1, maternity: plan.maternity, insurer: plan.insurer, network: plan.network, sbc: plan.sbc, networkPrices: plan.networkPrices } });
    }
    initial.onSaved?.(plan);
    onClose();
  };

  // Section helpers
  const textInput = (path: string, label: string, value: string, onChange: (v: string) => void, placeholder?: string) =>
    !visible(path) ? null : (
    <div className={`min-w-0 ${ring(path)}`}>
      <label htmlFor={`pe-${path}`} className="block text-xs font-medium text-gray-600 mb-0.5">
        {label}
      </label>
      <input
        id={`pe-${path}`}
        type="text"
        value={value}
        placeholder={placeholder}
        aria-invalid={hasError(path) || undefined}
        onChange={(e) => onChange(e.target.value)}
        className={`w-full min-w-0 border px-2.5 py-2 text-sm ${hasError(path) ? 'border-red-500' : 'border-gray-300'}`}
      />
      {errorBox(path)}
      {reviewBox(path)}
    </div>
  );

  const moneyField = (path: string, label: string, value: number, onChange: (v: number) => void, ariaLabel?: string) =>
    !visible(path) ? null : (
    <div className={`min-w-0 ${ring(path)}`}>
      <NumInput label={label} ariaLabel={ariaLabel} value={value} prefix="$" invalid={hasError(path)} onChange={onChange} />
      {errorBox(path)}
      {reviewBox(path)}
    </div>
  );

  /** A money field where empty means "not entered" (premiums, deductibles, out-of-pocket maximums; $0 is valid once typed). */
  const optionalMoneyField = (path: string, label: string, value: number | null, onChange: (v: number | null) => void, ariaLabel?: string) =>
    !visible(path) ? null : (
    <div className={`min-w-0 ${ring(path)}`}>
      <label htmlFor={`pe-${path}`} className="field-label">
        {label}
      </label>
      <div className="relative min-w-0">
        <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-gray-500">$</span>
        <OptionalMoneyInput id={`pe-${path}`} value={value} ariaLabel={ariaLabel} missing={value === null} placeholder="Not entered" onChange={onChange} className="pl-6" />
      </div>
      {errorBox(path)}
      {reviewBox(path)}
    </div>
  );
  const limitField = (key: LimitKey, label: string) =>
    optionalMoneyField(key, label, limitEnteredFor(draft, key) ? draft[key] : null, (v) =>
      edit(key, (d) => ({ ...d, [key]: v ?? 0, limitsEntered: { ...limitsEnteredRecord(d), [key]: v !== null } }))
    );

  const shareRow = (path: string, label: string, value: CostShare, onChange: (s: CostShare) => void) =>
    !visible(path) ? null : (
    <div key={path} className={`grid md:grid-cols-[minmax(0,13rem)_minmax(0,1fr)] gap-x-4 gap-y-1 py-3 border-b border-gray-100 last:border-0 ${ring(path)}`}>
      <div className="text-sm font-medium text-gray-700 min-w-0 break-words">{label}</div>
      <div className="min-w-0">
        <CostShareInput value={value} label={label} invalid={hasError(path)} onChange={onChange} />
        {errorBox(path)}
        {reviewBox(path)}
      </div>
    </div>
  );

  const sectionClass = 'mb-7';
  const h3 = 'text-base font-semibold text-ink mb-2';
  const otherTiers = COVERAGE_TIERS.filter((t) => t !== tier);
  const premiumRow = (t: CoverageTier, showLabel: boolean) => {
    const pp = `premiumPerPaycheck.${t}`;
    const hp = `employerHSA.${t}`;
    return (
      <div key={t} className="min-w-0">
        {showLabel && <div className="mb-1 text-sm font-medium text-gray-800">{coverageTierLabels[t]}</div>}
        <div className="grid min-w-0 grid-cols-2 gap-3">
          {optionalMoneyField(
            pp,
            'Premium per paycheck',
            premiumEnteredFor(draft, t) ? draft.premiumPerPaycheck[t] : null,
            // Any valid amount typed, $0 included, is an entered premium; clearing the field makes it "not entered".
            (v) => edit(pp, (d) => ({ ...d, premiumPerPaycheck: { ...d.premiumPerPaycheck, [t]: v ?? 0 }, premiumEntered: { ...d.premiumEntered, [t]: v !== null } })),
            `${coverageTierLabels[t]}: premium per paycheck`
          )}
          {draft.hsaEligible
            ? moneyField(hp, 'Employer HSA per year', draft.employerHSA[t], (v) => edit(hp, (d) => ({ ...d, employerHSA: { ...d.employerHSA, [t]: v } })), `${coverageTierLabels[t]}: employer HSA per year`)
            : null}
        </div>
      </div>
    );
  };
  const reviewedAll = notes.length > 0 && live.length === 0;

  return (
    <div className="fixed inset-0 z-50 flex items-stretch justify-center bg-ink/50 sm:items-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="flex h-full w-full min-w-0 flex-col bg-white shadow-overlay sm:h-auto sm:max-h-[92vh] sm:max-w-3xl sm:rounded-card"
      >
        <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3 sm:px-6">
          <h2 id={titleId} className="min-w-0 break-words text-lg font-semibold text-ink">
            {isNew ? 'Add a plan' : `Edit ${initial.draft.name || 'plan'}`}
          </h2>
          <button type="button" onClick={onClose} aria-label="Close without saving" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-control text-gray-600 hover:bg-gray-100">
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
              <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <div ref={bodyRef} className="min-w-0 flex-1 overflow-y-auto overflow-x-hidden px-4 py-4 sm:px-6">
          {problems.length > 0 && (
            <div role="alert" className="mb-4 rounded-control border border-red-300 bg-red-50 p-3 text-sm text-red-800">
              <p className="font-medium">
                {problems.length} problem{problems.length === 1 ? '' : 's'} to fix before saving:
              </p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">
                {problems.slice(0, 8).map((p, i) => (
                  <li key={i} className="break-words">
                    {p.path ? `${p.path}: ` : ''}
                    {p.msg}
                  </li>
                ))}
                {problems.length > 8 && <li>and {problems.length - 8} more</li>}
              </ul>
            </div>
          )}

          {initial.summary}

          {notes.length > 0 && (
            <div className="mb-5 rounded-control border border-caution-200 bg-caution-50 p-3 text-sm text-caution-900" data-testid="review-box">
              {live.length > 0 ? (
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium">
                      {live.length} field{live.length === 1 ? '' : 's'} need{live.length === 1 ? 's' : ''} your review
                    </p>
                    <p className="mt-0.5 text-xs">Highlighted below. Change a value or tick &ldquo;Looks right&rdquo;; or accept everything as read.</p>
                  </div>
                  <button type="button" className="btn-secondary btn-sm shrink-0 bg-white" onClick={acceptRest}>
                    Accept the rest
                  </button>
                </div>
              ) : (
                <p className="font-medium">{reviewedAll ? 'All flagged fields reviewed.' : ''}</p>
              )}
            </div>
          )}

          {/* Basics */}
          {anyVisible(['name', 'type', 'insurer', 'network', 'hsaEligible', 'hasOutOfNetworkCoverage']) && (
            <section className={sectionClass} aria-labelledby="pe-basics">
              <h3 id="pe-basics" className={h3}>
                Basics
              </h3>
              <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                {textInput('name', 'Plan name', draft.name, (v) => setField('name', v), 'e.g. Gold PPO 1500')}
                {visible('type') && (
                  <div className={`min-w-0 ${ring('type')}`}>
                    <label htmlFor="pe-type" className="field-label">
                      Plan type
                    </label>
                    <select id="pe-type" value={draft.type} onChange={(e) => setField('type', e.target.value as PlanType)} className="w-full min-w-0 border px-2.5 py-2 text-sm">
                      {PLAN_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                    {errorBox('type')}
                    {reviewBox('type')}
                  </div>
                )}
                {textInput('insurer', 'Insurer (optional)', draft.insurer ?? '', (v) => setField('insurer', v), 'e.g. the company named on your SBC')}
                {textInput('network', 'Network (optional)', draft.network ?? '', (v) => setField('network', v), 'e.g. Wide Access, Choice POS II')}
              </div>
              {visible('insurer') && draft.insurer?.trim() && (
                <p className="mt-1 text-xs text-gray-600" data-testid="pe-insurer-hint">
                  {payerForInsurer(draft.insurer)
                    ? `Network prices for ${payerLabel(payerForInsurer(draft.insurer)!)} can be looked up from RateCommons under Network prices (only when you ask).`
                    : 'RateCommons does not cover this insurer, so this plan will use the assumed prices.'}
                </p>
              )}
              {draft.networkPrices && showAll && (
                <p className="mt-1 text-xs text-green-700">This plan has network prices from {draft.networkPrices.source.product}; they are kept when you save. Clear them under Network prices.</p>
              )}
              <div className="mt-3 space-y-2">
                {visible('hsaEligible') && (
                  <>
                    <label className={`flex items-start gap-2.5 text-sm text-gray-800 ${ring('hsaEligible')}`}>
                      <input type="checkbox" checked={draft.hsaEligible} onChange={(e) => setField('hsaEligible', e.target.checked)} className="mt-0.5 h-[18px] w-[18px]" />
                      <span>
                        This is an HSA-eligible plan
                        <span className="block text-xs text-gray-600">Usually a high-deductible plan. Lets you put pre-tax money in a Health Savings Account.</span>
                      </span>
                    </label>
                    {reviewBox('hsaEligible')}
                  </>
                )}
                {visible('hasOutOfNetworkCoverage') && (
                  <>
                    <label className={`flex items-start gap-2.5 text-sm text-gray-800 ${ring('hasOutOfNetworkCoverage')}`}>
                      <input type="checkbox" checked={draft.hasOutOfNetworkCoverage} onChange={(e) => setField('hasOutOfNetworkCoverage', e.target.checked)} className="mt-0.5 h-[18px] w-[18px]" />
                      <span>
                        Covers out-of-network care
                        <span className="block text-xs text-gray-600">The costs below are always the in-network ones.</span>
                      </span>
                    </label>
                    {reviewBox('hasOutOfNetworkCoverage')}
                  </>
                )}
              </div>
            </section>
          )}

          {/* Premiums: the current coverage level first, the others one click away */}
          <section className={sectionClass} aria-labelledby="pe-prem">
            <h3 id="pe-prem" className={h3}>
              What you pay{draft.hsaEligible ? ' and employer HSA' : ''}
            </h3>
            <p className="mb-3 text-xs text-gray-600">
              Your share per paycheck for {coverageTierLabels[tier]}, the coverage level you chose. Premiums are never on an SBC: take them from your enrollment materials.
              {draft.hsaEligible ? ' Employer HSA is the yearly amount your employer deposits.' : ''}
            </p>
            {premiumRow(tier, false)}
            <details className="mt-3 rounded-control border border-line" open={otherTiers.some((t) => notes.some((n) => n.path === `premiumPerPaycheck.${t}`) || hasError(`premiumPerPaycheck.${t}`))}>
              <summary className="cursor-pointer select-none px-3 py-2 text-sm font-medium text-accent-700">
                Other coverage levels (optional)
                <span className="block text-xs font-normal text-gray-600">
                  {otherTiers.filter((t) => premiumEnteredFor(draft, t)).length} of {otherTiers.length} filled in. Only needed if you might switch coverage level.
                </span>
              </summary>
              <div className="space-y-3 px-3 pb-3 pt-1">{otherTiers.map((t) => premiumRow(t, true))}</div>
            </details>
          </section>

          {/* Deductible and OOP max */}
          {anyVisible(['deductibleIndividual', 'deductibleFamily', 'oopMaxIndividual', 'oopMaxFamily', 'familyAccumulation']) && (
            <section className={sectionClass} aria-labelledby="pe-ded">
              <h3 id="pe-ded" className={h3}>
                Deductible &amp; out-of-pocket max
              </h3>
              <p className="mb-2 text-xs text-gray-600">
                On the SBC&rsquo;s first page: &ldquo;What is the overall deductible?&rdquo; and &ldquo;What is the out-of-pocket limit for this plan?&rdquo; (in-network amounts).
              </p>
              <div className="grid min-w-0 grid-cols-2 gap-3">
                {limitField('deductibleIndividual', 'Deductible: individual')}
                {limitField('deductibleFamily', 'Deductible: family')}
                {limitField('oopMaxIndividual', 'Out-of-pocket max: individual')}
                {limitField('oopMaxFamily', 'Out-of-pocket max: family')}
              </div>
              <p className="mt-1 text-xs text-gray-600">An empty field is &ldquo;not entered&rdquo;: the plans are not compared until it is filled in. Enter 0 for a plan with no deductible.</p>
              <FederalLimitNote
                plan={draft}
                planYear={workspace.planSet.planYear}
                onGrandfathered={(v) =>
                  setDraft((d) => {
                    const { grandfathered: _drop, ...rest } = d;
                    return v ? { ...rest, grandfathered: true } : rest;
                  })
                }
              />
              {visible('familyAccumulation') && (
                <fieldset className={`mt-3 ${ring('familyAccumulation')}`}>
                  <legend className="field-label">How does the family deductible work?</legend>
                  {(
                    [
                      ['embedded', 'Each person has their own (embedded)', 'Once one person reaches the individual deductible, the plan starts paying for that person, even if the family total is not met.'],
                      ['aggregate', 'Whole family amount first (aggregate)', 'Nobody gets the plan’s help until the whole family deductible is met (across everyone combined).'],
                    ] as const
                  ).map(([value, label, help]) => (
                    <label key={value} className="mb-2 flex items-start gap-2.5 text-sm text-gray-800">
                      <input type="radio" name="pe-accumulation" checked={draft.familyAccumulation === value} onChange={() => setField('familyAccumulation', value)} className="mt-0.5 h-[18px] w-[18px]" />
                      <span>
                        {label}
                        <span className="block text-xs text-gray-600">{help}</span>
                      </span>
                    </label>
                  ))}
                  <p className="text-xs text-gray-600">
                    Where to find it: on the SBC&rsquo;s first page, &ldquo;What is the overall deductible?&rdquo; often says &ldquo;$X individual / $Y family&rdquo; and may mention embedded or
                    aggregate. If unsure, check the full plan document or ask HR.
                  </p>
                  {errorBox('familyAccumulation')}
                  {reviewBox('familyAccumulation')}
                </fieldset>
              )}
            </section>
          )}

          {/* Services */}
          {anyVisible(SERVICE_KEYS.map((k) => `services.${k}`)) && (
            <section className={sectionClass} aria-labelledby="pe-svc">
              <h3 id="pe-svc" className={h3}>
                What you pay for each service
              </h3>
              <p className="mb-1 text-xs text-gray-600">In-network. Choose how the plan charges you; the sentence under each row shows how it will be calculated.</p>
              <div>
                {SERVICE_KEYS.map((k) => shareRow(`services.${k}`, SERVICE_LABELS[k], draft.services[k], (s) => edit(`services.${k}`, (d) => ({ ...d, services: { ...d.services, [k]: s } }))))}
              </div>
            </section>
          )}

          {/* The plan's own pregnancy rows */}
          {anyVisible(['maternity', ...MATERNITY_KEYS.map((k) => `maternity.${k}`)]) && (
            <section className={sectionClass} aria-labelledby="pe-maternity">
              <h3 id="pe-maternity" className={h3}>
                Pregnancy and childbirth (optional)
              </h3>
              <label className="flex items-start gap-2.5 text-sm text-gray-800">
                <input
                  type="checkbox"
                  checked={showMaternity}
                  data-testid="pe-maternity"
                  onChange={(e) => {
                    setShowMaternity(e.target.checked);
                    if (e.target.checked && !draft.maternity) setDraft((d) => ({ ...d, maternity: defaultMaternity(d) }));
                  }}
                  className="mt-0.5 h-[18px] w-[18px]"
                />
                <span>
                  Use the plan&rsquo;s own pregnancy rows
                  <span className="block text-xs text-gray-600">
                    The SBC&rsquo;s &ldquo;If you are pregnant&rdquo; rows. Without them, prenatal visits are free (preventive care) and a delivery follows the hospital-stay rule.
                  </span>
                </span>
              </label>
              {reviewBox('maternity')}
              {showMaternity && draft.maternity && (
                <div className="mt-1">
                  {MATERNITY_KEYS.map((k) =>
                    shareRow(`maternity.${k}`, MATERNITY_LABELS[k], draft.maternity![k], (s) => edit(`maternity.${k}`, (d) => ({ ...d, maternity: { ...(d.maternity ?? defaultMaternity(d)), [k]: s } })))
                  )}
                </div>
              )}
            </section>
          )}

          {/* Preventive medicines before the deductible */}
          {visible('preventiveRxBeforeDeductible') && (
            <section className={sectionClass} aria-labelledby="pe-prev-rx">
              <h3 id="pe-prev-rx" className="sr-only">
                Preventive medicines
              </h3>
              <label className={`flex items-start gap-2.5 text-sm text-gray-800 ${ring('preventiveRxBeforeDeductible')}`}>
                <input
                  type="checkbox"
                  checked={!!draft.preventiveRxBeforeDeductible}
                  onChange={(e) =>
                    setDraft((d) => {
                      const { preventiveRxBeforeDeductible: _drop, ...rest } = d;
                      return e.target.checked ? { ...rest, preventiveRxBeforeDeductible: true } : rest;
                    })
                  }
                  className="mt-0.5 h-[18px] w-[18px]"
                  data-testid="pe-preventive-rx"
                />
                <span>
                  Pays listed preventive medicines before the deductible
                  <span className="block text-xs text-gray-600">
                    Some HSA plans cover medicines such as statins, insulin or ACE inhibitors before the deductible. The SBC says so under &ldquo;services covered before you meet your deductible&rdquo;.
                  </span>
                </span>
              </label>
              {reviewBox('preventiveRxBeforeDeductible')}
            </section>
          )}

          {/* Tier 1 */}
          {anyVisible(['tier1']) && (
            <section className={sectionClass} aria-labelledby="pe-t1">
              <h3 id="pe-t1" className={h3}>
                Preferred provider tier (optional)
              </h3>
              <label className="flex items-start gap-2.5 text-sm text-gray-800">
                <input
                  type="checkbox"
                  checked={showTier1}
                  onChange={(e) => {
                    setShowTier1(e.target.checked);
                    if (e.target.checked && !draft.tier1) {
                      setDraft((d) => ({ ...d, tier1: { pcp: clone(d.services.pcp), specialist: clone(d.services.specialist) } }));
                    }
                  }}
                  className="mt-0.5 h-[18px] w-[18px]"
                />
                <span>This plan has a preferred &ldquo;Tier 1&rdquo; provider group with lower office-visit costs</span>
              </label>
              {showTier1 && draft.tier1 && (
                <div className="mt-1">
                  {shareRow('tier1.pcp', 'Tier 1 primary care visit', draft.tier1.pcp, (s) => edit('tier1.pcp', (d) => ({ ...d, tier1: { pcp: s, specialist: d.tier1?.specialist ?? s } })))}
                  {shareRow('tier1.specialist', 'Tier 1 specialist visit', draft.tier1.specialist, (s) => edit('tier1.specialist', (d) => ({ ...d, tier1: { pcp: d.tier1?.pcp ?? s, specialist: s } })))}
                </div>
              )}
            </section>
          )}

          {/* Mail order */}
          {anyVisible(RX_MAIL_KEYS.map((k) => `mailOrder.${k}`)) && (
            <section className={sectionClass} aria-labelledby="pe-mail">
              <h3 id="pe-mail" className={h3}>
                Mail-order prescriptions (90-day supply)
              </h3>
              <p className="mb-1 text-xs text-gray-600">What one 90-day fill costs. Used when &ldquo;mail order&rdquo; is turned on under Doctors and prescriptions.</p>
              <div>{RX_MAIL_KEYS.map((k) => shareRow(`mailOrder.${k}`, MAIL_LABELS[k], draft.mailOrder[k], (s) => edit(`mailOrder.${k}`, (d) => ({ ...d, mailOrder: { ...d.mailOrder, [k]: s } }))))}</div>
            </section>
          )}

          {/* Notes */}
          {visible('notes') && (
            <section className={sectionClass} aria-labelledby="pe-notes">
              <h3 id="pe-notes" className={h3}>
                Notes
              </h3>
              <p className="mb-2 text-xs text-gray-600">Caveats shown on the plan&rsquo;s card, such as things you assumed or want to double-check.</p>
              <div className={`space-y-2 ${ring('notes')}`}>
                {draft.notes.map((note, i) => (
                  <div key={i} className="flex min-w-0 items-start gap-2">
                    <label htmlFor={`pe-note-${i}`} className="sr-only">
                      Note {i + 1}
                    </label>
                    <textarea
                      id={`pe-note-${i}`}
                      value={note}
                      rows={2}
                      onChange={(e) => edit('notes', (d) => ({ ...d, notes: d.notes.map((n, j) => (j === i ? e.target.value : n)) }))}
                      className="min-w-0 flex-1 border px-2.5 py-2 text-sm"
                    />
                    <button
                      type="button"
                      onClick={() => edit('notes', (d) => ({ ...d, notes: d.notes.filter((_, j) => j !== i) }))}
                      className="btn-danger-quiet btn-sm shrink-0"
                      aria-label={`Remove note ${i + 1}`}
                    >
                      Remove
                    </button>
                  </div>
                ))}
                {errorBox('notes')}
                {reviewBox('notes')}
                <button type="button" onClick={() => edit('notes', (d) => ({ ...d, notes: [...d.notes, ''] }))} className="btn-quiet btn-sm">
                  + Add a note
                </button>
              </div>
            </section>
          )}

          {/* What the SBC says about things the calculator does not price (read-only) */}
          {draft.sbc && showAll && (
            <section className={sectionClass} aria-labelledby="pe-sbc">
              <h3 id="pe-sbc" className={h3}>
                From the SBC
              </h3>
              <p className="mb-2 text-xs text-gray-600">
                Read from the plan&rsquo;s Summary of Benefits and Coverage when it was imported. Shown in &ldquo;About this estimate&rdquo;; it never changes a cost.
              </p>
              <SbcDetailsView sbc={draft.sbc} plan={draft} />
              <button type="button" onClick={() => edit('sbc', (d) => withoutSbc(d))} className="btn-danger-quiet btn-sm mt-2">
                Remove SBC details
              </button>
            </section>
          )}

          {!showAll && (
            <div className="rounded-control border border-dashed border-line-strong p-4 text-sm text-gray-700">
              <p>Everything else was read from the SBC and is shown on the plan card after you add it.</p>
              <button type="button" className="btn-secondary btn-sm mt-2" onClick={() => setShowAll(true)}>
                Show every field
              </button>
            </div>
          )}
        </div>

        <div className="flex flex-col-reverse gap-2 border-t border-line bg-white px-4 py-3 sm:flex-row sm:justify-end sm:px-6">
          <button type="button" onClick={onClose} className="btn-quiet">
            Cancel
          </button>
          <button type="button" onClick={save} className="btn-primary px-5">
            {isNew ? 'Add plan' : 'Save changes'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** A copy of the plan without its SBC details. */
function withoutSbc(plan: PlanDoc): PlanDoc {
  const { sbc: _dropped, ...rest } = plan; // eslint-disable-line @typescript-eslint/no-unused-vars
  return rest;
}

/** Read-only view of `plan.sbc`, collapsed by default. */
function SbcDetailsView({ sbc, plan }: { sbc: SbcDetails; plan: PlanDoc }) {
  const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
  const list = (title: string, items: string[] | undefined) =>
    items && items.length > 0 ? (
      <div>
        <p className="font-medium text-gray-700">{title}</p>
        <ul className="list-disc ml-5">
          {items.map((x, i) => (
            <li key={i} className="break-words">
              {x}
            </li>
          ))}
        </ul>
      </div>
    ) : null;
  const count = [
    sbc.otherRows.length,
    sbc.excludedServices?.length ?? 0,
    sbc.otherCoveredServices?.length ?? 0,
    sbc.limits?.length ?? 0,
    sbc.examples?.length ?? 0,
  ].reduce((a, b) => a + b, 0);
  return (
    <details className="rounded-control border border-line bg-gray-50 text-xs text-gray-700">
      <summary className="cursor-pointer px-2 py-1.5 font-medium">Show what the SBC says ({count} items)</summary>
      <div className="px-2 pb-2 space-y-2 min-w-0">
        {sbc.outOfNetwork && (
          <p className="break-words">
            <span className="font-medium">Out-of-network care:</span> {outOfNetworkText(plan)}
          </p>
        )}
        {list('Not counted toward the out-of-pocket limit', sbc.notInOopLimit)}
        {list('Covered before the deductible', sbc.coveredBeforeDeductible)}
        {list(
          'Services the calculator does not price',
          sbc.otherRows.map((r) => `${r.label}: ${r.inNetwork}${r.outOfNetwork ? ` (out-of-network: ${r.outOfNetwork})` : ''}${r.limits ? `. ${r.limits}` : ''}`)
        )}
        {list('Caps and penalties', sbc.limits?.map((l) => `${SERVICE_SHORT_LABELS[l.service]}: ${l.text}`))}
        {list('Not covered by the plan', sbc.excludedServices)}
        {list('Other covered services', sbc.otherCoveredServices)}
        {list('Coverage examples', sbc.examples?.map((e) => `${SBC_EXAMPLE_LABELS[e.key]}: ${money(e.totalCost)} total cost, you pay ${money(e.youPay)}`))}
      </div>
    </details>
  );
}
