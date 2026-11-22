'use client';

import { useEffect, useState } from 'react';

/** Number input for an odds value: keeps what is being typed while the stored value stays clamped. */
export default function OddsInput({
  value,
  onChange,
  step,
  max,
  label,
}: {
  value: number;
  onChange: (v: number) => void;
  step: string;
  max?: number;
  label?: string;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    if ((parseFloat(text) || 0) !== value) setText(String(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <input
      type="number"
      min="0"
      max={max}
      step={step}
      value={text}
      aria-label={label}
      onChange={(e) => {
        setText(e.target.value);
        let v = parseFloat(e.target.value);
        if (!isFinite(v) || v < 0) v = 0;
        if (max !== undefined && v > max) v = max;
        onChange(v);
      }}
      onFocus={(e) => e.target.select()}
      className="w-20 border border-gray-300 rounded px-2 py-1 text-sm"
    />
  );
}
