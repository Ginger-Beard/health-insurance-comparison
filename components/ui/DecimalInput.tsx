'use client';

import { useEffect, useState } from 'react';

/** Number input that keeps what the user is typing (so "148." doesn't collapse) and supports decimals. */
export default function DecimalInput({
  value,
  onChange,
  step = '0.01',
  placeholder,
  className = '',
  ariaLabel,
  id,
}: {
  value: number;
  onChange: (v: number) => void;
  step?: string;
  placeholder?: string;
  className?: string;
  ariaLabel?: string;
  id?: string;
}) {
  const [text, setText] = useState(value ? String(value) : '');
  useEffect(() => {
    if ((parseFloat(text) || 0) !== value) setText(value ? String(value) : '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <input
      type="number"
      min="0"
      step={step}
      value={text}
      id={id}
      inputMode="decimal"
      aria-label={ariaLabel}
      onChange={(e) => {
        setText(e.target.value);
        // Amounts and rates can't be negative, whatever is typed (the min attribute only affects the spinner).
        onChange(Math.max(0, parseFloat(e.target.value) || 0));
      }}
      onFocus={(e) => e.target.select()}
      className={`w-full min-w-0 border rounded-control px-2.5 py-2 text-sm tnum ${/\bborder-(?!x|y|t|b|l|r)\w/.test(className) ? '' : 'border-gray-300'} ${className}`}
      placeholder={placeholder}
    />
  );
}
