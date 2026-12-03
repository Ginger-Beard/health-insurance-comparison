# Health Plan Cost Comparison

A tool for comparing the medical plans an employer offers during open enrollment. You describe the plans and the people covered, and it estimates what each plan would cost over a year, after taxes, including a range of possible outcomes rather than a single guess.

It runs entirely in your browser. There is no server, no account, no analytics, and no upload. The one optional exception is a network-price lookup you start yourself (see Privacy).

The bundled sample data is fictional.

## Who it is for

Employees choosing between 1 to 8 in-network plans from one employer, for themselves or a household of up to 10 people (employee only, employee plus spouse, employee plus children, or family). It is a comparison aid, not a quote.

## How it works

1. **Plan documents.** Enter each plan by hand in the plan editor, or import it from the plan's Summary of Benefits and Coverage (SBC) PDF. The SBC is a standardized federal form, so a fixed set of rules can read it. There is no AI and no upload: the PDF is parsed in your browser, and every imported value is shown with the text it came from for you to review.
2. **Who is covered, not what they have.** By default you only give the coverage level and everyone's age. The estimate replays real people's years: the 2024 Medical Expenditure Panel Survey (MEPS, AHRQ) recorded the care privately insured people under 65 used and what was paid for it, and each simulated year draws one such year for each person you cover, from people of the same age group (under 2, 2 to 5, 6 to 12, 13 to 17, 18 to 29, 30 to 44, 45 to 54 and 55 to 64; ages matter because spending rises with age; 65 and over use the 55 to 64 group) (`data/profiles/2024.json`, `lib/populationSim.ts`). An adult child (18 to 25) on a parent's plan is entered as a child with their real age. One optional control per person ("Does anyone expect more or less care than most people their age?") narrows the draw: lighter half, everyone, heavier half or heaviest fifth by spending.
3. **Cost engine.** For each plan, `lib/calculator.ts` prices every bill under the plan's cost-share rules (copays, coinsurance, per-day hospital copays, specialty drug caps), applies deductibles and out-of-pocket maximums per person and per family, and adds premiums and any employer HSA contribution.
4. **Simulation.** A seeded run of 5,000 simulated household years prices every plan on the same years. This is the headline: the results open with a plain-language verdict ("{Plan} is cheapest for about N% of households like yours", where another plan takes over along the range of years, and what else could change the answer, such as a bad year or a smaller HSA contribution) and a table of average, typical and 1-in-10 bad-year costs. The main chart shows each plan's yearly cost from the lightest to the heaviest household year, with a band where most households fall; win shares, ranges and the full table are one click away. Each plan card shows a typical and a heavy household year line by line.
5. **The detailed estimate, as an alternative.** Under "Advanced: describe your care in detail" you can instead describe each person's care: "care patterns" (for example regular specialist follow-ups, a monthly prescription or a recurring emergency visit), exact visit and prescription counts, the everyday odds, and the assumed prices (typical or high bills, an optional "what did a regular doctor visit cost you?" question, your own figures). Workspaces saved before the population estimate existed that hold such details open in the detailed estimate, so their numbers do not change; a one-line notice offers the simpler estimate.
6. **After-tax totals.** Premiums, HSA contributions and FSA elections are pre-tax. From income, filing status and state the app works out exactly what they save (federal and state tax on the income with and without them, Social Security and Medicare, plus an optional local rate), or you type the rates in, and reports after-tax cost.

## Using the page

The page opens on the fictional sample with a short guided start (first visit only) and four steps: **1. Your plans** (import SBC PDFs, several at once, or add by hand), **2. Who's covered** (coverage level, number of children, everyone's age, and the optional expected-care control), **3. What you pay per paycheck**, **4. Taxes and HSA** (income, filing status, state, your HSA contribution and, when a plan is not HSA-eligible, an FSA election; manual rates behind a small link). Doctors and prescriptions (Tier 1, mail order), network prices, the notes about the estimate and "Advanced: describe your care in detail" are optional, collapsed sections with a one-line summary of their current state. Returning visitors with saved data go straight to their results. On a phone, a bar at the bottom shows the current leader while the results are off screen. Help icons open on click, tap or keyboard.

## Features

- Four coverage tiers; embedded or aggregate family deductibles; per-plan Tier 1 provider copays and 90-day mail order toggles
- Cost-share types: copay, coinsurance, copay after deductible, copay plus coinsurance, per-day copay with a day limit, specialty drug percentage with a per-fill cap
- A population estimate that needs no care details: binned year profiles from AHRQ MEPS 2024 (privately insured people under 65), scaled to your census region's price level where the survey allows and to a plan's looked-up network prices where it has them
- In the detailed estimate: assumed prices from the same survey, by census region, at two levels (Typical bills / High bills), with one optional question ("What did a regular doctor visit cost you before insurance?") that tunes the visit prices, and your own figure for any price; every price shows where it came from
- Optional network prices: on request, your browser looks up what each plan's network has negotiated in your state for office visits, therapy, tests and scans, from RateCommons (ratecommons.org), a free public service compiled from insurers' Transparency in Coverage files and hospitals' price files. You pick your network from the list the service returns (best match preselected); every figure is shown with its codes, specialties, provider-group or hospital counts, Medicare's amount and the method, and figures that fail a sanity check are not applied. Supported insurers are whatever the service reports (currently the large national carriers)
- In the detailed estimate: household presets and a library of care patterns, all with editable odds
- Best-case and worst-case range per plan, a deterministic comparison, and the odds view
- Federal, state (all 50 states and DC; figures not confirmed from a state's own publication are labelled), optional local and payroll tax savings worked out exactly from your income, employer HSA, your own HSA contribution, healthcare FSA with forfeiture
- Save and reopen the whole workspace as a JSON file
- An "About this estimate" section computed from the loaded plans and tax settings: family deductible style, how taxes are counted, and, per plan, what each SBC says about out-of-network care, services the calculator doesn't price (equipment, home health, ambulance...), out-of-pocket exclusions, visit caps and excluded services. Imported plans carry this as an informational `sbc` block that never changes a cost; hand-entered plans get a generic note

## Privacy

- Nothing leaves your browser unless you start a network-price lookup. The app has no analytics or tracking and fetches nothing from other sites on page load.
- "Look up negotiated prices from RateCommons" is the only feature that contacts another site. It runs only when you click it, and the text beside the button says what is sent: the plan's insurer, the network you pick, your state and a list of billing codes, to RateCommons (ratecommons.org), a free public service not run by this project. Your household, premiums, income and everything else stay in the browser. Answers are cached in your browser for 30 days.
- SBC PDFs are read with pdf.js running locally.
- Your workspace is autosaved to your browser's localStorage and exists elsewhere only in JSON files you export.
- Apart from that lookup, the one network request the app makes is a fetch of `/local/workspace.json` from its own host, to find an optional private preset (see below).
- The repository contains only fictional sample data.

## Quick start

Requires Node.js 20 (18 or later should work).

```bash
npm install
npm run dev      # http://localhost:3000
npm test         # engine, simulation, risk and tax tests, then SBC importer tests
npx tsc --noEmit # type check
npm run test:e2e # build, then browser tests (Playwright, Chromium) against the static site
npm run build    # static site in out/
npm start        # serve out/ locally
```

## Hosting

`npm run build` produces a static site in `out/` that any static host can serve.

For a site served from a sub-path, set the base path at build time:

```bash
NEXT_PUBLIC_BASE_PATH=/<repo> npm run build
```

The workflow in `.github/workflows/pages.yml` does this for GitHub Pages: on every push to `main` (or manually) it installs, runs the tests (including the browser tests), builds with `NEXT_PUBLIC_BASE_PATH=/<repository name>` and deploys `out/`. Enable it once under the repository's Settings, Pages, with the source set to GitHub Actions. `public/.nojekyll` keeps GitHub Pages from ignoring the `_next` folder.

## Browser tests

`npm run test:e2e` builds the site (`out/`), builds a second copy with `NEXT_PUBLIC_BASE_PATH=/demo` (`.next-demo/`), and runs the Playwright suite in `tests/e2e/` on desktop and phone-sized Chromium. A small Node server (`tests/e2e/serve.mjs`) serves both on `127.0.0.1:4173`. First time only: `npx playwright install chromium`. After the build exists, `npx playwright test` re-runs just the tests (`npm run test:e2e:ui` opens the Playwright UI). The tests use only the bundled fictional sample and synthetic SBC PDFs generated on the fly. They never contact the network-price service: its responses come from a mock with invented numbers (`tests/fixtures/ratecommons-mock.ts`), and the shared test fixture aborts any request that leaves the app's own origin unless a test mocks it.

## Using your own data

- **Plan editor.** Edit any plan, or add one, in the app. Premiums are per paycheck by coverage tier (the number of paychecks per year is a plan-set setting); the editor asks for the coverage level you chose and keeps the others under "Other coverage levels". Premiums and employer HSA amounts are not on an SBC, so you always enter them.
- **SBC import.** Choose one or several SBC PDFs; each opens in the editor in turn. The review shows only what needs attention (fields the importer could not read or could only guess, plus the premium), with "Accept the rest" and "Show every field". A parsed name that reads like the network's name, or duplicates a loaded plan, is replaced by one built from the plan type and individual deductible (for example "HDHP 3200"). HSA eligibility is not asked when it can be inferred confidently: an HDHP whose deductibles meet the IRS minimums in the bundled tax data and whose office visits are subject to the deductible. Check every imported plan against the document before relying on it; see [LIMITATIONS.md](LIMITATIONS.md) and [lib/sbc/README.md](lib/sbc/README.md).
- **Save and open.** "Save to file" exports the workspace (plans, household, your price inputs, tax settings) as JSON to back it up or move it between browsers, and "Open saved file" loads it again later. `data/sample-workspace.json` is a complete example of the format (`Workspace` in `lib/schema.ts`).
- **Private preset.** Put a workspace export at `public/local/workspace.json`. The folder is gitignored. When the browser has no saved workspace, the app loads that file instead of the sample. Do not build and publish a site while that file exists, because everything in `public/` is served.

## Accuracy and limits

This is an estimate built from the cost-share rules on the plan documents and real people's survey years. It covers in-network care only, spreads deductible-eligible bills evenly through the year, uses 2024 dollars, draws family members independently, averages survey years in bins of at least 11 people (so a bin can hold a fraction of a hospital stay), and simplifies taxes. Many things are not modeled. See [LIMITATIONS.md](LIMITATIONS.md) before relying on a number.

## Data sources and freshness

Every external source the bundled data depends on is listed in [data/sources.json](data/sources.json), with the source-policy class it falls in ([docs/SOURCE_POLICIES.md](docs/SOURCE_POLICIES.md)) and the attribution its publisher asks for. The table below is generated from it (`npm run docs:sources`), and a test fails if it is out of date. Per-state sources are in [docs/STATE_TAX_SOURCES.md](docs/STATE_TAX_SOURCES.md).

<!-- sources-table:start (generated by npm run docs:sources; do not edit) -->

| Source | Feeds | Data year | Last checked | Policy | Refresh |
| --- | --- | --- | --- | --- | --- |
| [Rev. Proc. 2026-35, inflation adjustments for tax year 2027 (Tables 1-3 and section 3.15)](https://www.irs.gov/pub/irs-drop/rp-26-35.pdf) | data/tax/&lt;year&gt;.json: federal.brackets, federal.standardDeduction | 2027 | 2026-11-22 | ship and fetch | read |
| [Publication 15 (2027), Employer's Tax Guide, early-release draft](https://www.irs.gov/pub/irs-dft/p15--dft.pdf) | data/tax/&lt;year&gt;.json: payroll.socialSecurityWageBase, payroll.socialSecurityRate | 2027 | 2026-11-22 | ship and fetch | read |
| [IRS Topic no. 751 (Social Security and Medicare withholding rates) and Topic no. 560 (Additional Medicare Tax)](https://www.irs.gov/taxtopics/tc751) | data/tax/&lt;year&gt;.json: payroll.medicareRate, payroll.additionalMedicareRate, payroll.additionalMedicareThreshold | 2027 | 2026-11-22 | ship and fetch | read |
| [Rev. Proc. 2026-24, HSA and HDHP inflation adjustments for calendar year 2027](https://www.irs.gov/pub/irs-drop/rp-26-24.pdf) | data/tax/&lt;year&gt;.json: hsa.limitSelfOnly, hsa.limitFamily, hsa.catchUp55, hsa.hdhpMinDeductible*, hsa.hdhpMaxOop* | 2027 | 2026-11-22 | ship and fetch | read |
| [Rev. Proc. 2026-35 section 3.16 (health FSA) and Publication 15-B (dependent care)](https://www.irs.gov/pub/irs-drop/rp-26-35.pdf) | data/tax/&lt;year&gt;.json: fsa.healthFsaLimit, fsa.dependentCareLimit | 2027 | 2026-11-22 | ship and fetch | read |
| [State income tax schedules: figures for all 51 entries, confidence per field group (per-state source list)](docs/STATE_TAX_SOURCES.md) | data/tax/&lt;year&gt;.json: states (50 states plus DC): type, flatRate, brackets, deductionKind, standardDeduction, personalExemption, headOfHouseholdUses, confidence, localIncomeTax, localIncomeTaxNote | 2026 | 2026-12-02 | primary publication, read by a person | manual |
| [State treatment of HSA contributions, Section 125 premiums and healthcare FSA elections (per-state source list)](docs/STATE_TAX_SOURCES.md) | data/tax/&lt;year&gt;.json: states.*.hsaContributionsDeductible, states.*.payrollDeductionsPreTax, states.*.fsaPreTax, states.*.confidence.hsa/premiums/fsa | 2026 | 2026-12-02 | primary publication, read by a person | manual |
| [Emergency Department Visit Rates by Selected Characteristics: United States, 2022 (NCHS Data Brief No. 503)](https://www.cdc.gov/nchs/products/databriefs/db503.htm) | data/research/utilization-v2.json (research note only; the app no longer uses it: the 2024 MEPS figures for privately insured people replaced these all-payer rates) | 2022 | 2026-11-22 | ship and fetch | read |
| [MEPS 2024 public-use files (HC-256, HC-254A, HC-254D, HC-254E, HC-254F, HC-254G): payments per visit, stay and fill for privately insured people under 65, computed by this project](https://meps.ahrq.gov/data_stats/download_data_files.jsp) | data/prices/&lt;year&gt;.json -&gt; lib/priceBasis.ts: typical and high assumed prices for 14 of 18 price keys, by census region with national fallback | 2024 | 2026-12-01 | ship, download by hand | script |
| [MEPS 2024 public-use files (HC-256, HC-254D, HC-254E, HC-254F, HC-254G): visits, stays and surgery per person for privately insured people under 65 by age band, computed by this project](https://meps.ahrq.gov/data_stats/download_data_files.jsp) | data/utilization/&lt;year&gt;.json -&gt; lib/riskBlocks.ts: everyday odds of the detailed estimate (primary care doctor sick visits, emergency visits not admitted, hospital stays per person and their nights, adult outpatient surgery) | 2024 | 2026-12-01 | ship, download by hand | script |
| [MEPS 2024 public-use files (HC-256, HC-254A, HC-254D, HC-254E, HC-254F, HC-254G): yearly bills by category for privately insured people under 65, averaged in weighted spending bins of at least 11 people, computed by this project](https://meps.ahrq.gov/data_stats/download_data_files.jsp) | data/profiles/&lt;year&gt;.json -&gt; lib/populationSim.ts: the population estimate (each covered person's simulated year is a binned survey year from the age band holding their age) | 2024 | 2026-12-01 | ship, download by hand | script |
| [National Health Expenditure projections, price indexes (Table 18), candidate inflation factors from the survey year to the plan year](https://www.cms.gov/data-research/statistics-trends-and-reports/national-health-expenditure-data/projected) (pending) | none yet: survey prices are shown in 2024 dollars, without adjustment to the plan year | n/a | 2026-12-01 | ship, download by hand | manual |

<!-- sources-table:end -->

- **Tax data** (`data/tax/<year>.json`, one file per tax year; `lib/tax.ts` uses the file for the plan year, or the latest earlier one, and the app says so). Every federal figure was read from irs.gov (Rev. Proc. 2026-35, Rev. Proc. 2026-24, Publications 15, 15-B and 969, Topics 751 and 560); the 2027 Social Security wage base comes from the IRS draft Publication 15 and stays `verified: false` until the final version. State figures come from each state's own publication or statute, never a compiled table: all 51 entries have figures (many still the 2026 or 2025 schedules), with confidence recorded per field group; figures not confirmed from the state's own publication (Colorado's and Maine's rates, a few deductions, and the HSA, premium and FSA treatment of about 24 states) are marked `unconfirmed` and labelled in the app, and corrections are welcome (CONTRIBUTING.md, "Fix a state's tax figures"). Tax savings are the exact difference between the tax on your income with and without the pre-tax amounts.
- **Network prices** are not bundled data: they are looked up by your own browser from RateCommons when you ask, and stored only in your browser and your exports. Nothing from the service is committed to this repository. Attribution: "Network prices from RateCommons (ratecommons.org), compiled from insurers' Transparency in Coverage files and hospitals' price files." Source policy: [docs/SOURCE_POLICIES.md](docs/SOURCE_POLICIES.md).
- **Year profiles** (`data/profiles/<year>.json`): the population estimate's table, computed by this project (`data/research/scripts/build_profiles.py`) from the same hand-downloaded MEPS 2024 files: within each of eight age bands (under 2, 2 to 5, 6 to 12, 13 to 17, 18 to 29, 30 to 44, 45 to 54 and 55 to 64; the build merges thin bands, none needed for 2024), weighted spending bins of at least 11 people, each the average year (events and payments by care category) of its members; no person-level rows. The category-to-plan-rule mapping is in `lib/populationSim.ts`.
- **Survey prices and everyday odds** (`data/prices/<year>.json`, `data/utilization/<year>.json`): small derived tables computed by this project from AHRQ MEPS 2024 public-use files that the maintainer downloaded by hand (`data/research/scripts/`); cells under 60 cases, or whose mean or median has a relative standard error above 30%, are suppressed. `lib/priceBasis.ts` documents the typical/high rule per price; `lib/riskBlocks.ts` the odds. Urgent care, lab/X-ray, non-preferred brand and specialty drug prices, urgent-care odds and all care-pattern odds remain labelled, unsourced defaults. Prices are in 2024 dollars (no inflation factor is applied yet). Source: Agency for Healthcare Research and Quality, Medical Expenditure Panel Survey (MEPS). Estimates computed by this project from MEPS public-use data.
- **Research notes** (`data/research/`): cleared figures only (the NCHS emergency-visit rates and AHRQ MEPS Statistical Brief 560, neither used by the app), labelled nulls, and scripts that run on files a maintainer downloads by hand.

Details are in [data/README.md](data/README.md).

## Keeping the data current

The tax figures change every year. Refreshing them is a local task a maintainer starts by hand: the procedure, including when each figure is published, the fetching rules and how to verify each number, is in [docs/DATA_REFRESH.md](docs/DATA_REFRESH.md), under the source rules in [docs/SOURCE_POLICIES.md](docs/SOURCE_POLICIES.md). A maintainer can follow it alone or run Claude Code locally with `/refresh-data [year]`; either way the result is a local branch and a change summary, and the maintainer reviews, commits and pushes. Nothing is fetched on a schedule. One deterministic workflow (`.github/workflows/data-check.yml`) only reads the repository and fails when the next year's file is missing between October and January or a source has not been checked for 14 months.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). No real employer documents, insurer PDFs or personal data may be committed.

## Licence

The code is MIT-licensed; see [LICENSE](LICENSE). The bundled data files, where each figure comes from, its public-domain or permitted basis and the attribution each publisher asks for are listed in [data/NOTICE.md](data/NOTICE.md). This project is not affiliated with or endorsed by the IRS, CDC, ATSDR, HHS, the United States Government or any state.

## Disclaimer

This project is not insurance, tax, legal or medical advice, and it is not affiliated with any insurer, employer or government agency. Its output is an estimate. Confirm benefits with the plan documents and your plan administrator, and talk to a qualified tax professional about your own situation.
