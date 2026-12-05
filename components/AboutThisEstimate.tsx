'use client';

// "This is an estimate only": a short fixed opening and the calculator's own method notes,
// then sentences and lists computed from the loaded plans (their SBC details when imported)
// and the tax settings. The wording lives in lib/aboutEstimate.ts, where it is unit-tested.

import { useMemo, useState } from 'react';
import { familyStyleText, networkPricesText, notIncludedGroups, populationText, surveyText, taxText } from '@/lib/aboutEstimate';
import { beyondSurveyAge, CARE_LABELS, profileBandForAge, tableCorrelation } from '@/lib/populationSim';
import { SERVICE_KEYS } from '@/lib/schema';
import { doctorFeeShareFor } from '@/lib/surveyTables';
import { personAge } from '@/lib/household';
import { profileTableFor } from '@/data/profiles';
import { useSimulation } from './SimulationProvider';
import { workspaceRegion } from '@/lib/priceBasis';
import { priceTableFor } from '@/data/prices';
import type { AboutGroup } from '@/lib/aboutEstimate';
import { trendFreshness, userFreshness } from '@/lib/freshness';
import { trendSummary } from '@/lib/trend';
import { acaOopLimitsFor } from '@/lib/tax';
import { workspaceHsa } from '@/lib/comparison';
import CorrectionsLink from './CorrectionsLink';
import { usePriceBook, useWorkspace } from '@/lib/workspaceStore';
import Disclosure from './ui/Disclosure';

export default function AboutThisEstimate() {
  const ws = useWorkspace();
  const plans = ws.planSet.plans;
  const capYear = ws.planSet.planYear;
  const peopleOnTier = ws.household.tier !== 'employee';
  const family = useMemo(() => {
    const cap = acaOopLimitsFor(capYear);
    return familyStyleText(plans, peopleOnTier && cap ? { amount: cap.selfOnly, year: cap.year } : null);
  }, [plans, capYear, peopleOnTier]);
  const peopleCount = ws.household.people.length;
  const firstHsa = plans.find((p) => p.hsaEligible);
  const ownHsa = firstHsa ? workspaceHsa(ws, firstHsa).ownAnnual : undefined;
  const tax = useMemo(() => taxText(ws.tax, plans, ws.planSet.planYear, peopleCount, ownHsa), [ws.tax, plans, ws.planSet.planYear, peopleCount, ownHsa]);
  const freshness = useMemo(() => {
    const notices = userFreshness(ws.planSet.planYear, ws.tax.state);
    const trend = trendFreshness(ws.planSet.planYear);
    return `${notices.length ? `Tax figures: ${notices.join(' ')}` : 'Tax figures: current for this plan year.'}${trend.length ? ` Medical cost growth: ${trend.join(' ')}` : ''}`;
  }, [ws.planSet.planYear, ws.tax.state]);
  const groups = useMemo(() => notIncludedGroups(plans), [plans]);
  const network = useMemo(() => networkPricesText(plans, ws.estimateMode, ws.planSet.planYear), [plans, ws.estimateMode, ws.planSet.planYear]);
  const book = usePriceBook();
  const region = workspaceRegion(ws);
  const survey = useMemo(() => {
    const table = priceTableFor(ws.planSet.planYear);
    return surveyText({ book, region, level: ws.priceLevel, anchorVisit: ws.priceBasis.anchorVisit, dataYear: table.dataYear, planYear: ws.planSet.planYear, citation: table.citation, trend: trendSummary(table.dataYear, ws.planSet.planYear, 'price') });
  }, [book, region, ws.priceLevel, ws.priceBasis.anchorVisit, ws.planSet.planYear]);

  const notIncluded = groups.reduce((n, g) => n + g.count, 0);
  const { population } = useSimulation();
  const popLines = useMemo(() => {
    if (!population) return null;
    const table = profileTableFor(ws.planSet.planYear);
    const regionalCategories = Object.values(population.scaling.regional).filter((x) => x.source === 'region').length;
    return populationText({
      dataYear: table.dataYear,
      planYear: ws.planSet.planYear,
      region,
      regionalCategories,
      unusualCare: ws.household.people.filter((p) => p.riskLevel !== 'typical').map((p) => ({ name: p.name, words: CARE_LABELS[p.riskLevel].toLowerCase() })),
      people: ws.household.people.length,
      networkPlans: plans.filter((p) => (population.scaling.networkCategories[p.id] ?? []).length > 0).map((p) => p.name),
      minBinSize: table.minBinSize,
      bands: table.ageBands.map((b) => ({ label: b.label, group: b.group, people: table.checks[b.key].people, meanTotal: table.checks[b.key].meanTotal })),
      persons: ws.household.people.map((p) => {
        const age = personAge(p);
        return { name: p.name, age, band: profileBandForAge(table, age).label, beyond: beyondSurveyAge(table, age) };
      }),
      citation: table.citation,
      trend: population.trend,
      familyCorrelation: population.drawn.correlated ? tableCorrelation(table) : null,
      expecting: population.drawn.expecting ? { name: ws.household.people.find((p) => p.expectingBaby)?.name ?? 'Someone', newbornIncluded: population.drawn.newbornIncluded } : null,
      preventiveRxPlans: plans.filter((p) => p.preventiveRxBeforeDeductible).map((p) => p.name),
      preventiveRxClasses: Object.values(table.preventiveRx.groups).map((g) => g.label),
      maternityPlans: plans.filter((p) => !!p.maternity).map((p) => p.name),
      notCoveredPlans: plans.filter((p) => SERVICE_KEYS.some((k) => p.services[k].kind === 'notCovered')).map((p) => p.name),
      doctorFeePlans: plans.filter((p) => SERVICE_KEYS.some((k) => { const sh = p.services[k]; return (sh.kind === 'copay' || sh.kind === 'perDayCopay') && !!sh.doctorFees && sh.deductibleShare === undefined; })).map((p) => p.name),
      erDoctorShare: doctorFeeShareFor(priceTableFor(ws.planSet.planYear), 'erVisitNotAdmitted', region)?.cell.share,
    });
  }, [population, ws.planSet.planYear, ws.household.people, region, plans]);

  return (
    <>
      <Disclosure
        title="About this estimate"
        headingLevel={2}
        id="about"
        summary={
          popLines
            ? `Replays real people’s years from the national survey; in-network care only, and ${notIncluded} thing${notIncluded === 1 ? '' : 's'} from the plan documents not counted.`
            : `In-network care only, survey prices unless looked up, and ${notIncluded} thing${notIncluded === 1 ? '' : 's'} from the plan documents not counted.`
        }
        hint="Read this before relying on a number."
      >
        <section aria-labelledby="about-estimate-title" data-testid="about-estimate" className="min-w-0 break-words text-sm text-gray-800">
          <h3 id="about-estimate-title" className="mb-1 text-base font-semibold text-ink">
            This is an estimate only
          </h3>
          <p className="mb-4 max-w-prose">
            Real costs depend on what your providers actually bill. Verify everything against each plan&apos;s Summary of Benefits and Coverage (SBC) and full plan documents before choosing a plan.
          </p>

          <h4 className="mb-1 font-semibold text-ink">How this estimate works</h4>
          <ul className="mb-4 ml-5 list-disc space-y-1 marker:text-gray-400">
            <li>In-network care only.</li>
            <li>Each person&apos;s deductible-eligible bills are assumed to be spread evenly through the year.</li>
            {family && <li data-testid="about-family">{family}</li>}
            <li>Plan rules come from the loaded plan set; caveats are listed on each plan&apos;s card under &quot;Notes for this plan&quot;.</li>
            <li data-testid="about-freshness">{freshness}</li>
            <li data-testid="about-sources">
              Tax figures come from the IRS and each state&apos;s own publication. <CorrectionsLink />
            </li>
          </ul>

          {popLines && (
            <>
              <h4 className="mb-1 font-semibold text-ink">Where the years come from</h4>
              <ul className="mb-4 ml-5 list-disc space-y-1 marker:text-gray-400" data-testid="about-population">
                {popLines.map((line, i) => (
                  <li key={i} data-testid={i === popLines.length - 1 ? 'about-citation' : undefined}>
                    {line}
                  </li>
                ))}
              </ul>
            </>
          )}

          {!popLines && (
          <>
          <h4 className="mb-1 font-semibold text-ink">Prices and odds</h4>
          <ul className="mb-4 ml-5 list-disc space-y-1 marker:text-gray-400" data-testid="about-survey">
            {survey.map((line, i) => (
              <li key={i} data-testid={i === survey.length - 1 ? 'about-citation' : undefined}>
                {line}
                {i === 0 && network ? ' Plans with network prices use those instead where they have one (below).' : ''}
              </li>
            ))}
          </ul>
          </>
          )}

          {network && (
            <>
              <h4 className="mb-1 font-semibold text-ink">Network prices</h4>
              <ul className="mb-4 ml-5 list-disc space-y-1 marker:text-gray-400" data-testid="about-network">
                {network.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            </>
          )}

          {tax && (
            <>
              <h4 className="mb-1 font-semibold text-ink">Taxes</h4>
              <p className="mb-4 max-w-prose" data-testid="about-taxes">
                {tax.join(' ')}
              </p>
            </>
          )}

          <h4 className="mb-2 font-semibold text-ink">Not included in these totals</h4>
          <div className="mb-4 divide-y divide-line rounded-control border border-line">
            {groups.map((g) => (
              <Group key={g.id} group={g} />
            ))}
          </div>
          <p>When in doubt, ask your benefits administrator.</p>
        </section>
      </Disclosure>

      <div className="flex gap-3 rounded-card bg-accent-50 px-4 py-3 text-sm text-accent-900" data-testid="privacy-note">
        <svg viewBox="0 0 16 16" width="18" height="18" className="mt-0.5 shrink-0 text-accent-700" aria-hidden="true">
          <rect x="3" y="7" width="10" height="7" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
        <p>
          <span className="font-semibold">Your privacy:</span> This calculator runs in your browser. Nothing you enter is sent anywhere, with one exception that only happens when you start it:
          &ldquo;Look up negotiated prices from RateCommons&rdquo; sends a plan&apos;s insurer, the network you pick, your state and a list of billing codes to RateCommons (ratecommons.org), a free
          public service not run by this project. Your household, premiums and everything else stay here. Your workspace is saved only in this browser&apos;s local storage; use Save to file to keep a
          copy and Reset to clear it.
        </p>
      </div>
    </>
  );
}

/** One collapsible topic. Collapsed by default; its lines are only rendered while it is open. */
function Group({ group: g }: { group: AboutGroup }) {
  const [open, setOpen] = useState(false);
  return (
    <details
      data-testid={`about-${g.id}`}
      className="min-w-0"
      open={open}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary className="cursor-pointer select-none px-3 py-2 font-medium hover:bg-gray-50">
        {g.title} <span className="font-normal text-gray-600">({g.count})</span>
      </summary>
      {open && (
        <ul className="min-w-0 space-y-1.5 px-3 pb-3 pt-0.5">
          {g.items.map((it, i) => (
            <li key={i} className="min-w-0">
              {it.label && <p className="font-medium">{it.label}</p>}
              <ul className="list-disc ml-5 space-y-0.5">
                {it.lines.map((line, j) => (
                  <li key={j} className="break-words">
                    {line}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
