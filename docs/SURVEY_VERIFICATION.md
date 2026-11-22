# Survey figure verification (MEPS 2024)

Checked 2026-12-02. This is an independent check of the price and utilization defaults in `data/prices/2024.json` and `data/utilization/2024.json`, which this project computed from the AHRQ MEPS 2024 public-use files. The check used its own fixed-width reader and estimators (Python standard library). It did not use `mepslib.py` or `meps_compute.py`. Every number below is an aggregate estimate over at least 60 events or persons. No survey rows are reproduced.

Source: Agency for Healthcare Research and Quality, Medical Expenditure Panel Survey (MEPS), 2024 Full Year Consolidated Data File (HC-256), Prescribed Medicines (HC-254A), Hospital Inpatient Stays (HC-254D), Emergency Room Visits (HC-254E), Outpatient Visits (HC-254F), Office-Based Medical Provider Visits (HC-254G), https://meps.ahrq.gov/data_stats/download_data_files.jsp. Estimates computed by this project from MEPS public-use data. The published comparison figures come from AHRQ's MEPS-HC summary tables, `formatted_tables/hc_use/DY2022.csv` in https://github.com/HHS-AHRQ/MEPS-summary-tables. That repository is a US Government work and its README states it is in the public domain.

## 1. Reading the files: every check matched

Each codebook (`*cb.pdf`) prints unweighted counts and PERWT24F-weighted totals for every value or range of every variable. Each printed row was compared with counts from our own reader.

| File | Records | Weighted total | Positive weight | Codebook rows compared | Mismatches |
| --- | --- | --- | --- | --- | --- |
| h256 | 19,140 | 339,797,630 | 18,683 | 7,164 (1,615 variables) | 0 |
| h254a | 204,550 | 3,029,450,238 | 202,902 | 486 | 0 (*) |
| h254d | 1,912 | 28,393,981 | 1,881 | 173 | 0 |
| h254e | 4,351 | 68,212,357 | 4,261 | 211 | 0 |
| h254f | 22,150 | 339,960,621 | 21,956 | 284 | 0 |
| h254g | 145,818 | 2,410,092,512 | 144,206 | 234 | 0 |

(*) Two RXNDC/RXSTRENG range rows are text fields, which our range test skips. That is a limitation of the test, not a reading error.

The variables compared include SEX, REGION24, INSURC24, the AGE24X bands, TOTEXP24 quintiles, all service flags, VSTCTGRY, DRSPLTY_M18, MEDPTYPE_M18, TELEHEALTHFLAG, ERHEVIDX, RSNINHOS and NUMNIGHX. Other structural checks:
- Each event-file PERWT24F equals the person's HC-256 weight, with 0 differences.
- Event payment totals equal facility plus doctor (OPXP = OPFXP + OPDXP, and the same for ER and IP), with 0 differences.
- ERTOT24 gives the same per-person rate as a count of ER event records.

AHRQ's 23 Nov 2026 update to HC-256 revised only POVLEV24, which the project does not use.

## 2. Published AHRQ figures: not like-for-like

**AHRQ had not published 2024 estimates by the check date.** The release schedule lists no 2024 summary tables or statistical briefs. The summary-table CSVs on AHRQ's GitHub stop at data year 2022. The 2024 file documentation sits under the public-use-file paths, which our source policy does not let a tool fetch, so it was not read. The comparison below sets our 2024 figures against AHRQ's **2022** published figures, using AHRQ's own definitions: all events with payment of at least zero, and AGELAST age groups. It is a plausibility check only. Standard errors are in parentheses.

| Quantity (2024 ours vs 2022 AHRQ) | Ours 2024 | AHRQ 2022 | Diff |
| --- | --- | --- | --- |
| Population, thousands | 339,798 (8,800) | 333,053 (11,864) | +2.0% |
| % with any expense | 85.5 (0.5) | 84.8 (0.5) | +0.7 pt |
| Mean expense per person | 8,347 (224) | 6,765 (178) | +23% |
| Mean per person with expense | 9,765 (251) | 7,980 (205) | +22% |
| Median per person with expense | 2,488 | 2,038 (51) | +22% |
| <65 any private: % with expense | 87.8 (0.6) | 87.3 (0.5) | +0.5 pt |
| <65 any private: mean per person with expense | 8,118 (327) | 6,521 (241) | +24% |
| <65 any private: per office-based physician visit | 395 (20) | 384 (20) | +3% |
| <65 any private: per ER visit (all) | 2,241 (138) | 2,019 (157) | +11% |
| <65 any private: per inpatient stay | 27,386 (2,086) | 19,956 (1,253) | +37% |
| <65 any private: per prescription fill | 257 (17) | 214 (18) | +20% |
| <65 any private: fills per person | 6.26 (0.17) | 5.70 (0.14) | +10% |
| All persons: office-based physician visits per person | 3.07 (0.06) | 2.76 (0.04) | +11% |

Population counts, age and insurance group sizes, and the share with any expense agree closely. Dollar figures are 3% to 37% higher in 2024, and events per person are 10% to 17% higher. Some of the dollar gap is expected from two years of price growth. The rises in utilization and in inpatient cost (about 3 standard errors) are larger than that would explain. They should be checked against AHRQ's 2024 tables or the HC-254x documentation once a person can read them.

## 3. Project estimates re-derived (privately insured, under 65, national)

Definitions, read from the codebooks:
- **Population:** INSURC24 = 1 and PERWT24F > 0. Adult means AGE24X 18-64.
- **Prices:** events with positive total payment; flat-fee events (FFEEIDX not -1) excluded.
- **Primary-care visit:** HC-254G event with SEEDOC_M18 = 1, DRSPLTY_M18 in {6 family practice, 8 general practice, 10 geriatrics, 14 internal medicine, 21 osteopathy, 24 pediatrician}, VSTCTGRY in {2 diagnosis or treatment, 3 emergency, 5 follow-up}, and TELEHEALTHFLAG = 2 (in person).
- **ER visit not admitted:** ERHEVIDX = -1; payment ERXP24X (facility plus separately billing doctor).
- **Non-childbirth stay:** RSNINHOS not in {4, 5, 6}; payment IPXP24X, which includes a linked ER visit's facility payment.
- **Outpatient surgery:** HC-254F event with SURGPROC = 1; payment OPXP24X.

| Figure | Ours | Shipped |
| --- | --- | --- |
| PCP visit, mean / median | 250.55 (9.41) / 157.98, n 3,668 | 251 / 158 |
| ER not admitted, mean / median | 2,592.57 (159.07) / 1,613.94, n 1,059 | 2,593 / 1,614 |
| Payment per night, non-childbirth (ratio of totals) | 7,479 (712), n 352 | 7,479 |
| Outpatient surgery, mean | 5,991.60 (577.31), n 558 | 5,992 |
| Primary-care problem visits per adult (doctor or NP/PA) | 0.700 (0.028) | 0.700 |
| ER visits not admitted per 100 adults | 12.14 (0.64) | 12.14 |
| Share of adults with a non-childbirth stay | 3.12% (0.25) | 3.1% |

Every figure matches. Midwest cells also match: PCP 261/168, ER 2,601/1,771, per night 8,915, surgery 6,290/2,832.

Results under other reasonable definitions:
- **Including zero-payment events:** PCP 248/157 and ER 2,527/1,530. Excluding them, as the project does, suits pricing a visit that happens.
- **PCP visits limited to adults:** mean 265, median 158.

Codes, weights, the facility/doctor split and population membership are all used as the codebooks define them. There is no double counting.

## 4. Issues found (largest effect on a typical user first)

1. **Hospital stays are under-priced and under-counted.**
   - The default 3-night stay at the "high" level costs 3 × 7,479 = 22,437. The mean non-childbirth stay is 30,113 (2,438), so "high" is 26% below the average stay.
   - Stay cost barely follows nights. The median 1-night stay is 15,214 (n 111), and the median 3-night stay is 21,812 (n 64). Per-night pricing therefore misprices any night count a user enters.
   - The odds use the share of adults with at least one stay (3.12%) rather than stays per adult (3.92 per 100, SE 0.35). That leaves out about 20% of stays.
   - **Fix:** in `lib/priceBasis.ts` `perNight`, set `high = round(stay.mean / nights.median)` (national 10,038; Midwest 12,734) so the default stay equals the mean stay. Better, price a stay per stay (median and mean stay). Export `inpatientStaysNonChildbirthPer1000` (adult 39.2) and use it as a 'rate' in `lib/riskBlocks.ts`.
2. **"Primary-care sick visits" counts every nurse/NP/PA problem visit, in any setting.** NP/PA visits make up 0.334 of the 0.700 per adult, and the codebook gives no specialty for non-doctors. These visits cost more than doctor visits (median 174, mean 464, 7% above $1,000), so they include specialty-clinic nurse care. The rate may be up to about twice the true primary-care figure. The effect is small: at most about $50 a year per adult at the typical price.
   - **Fix:** use `pcpSickVisitsInPerson` (adult 0.366, child 0.500, infant 0.948). Or keep the current measure and relabel it as an upper bound.
3. **The specialist "high" level is the mean visit (686), which oncology and hematology raise.** Those specialties average 1,403 per visit. Without them the mean is 606, and for visits with no services it is 503. Every hospital and surgery event adds two specialist visits.
   - **Fix:** exclude DRSPLTY_M18 12 and 18 from `specialistVisitInPerson`, or say on screen that the mean includes treatment visits.
4. **Some region labels are wrong.**
   - Midwest prescription bands are labelled "too few Midwest cases", but they were never estimated by region.
   - Midwest imaging mixes a regional typical value (office median 902, n 100, against 336 nationally) with a national high, and is labelled "national".
   - Suppression tests only the standard error of the mean, never the median.
   - **Fix:** tell "not estimated" apart from "suppressed" in `REGION_NOTE`, mark mixed scope, and add a reliability test for medians.
5. **Utilization shares are rounded to 3 decimals in `meps_compute.py`** (`person_stat` uses nd=3), even though the export documents 4. For example, 0.031 is shipped where the estimate is 0.0312. The effect is negligible.
   - **Fix:** use nd=5 for shares and rates.

The rule in `lib/priceBasis.ts` gives the documented values for every key, nationally and for the Midwest, apart from the labels in item 4. The prescription cost bands were re-derived as well: under 80th percentile mean 16, median 10; 80th to 95th mean 340, median 230.

## 5. Fixes applied (2026-12-02)

Each issue in section 4 was fixed in the detailed estimate with the smallest change that corrects it. Tests in `test-scenarios.ts` use invented fixture tables with hand-derived values.

1. **Hospital stays.** `lib/priceBasis.ts` now sets the "high" hospital price per night to the mean non-childbirth stay ÷ the median nights (national 30,113 ÷ 3 = 10,038), so a stay of the median length costs the average stay; the per-night ratio of totals is no longer used. The everyday hospital odds in `lib/riskBlocks.ts` are now a rate of stays per person (`staysNonChildbirth` in `data/utilization/2024.json`: adults 0.03921, children 0.01794; infants fall back to the child figure), so repeat stays count. Hospital-stay odds a user had overridden in an older file (a percent chance) are converted on load to the same share of a stay, with a warning.
2. **Sick visits.** The everyday sick-visit odds now use primary care doctor visits only (`pcpSickVisitsDoctor`: adults 0.36643, children 0.49959, infants 0.9482). The doctor-plus-nurse-practitioner measure is still exported, labelled as an upper bound, for review.
3. **Specialist "high".** The high level is now the mean visit excluding oncology and hematology (DRSPLTY_M18 12 and 18; new measure `specialistVisitExclOncHem`, national 606). The typical level is still the median of all specialist visits (219). The label says what is excluded.
4. **Region labels.** `lookupCell` reports why a regional cell was not used, and price labels now say "national (not estimated by region)" for measures never broken down by region (prescription bands, nights per stay) and "national (too few or too uncertain <region> cases)" for suppressed cells. A price that combines a regional and a national cell is labelled "mixed". `meps_compute.py` now computes a relative standard error for each median (Woodruff method: the Taylor-linearized standard error of the share of events at or below the median, mapped back through the weighted quantile function), and `export_tables.py` suppresses a cell whose median RSE is above 30%. That newly suppresses these regional cells: office ultrasound (Midwest, West), office MRI/CT (West), hospital outpatient MRI/CT (South) and outpatient surgery (Northeast, West); each falls back to the national figure.
5. **Rounding.** Shares and rates are now rounded to 5 decimals in `meps_compute.py` and `export_tables.py` (for example 0.03122 instead of 0.031).

The population estimate (`data/profiles/2024.json`, `lib/populationSim.ts`) does not use these per-event prices or odds: it replays binned survey years directly, which avoids the pricing-per-night and odds problems altogether.

## 6. Not verified

- No AHRQ-published 2024 estimate was available, so section 2 is not like-for-like. A maintainer could download the HC-256 and HC-254x documentation by hand. If it prints 2024 estimates, compare them with these figures.
- The 2023 published figures could not be checked. The MEPS-HC data tools are interactive and export Excel files, which the source policy does not let a tool fetch.
- Medians in section 2 use a simple weighted median, not AHRQ's `svyquantile`.
- These checks cover only the data. They do not check how the app inflates 2024-dollar figures to the plan year.
