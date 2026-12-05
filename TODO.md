# To do

Ideas that are planned but not started. Nothing here is built yet.

## Compare against a spouse's employer plans

Find the best overall arrangement for a household where two adults each have plans available through their own employer.

- Load a second plan set (the spouse's employer) alongside the first, with its own pay frequency and premiums.
- Evaluate every valid arrangement, not just plan against plan:
  - everyone on one employer's plan
  - each adult on their own employer's plan, with the children on one side or the other
  - one adult waiving coverage where the other employer allows it
- Price each arrangement with the existing engine: each plan only sees the people enrolled on it, so deductibles and out-of-pocket maximums accumulate separately per plan.
- Rules that change the answer and need inputs or data:
  - spousal surcharges and "working spouse" exclusions (extra premium, or no coverage, when the spouse has their own employer plan available)
  - opt-out or waiver payments
  - the HSA family contribution limit is shared between spouses; each employer's HSA deposit counts toward it
  - a general-purpose health FSA at either employer makes both spouses ineligible for HSA contributions
- Show the arrangements ranked in the comparison summary and the odds view, with the same per-plan breakdowns.
- Keep the input burden low: import the spouse's SBCs the same way, ask only for the premiums of the tiers each arrangement actually uses.

## Population estimate: next steps

- **Decide whether the detailed mode stays long term**, once the population estimate has been used for a season.
- **Pool several survey years** (for example 2022-2024, inflated to a common year) to firm up infants (146 surveyed in 2024, 9 bins) and rare heavy years, and to allow finer bins in the upper tail.
- **Within-family correlation is not modelled.** Each person's year is drawn independently; drawing whole survey families (MEPS has family identifiers) or a correlation adjustment would make multi-person heavy years more realistic.

## Survey prices and odds: next steps

The assumed prices and everyday odds now come from the 2024 MEPS tables (data/prices/, data/utilization/). Not built yet:

- **Widen "where do you get care" beyond the network lookup.** Today the only way to say "my doctors are hospital-owned" or "I use an independent office" is the Typical bills / High bills switch, the anchor question or a network lookup. A plain question (independent office, hospital-owned practice, don't know) could pick the office or hospital-outpatient figure per service for everyone, including plans without network prices.
- **Show an emergency visit as hospital fee + doctor + tests.** The survey's ER payment already combines the facility and the doctor (tests included); splitting it would let plans that charge the facility and the physician differently, or bill imaging separately, be priced properly.
- **Pool several survey years to firm up small cells.** Infants (under 2), childbirth stays (64 national stays in 2024, every region suppressed) and some hospital-outpatient test cells rest on few cases. Pooling 2022-2024 (with inflation to a common year) would let more regional and infant cells pass the 60-case and 30% relative-standard-error rules.
- **Inflation from the survey year to the plan year.** Prices are shown in 2024 dollars. A factor table from the CMS National Health Expenditure projections (Table 18) needs the ZIP downloaded by hand and `data/research/scripts/inflation.py` run on it, then a reviewed factor table and a source entry.

## State tax figures: confirm, update, model phase-outs

- **Confirm the unconfirmed groups** listed in docs/STATE_TAX_SOURCES.md, by a person reading each state's own publication (blocked sites in a browser): Colorado's 2027 graduated rates (Amendment 87; confirm with a Department of Revenue publication once the 2027 withholding tables are out), Maine's 2027 bracket thresholds, Michigan's 2027 exemption and whether the revenue trigger lowers the 4.25% rate, the Montana and North Dakota deductions, the Louisiana, Mississippi, New York and Virginia head-of-household deductions, and the HSA/Section 125/FSA treatment of the ~24 states still assumed to follow federal rules (California's HSA treatment first: it matters most for HSA plans). Also confirm the reading of the Georgia, Maryland, Nebraska, Oregon and Alabama revenue sites (no terms page linked).
- **Replace prior-year figures** when the states publish: 2026 schedules (many states), 2025 schedules for Idaho, Missouri, North Dakota and Vermont, and Nebraska's 2027 draft form (finals may differ). Add head-of-household schedules for Hawaii, New York, Vermont and Idaho (California's 2026 Schedule Z was added on 2026-12-04), and head-of-household deductions for Rhode Island, Wisconsin and California.
- **Confirm the head-of-household fallbacks**, by a person reading each state's own publication: where the data has no head-of-household figure, head of household uses the single-filer figure, labelled unconfirmed for head-of-household filers (`headOfHouseholdConfidence` in `data/tax/<year>.json`; the "Head of household" column of docs/STATE_TAX_SOURCES.md). For each, either add the state's head-of-household figure or record the source saying every filing status shares it (`sameForAllStatuses`, then `state`). Single brackets used: Alabama, District of Columbia, Hawaii, Idaho, Mississippi, New York, Ohio, Virginia, West Virginia. Single brackets and standard deduction used: Rhode Island, South Carolina, Vermont, Wisconsin. Single standard deduction used: Kentucky (flat rate) and California (its head-of-household brackets are bundled; the head-of-household standard deduction could not be confirmed).
- **Model state phase-outs** (engine change): the deduction and exemption phase-outs already recorded in `unmodeled` (Connecticut, Alabama, Maine, Minnesota; Maryland and Illinois exemptions; Rhode Island and Wisconsin deductions), Connecticut's recapture and 2% add-back, New York's benefit recapture, and the Massachusetts and Maine millionaire surtaxes. They mostly change taxable income at higher incomes, rarely the saving, but some (Connecticut's exemption, Alabama's deduction) apply at ordinary incomes.

## Follow-ups from the second review (2026-12-04)

- **Confirm the 2026 cost-sharing limit against the Federal Register.** `data/costSharing/limits.json` 2026 ($10,600 / $21,200) was read from CMS's pre-publication copy of CMS-9884-F; confirm the published rule (and any later court or rule change for 2026) and add 2028 when CMS publishes it.
- **Medicare part of the year.** "On Medicare during the plan year" removes all HSA money for the whole year; the monthly proration of the HSA limit (and of employer money) for someone who enrols mid-year is not modelled.
- **Tax dependents.** State per-dependent exemptions count every covered person beyond the filers (and the expected baby); a covered adult child who is not a tax dependent is still counted. A separate dependents count was left out to keep questions few; add it only if it is shown to change results.
- **A spouse's retirement deferrals** (joint filers, additional-Medicare threshold) are not asked for.
- **Within-bin joint care and the rare-care fallback** (population estimate): kinds of care in a bin are drawn independently, and a kind of care fewer than 3 of a bin's people had is carried as a small averaged amount for everyone. Both are disclosed; drawing joint presence patterns or pooling survey years would reduce them.

## Network prices: settle the open questions

- Ask the RateCommons maintainer for a named data licence (or a statement of terms) for the API's responses, and record the answer in docs/SOURCE_POLICIES.md and data/NOTICE.md. Until then nothing from the service is committed and responses live only in the user's browser.
- Confirm whether showing bare CPT procedure-code numbers (no descriptor text) needs any licence or notice in an MIT-licensed project; the app currently uses bare numbers with labels written by us.
- Revisit the service map, the sanity bands and the request contract after the 2027 federal changes to the Transparency in Coverage files take effect (file formats and the fields the service compiles may change).
- Re-check the specialty names used as filters (`lib/networkPrices/serviceMap.ts`) against the live service once a year; a name the service does not recognise only produces "no data" (flagged, assumption kept), never a wrong price.
