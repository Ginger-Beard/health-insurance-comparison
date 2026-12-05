# Contributing

## Setup

Node.js 20 is used in CI.

```bash
npm install
npm run dev          # http://localhost:3000
npm test             # test-scenarios.ts, then tests/sbc/run.ts
npx tsc --noEmit     # type check
npm run test:e2e     # build + Playwright browser tests (first: npx playwright install chromium)
npm run build        # static export to out/
```

Run `npm test` before opening a pull request. Tests are plain `tsx` scripts that print PASS or FAIL and exit non-zero on failure; there is no test framework.

## Browser (end-to-end) tests

`tests/e2e/*.spec.ts` drive the built static site in Chromium (desktop and a phone-sized viewport). `npm run test:e2e` runs `next build`, builds a `/demo` base-path copy, then `playwright test`; `npx playwright test` alone re-runs against the existing build, and `npx playwright test tests/e2e/tax.spec.ts --project=desktop --headed` is handy for one file. Rebuild (`npm run build`) after changing app code, because the tests run against `out/`, not the dev server.

Prefer role, label and text locators; improve a label or role before adding a `data-testid`. Every test starts from a clean browser context and fails on console errors, failed requests (except the expected 404 for `/local/workspace.json`) or any request that leaves the app's own origin. Requests to the network-price service are aborted unless a test mocks them with `page.route` and allows the host with `test.use({ allowedHosts: [RATECOMMONS_HOST] })` (only `tests/e2e/network-prices.spec.ts` does). Use only the fictional sample workspace and synthetic fixtures, never a real plan document.

## Privacy rule: no real documents or data

Do not commit:

- real employer plan documents, rate sheets or benefit guides
- insurer SBC PDFs, or text copied from them (they are copyrighted)
- personal or household data, workspace exports, or anything that identifies a person or an employer

Use synthetic fixtures with invented plan names and numbers (see `tests/fixtures/plans.ts`, `tests/sbc/fixtures/` and `data/sample-workspace.json`). For private regression files use `local/` (for example `local/sbc/` for real SBC PDFs, each with an optional `name.expected.json`) and `public/local/` (a private workspace preset). Both folders are gitignored. Review your staged changes before every commit.

Care patterns, presets and test names describe care, never diagnoses.

## Updating the yearly tax data

The yearly procedure (when each figure is published, how to fetch and verify it, what the change summary must contain) is in [docs/DATA_REFRESH.md](docs/DATA_REFRESH.md), and the rules for which sources may be used and how are in [docs/SOURCE_POLICIES.md](docs/SOURCE_POLICIES.md); follow both for any change to the bundled data. The refresh is a local task: run it yourself, or start Claude Code locally with `/refresh-data [year]`, which follows the runbook on a local branch and stops before anything is pushed. There is no scheduled automation. `data/tax/<year>.json` files are registered in `data/tax/index.ts`: add one import line and one entry for a new year. Every external source is listed in `data/sources.json`; after editing it, or a tax file, run `npm run docs:sources` to regenerate the README table and `docs/STATE_TAX_SOURCES.md`. Attribution for bundled data is in [data/NOTICE.md](data/NOTICE.md). Structure of a tax file:

- top level: `taxYear`, `asOf` (the date the data was gathered), optional `statesAsOf` (when the state entries were gathered), and the blocks `federal`, `payroll`, `hsa`, `fsa`, `states`
- every block has `year`, `source` (URL), `verified` (boolean) and `note`
- `federal`: `standardDeduction` and `brackets` per filing status (`single`, `marriedJoint`, `headOfHousehold`); each bracket is `{ upTo, rate }` with `upTo: null` for the top one
- `payroll`: Social Security rate and wage base, Medicare rates, additional Medicare thresholds
- `hsa`, `fsa`: annual limits
- `states`: one entry per state and DC, every one with figures; fields in "Fix a state's tax figures" below

Rules:

1. Every figure comes from the publishing agency's own page or document (the IRS, or the state's revenue department or statute), fetched under the rules in docs/SOURCE_POLICIES.md. Compiled tables from other sites, search snippets, news and tax-preparer summaries are never used, not even as a cross-check. The one exception: a state figure that could not be confirmed from the state's own publication may ship marked `unconfirmed` (principle 9 in docs/SOURCE_POLICIES.md); the app labels it.
2. Set `verified: true` only for a block whose numbers you read from the primary source (for a state: `confidence.rates` is `state`). Otherwise leave it `false` and say in `note` what was and was not confirmed.
3. A block's `year` may differ from the file's `taxYear` when the newer schedule is not yet published. Say so in `note`.
4. Run `npm test`. The tax sections check structure and hand-computed estimates, and the data checks cover the registry, `data/sources.json` and the README table.
5. A data-refresh change touches data, `docs/`, the generated files, `data/NOTICE.md` and the year registry only, and every changed number is reviewed by a maintainer against its source before it is committed.

## Fix a state's tax figures

Found a wrong or unconfirmed state figure? A pull request that fixes it is welcome. Everything is in one file per tax year: `data/tax/<year>.json`, under `states.<CODE>` (two-letter code; `DC` for the District of Columbia). Change only what you read in the state's own publication or statute (the revenue department's rate page, return instructions, withholding guide, or the statute itself), never a figure from a tax-news site, a tax-software vendor or another compiled table.

1. **Edit the figures.** The fields:
   - `type`: `none` (no tax on wages), `flat` (`flatRate`, a fraction: 0.0499 for 4.99%) or `graduated` (`brackets.single`, `brackets.marriedJoint` and, when the state has its own, `brackets.headOfHousehold`; each a list of `{ "upTo": <taxable dollars>, "rate": <fraction> }`, ascending, the last with `"upTo": null`). `headOfHouseholdUses` (`single` or `marriedJoint`) says which schedule head of household uses where a block has no `headOfHousehold` entry; `null` when every block has one.
   - `deductionKind`: `standard` (`standardDeduction` by filing status, plus `personalExemption` when the state also has one), `federal` (the state uses the federal standard deduction; keep `standardDeduction` equal to the federal amounts), `personalExemption` (no standard deduction; `personalExemption` only) or `none`. `personalExemption` is `{ single, marriedJoint, headOfHousehold?, perDependent, note }`; `perDependent` is added for each covered person beyond the filer(s). Phase-outs are not modelled: describe them in `note` (and `unmodeled`).
   - `headOfHouseholdConfidence`: required exactly when head of household falls back to another status's figure (a graduated schedule, standard deduction or personal exemption without a `headOfHousehold` entry), absent otherwise. `{ rates, standardDeduction, sameForAllStatuses, note }`: a group that falls back is `unconfirmed`, or `state` only when `sameForAllStatuses` is the URL (also in `sources`) of the state publication saying every filing status shares that figure; a group that does not fall back is `n/a`. `note` (starting "Head-of-household filers: ") is shown to head-of-household filers. Adding the state's own head-of-household figure removes the fallback (and the field, if nothing else falls back).
   - Flags, for every state that taxes wages: `hsaContributionsDeductible` (HSA contributions excluded from state income), `payrollDeductionsPreTax` (Section 125 premiums excluded), `fsaPreTax` (healthcare FSA elections excluded). `null` only for `type: "none"`.
   - `year`: the tax year of the schedule you read. `localIncomeTax` (true when some local governments tax wages) and `localIncomeTaxNote`.
2. **Set the confidence** of each group you touched in `confidence` (`rates`, `standardDeduction`, `hsa`, `premiums`, `fsa`): `state` if you read it in the state's own publication or statute, `unconfirmed` if not (then say what needs checking in `userNote`), `n/a` if it does not apply. Keep `verified` equal to `confidence.rates === "state"`. Remove a `confidenceDetail` entry when its group becomes `state`.
3. **Record where it came from.** Add each document you read to `sources` (`url`, `publisher`, `what` it gave, `accessed` date); `source` repeats the first URL. Update `authority` (statute or publication name), `userNote` (one or two plain sentences shown in the app) and `note` (what was read, what was not, what the estimate ignores). Do not paste page text or tables.
4. **Check it.** Run `npm run docs:sources` (regenerates docs/STATE_TAX_SOURCES.md), then `npm test`: the data checks in `tests/data/run.ts` validate every entry (all 51 present, brackets ascending, rates 0-15%, flags, confidence for every group, sources), and `test-scenarios.ts` has hand-worked tax cases, a few of which use real state figures (Alabama, Arizona, California, Colorado, Connecticut, Georgia, Illinois, Kansas, Michigan, New Jersey, Pennsylvania): if your change moves one of those, update its hand-derived expected value and the arithmetic in its comment. `npx tsc --noEmit` and, for UI-visible changes, `npm run test:e2e` (`tests/e2e/tax.spec.ts`).

## Adding an SBC cell pattern

Follow "Adding a pattern" in [lib/sbc/README.md](lib/sbc/README.md): add the cell text and its expected cost share to the table in `tests/sbc/run.ts`, watch it fail, then change `lib/sbc/cell.ts` or `lib/sbc/parse.ts`. For a new layout, add a synthetic fixture to `tests/sbc/fixtures/` with invented names and numbers.

## Adding a care-pattern block

Care patterns live in `RISK_BLOCKS` in `lib/riskBlocks.ts`.

- Describe the care, never a diagnosis. `label` and `description` say what visits, tests, drugs or procedures happen (for example "Frequent lab monitoring"), not why.
- Put care that happens every year in `planned` and uncertain care in `events` (`chance` is a percent per year, at most once; `rate` is an average count per year).
- Set `appliesTo` to the age bands where it makes sense.
- Care-pattern odds are editable defaults. Mark them as unsourced in a comment unless you have a primary source cleared by docs/SOURCE_POLICIES.md, and if you do, record it (with the publisher's attribution text) in `data/sources.json` and `data/NOTICE.md`. The everyday (baseline) odds come from the MEPS utilization table (`data/utilization/<year>.json`); change them only through the yearly procedure in docs/DATA_REFRESH.md.
- Add or update a check in `test-scenarios.ts`.

## Conventions

- TypeScript in strict mode. Types and key lists live in `lib/schema.ts`, defaults in `lib/defaults.ts`, validation in `lib/validate.ts`.
- The engine (`lib/calculator.ts`, `lib/simulation.ts`, `lib/tax.ts`) is pure: no React, no I/O, and no randomness except the seeded generator in the simulation.
- Persisted and imported documents carry `schemaVersion` and go through `validateWorkspace`. If you change a document's shape, bump `SCHEMA_VERSION` and handle older documents.
- Components are in `components/`, shared primitives in `components/ui/`, styling is Tailwind classes, and imports use the `@/` alias.
- Comments explain why a rule exists. Expected values in tests are worked out by hand in a comment beside them.
- Plain wording in the UI and docs. No marketing language.
- No network calls with user data, no analytics, no remote fonts or scripts. The one exception is the user-started network-price lookup (see docs/SOURCE_POLICIES.md): it runs only after a click, says beside the button exactly what is sent, and sends no household data. Do not add other outbound calls, do not commit anything derived from that service, and never contact it from tests (use `tests/fixtures/ratecommons-mock.ts`).
