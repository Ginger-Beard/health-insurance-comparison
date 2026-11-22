# Data files

All data here is fictional or public. No real employer documents or personal data belong in this folder.

## `sample-workspace.json`

A complete, fictional `Workspace` ("Sample Employer 2027"): four plans, a household, price inputs (`priceBasis`: no anchor, no overrides, so the survey prices apply; `priceLevel`: typical), options, tax settings and risk events. Schema version 3, `estimateMode: "population"` (it still holds a little planned care, used only if you switch to the detailed estimate). Version 1 and 2 files are still read: version-1 files with a flat `prices` object have values equal to the old built-in defaults dropped and any other value kept as an override; files without `estimateMode` open in the detailed estimate when they hold detailed inputs (planned care, care patterns, custom events, odds overrides, price overrides or the anchor), else in the population estimate. It is loaded by `lib/sampleData.ts` through `validateWorkspace` and is the format reference for export/import files (`Workspace` in `lib/schema.ts`). All plan names, networks and amounts are invented.

Refresh: edit by hand, or export a workspace from the app and replace the file. Keep it valid (`npm test` loads it) and keep it free of real names and numbers.

## `tax/<year>.json` and `tax/index.ts`

Tax data used by `lib/tax.ts` for the exact pre-tax savings and the marginal rates shown, one file per tax year (only `2027.json` so far). `tax/index.ts` imports every file and offers `taxDataFor(planYear)`, which returns the matching year, else the latest earlier year, else the earliest; the app uses the file for the workspace's plan year and shows a notice (from `lib/freshness.ts`) when it is not an exact match, or when state entries are older or include unconfirmed figures. To add a year, drop the file here and add one import line and one entry in `index.ts`.

- `taxYear`, `asOf`, `statesAsOf`: the tax year, the date the data was gathered (2027, 2026-11-22) and the date the state entries were gathered (2026-12-02).
- `federal`: standard deductions and brackets by filing status.
- `payroll`: Social Security and Medicare rates, wage base, additional Medicare thresholds.
- `hsa`, `fsa`: annual contribution limits (plus HDHP thresholds and catch-up in `hsa`).
- `states`: all states and DC, each with tax type, rate or brackets (and which schedule head of household uses), deduction kind with standard deduction and/or personal exemption, whether HSA contributions, payroll-deducted premiums and healthcare FSA elections are excluded from state income, confidence per field group, authority, sources, a short user note, local-tax fields and the state tax agency's link (fields in CONTRIBUTING.md, "Fix a state's tax figures").

- Every state entry has figures. `confidence` records, per field group (`rates`, `standardDeduction`, `hsa`, `premiums`, `fsa`), whether the figure was read from the state's own publication or statute (`state`), was not (`unconfirmed`: a prior year, general knowledge or a believed flag value; labelled in the app) or does not apply (`n/a`). The three flags are `true`/`false` for every state that taxes wages and `null` only for states without a wage tax.

Every block records `year`, `source` (URL), `verified` and `note`. `verified: true` means the numbers were read from the primary publisher (the IRS, or the state's own revenue department or statute). Current state: every federal figure was read from irs.gov; the 2027 Social Security wage base is from the IRS draft Publication 15, so `payroll` is `verified: false`. All 51 state entries have figures; 49 have rates read from the state (Colorado and Maine rates are unconfirmed), and 23 are confirmed in every group. Many are 2026 or 2025 schedules. The per-state list is [docs/STATE_TAX_SOURCES.md](../docs/STATE_TAX_SOURCES.md).

Refresh each year following [docs/DATA_REFRESH.md](../docs/DATA_REFRESH.md) under [docs/SOURCE_POLICIES.md](../docs/SOURCE_POLICIES.md); attribution for every bundled file is in [NOTICE.md](NOTICE.md).

## `prices/<year>.json`, `utilization/<year>.json` and their `index.ts`

Small derived tables computed by this project from AHRQ MEPS public-use files (2024 so far), written by `research/scripts/export_tables.py` from the local output of `research/scripts/meps_compute.py`. The MEPS files themselves are downloaded by hand into the gitignored `local/data/meps/<year>/` and never committed.

- Header: `dataYear`, `population` (people under 65 with any private insurance during the year), `fileIds`, `downloadedOn` (the date the maintainer downloaded the files), `citation` (AHRQ's requested citation plus "Estimates computed by this project from MEPS public-use data."), the suppression rule and the dollar basis (total payments from all sources, not inflation-adjusted).
- `prices`: `measures.<name>.national` and `.byRegion.<census region>`, each a cell `{ mean, median, p25, p75, n, reliability }` or `{ suppressed: reason }`. Used by `lib/priceBasis.ts`, which documents the typical/high rule for each price.
- `utilization`: `bands.<infant|child|adult>.<measure>` with the same national/regional layout and cells `{ estimate, se, n, reliability }`, plus nights per stay. Used by `lib/riskBlocks.ts` (national figures) in the detailed estimate.
- A cell under 60 events or persons, or whose mean or median has a relative standard error above 30%, is suppressed (`{ suppressed: reason }`); a measure never broken down by region carries `{ suppressed: "not estimated" }` for each region. The app falls back to national, then (for infants) to the child figure, then to a labelled unsourced default, and its labels tell "not estimated" from "suppressed". Shares and rates are rounded to 5 decimals.
- To add a year: run the two scripts on the new year's files (docs/DATA_REFRESH.md), then add one import line and one entry in each `index.ts`. `priceTableFor(planYear)` / `utilizationTableFor(planYear)` pick the newest table at or before the plan year.

## `profiles/<year>.json` and `profiles/index.ts`

The population estimate's year profiles, written by `research/scripts/build_profiles.py` from the same hand-downloaded MEPS files (2024 so far; about 83 KB). Header as above (`dataYear`, `population`, `fileIds`, `downloadedOn`, `citation`, `computedBy`, `dollars`), plus `minBinSize` (11), the binning rule, `ageBands` (each `{ key, ageLo, ageHi, label, group }`, youngest first, contiguous from 0 to 64; `group` is the coarse infant/child/adult group the detailed estimate uses), `bandRule` (when a band is kept or merged with a neighbour in its group: at least 300 respondents, at least 12 bins and, for adults, separate hospital-stay bins in the top fifth) and `bandMerges` (empty for 2024: all eight target bands held), the prescription cost-band cut-points, the category list with the plan rule each maps to, and `checks`: per age band the people surveyed, the population represented, the number of bins, the smallest bin, the hospital-stay bins, the zero-spending share (and the zero bin's share: no payments and no visits or fills) and the person-level weighted means (total and per category) that the bins must reproduce.

- `bands.<band key>` ("0-1", "2-5", "6-12", "13-17", "18-29", "30-44", "45-54", "55-64" in 2024): bins from the lightest to the heaviest spending, each `{ pLo, pHi, weight, n, values, hospitalStay? }`: the bin's range of spending percentiles, people represented and surveyed, and `values.<category>` = `[events, dollars]` per person (stays: `[stays, dollars, nights]`). A bin for people with no payments and no visits or fills comes first when at least 11 people are in it (not for infants). In the top fifth, people with and without a hospital stay are binned separately where at least 11 of each are there (`hospitalStay` false/true, listed after the other bins; their percentile ranges overlap). `lib/populationSim.ts` picks a person's band with `profileBandForAge` (65+ use the oldest).
- To add a year: run `build_profiles.py` on the new files (docs/DATA_REFRESH.md), then add one import line and one entry in `index.ts`. `profileTableFor(planYear)` picks the newest table at or before the plan year. `tests/population/run.ts` checks the bin sizes, the weights and the means.

## `sources.json`

Machine-readable registry of every external source the bundled data depends on: `id`, `status` (`active` or `pending`), `feeds` (file and fields), `publisher`, `title`, `url` (https or a repository path), `dataYearInUse`, `lastChecked`, `expectedRelease`, `licence`, `refresh` (`script`, `read` or `manual`), `policy` (one of the four bundled-data classes in docs/SOURCE_POLICIES.md; RateCommons, in the fifth class "queried by the user's browser on request", ships no data and so has no entry), `attributionText`, `termsUrl`, `termsCheckedOn` and `notes`. Fields not known are `null`. The state schedules are one entry describing the 51-entry block; each state's own `source` field is its record. `tests/data/run.ts` checks the shape, and the README "Data sources" table (and docs/STATE_TAX_SOURCES.md, from the tax file) is generated with `npm run docs:sources` (a test fails if either is out of date). `scripts/check-data-freshness.mjs` reads it, and `data/tax/*.json`, in the monthly `data-check.yml` workflow.

## `research/`

Research notes, kept only with figures the project may ship. `utilization-v2.json`: the CDC/NCHS emergency-department visit rates (NCHS Data Brief No. 503; no longer used by the app, which now uses the MEPS figures for privately insured people) and AHRQ MEPS Statistical Brief 560 spending-concentration figures (not used by the app), each with its publisher's attribution; everything else is a labelled null. `prices.json`: an older note (superseded by `prices/2024.json`). `sources.md`: the cleared sources and their citations. `scripts/`: Python scripts that read only files a maintainer downloaded by hand into `local/data/` (no network code); see `scripts/README.md` for the MEPS download list.

Refresh: read the primary source under docs/SOURCE_POLICIES.md, record the value with its source, band and attribution, set `verified` only if read directly, and update `lib/riskBlocks.ts` and its comment if a default changes.

## `research/sbc-samples.md`

Official (CMS/DOL) SBC template references and the governing regulation, for building synthetic test fixtures. Insurer-published SBCs are copyrighted and are never committed.
