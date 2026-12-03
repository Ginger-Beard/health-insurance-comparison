'use client';

import { useEffect, useState } from 'react';

/**
 * A money field where "empty" is its own value (null), distinct from 0, for amounts that must be
 * entered (premiums: $0 is a valid premium). Keeps what is being typed ("148." does not collapse).
 * A negative number is never passed on: `onInvalid(true)` is called instead so the caller can say
 * why, and `onInvalid(false)` once the field is valid again.
 */
export default function OptionalMoneyInput({
  value,
  onChange,
  onInvalid,
  step = '0.01',
  placeholder,
  className = '',
  ariaLabel,
  id,
  missing,
  describedBy,
}: {
  value: number | null;
  onChange: (v: number | null) => void;
  onInvalid?: (invalid: boolean) => void;
  step?: string;
  placeholder?: string;
  className?: string;
  ariaLabel?: string;
  id?: string;
  /** Marks the field as still needing a value (styling and `data-missing`). */
  missing?: boolean;
  describedBy?: string;
}) {
  const [text, setText] = useState(value === null ? '' : String(value));
  const [invalid, setInvalid] = useState(false);
  useEffect(() => {
    const typed = text.trim() === '' ? null : parseFloat(text);
    if (invalid) return;
    if (typed !== value && !(typed !== null && Number.isNaN(typed))) setText(value === null ? '' : String(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  const flag = (bad: boolean) => {
    setInvalid(bad);
    onInvalid?.(bad);
  };
  return (
    <input
      type="number"
      min="0"
      step={step}
      value={text}
      id={id}
      inputMode="decimal"
      aria-label={ariaLabel}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      data-missing={missing ? 'true' : undefined}
      onChange={(e) => {
        const raw = e.target.value;
        setText(raw);
        if (raw.trim() === '') {
          // A lone "-" or "." reads as empty while typing; wait for the rest.
          if (e.target.validity?.badInput) return;
          flag(false);
          onChange(null);
          return;
        }
        const n = parseFloat(raw);
        if (!Number.isFinite(n)) return;
        if (n < 0) {
          flag(true);
          return;
        }
        flag(false);
        onChange(n);
      }}
      onFocus={(e) => e.target.select()}
      className={`w-full min-w-0 rounded-control border px-2.5 py-2 text-sm tnum ${
        invalid ? 'border-red-500 bg-red-50' : missing ? 'border-caution-300 bg-caution-50' : 'border-gray-300'
      } ${className}`}
      placeholder={placeholder}
    />
  );
}
