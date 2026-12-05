# Data notice

The project's code is licensed under the MIT License ([LICENSE](../LICENSE)). This file lists every data file bundled in the repository, where each figure comes from, the basis on which the project ships it, and the attribution its publisher asks for. Source rules: [docs/SOURCE_POLICIES.md](../docs/SOURCE_POLICIES.md). This is the maintainers' reading of published terms, not legal advice.

Figures are facts restated with a link to their source; no publisher's page text, table layout, PDF or data file is copied into the repository. Government seals and logos are not used. This project is not affiliated with or endorsed by the IRS, CDC, ATSDR, CMS, HHS, the United States Government or any state.

## Bundled data files

| File | Contents | Where the figures come from | Basis |
| --- | --- | --- | --- |
| `data/tax/2027.json` (`federal`, `payroll`, `hsa`, `fsa`) | Federal brackets and standard deductions, payroll rates and wage base, HSA/HDHP limits, FSA limits | Internal Revenue Service: Rev. Proc. 2026-35, Rev. Proc. 2026-24, Publication 15 (2027, draft), Publication 15-B (2026), Publication 969, Topics no. 751 and 560 | US federal work, not subject to copyright (17 U.S.C. 105); IRS: "may be freely copied. Credit is requested." |
| `data/tax/2027.json` (`states`) | State rates, brackets, standard deductions and exemptions, HSA, Section 125 and healthcare FSA treatment, local-tax notes, agency links | Each state's own revenue department or statute (or, for Colorado, its legislature's measure text and Secretary of State abstract), with every source per state in [docs/STATE_TAX_SOURCES.md](../docs/STATE_TAX_SOURCES.md). Every entry has figures; field groups not confirmed from the state's own publication are marked `unconfirmed` and labelled in the app | Individual figures are facts taken from the government's own publication (not copied tables or text); no compiled third-party table is used; each state's site terms were read where readable (docs/SOURCE_POLICIES.md) |
| `data/prices/2024.json` | Typical and high prices per visit, stay and fill (median, mean, quartiles, case count) for privately insured people under 65, national and by census region, and the share of emergency, hospital-stay and hospital outpatient payments that went to separately billing doctors; small cells suppressed | Estimates computed by this project from AHRQ Medical Expenditure Panel Survey 2024 public-use files (HC-256, HC-254A, HC-254D, HC-254E, HC-254F, HC-254G), downloaded by hand by the maintainer on 2026-12-01 | US federal work; AHRQ asks users to cite AHRQ and MEPS; statistical reporting and analysis only; no small cells |
| `data/utilization/2024.json` | Everyday care rates by age band (primary care doctor sick visits, emergency visits not admitted, hospital stays per person, share with outpatient surgery) and nights per stay | Same MEPS 2024 files, computed by this project | As above |
| `data/profiles/2024.json` | Year profiles for the population estimate: within each of eight age bands (under 2 to 55-64), weighted spending bins of at least 11 surveyed people, each holding per care category the share of the bin's people who had any (published only when at least 3 did) and their events and payments in a few price bands; bins of women with a childbirth stay and of babies born during the year; within-family rank correlations; bin weights and person-level means for checking | Same MEPS 2024 files, computed by this project (`data/research/scripts/build_profiles.py`) | As above; only bin aggregates over at least 11 people, no person identifiers or survey rows |
| `data/profiles/2024.json` (`preventiveRx`) | The medicine classes counted as preventive medicines (Multum class codes) | Internal Revenue Service, Notice 2019-45 (Appendix), read 2026-12-03; GLP-1 class left out by assumption | US federal work, not subject to copyright (17 U.S.C. 105); IRS: "may be freely copied. Credit is requested." |
| `data/trend/2026.json` | Medical trend from the survey year to the plan year: private health insurance spending by type of service (hospital, physician and clinical, other professional, prescription drugs), private health insurance enrollment, spending per enrollee derived from them, and price indexes, 2018-2034 (projected from 2025) | Centers for Medicare & Medicaid Services, Office of the Actuary: National Health Expenditure Projections 2025-2034, Tables 6, 7, 9, 11, 17 and 18, downloaded by hand by the maintainer on 2026-12-03 and read by `data/research/scripts/trend.py`; per-enrollee growth computed by this project | US federal work, not subject to copyright (17 U.S.C. 105); CMS: "It is a public domain web site." Figures only; no CMS file is committed |
| `data/costSharing/limits.json` | ACA maximum annual limitation on cost sharing per plan year: 2024 $9,450 / $18,900, 2025 $9,200 / $18,400, 2026 $10,600 / $21,200, 2027 $12,000 / $24,000 (self-only / other than self-only) | Centers for Medicare & Medicaid Services: parameters guidance of 2022-12-12 (2024), 2023-11-15 (2025) and 2026-01-29 section V (2027); CMS-9884-F final rule, pre-publication copy (2026) | As above |
| `data/tax/2027.json` (`retirement`) | 401(k)/403(b) elective deferral limit and catch-ups for 2027 | Internal Revenue Service, newsroom release IR-2026-136, read 2026-12-04 | US federal work, not subject to copyright (17 U.S.C. 105); IRS: "may be freely copied. Credit is requested." |
| `data/research/utilization-v2.json` | Emergency-department visits per 100 people by age band (research note; not used by the app since the MEPS figures replaced it) | CDC National Center for Health Statistics, NCHS Data Brief No. 503 (2022 data) | US federal work; CDC: "is in the public domain, and may be freely used or reproduced without obtaining copyright permission"; attribution required |
| `data/research/utilization-v2.json` | Spending-concentration figures (research note, not used by the app) | AHRQ Medical Expenditure Panel Survey, Statistical Brief 560 | US federal work; AHRQ asks users to cite AHRQ and MEPS |
| `data/research/prices.json`, `data/research/scripts/*.json` | No sourced figures (labelled nulls); MEPS 2024 file IDs and code values; census-region state lists | MEPS file documentation (identifiers only) | US federal work |
| `data/sample-workspace.json`, `tests/fixtures/`, `tests/sbc/fixtures/` | Fictional plans, households and synthetic SBC text | Invented for this project | MIT, like the code |
| App defaults (`UNSOURCED_DEFAULT_PRICES` in `lib/priceBasis.ts`, urgent-care and care-pattern odds in `lib/riskBlocks.ts`) | Prices the survey cannot answer (urgent care, lab/X-ray, non-preferred brand, specialty drugs), fallbacks for suppressed cells, and the remaining odds | Unsourced round defaults chosen for this project, labelled "unsourced default" in the app | MIT, like the code |
| `tests/fixtures/ratecommons-mock.ts` | A stand-in for the network-price service, for tests | Invented numbers in the service's response shapes; nothing copied from the service | MIT, like the code |

**Nothing from RateCommons is bundled.** The optional "Network prices" lookup is run by the user's own browser, only when the user starts it; the prices it returns live in that browser (and in workspace files the user exports). See [docs/SOURCE_POLICIES.md](../docs/SOURCE_POLICIES.md).

## Attribution text

**RateCommons** (shown in the app wherever network prices are used; no data bundled):
> Network prices from RateCommons (ratecommons.org), compiled from insurers' Transparency in Coverage files and hospitals' price files.

Procedure codes appear only as bare numbers with labels written by this project; no code set's descriptor text is included.

**Internal Revenue Service** (credit requested):
> Source: Internal Revenue Service, Rev. Proc. 2026-35 (https://www.irs.gov/pub/irs-drop/rp-26-35.pdf), Rev. Proc. 2026-24 (https://www.irs.gov/pub/irs-drop/rp-26-24.pdf), Publication 15 (2027) draft (https://www.irs.gov/pub/irs-dft/p15--dft.pdf), Publication 15-B (https://www.irs.gov/publications/p15b), Publication 969 (https://www.irs.gov/publications/p969), Topics no. 751 and 560 (https://www.irs.gov/taxtopics/tc751, https://www.irs.gov/taxtopics/tc560), accessed 2026-11-22; Notice 2019-45 (https://www.irs.gov/pub/irs-drop/n-19-45.pdf), accessed 2026-12-03; IR-2026-136 (https://www.irs.gov/newsroom/401k-limit-increases-to-25500-for-2027-ira-limit-remains-7500), accessed 2026-12-04. This project is not affiliated with or endorsed by the IRS.

**CDC / National Center for Health Statistics** (attribution and non-endorsement required; research note only, no CDC figure is used by the app):
> Source: National Center for Health Statistics, Centers for Disease Control and Prevention, NCHS Data Brief No. 503, Emergency Department Visit Rates by Selected Characteristics: United States, 2022, https://www.cdc.gov/nchs/products/databriefs/db503.htm (accessed 2026-11-22). This project is not endorsed by CDC, ATSDR, HHS or the United States Government.

**AHRQ MEPS** (citation requested). For the shipped price and utilization tables (carried in each file's `citation` field, shown in the app's "About this estimate" and in the README):
> Source: Agency for Healthcare Research and Quality, Medical Expenditure Panel Survey (MEPS), 2024 Full Year Consolidated Data File (HC-256), 2024 Prescribed Medicines File (HC-254A), 2024 Hospital Inpatient Stays File (HC-254D), 2024 Emergency Room Visits File (HC-254E), 2024 Outpatient Visits File (HC-254F), 2024 Office-Based Medical Provider Visits File (HC-254G), https://meps.ahrq.gov/data_stats/download_data_files.jsp. Estimates computed by this project from MEPS public-use data.

For the research note (`data/research/utilization-v2.json`, not used by the app):
> Source: Agency for Healthcare Research and Quality, Medical Expenditure Panel Survey (MEPS), Statistical Brief 560, https://meps.ahrq.gov/data_files/publications/st560/stat560.shtml.

Any other number the project computes from MEPS files must add: "Estimates computed by this project from MEPS public-use data." The price and utilization tables ship only aggregate estimates over at least 60 cases; the profile table ships only weighted averages over bins of at least 11 people (the script refuses to write a smaller bin). No survey rows, person identifiers or file contents are committed.

**CMS** (public domain; attribution as CMS asks, shown in the README "Data sources" table and carried in `data/trend/2026.json`):
> Source: Centers for Medicare & Medicaid Services, National Health Expenditure Projections 2025-2034, Tables 6, 7, 9, 11, 17 and 18, https://www.cms.gov/data-research/statistics-trends-and-reports/national-health-expenditure-data/projected (accessed 2026-12-03). Per-enrollee growth computed by this project.

> Source: Centers for Medicare & Medicaid Services, 2027 Benefit Year parameters guidance (2026-01-29), section V, https://www.cms.gov/files/document/2027-papi-parameters-guidance-2026-01-29.pdf (accessed 2026-12-03).
> Source: Centers for Medicare & Medicaid Services, 2024 and 2025 Benefit Year parameters guidance (2022-12-12, 2023-11-15) and CMS-9884-F (June 2025), https://www.cms.gov/files/document/2024-papi-parameters-guidance-2022-12-12.pdf, https://www.cms.gov/files/document/2025-papi-parameters-guidance-2023-11-15.pdf, https://www.cms.gov/files/document/cms-9884-f-2025-pi-rule-master-5cr-062025.pdf (accessed 2026-12-04).

Files carrying CPT descriptors also need the AMA notice; read it before shipping any such file.

**State revenue departments:**
> Source: [state agency], [publication], [URL] (accessed [date]), as listed in docs/STATE_TAX_SOURCES.md.

District of Columbia: DC government web content is licensed under the Creative Commons Attribution 3.0 License (dc.gov terms and conditions); the DC figures are credited to the DC Office of Tax and Revenue, https://otr.cfo.dc.gov/page/dc-individual-and-fiduciary-income-tax-rates.

Colorado: the bundled Colorado figures come from the Colorado General Assembly's measure text and Blue Book (leg.colorado.gov) and the Secretary of State's certified abstract (coloradosos.gov), not from CDOR open data. If Colorado open data is ever redistributed, the CDOR open-data terms require: "The data made available here may have been modified for use from its original source, which is the State of Colorado."

Michigan: the bundled Michigan figures come from the Michigan Compiled Laws on legislature.mi.gov (not michigan.gov, whose terms prohibit automated access).
