# CLAUDE.md

Notes for AI coding assistants working in this repository. Last updated 2026-11-23 (UX pass).

## What this is

A client-side, statically exported (Next.js 14, TypeScript, Tailwind) tool for comparing an employer's health plans. Plans are entered by hand or imported from a Summary of Benefits and Coverage (SBC) PDF parsed in the browser by fixed rules (no model, no upload). Two estimates: the default **population estimate** replays binned survey years (MEPS 2024) for each covered person by age group, so users give only coverage, ages, premiums and taxes; the **detailed estimate** (under "Advanced: describe your care in detail", a supported alternative) uses care patterns, exact counts, odds and assumed prices. Households are described by care, never diagnoses.

## Privacy rule (applies to everything you write or commit)

- No real employer documents, insurer PDFs, personal or household data, or names of real people or employers in code, tests, fixtures, docs or comments. Use invented plan names and numbers.
- Private files go in `local/` or `public/local/` (both gitignored). `public/local/workspace.json` is loaded automatically when the browser has no saved workspace.
- No analytics, no network calls with user data, no remote scripts or fonts. The single exception is the user-started network-price lookup (`lib/networkPrices/`): it calls the public RateCommons API from the user's browser only after a click, with the disclosure beside the button, and sends only insurer, picked network, state and billing codes. Never fetch on page load, never add another outbound call, never commit RateCommons-derived data (tests use invented numbers in `tests/fixtures/ratecommons-mock.ts`), and never contact the real service from tests or tools.
- No AMA descriptor text anywhere: billing codes appear as bare numbers with labels written by us.
- Care patterns and tests describe care, never conditions.
- Never push and never use the GitHub CLI in this environment (user rule). Do not add attribution lines to commit messages.

## Layout

- `app/page.tsx`: single page; wraps everything in `WorkspaceProvider` and `PlanEditorProvider`. `next.config.js`: `output: 'export'`, `basePath` from `NEXT_PUBLIC_BASE_PATH`, `canvas` aliased to false for pdfjs.
- `lib/schema.ts`: all document types (`PlanDoc`, `PlanSet`, `Household`, `Person`, `PersonUsage`, `PriceAssumptions`, `TaxOptions`, `RiskEvent`, `Workspace`), `CostShare` union, key lists, `SCHEMA_VERSION`.
- `lib/defaults.ts`: empty usage, default tax options, HSA and FSA limits, pregnancy bundle.
- `lib/priceBasis.ts`: where every assumed price comes from (one commented rule per key): survey typical/high from `data/prices/<year>.json` (census region of `tax.state`, national fallback), the optional anchor visit (scales pcp/specialist/telehealth/mental health/urgent care), the user's overrides, labelled `UNSOURCED_DEFAULT_PRICES`; `resolvePrices(ws, level)`; `migratePrices` for version-1 flat `prices`. `lib/surveyTables.ts`: table shapes and `lookupCell` (region -> national -> null). Registries `data/prices/index.ts`, `data/utilization/index.ts` (one file + one import per data year), tables written by `data/research/scripts/export_tables.py` from local MEPS output.
- `lib/validate.ts`: `validateWorkspace`, `validatePlanDoc`, `validatePlanSet`; every imported or stored document goes through it.
- `lib/calculator.ts`: `calculatePlanCost` (one plan, one year, from usage counts), `calculatePlanCostFromBills` (the same engine from a list of bills `{ service, quantity, allowedTotal, nights? }`, fractional quantities allowed; 'preventive' = no charge; fractional-stay rule in `billItems`) and `applyTaxes` (pre-tax savings on top).
- `lib/populationSim.ts`: the population estimate (`simulatePopulation`, `simulateWorkspacePopulation`): seeded draw of one profile bin per person from the fine age band holding their age (`profileBandForAge`; 65+ use the oldest band), conditioned by expected care (`CARE_RANGE`), regional and network scaling, every plan on the same draw; `CATEGORY_RULES` is the one category -> plan-rule mapping. `data/profiles/<year>.json` + `index.ts` (from `data/research/scripts/build_profiles.py`). Tests: `tests/population/run.ts`.
- `lib/estimateMode.ts`: `detailedInputs`, `migratedEstimateMode` (documents without `estimateMode` open in 'detailed' when they hold detailed inputs).
- `lib/comparison.ts`: `comparePlans(workspace)`; prices every plan on `effectivePeople` (own planned care plus care-pattern planned care).
- `lib/simulation.ts`: `simulate`, a seeded Monte Carlo over risk events, same simulated year for every plan.
- `lib/riskBlocks.ts`: baseline everyday events (from `data/utilization/<year>.json`, infant cells fall back to child, each with an `OddsSource` survey/default marker), expected-care scaling (`RISK_LEVEL_MULTIPLIER`, 4 levels), the care-pattern catalog `RISK_BLOCKS`, `buildRisks`, `effectivePeople`.
- `lib/household.ts`, `lib/householdPresets.ts`: tier/people consistency rules and generic presets.
- `lib/tax.ts` + `data/tax/2027.json`: exact pre-tax savings (`preTaxSavings`), marginal rates for display (`estimateRates`), per-state treatment and confidence (`stateTreatment`, `unconfirmedWhat`).
- `lib/sbc/`: importer (`extract.ts` pdfjs, `layout.ts` table reconstruction, `cell.ts` cell grammar, `parse.ts` row rules, `examples.ts` coverage-example checks). See `lib/sbc/README.md`.
- `lib/verdict.ts`: pure sentence-building for the verdict at the top of the results: `buildVerdict` (detailed: leader by average simulated year, win share, robustness at the other price level) and `buildPopulationVerdict` (share of households for whom a plan is cheapest, `crossoverFor` along the spending range); both add the bad-year and HSA-contribution flips; tested in `test-scenarios.ts` and `tests/population/run.ts`. `lib/planNaming.ts`: import-time name proposal ("<type> <deductible>" when the parsed name looks like a network name or duplicates a plan) and confident HSA-eligibility inference (`hsaEligibleConfidently`, using `hdhpMinimumsFor` in `lib/tax.ts`); also tested there.
- UI structure (`app/page.tsx`): `SimulationProvider` (`components/SimulationProvider.tsx`) runs the estimate for the workspace's `estimateMode` once per change on a deferred workspace and shares it (`useSimulation`: `sim`, `mode`, `population` extras). Left column: four numbered steps (`PlanSetPanel`, `TierSelector` = coverage step with everyone's age (`AgeField`, the 65+ note, the one-time "ages assumed" prompt) and the collapsed per-person expected-care control, `PlanCostsPanel`, `TaxStep` = compact `TaxPanel`), `MoreOptions` (Tier 1, mail order) and `AdvancedSection` (mode switch first; care patterns and exact counts, the odds editor `OddsEditor`, assumed prices with the typical/high switch). Results: `ModeNotice` (detailed only), `ComparisonSummary` (verdict + simulated table; planned-care table in detailed mode), `OddsSection` (population: main cost-by-percentile chart, detail collapsed), `PlanCard`s (population: typical and 90th-percentile household year breakdowns), `NetworkPricesCard` (collapsed), `AboutThisEstimate` (collapsed; `populationText` in `lib/aboutEstimate.ts`) and the privacy note. `FirstRunIntro` shows only on the sample before it is dismissed; `HydrationGate` shows a skeleton until the startup load finishes; `StickyLeader` is the phone bar. Shared UI: `components/ui/Disclosure.tsx` (collapsible with a state summary), `HelpTip.tsx` (click/tap/keyboard help, outside labels), `Step.tsx`, `Spinner.tsx`. Design tokens: `tailwind.config.js` (neutral, one spruce accent aliased as `blue`, good/caution/danger) and `app/globals.css` (`.card`, `.btn-*`, `.note-*`); plan colours stay in `lib/planDisplay.ts`.
- E2E helpers (`tests/e2e/helpers.ts`): `expand`/`openCare`/`openAdvanced`/... open collapsed sections; `gotoDetailed` opens the sample in the detailed estimate; `summaryRows` reads the planned-care table, `simRows` the headline simulated table.
- `lib/aboutEstimate.ts`: pure sentence/grouping logic for the "About this estimate" section (`components/AboutThisEstimate.tsx`) and the SBC lines on plan cards; tested in `test-scenarios.ts`.
- `lib/workspaceStore.tsx`: reducer, context, autosave, export/import, startup order.
- `lib/networkPrices/`: the optional network-price lookup. `insurers.ts` (insurer text -> the service's payer id; the one mapping), `serviceMap.ts` (service -> billing codes, specialties, units, sanity bands; one commented table), `ratecommons.ts` (typed client: base URL, 60 s timeout, at most 2 in flight, one retry, cancellable, 30-day localStorage cache), `matcher.ts` (ranks the service's network labels against the plan's network text), `derive.ts` (pure: answers -> `PlanDoc.networkPrices`, with the sanity rules), `lookup.ts` (the two steps: find networks, fetch one network). UI: `components/NetworkPrices.tsx` (provider, card, plan-card row, Assumed-prices markers). Tests: `tests/network/run.ts`, `tests/e2e/network-prices.spec.ts`.
- `components/`, `components/ui/`: UI. `data/`: sample workspace and research files (see `data/README.md`). `tests/`: fixtures and SBC tests.

## Document types

- **Workspace** (the one saved/exported/imported document, schema version 3) = `estimateMode` ('population' | 'detailed'; version 1-2 files get it from `migratedEstimateMode`) + `planSet` + `household` + `priceBasis` (`anchorVisit?`, `overrides`) + `priceLevel` ('typical' | 'high') + `options` + `tax` + `risks`. Version-1 files with a flat `prices` are read: values equal to the old defaults are dropped, others become overrides. Valid example: `data/sample-workspace.json`.
- **PlanDoc**: one plan, in-network rules only. Optional `insurer` (text from the SBC or the editor) and `networkPrices` (`values` used by the engine for that plan only via `effectivePrices`, plus `source`, per-service `details` and `reference` rows for provenance; tolerant validation drops malformed parts with a warning, and a block without a complete `source` is dropped). `services` maps each `ServiceKey` to a `CostShare`; premiums and employer HSA are per paycheck/year by `CoverageTier`. Optional `sbc` (`SbcDetails`): what the plan's SBC says about things the calculator does not price (out-of-network terms, unmodeled rows, exclusions, caps, coverage examples). Filled by the importer, purely informational, never read by the calculator; malformed parts are dropped with a warning by `validate.ts`, never a hard failure.
- **Household**: tier plus 1 to 10 `Person`s. Consistency per tier is enforced by `validateWorkspace` and kept by the store. Tier counts use `Person.coveredAs` (slot: 'adult' = employee/spouse, age 18-120; 'child', age 0-25, so an adult child on a parent's plan is a child with their real age). `Person.age` (schema 4) drives both estimates; `ageBand` (coarse infant/child/adult for the detailed estimate) is always derived from it (`ageBandForAge` in `lib/household.ts`). Older people without an age get adult 40 / child 9 / infant 0 and `ageAssumed: true` (cleared by editing the age or "Keep these ages").
- Startup order: localStorage (`STORAGE_KEY`), then `/local/workspace.json`, then the bundled sample.

## Engine invariants (enforced by `test-scenarios.ts`)

- Out-of-pocket never exceeds the applicable out-of-pocket maximum and is never negative.
- `netCost = annual premiums + out-of-pocket - employer HSA`; `bestCase <= netCost <= worstCase`.
- Deductible paid never exceeds the applicable deductible.
- Category totals sum to the uncapped out-of-pocket; `oopMaxSavings = uncapped - total`.
- Adding care never lowers out-of-pocket cost (monotonicity), including pregnancy.
- Embedded and aggregate family accumulation behave as hand-derived in the tests; copays do not count toward the deductible.
- Tax savings are zero when tax is disabled; after-tax figures then equal plain ones.
- Estimate-mode tax savings are exact (`preTaxSavings` in `lib/tax.ts`): tax(income) - tax(income - pre-tax amounts) per tax (federal and state schedules with the state's deduction, Social Security to the wage base, Medicare plus the additional tax), split pro rata among the items each tax excludes, plus the local rate flat on all three. Inside one bracket they equal the old marginal-rate result. Manual mode applies the typed rates (+ local) flat.
- The engine takes plain `PriceAssumptions`; the workspace resolves them per level (`resolvePrices`) and `SimulationProvider` simulates both levels with the same seed (prices never consume random numbers, so both levels share the simulated years). The verdict leads with the shown level and adds one robustness sentence about the other.
- A plan's `networkPrices.values` replace the workspace's assumed prices for that plan only (deterministic comparison and simulation); plans without them are unchanged. Line items record `priceSource` ('network' or 'assumed').
- The simulation is deterministic for a given seed and prices all plans on the same simulated year. The same holds for the population estimate, whose bills path obeys every invariant above (random sweep in `tests/population/run.ts`); the usage path is unchanged.
- Profile table: every bin has at least 11 people, bin weights add up to each band's population, and the bins reproduce the person-level means recorded in `checks` (enforced by `build_profiles.py` and `tests/population/run.ts`). Never commit person-level rows or anything from `local/`.
- Expected values in tests are hand-derived (arithmetic in comments) and use fixed prices, not the UI defaults.

## Commands

```bash
npm install
npm run dev                # http://localhost:3000
npm test                   # test-scenarios.ts, tests/population/run.ts, tests/sbc/run.ts, tests/network/run.ts, tests/data/run.ts
npx tsc --noEmit
npm run build              # static site in out/
NEXT_PUBLIC_BASE_PATH=/<repo> npm run build   # for a sub-path host
```

Do not run `npm run build` while another process is building or serving from `.next`.

## Conventions and pitfalls

- Engine files are pure; keep React and I/O out of them.
- Changing a document shape: bump `SCHEMA_VERSION`, update `validate.ts`, the sample, and fixtures.
- New yearly tax data and sourcing rules: see `CONTRIBUTING.md` ("Fix a state's tax figures") and `docs/SOURCE_POLICIES.md`. Never mark a block `verified: true` (or a state group `confidence: "state"`) without reading the primary source, and never take a figure from a compiled third-party table. State figures that could not be confirmed may ship only as `unconfirmed`, with `authority`, `sources` and a `userNote` (principle 9).
- Everyday odds and most prices are MEPS 2024 survey figures; urgent-care odds, care-pattern odds and the four prices the survey cannot answer are unsourced defaults and must stay labelled as such ("survey"/"default" markers, provenance labels in Assumed prices). Never commit `local/` MEPS files or `results.json`; only the two derived tables.
- SBC importer changes start with a failing row in `tests/sbc/run.ts`.
- `README.md`, `LIMITATIONS.md` and `data/README.md` describe the same facts; update them together.

---

## Yearly data refresh (added 2026-11-22)

- `data/tax/<year>.json` files are registered in `data/tax/index.ts`; `taxDataFor(planYear)` picks the file (exact, else latest earlier, else earliest). `estimateRates`, `stateTreatment`, `effectiveRatePercents`, `applyTaxes`, `maxOwnHSA`, `simulate` and `taxText` take an optional plan year; `comparePlans` and the UI pass `planSet.planYear`.
- `lib/freshness.ts` (`dataFreshness`, `freshnessLine`) produces the plain-English staleness notices shown in the Tax panel footer and the "About this estimate" section.
- `data/sources.json` lists every external source; the README "Data sources" table is generated from it (`npm run docs:sources`, checked by `tests/data/run.ts`).
- Procedure: `docs/DATA_REFRESH.md`, a LOCAL task started by a maintainer (optionally via the `/refresh-data [year]` command in `.claude/commands/refresh-data.md`); it ends on a local branch with a change summary, and the maintainer commits and pushes. There is no scheduled AI automation. Source rules (five classes, fetching protocol, never-fetch list): `docs/SOURCE_POLICIES.md`. Attribution: `data/NOTICE.md`. Deterministic staleness check only: `.github/workflows/data-check.yml` with `scripts/check-data-freshness.mjs`.
- Every state entry has figures (owner decision 2026-12-02). Per entry: `type`, `flatRate`/`brackets` (with `headOfHouseholdUses` when a block lacks a head-of-household entry), `deductionKind` (`standard`/`federal`/`personalExemption`/`none`) with `standardDeduction` and `personalExemption` (`perDependent` counts covered people beyond the filers), flags `hsaContributionsDeductible`/`payrollDeductionsPreTax`/`fsaPreTax` (boolean wherever wages are taxed; null only for `none`), `confidence` per group (`rates`, `standardDeduction`, `hsa`, `premiums`, `fsa`: `state` | `unconfirmed` | `n/a`), `verified` (= rates confirmed), `authority`, `sources`, `userNote`, `localIncomeTax`/`localIncomeTaxNote`, `agencyUrl`, `unmodeled` (phase-outs/surtaxes, never used). Unconfirmed groups are labelled in the tax step (note + agency link) and counted by `lib/freshness.ts`; unconfirmed flags are shown as "assumed". `tests/data/run.ts` validates every entry. Schema version 5 added `tax.localRate` and `tax.useEnteredStateRate` (a pre-v5 estimate-mode workspace that typed a rate for a formerly unavailable state keeps it, flat, until the user switches; `FORMERLY_UNAVAILABLE_STATES` in `lib/tax.ts`).
- In a data-refresh change do not touch calculation code, components or tests.
