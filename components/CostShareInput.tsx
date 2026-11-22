'use client';

import { useEffect, useId, useState } from 'react';
import { describeShare } from '@/lib/calculator';
import type { CostShare, CostShareKind } from '@/lib/schema';

export const COST_SHARE_KIND_LABELS: Record<CostShareKind, string> = {
  copay: 'Flat copay',
  coinsurance: '% after deductible',
  copayAfterDeductible: 'Copay after deductible',
  copayPlusCoinsurance: 'Copay + %',
  perDayCopay: 'Copay per day',
  specialty: 'Specialty drug %',
};

const KIND_ORDER: CostShareKind[] = ['copay', 'coinsurance', 'copayAfterDeductible', 'copayPlusCoinsurance', 'perDayCopay', 'specialty'];

const toPct = (rate: number) => Math.round(rate * 1e6) / 1e4;
const fromPct = (pct: number) => Math.min(1, Math.max(0, pct / 100));

/** Numbers that can be carried from one kind to another. */
function carried(share: CostShare) {
  let amount: number | undefined;
  let rate: number | undefined;
  let deductibleShare: number | undefined;
  let maxDays: number | undefined;
  let maxPerFill: number | undefined;
  switch (share.kind) {
    case 'copay':
      amount = share.amount;
      deductibleShare = share.deductibleShare;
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
      maxDays = share.maxDays;
      break;
    case 'specialty':
      rate = share.rate;
      maxPerFill = share.maxPerFill;
      break;
  }
  return { amount, rate, deductibleShare, maxDays, maxPerFill };
}

/** Switch kinds, keeping any numbers that still make sense. */
export function convertShare(share: CostShare, kind: CostShareKind): CostShare {
  if (share.kind === kind) return share;
  const c = carried(share);
  const ds = c.deductibleShare === undefined ? {} : { deductibleShare: c.deductibleShare };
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

      {hasDeductibleShare && (
        <details className="mt-1.5 text-xs text-gray-600" open={dedShare !== undefined && dedShare > 0}>
          <summary className="cursor-pointer select-none">Advanced</summary>
          <div className="mt-1.5 max-w-xs">
            <NumInput
              label={`${label}: doctor fees that count toward the deductible (percent of the bill)`}
              value={toPct(dedShare ?? 0)}
              suffix="%"
              max={100}
              onChange={(v) => {
                if (value.kind !== 'copay' && value.kind !== 'perDayCopay') return;
                if (v > 0) onChange({ ...value, deductibleShare: fromPct(v) });
                else {
                  const { deductibleShare: _drop, ...rest } = value;
                  onChange(rest as CostShare);
                }
              }}
            />
            <p className="mt-1 text-gray-500">
              Use only if the plan says doctor or surgeon fees are covered after the deductible while the facility fee is a copay.
            </p>
          </div>
        </details>
      )}

      <p className="mt-1 text-xs text-gray-600 break-words">{describeShare(value)}</p>
    </div>
  );
}
