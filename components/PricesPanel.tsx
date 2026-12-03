'use client';

// "Assumed prices (advanced)": the optional anchor question first, then every price at both levels
// with where it came from (survey typical/high, your visit cost, your own figure, network lookup,
// unsourced default). The rules live in lib/priceBasis.ts.

import { useEffect, useState } from 'react';
import { ANCHOR_SCALED_KEYS, workspaceRegion } from '@/lib/priceBasis';
import type { PriceOrigin } from '@/lib/priceBasis';
import { PRICE_KEYS } from '@/lib/schema';
import type { PriceAssumptions } from '@/lib/schema';
import { taxData } from '@/lib/tax';
import { priceTableFor } from '@/data/prices';
import { trendPercent, trendSummary } from '@/lib/trend';
import { usePriceBook, useWorkspaceStore } from '@/lib/workspaceStore';
import { networkOverrides } from './NetworkPrices';
import { formatCurrency } from '@/lib/format';

export const priceLabels: Record<keyof PriceAssumptions, string> = {
  pcp: 'Primary care visit',
  specialist: 'Specialist visit',
  telehealth: 'Telehealth visit',
  urgentCare: 'Urgent care visit',
  emergencyRoom: 'Emergency room visit',
  inpatientPerDay: 'Hospital, per night',
  outpatientSurgery: 'Outpatient surgery',
  mentalHealth: 'Mental health visit',
  physicalTherapy: 'Physical therapy visit',
  chiroAcupuncture: 'Chiro / acupuncture visit',
  labXray: 'Lab test / X-ray',
  echo: 'Echocardiogram / ultrasound',
  imaging: 'MRI / CT scan',
  rxGeneric: 'Generic, per fill',
  rxPreferred: 'Preferred brand, per fill',
  rxNonPreferred: 'Non-preferred brand, per fill',
  rxSpecialty: 'Specialty, per fill',
  delivery: 'Childbirth (delivery)',
};

const ORIGIN_TONE: Record<PriceOrigin, string> = {
  survey: 'text-gray-600',
  anchor: 'text-accent-800',
  override: 'text-accent-800',
  default: 'text-caution-700',
};

/** A dollar box that can be empty (no figure). */
function OptionalAmount({ value, onChange, placeholder, label, id }: { value: number | undefined; onChange: (v: number | null) => void; placeholder?: string; label: string; id?: string }) {
  const [text, setText] = useState(value !== undefined ? String(value) : '');
  useEffect(() => {
    const cur = text.trim() === '' ? undefined : parseFloat(text);
    if (cur !== value) setText(value !== undefined ? String(value) : '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <span className="relative block">
      <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-gray-500">$</span>
      <input
        id={id}
        type="number"
        min="0"
        step="1"
        inputMode="decimal"
        aria-label={label}
        value={text}
        placeholder={placeholder}
        onFocus={(e) => e.target.select()}
        onChange={(e) => {
          setText(e.target.value);
          const v = parseFloat(e.target.value);
          onChange(e.target.value.trim() === '' || !Number.isFinite(v) ? null : Math.max(0, v));
        }}
        className="w-full min-w-0 rounded-control border border-gray-300 px-2.5 py-2 pl-6 text-sm tnum placeholder:text-gray-400"
      />
    </span>
  );
}

export default function PricesPanel() {
  const { workspace, dispatch } = useWorkspaceStore();
  const book = usePriceBook();
  const { priceBasis, tax, planSet } = workspace;
  const overrides = networkOverrides(planSet.plans);
  const anyOverride = Object.keys(overrides).length > 0;
  const region = workspaceRegion(workspace);
  const table = priceTableFor(planSet.planYear);
  const anchor = priceBasis.anchorVisit;
  // The survey's typical primary-care price at plan-year prices (the anchor's scaling base).
  const surveyPcp = book.pcp.survey ? (book.pcp.anchorBase ?? Math.round(book.pcp.survey.typical * (book.pcp.trend ?? 1))) : undefined;
  const trend = trendSummary(table.dataYear, planSet.planYear, 'price');

  return (
    <div className="min-w-0">
      <div className="mb-4 rounded-control bg-gray-50 p-3" data-testid="anchor-question">
        <label htmlFor="anchor-visit" className="block text-sm font-medium text-ink">
          What did a regular doctor visit cost you before insurance? <span className="font-normal text-gray-600">(optional)</span>
        </label>
        <p className="mb-2 mt-0.5 text-xs text-gray-600">Your own bill (the &ldquo;allowed amount&rdquo; on an Explanation of Benefits) is the best guide to prices where you get care; it also adjusts the other visit prices.</p>
        <div className="max-w-[10rem]">
          <OptionalAmount id="anchor-visit" label="What a regular doctor visit cost you before insurance" value={anchor} placeholder={surveyPcp ? String(surveyPcp) : undefined} onChange={(v) => dispatch({ type: 'setAnchorVisit', value: v && v > 0 ? v : null })} />
        </div>
        {anchor !== undefined && surveyPcp !== undefined && surveyPcp > 0 && (
          <p className="mt-1 text-xs text-gray-700" data-testid="anchor-effect">
            Primary care uses {formatCurrency(anchor)}; {ANCHOR_SCALED_KEYS.map((k) => priceLabels[k].toLowerCase().replace(' visit', '')).join(', ')} visits are scaled by {(anchor / surveyPcp).toFixed(2)}× (your figure ÷ the survey&rsquo;s typical {formatCurrency(surveyPcp)}). Tests, hospital and drug prices are unchanged.
          </p>
        )}
      </div>

      <p className="mb-2 text-xs text-gray-600">
        Prices before insurance, from the {table.dataYear} Medical Expenditure Panel Survey (AHRQ) of privately insured people under 65,{' '}
        {trend.factor > 1
          ? `scaled to ${planSet.planYear} by CMS projected growth in health care prices, by type of service (about ${trendPercent(trend.factor)}${trend.heldAtLastYear ? `, held at ${trend.usedYear}` : ''}).`
          : `in ${table.dataYear} dollars.`}{' '}
        They only matter where a plan
        charges the full price before the deductible or a percentage after it. <span className="font-medium">Typical</span> is a usual bill; <span className="font-medium">high</span> is what bills average once
        hospital-owned sites and extra services are counted. Type your own figure to use it at both levels.
        {anyOverride && ' A plan with network prices (see Network prices) uses its own figure where one is marked below; these prices still apply to every other plan.'}
      </p>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-gray-700">
        <label htmlFor="price-state">Region:</label>
        <select id="price-state" value={tax.state ?? ''} onChange={(e) => dispatch({ type: 'setTax', patch: { state: e.target.value || null } })} className="min-w-0 max-w-[12rem] border px-2 py-1 text-xs">
          <option value="">Not chosen (national figures)</option>
          {taxData.states.map((st) => (
            <option key={st.code} value={st.code}>
              {st.name}
            </option>
          ))}
        </select>
        <span data-testid="price-region">{region ? `${region} census region figures where the survey has enough cases.` : 'National figures.'} Same state as under Taxes.</span>
      </div>

      <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
        {PRICE_KEYS.map((k) => {
          const p = book[k];
          const own = priceBasis.overrides[k];
          return (
            <div key={k} className="min-w-0 text-xs text-gray-700" data-testid={`price-row-${k}`}>
              <label htmlFor={`price-${k}`} className="mb-1 block break-words font-medium">
                {priceLabels[k]}
              </label>
              <div className="flex items-center gap-2">
                <div className="w-24 shrink-0">
                  <OptionalAmount id={`price-${k}`} label={`${priceLabels[k]}: your own figure`} value={own} placeholder="yours" onChange={(v) => dispatch({ type: 'setPriceOverrides', patch: { [k]: v } })} />
                </div>
                <span className="tnum" data-testid={`price-levels-${k}`}>
                  {p.typical === p.high ? (
                    <>{formatCurrency(p.typical)} at both levels</>
                  ) : (
                    <>
                      typical {formatCurrency(p.typical)} · high {formatCurrency(p.high)}
                    </>
                  )}
                </span>
              </div>
              <span className={`mt-0.5 block break-words ${ORIGIN_TONE[p.origin]}`} data-testid={`price-source-${k}`}>
                {p.label}
                {p.survey && p.origin === 'survey' ? ` (${p.survey.n.toLocaleString('en-US')}+ cases${p.trend ? `; ×${p.trend.toFixed(2)} to ${planSet.planYear} prices` : ''})` : ''}
              </span>
              {overrides[k] && (
                <span className="mt-0.5 block break-words text-green-700" data-testid={`price-override-${k}`}>
                  Network price on {overrides[k]!.map((o) => `${o.name} (${formatCurrency(o.value)})`).join(', ')}
                </span>
              )}
            </div>
          );
        })}
      </div>
      <button onClick={() => dispatch({ type: 'resetPrices' })} className="btn-quiet btn-sm mt-4">
        Back to survey prices
      </button>
    </div>
  );
}
