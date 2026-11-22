'use client';

import { useId } from 'react';
import HelpTip from './HelpTip';

export default function NumberField({
  label,
  tooltip,
  value,
  onChange,
  min = 0,
}: {
  label: string;
  tooltip?: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
}) {
  const id = useId();
  return (
    <div className="min-w-0">
      <div className="mb-1 flex min-w-0 items-end gap-0.5">
        <label htmlFor={id} className="min-w-0 break-words text-xs font-medium text-gray-700">
          {label}
        </label>
        {tooltip && (
          <span className="-mb-1 shrink-0">
            <HelpTip label={label.toLowerCase()}>{tooltip}</HelpTip>
          </span>
        )}
      </div>
      <input
        id={id}
        type="number"
        inputMode="numeric"
        min={min}
        value={value || ''}
        // Counts can't be negative, whatever is typed (the min attribute only affects the spinner).
        onChange={(e) => onChange(Math.max(0, parseInt(e.target.value) || 0))}
        onFocus={(e) => e.target.select()}
        className="w-full min-w-0 border px-2.5 py-2 text-sm tnum"
        placeholder="0"
      />
    </div>
  );
}
