# Sources for data/research (as of 2026-11-22)

Source rules: docs/SOURCE_POLICIES.md; procedure: docs/DATA_REFRESH.md.

Only pages or files a person opened are used as values.

## Sources with figures in the repo

### 1. CDC/NCHS, NCHS Data Brief No. 503 (NHAMCS 2022 ED visit rates)
- Title: "Emergency Department Visit Rates by Selected Characteristics: United States, 2022" (Aug 2024)
- URL: https://www.cdc.gov/nchs/products/databriefs/db503.htm
- Accessed: 2026-11-22
- Data year: 2022 (NHAMCS). The "about 20% of adults" sentence is the brief's own statement.
- Used for: infant (<1) 99 per 100; ages 1-17 41; 18-44 47; 45-64 44; "about 20% of adults" (18+).
- Attribution to carry with these figures: "Source: National Center for Health Statistics, Centers for Disease Control and Prevention, NCHS Data Brief No. 503, Emergency Department Visit Rates by Selected Characteristics: United States, 2022, https://www.cdc.gov/nchs/products/databriefs/db503.htm (accessed 2026-11-22). This project is not endorsed by CDC, ATSDR, HHS or the United States Government."
- Licence basis: US federal work; CDC terms checked 2026-11-22 at https://www.cdc.gov/other/agencymaterials.html.
- Refresh: newest "Emergency Department Visit Rates" data brief at https://www.cdc.gov/nchs/products/databriefs/ and the NHAMCS ED public-use file at https://www.cdc.gov/nchs/nhamcs/.

### 2. AHRQ MEPS Statistical Brief 560 (spending concentration, 2018-2022)
- Title: "Concentration of Healthcare Expenditures and Selected Characteristics of People with High Expenses, United States Civilian Noninstitutionalized Population, 2018-2022"
- URL: https://meps.ahrq.gov/data_files/publications/st560/stat560.shtml
- Accessed: 2026-11-22
- Data year: 2018-2022 pooled; 2022 dollars (GDP price index).
- Used for: top 1/5/10% thresholds, bottom-50% cut, age-group bottom-50 and top-10 shares (Figure 3).
- Attribution to carry: "Source: Agency for Healthcare Research and Quality, Medical Expenditure Panel Survey (MEPS), Statistical Brief 560, https://meps.ahrq.gov/data_files/publications/st560/stat560.shtml."
- Licence basis: US federal work. AHRQ data-use page https://meps.ahrq.gov/data_stats/data_use.jsp (checked 2026-11-22) asks users to cite AHRQ and MEPS.
- Refresh: the latest MEPS Full Year Consolidated public-use file, downloaded by hand (see data/research/scripts/README.md). Estimates computed from it carry: "Source: Agency for Healthcare Research and Quality, Medical Expenditure Panel Survey (MEPS), <brief or file>, <URL>. Estimates computed by this project from MEPS public-use data."

## Candidate sources (no figures in the repo yet)

### 3. CMS files (hand-download candidates; US federal work)
- Physician Fee Schedule RVU files: https://www.cms.gov/medicare/payment/fee-schedules/physician/pfs-relative-value-files
- National Health Expenditure projections (Table 18 price indexes): https://www.cms.gov/data-research/statistics-trends-and-reports/national-health-expenditure-data/projected
- Medicare Geographic Variation public use file (used by scripts/state_indices.py).
- No figure from these files is recorded. A person must read the primary file; see docs/DATA_REFRESH.md.

### 4. BLS CPI web pages (US federal; may be fetched)
- https://www.bls.gov/cpi/ (CPI-U Medical care CUUR0000SAM, Medical care services CUUR0000SAM2).
- Used only as a cross-check input for scripts/inflation.py; no figure recorded here.

### 5. BEA Regional Price Parities (hand download only)
- Human-facing page: https://www.bea.gov/data/prices-inflation/regional-price-parities-state-and-metro-area
- Download by hand; do not retrieve by script. Input for scripts/state_indices.py; no figure recorded here.

## Licensing summary
| Source | Status | Ship figures? |
|---|---|---|
| CDC/NCHS data briefs | US federal work; terms checked 2026-11-22 | Yes, with the attribution above |
| AHRQ MEPS published briefs and tables, public-use files | US federal work; AHRQ asks for citation | Yes, with the AHRQ citation; hand download only |
| CMS fee schedule and NHE files | US federal work | Yes, with attribution, after a person reads the file |
| BLS CPI | US federal work | Yes, with attribution |
| BEA regional price parities | US federal work | Yes, with attribution; hand download only |

## Recommended refresh order
1. Re-run the NHAMCS and MEPS items each year when new releases appear.
2. Download the CMS RVU file by hand and record the conversion factor and formula.
3. Derive state indices with scripts/state_indices.py from CMS geographic variation and BEA files, labelled as a Medicare proxy.
