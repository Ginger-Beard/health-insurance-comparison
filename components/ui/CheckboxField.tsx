'use client';

import HelpTip from './HelpTip';

/** A checkbox with its label; optional help (a separate button, so the label stays the accessible name) and description. */
export default function CheckboxField({
  label,
  tooltip,
  description,
  checked,
  onChange,
}: {
  label: string;
  tooltip?: string;
  description?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex min-w-0 items-start gap-1">
      <label className="flex min-w-0 cursor-pointer items-start gap-2.5 py-0.5 text-sm text-gray-800">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 h-[18px] w-[18px] shrink-0" />
        <span className="min-w-0 break-words">
          {label}
          {description && <span className="mt-0.5 block text-xs text-gray-600">{description}</span>}
        </span>
      </label>
      {tooltip && (
        <span className="-mt-0.5 shrink-0">
          <HelpTip label={label.toLowerCase()} align="end">
            {tooltip}
          </HelpTip>
        </span>
      )}
    </div>
  );
}
