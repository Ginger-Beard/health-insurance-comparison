'use client';

import { useEffect, useId, useState } from 'react';
import { describeShareLong } from '@/lib/planDisplay';
import type { CostShare, CostShareKind } from '@/lib/schema';

export const COST_SHARE_KIND_LABELS: Record<CostShareKind, string> = {
  copay: 'Flat copay',
  coinsurance: '% after deductible',
  copayAfterDeductible: 'Copay after deductible',
  copayPlusCoinsurance: 'Copay + %',
  perDayCopay: 'Copay per day',
  specialty: 'Specialty drug %',
  notCovered: 'Not covered (you pay the full price)',
};

const KIND_ORDER: CostShareKind[] = ['copay', 'coinsurance', 'copayAfterDeductible', 'copayPlusCoinsurance', 'perDayCopay', 'specialty', 'notCovered'];

const toPct = (rate: number) => Math.round(rate * 1e6) / 1e4;
const fromPct = (pct: number) => Math.min(1, Math.max(0, pct / 100));

/** Numbers that can be carried from one kind to another. */
function carried(share: CostShare) {
  let amount: number | undefined;
  let rate: number | undefined;
  let deductibleShare: number | undefined;
  let doctorFees: { rate: number } | undefined;
  let maxDays: number | undefined;
  let maxPerFill: number | undefined;
  switch (share.kind) {
    case 'copay':
      amount = share.amount;
      deductibleShare = share.deductibleShare;
      doctorFees = share.doctorFees;
      break;
    case 'coinsurance':
      rate = share.rate;
      break;
    case 'copayAfterDeductible':
      amount = share.amount;
      break;
    case 'copayPlusCoinsurance':
      amount = share.copay;
      rate = share.rate;
      break;
    case 'perDayCopay':
      amount = share.amount;
      deductibleShare = share.deductibleShare;
      doctorFees = share.doctorFees;
      maxDays = share.maxDays;
      break;
    case 'specialty':
      rate = share.rate;
      maxPerFill = share.maxPerFill;
      break;
    case 'notCovered':
      break;
  }
  return { amount, rate, deductibleShare, doctorFees, maxDays, maxPerFill };
}

/** Switch kinds, keeping any numbers that still make sense. */
export function convertShare(share: CostShare, kind: CostShareKind): CostShare {
  if (share.kind === kind) return share;
  const c = carried(share);
  const ds = { ...(c.deductibleShare === undefined ? {} : { deductibleShare: c.deductibleShare }), ...(c.doctorFees ? { doctorFees: c.doctorFees } : {}) };
  switch (kind) {
    case 'copay':
      return { kind, amount: c.amount ?? 0, ...ds };
    case 'coinsurance':
      return { kind, rate: c.rate ?? 0 };
    case 'copayAfterDeductible':
      return { kind, amount: c.amount ?? 0 };
    case 'copayPlusCoinsurance':
      return { kind, copay: c.amount ?? 0, rate: c.rate ?? 0 };
    case 'perDayCopay':
      return { kind, amount: c.amount ?? 0, maxDays: c.maxDays ?? 5, ...ds };
    case 'specialty':
      return { kind, rate: c.rate ?? 0, maxPerFill: c.maxPerFill ?? 250, afterDeductible: false };
    case 'notCovered':
      return { kind };
  }
}

/** Small labelled number input that keeps what the user is typing. Empty means 0. */
export function NumInput({
  label,
  value,
  onChange,
  prefix,
  suffix,
  max,
  step = 'any',
  invalid,
  hideLabel,
  ariaLabel,
  className = '',
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  prefix?: string;
  suffix?: string;
  max?: number;
  step?: string;
  invalid?: boolean;
  hideLabel?: boolean;
  /** Overrides the accessible name when several fields share the same visible label (e.g. one per coverage tier). */
  ariaLabel?: string;
  className?: string;
}) {
  const id = useId();
  const [text, setText] = useState(value ? String(value) : '');
  useEffect(() => {
    if ((parseFloat(text) || 0) !== value) setText(value ? String(value) : '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <div className={`min-w-0 ${className}`}>
      <label htmlFor={id} className={hideLabel ? 'sr-only' : 'field-label'}>
        {label}
      </label>
      <div className="flex items-center gap-1 min-w-0">
        {prefix && <span className="text-sm text-gray-600">{prefix}</span>}
        <input
          id={id}
          type="number"
          inputMode="decimal"
          min="0"
          max={max}
          step={step}
          value={text}
          placeholder="0"
          aria-label={ariaLabel}
          aria-invalid={invalid || undefined}
          onChange={(e) => {
            setText(e.target.value);
            onChange(parseFloat(e.target.value) || 0);
          }}
          onFocus={(e) => e.target.select()}
          className={`w-full min-w-0 border px-2.5 py-2 text-sm tnum ${invalid ? 'border-red-500' : 'border-gray-300'}`}
        />
        {suffix && <span className="text-sm text-gray-600">{suffix}</span>}
      </div>
    </div>
  );
}

/** Compact editor for one `CostShare`: pick a kind, fill in only the numbers that kind needs. */
export default function CostShareInput({
  value,
  onChange,
  label,
  invalid,
}: {
  value: CostShare;
  onChange: (next: CostShare) => void;
  /** Accessible name, e.g. "Primary care visit". */
  label: string;
  invalid?: boolean;
}) {
  const selectId = useId();
  const hasDeductibleShare = value.kind === 'copay' || value.kind === 'perDayCopay';
  const dedShare = hasDeductibleShare ? value.deductibleShare : undefined;

  return (
    <div className="min-w-0">
      <div className="grid grid-cols-2 gap-2 min-w-0">
        <div className="min-w-0 col-span-2 sm:col-span-1">
          <label htmlFor={selectId} className="field-label">
            {`${label}: type`}
          </label>
          <select
            id={selectId}
            value={value.kind}
            onChange={(e) => onChange(convertShare(value, e.target.value as CostShareKind))}
            className="w-full min-w-0 border px-2.5 py-2 text-sm"
          >
            {KIND_ORDER.map((k) => (
              <option key={k} value={k}>
                {COST_SHARE_KIND_LABELS[k]}
              </option>
            ))}
          </select>
        </div>

        {value.kind === 'copay' && (
          <NumInput label={`${label}: copay amount`} value={value.amount} prefix="$" invalid={invalid} onChange={(amount) => onChange({ ...value, amount })} />
        )}
        {value.kind === 'coinsurance' && (
          <NumInput
            label={`${label}: you pay (percent)`}
            value={toPct(value.rate)}
            suffix="%"
            max={100}
            invalid={invalid}
            onChange={(v) => onChange({ ...value, rate: fromPct(v) })}
          />
        )}
        {value.kind === 'copayAfterDeductible' && (
          <NumInput label={`${label}: copay amount`} value={value.amount} prefix="$" invalid={invalid} onChange={(amount) => onChange({ ...value, amount })} />
        )}
        {value.kind === 'copayPlusCoinsurance' && (
          <>
            <NumInput label={`${label}: copay amount`} value={value.copay} prefix="$" invalid={invalid} onChange={(copay) => onChange({ ...value, copay })} />
            <NumInput
              label={`${label}: plus percent`}
              value={toPct(value.rate)}
              suffix="%"
              max={100}
              invalid={invalid}
              onChange={(v) => onChange({ ...value, rate: fromPct(v) })}
            />
          </>
        )}
        {value.kind === 'perDayCopay' && (
          <>
            <NumInput label={`${label}: copay per day`} value={value.amount} prefix="$" invalid={invalid} onChange={(amount) => onChange({ ...value, amount })} />
            <NumInput
              label={`${label}: maximum days`}
              value={value.maxDays}
              step="1"
              invalid={invalid}
              onChange={(maxDays) => onChange({ ...value, maxDays })}
            />
            <label className="col-span-2 flex items-center gap-2 text-xs text-gray-700">
              <input
                type="checkbox"
                checked={!!value.perYear}
                onChange={(e) => onChange({ ...value, perYear: e.target.checked })}
                className="h-4 w-4"
              />
              The day limit is per year (not per stay)
            </label>
          </>
        )}
        {value.kind === 'specialty' && (
          <>
            <NumInput
              label={`${label}: you pay (percent)`}
              value={toPct(value.rate)}
              suffix="%"
              max={100}
              invalid={invalid}
              onChange={(v) => onChange({ ...value, rate: fromPct(v) })}
            />
            <NumInput
              label={`${label}: maximum per fill`}
              value={value.maxPerFill}
              prefix="$"
              invalid={invalid}
              onChange={(maxPerFill) => onChange({ ...value, maxPerFill })}
            />
            <label className="col-span-2 flex items-center gap-2 text-xs text-gray-700">
              <input
                type="checkbox"
                checked={value.afterDeductible}
                onChange={(e) => onChange({ ...value, afterDeductible: e.target.checked })}
                className="h-4 w-4"
              />
              Only after the deductible is met
            </label>
          </>
        )}
      </div>

      {hasDeductibleShare && (value.kind === 'copay' || value.kind === 'perDayCopay') && (
        <details className="mt-1.5 text-xs text-gray-600" open={!!value.doctorFees || (dedShare !== undefined && dedShare > 0)}>
          <summary className="cursor-pointer select-none">Advanced</summary>
          <div className="mt-1.5 max-w-xs space-y-1.5">
            <label className="flex items-start gap-2 text-gray-700">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4"
                checked={!!value.doctorFees || (dedShare !== undefined && dedShare > 0)}
                onChange={(e) => {
                  const { deductibleShare: _d, doctorFees: _f, ...rest } = value;
                  onChange(e.target.checked ? ({ ...rest, doctorFees: { rate: 0 } } as CostShare) : (rest as CostShare));
                }}
              />
              <span>Doctor or surgeon fees go to the deductible (the copay covers the facility only)</span>
            </label>
            {(!!value.doctorFees || (dedShare !== undefined && dedShare > 0)) && (
              <>
                <NumInput
                  label={`${label}: doctor fees after the deductible (percent you pay)`}
                  value={toPct(value.doctorFees?.rate ?? 0)}
                  suffix="%"
                  max={100}
                  onChange={(v) => onChange({ ...value, doctorFees: { rate: fromPct(v) } })}
                />
                <NumInput
                  label={`${label}: doctor part of the bill (percent; 0 = the survey's figure)`}
                  value={toPct(dedShare ?? 0)}
                  suffix="%"
                  max={100}
                  onChange={(v) => {
                    const { deductibleShare: _drop, ...rest } = value;
                    onChange(v > 0 ? ({ ...rest, doctorFees: value.doctorFees ?? { rate: 0 }, deductibleShare: fromPct(v) } as CostShare) : ({ ...rest, doctorFees: value.doctorFees ?? { rate: 0 } } as CostShare));
                  }}
                />
                <p className="text-gray-500">The survey’s share of such bills paid to separately billing doctors is used unless you type your own.</p>
              </>
            )}
          </div>
        </details>
      )}

      <p className="mt-1 text-xs text-gray-600 break-words">{describeShareLong(value)}</p>
    </div>
  );
}
