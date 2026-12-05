# SBC importer (`lib/sbc`)

Turns a US **Summary of Benefits and Coverage** PDF into a draft `PlanDoc` (see `lib/schema.ts`), entirely in the browser, with fixed rules. It makes no network calls and uses no model. Every value it fills in comes with the text it was read from. Anything a rule could not read, or could only guess, goes into `needsReview`.

```ts
import { importSbc, SbcExtractError } from '@/lib/sbc';

const result = await importSbc(await file.arrayBuffer());
// result.plan          draft PlanDoc (premiums and employer HSA are always 0, so the user must fill them in)
// result.fields        [{ path, label, value, sourceText, confidence: 'high' | 'low', note? }]
// result.needsReview   [{ path, label, reason, sourceText? }]: show these to the user
// result.plan.sbc      informational SbcDetails (out-of-network terms, unmodeled rows, lists, caps, examples); never used in costs
// result.unmatchedRows SBC rows the calculator has no service for (DME, home health, ...)
// result.examples      the three coverage examples as printed (total, deductibles, copays, ...)
// result.warnings      document-level problems (no ruling lines, inconsistent examples, ...)
// result.meta          { planName, sponsor, coveragePeriod, planType, coverageFor }
```

`importSbc` throws `SbcExtractError` with a `code` of `NOT_A_PDF`, `ENCRYPTED`, `NO_TEXT_LAYER` (a scanned PDF), `NOT_AN_SBC` or `PDF_ERROR`. Its `message` can be shown to the user as it is.

## What the UI layer must do

1. **Worker.** pdfjs runs in a web worker, and you have to tell it where the worker is before the first import:
   ```ts
   import { GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.js';
   GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/legacy/build/pdf.worker.min.js', import.meta.url).toString();
   ```
   Alternatively, pass `importSbc(buf, { workerSrc })`. Next 14's webpack copies the worker as an asset, and this works with `output: 'export'` and `basePath`. Another option is to copy `node_modules/pdfjs-dist/legacy/build/pdf.worker.min.js` into `public/` and use `${basePath}/pdf.worker.min.js`. The version must match the installed pdfjs-dist (3.11.174).
2. **Client only.** Call `importSbc` only from a `'use client'` component, inside an event handler. `extract.ts` loads pdfjs with a dynamic `import()`, so pdfjs stays out of the main bundle and never runs during static export.
3. **webpack `canvas` warning.** pdfjs-dist 3.x has a Node-only `require('canvas')`. If `next build` complains about it, add `config.resolve.alias.canvas = false` in a `webpack` hook in `next.config.js`.
4. **Input.** Pass the `ArrayBuffer` (or a `Uint8Array`) of the user's file. The buffer is copied, so the caller's copy is not detached.
5. **Review screen.** Show `needsReview` first, then the other `fields` with their `sourceText`. Premiums (`premiumPerPaycheck`) and `employerHSA` are never in an SBC. `type` and `hsaEligible` are always guesses. Plan ids come from the plan name and can collide, for example when an SBC prints only the network name and two plans share it. Rename them on import.

## Pipeline

```
PDF bytes ──extract.ts──▶ SbcPage[]       text runs with x/y/width + horizontal/vertical ruling lines (pdfjs, legacy build)
          ──layout.ts───▶ SbcDocument     header lines, Important Questions rows, Common Medical Event rows, coverage example blocks
          ──parse.ts────▶ SbcParseResult  rules: questions → deductible/OOP/family style; rows → ServiceKey; cells → CostShare (cell.ts)
```

* **extract.ts** is the only file that touches pdfjs. It collects text items, and also the stroked or filled axis-aligned segments from the operator list, using the CTM, so table borders are known. It rejects PDFs with almost no text (`NO_TEXT_LAYER`).
* **layout.ts** never trusts reading order. Columns come from the table header ("Services You May Need", the pay-column headers, "Limitations…") and the vertical rules. Rows come from the horizontal rules that span the service column (underlines are ignored), and each text run goes to the row and column its coordinates fall in. That puts back together cells that wrap onto several lines, cells whose text is vertically centred, merged "Common Medical Event" cells, and rows that continue onto the next page. A continuation is detected when the first row on a page has a blank service cell, or its label starts in lower case. If a page has no rules, rows are split at horizontal bands of white space and a `NO_RULES` warning is raised. `parseSbcPlainText` builds the same `SbcDocument` from the plain-text fixture format (below).
* **cell.ts** is the cell grammar (below).
* **parse.ts** is pure. It maps rows to services, picks the right clause in each cell, and records fields, review items, notes and cross-checks against the coverage examples.
* **examples.ts** describes the three standard coverage examples, provides `compareExample()`, and `checkCoverageExamples(plan, examples)`: it reprices each printed example on the plan as read (one person, self-only, this calculator's own split of the printed total, `EXAMPLE_BILLS`; equipment at the printed "Other coinsurance"; the printed "Limits or exclusions" added as is) and compares with the insurer's "you pay". Tolerance (`EXAMPLE_TOLERANCE`): the fracture example within max($250, 20%), the baby and diabetes examples (whose service split and drug tiers are not printed) within max($500, 30%). The import review shows one line ("Checked against the insurer's own three examples: within $X on all three", or which example is how far off) and marks the rows the worst example uses for review.

## Cell grammar

A "What You Will Pay" cell is a list of **clauses**. A clause starts at `$N…`, `N%…`, `No charge`, `Not covered`, `Covered in full` or `nothing`. An amount does not start a new clause when it comes right after `not more than`, `up to`, `maximum`, and similar cap words (`20% coinsurance but not more than $250/prescription`), when it is followed by `maximum`/`minimum` (`20% coinsurance, $1,500 maximum per calendar year`), or when it is a percentage after `plus`, `+`, `and` or `then` that follows a copay (`$150 copay/visit, plus 20% coinsurance`; `$0 copay/visit, plus 20% coinsurance` is plain 20% coinsurance). A capitalised label ending in `:` before an amount (`Tier 2 provider:`, `Mail order:`) belongs to the next clause.

Each clause has a cost and a **qualifier**: the rest of the clause, in lower case, such as `office visit`, `mdlive visit`, `tier 1 visit`, `prescription (retail 30 days)` or `at an outpatient facility`. The qualifier decides which clause feeds which field:

| qualifier matches | goes to |
|---|---|
| `mdlive`, `telehealth`, `virtual`, `video`… (in the PCP or specialist cell) | `services.telehealth` |
| `tier 1`, `preferred provider`… (but not `non-tier 1`, `tier 2`) | `tier1.pcp` / `tier1.specialist` |
| `90`, `mail`, `home delivery` (drug rows) | `mailOrder.*` |
| `chiropractic` (rehabilitation cell) | `services.chiroAcupuncture` |
| `office` (mental health cell) | `services.mentalHealth`; a different clause for other outpatient services becomes a plan note ("Other outpatient mental health services: 20% after deductible; this estimate prices counselling visits at the office-visit rule"), not a review item |

**Does the deductible apply?** These are checked in order, first match wins:

1. A marker in the clause itself: `after deductible`, `subject to deductible` → applies. `deductible waived`, `deductible does not apply`, `no deductible` → does not apply.
2. A footnote line such as `**Deductible does not apply` covers only the clauses marked `**`.
3. A line that is nothing but a marker (`Deductible does not apply`) covers the whole cell. A marker found only in the limitations column is applied with a warning.
4. The service is named in "Are there services covered before you meet your deductible?" → does not apply. Drug wordings cover their own tiers only (`rxListing`): generic → generic; "preferred brand" (not "non-preferred") → preferred; "non-preferred" → non-preferred; "brand" alone → preferred and non-preferred; specialty → specialty; "Tier N" → the row the plan names Tier N (else a review item, nothing waived); only a bare "drugs" / "prescription drugs" → every tier; any other drug wording → a review item, nothing waived. Preventive (or maintenance) *drugs/medications* in that list set `plan.preventiveRxBeforeDeductible` (a confident field with the answer as its source, plus a note); the drug rows themselves are unchanged. Physician/surgeon rows use their service's listing (outpatient surgery, hospital stay, emergency room). The pregnancy office-visit row counts as listed when the list names preventive care or office visits; the childbirth rows follow the hospital stay's listing.
5. Otherwise it applies, because the table header says: "All copayment and coinsurance costs shown in this chart are after your deductible has been met, if a deductible applies."

**Mapping to `CostShare`:**

| clause | deductible applies | deductible does not apply |
|---|---|---|
| `$X copay` | `copayAfterDeductible` | `copay` |
| `No charge` / `$0` / `0%` | `coinsurance` rate 0 | `copay` 0 |
| `X% coinsurance` | `coinsurance` | `copayPlusCoinsurance` copay 0 (exact: coinsurance with no deductible) |
| `X% … not more than $M` on the specialty drug row | `specialty` afterDeductible true | `specialty` afterDeductible false |
| `$C copay plus X%` | `copayPlusCoinsurance`, low confidence | `copayPlusCoinsurance` |
| `$D/day for N days [per year]` | `perDayCopay`, low confidence | `perDayCopay` (`perYear` from "per year") |
| `$C copay for the first N visits, then X%` | `copayAfterDeductible`, low confidence, note naming the other clause | `copay`, same |
| `X% … up to $M per year`, `X% …, minimum $M` | `coinsurance`, low confidence (cap/minimum in a note; never `maxPerFill`) | `copayPlusCoinsurance` copay 0, same |
| `Not covered` | `notCovered` (full price, outside the deductible and every cap): confident when "What is not included in the out-of-pocket limit?" lists care the plan doesn't cover, else a review item | same |

Wording is normalised first: `copayment`/`co-pay` become `copay`, `co-insurance` becomes `coinsurance`, and words split by a hyphen at a line break are rejoined.

## Rows → services

`classifyRow` in `parse.ts` is an ordered rule list over the event and service text. Pregnancy and mental-health events are checked first, then drugs, then the rest:

`If you are pregnant` rows → `plan.maternity` (`Office visits` → officeVisits, `Childbirth/delivery professional services` → deliveryProfessional, `Childbirth/delivery facility services` → deliveryFacility; a row the SBC leaves out takes the calculator's usual rule with a review item) · `Primary care visit` → pcp · `Specialist visit` → specialist · `Diagnostic test (x-ray, blood work)` → labXray and echo · `Imaging` → imaging · drug rows by name (`generic`, `preferred brand`, `non-preferred`, `specialty`, or `Tier 1–4` alone, which gets low confidence) · `Facility fee` under "outpatient surgery" → outpatientSurgery · `Emergency room care` → emergencyRoom · `Urgent care` → urgentCare · `Facility fee` under "hospital stay" → inpatient · mental-health `Outpatient services` → mentalHealth · `Rehabilitation services` → physicalTherapy (plus chiro from its clause) · `Chiropractic`/`Acupuncture` row → chiroAcupuncture.

All other rows are listed in `unmatchedRows`. Physician and surgeon fee rows also add a plan note when their cost differs from the facility fee. Example: the facility charges a copay, but the doctor is "No charge" after the deductible.

## Adding a pattern

1. Add the cell text and its expected `CostShare` and deductible flag to the cell table in `tests/sbc/run.ts`, then run `npx tsx tests/sbc/run.ts` and watch it fail.
2. For new cost wording, edit `RX_START` and `parseClause` in `cell.ts`. For new deductible wording, edit `RX_WAIVED` and `RX_APPLIES`. For a new label style, edit the label regex in `parseCell`.
3. For a new row name, add a rule to `classifyRow` in `parse.ts`. Put it before any broader rule that would catch it.
4. For a new layout, add a synthetic fixture to `tests/sbc/fixtures/`. The test also renders it to a PDF, with and without ruling lines, and requires the same result from both paths.
5. To check against real SBCs, put them in `local/sbc/`, which should be gitignored, with an optional `name.expected.json` holding a partial `PlanDoc`. You can also point `SBC_LOCAL_DIR` at another folder. Never commit real documents.

### Plain-text fixture format

```
=== HEADER        one line per header line (e.g. "Insurer: Plan Name", "Coverage Period: ...")
=== QUESTIONS     question | answer | why this matters
=== SERVICES      header row, then: event | service | in-network | [more pay columns |] out-of-network | limitations
                  (a blank event cell continues the event above)
=== EXCLUDED      one excluded service per line
=== OTHER_COVERED one other covered service per line
=== EXAMPLES      "--- Peg is Having a Baby", then one line per printed line ("Deductibles $1,500")
```

Inside a cell, `<br>` is a line break. Lines starting with `#` are comments.

## The informational `plan.sbc` block

Filled alongside the plan, never used by the calculator (shown in "About this estimate", the plan card notes and the editor's read-only "From the SBC" section):

| field | read from |
|---|---|
| `outOfNetwork.covered` / `emergencyCovered` | the same column test as `hasOutOfNetworkCoverage`; the emergency room row's out-of-network cell |
| `outOfNetwork.deductible*` / `oopMax*` | the out-of-network part of the page-1 deductible and out-of-pocket answers (`outOfNetworkAmounts`: amounts after the marker, or just before it) |
| `outOfNetwork.typicalCoinsurance`, `note` | most common percentage in the out-of-network column (non-emergency rows); rows "Not covered" out-of-network |
| `notInOopLimit`, `coveredBeforeDeductible` | the two page-1 answers split into items (`splitSbcList`) |
| `otherRows` | every unmodeled row except preventive care, with a stable label (`sbcRowLabel`), cells condensed to one line (`condenseCell`) and caps/penalties from the limitations column (`limitSentences`) |
| `limits` | `limitSentences` of the limitations column of modeled, non-drug rows |
| `excludedServices`, `otherCoveredServices` | the bulleted lists after the table (`layout.ts` `bulletList`: column-aware, wrapped items rejoined); plain-text fixtures use `=== EXCLUDED` and `=== OTHER_COVERED` |
| `examples` | the coverage examples' total and "you pay" |

## Page-1 questions

* **Deductible and out-of-pocket limit.** The limit is read from the question naming the "out-of-pocket limit" or "out-of-pocket maximum", never from "What is not included in the out-of-pocket limit?" (whatever the order); when several questions match, the one whose answer carries dollar amounts wins. A deductible or limit that cannot be read (no question, or no amount in the answer; "no limit" for the out-of-pocket limit) is **not entered**: stored as 0 with `plan.limitsEntered[key] = false` and a review item, and the app compares nothing until it is entered. A read $0 deductible is entered. The coverage-example check is skipped while the individual deductible or limit is not entered.
* **What is not included in the out-of-pocket limit?** Split into `plan.sbc.notInOopLimit`; when it lists care the plan doesn't cover (`listsUncoveredCare`), "Not covered" rows become `notCovered` silently, else each such row gets a review item.
* **Mail order without a printed amount.** Three retail fills: a copay (or copay after the deductible) times 3; copay plus coinsurance gets three copays and the same coinsurance. Flagged for review.

## Known limits

* Everything is priced in-network only. Out-of-network columns decide `hasOutOfNetworkCoverage` and fill the informational `plan.sbc.outOfNetwork`.
* When the first pay column is a preferred tier (three pay columns, e.g. "Tier 1 / Tier 2 / Out-of-network"), it is read as in-network. The other tier columns are ignored except for `tier1` office visits written inside a cell.
* A separate medical and pharmacy out-of-pocket limit raises a warning only; the calculator has a single combined limit.
* Copay plus coinsurance, or a per-day copay, after the deductible cannot be expressed. Each is modelled without the deductible and flagged.
* The no-rules fallback handles top-aligned and spaced tables. Tables that are both unruled and tightly packed with vertically centred cells may be grouped wrongly. A warning says so.
* Scanned SBCs need OCR first.

## Doctor fees under the deductible

An SBC has two rows for outpatient surgery and a hospital stay (and sometimes for the emergency room): a facility fee and "Physician/surgeon fees" (an ER physician row is recognised as "emergency ... physician/surgeon/professional/doctor"; a clause such as "20% coinsurance/physician fee" inside the facility cell counts too). When the facility is charged a copay or per-day copay outside the deductible and the physician/surgeon fees are subject to it (coinsurance after the deductible, "No charge" included), the facility share gets `doctorFees: { rate }` (the physician coinsurance after the deductible) and a note says so. The engine then sends the doctor part of each such bill to the deductible; the part is the survey's `doctorFeeShare` for that kind of event at pricing time (so a refreshed survey table updates old plans), unless the user typed a share (`deductibleShare`). In every other case the physician row only produces a note when it differs from the facility fee. Tests: `tests/sbc/run.ts`, "Doctor fees under the deductible".
