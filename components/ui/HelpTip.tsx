'use client';

// Help that works with a mouse, a finger and a keyboard. A small round "i" button (kept outside
// any <label>, so it never changes a field's accessible name) toggles a popover. Hovering with a
// mouse also shows it. Escape, a tap elsewhere or moving focus away closes it. The popover is
// clamped horizontally so it never runs off a phone screen.

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';

export default function HelpTip({ label, children, align = 'auto' }: { label: string; children: React.ReactNode; align?: 'auto' | 'start' | 'end' }) {
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [shift, setShift] = useState(0);
  const wrap = useRef<HTMLSpanElement>(null);
  const pop = useRef<HTMLSpanElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) {
        setOpen(false);
        setPinned(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        setPinned(false);
      }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  // Keep the popover on screen: measure after it renders and shift it sideways if needed.
  useLayoutEffect(() => {
    if (!open || !pop.current) return;
    const r = pop.current.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const margin = 12;
    let dx = 0;
    if (r.right > vw - margin) dx = vw - margin - r.right;
    if (r.left + dx < margin) dx = margin - r.left;
    setShift((s) => s + dx);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const show = (v: boolean) => {
    if (!v) setShift(0);
    setOpen(v);
  };

  return (
    <span
      ref={wrap}
      className="relative inline-flex align-middle"
      onMouseEnter={(e) => (e.nativeEvent as PointerEvent).pointerType !== 'touch' && show(true)}
      onMouseLeave={() => !pinned && show(false)}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => {
          const next = !(open && pinned);
          setPinned(next);
          show(next);
        }}
        onBlur={(e) => {
          if (!wrap.current?.contains(e.relatedTarget as Node)) {
            setPinned(false);
            show(false);
          }
        }}
        className="-my-1 inline-flex h-8 w-8 items-center justify-center rounded-full text-accent-600 hover:bg-accent-50"
        data-testid="help-button"
      >
        <span className="sr-only">About {label}</span>
        <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
          <circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <rect x="7.3" y="7" width="1.4" height="4.6" rx="0.7" fill="currentColor" />
          <circle cx="8" cy="4.8" r="0.9" fill="currentColor" />
        </svg>
      </button>
      {open && (
        <span
          ref={pop}
          id={id}
          role="note"
          style={{ transform: align === 'auto' ? `translateX(calc(-50% + ${shift}px))` : `translateX(${shift}px)` }}
          className={`absolute top-full z-40 mt-1 block w-72 max-w-[calc(100vw-1.5rem)] rounded-control bg-gray-900 px-3 py-2 text-left text-xs font-normal leading-relaxed text-white shadow-overlay ${
            align === 'end' ? 'right-0' : align === 'start' ? 'left-0' : 'left-1/2'
          }`}
        >
          {children}
        </span>
      )}
    </span>
  );
}
