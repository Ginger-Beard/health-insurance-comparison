# Research scripts

Source rules: docs/SOURCE_POLICIES.md; procedure: docs/DATA_REFRESH.md.

All scripts read only local files given by path on the command line. None of them access the network. Run with `python3 -I` from this folder. Inputs go in `local/data/<source>/<year>/` at the repo root (gitignored).

## What each script does
- `meps_compute.py`: computes per-event prices and per-person utilization from MEPS public-use files, using the file IDs and codes in `meps_config_2024.json`. Writes estimates with Taylor-linearized SE, RSE, unweighted n and percentiles.
- `export_tables.py`: turns the local `results.json` into the two small tables the app ships (`data/prices/<year>.json`, `data/utilization/<year>.json`): only the estimates the app uses, national and by census region, cells under 60 cases or with a relative standard error above 30% suppressed, with the AHRQ citation and the download date.
- `build_profiles.py`: builds the population estimate's year profiles (`data/profiles/<year>.json`) from the same local MEPS files: each privately insured person's year as events and payments by care category, collapsed within each age band (target under 2, 2-5, 6-12, 13-17, 18-29, 30-44, 45-54, 55-64; a thin band merges with a neighbour in its coarse group, see `BAND_RULE`) into weighted spending bins of at least 11 people (bin averages only, no identifiers). Prints and checks, per band, respondents, bins, the smallest bin, mean spending, the zero-spending share, any merges, and that the bins reproduce the person-level means. The category definitions and the category-to-plan-rule mapping are documented at the top of the script.
  `--shape v2` writes the shipped table (shape v2, read by `lib/populationSim.ts` since 2026-12-03): per bin and category the weighted share of the bin's people with any such care (published only when at least 3 of them had it; otherwise share 1 and per-person-of-the-bin averages) and, per such person, one [events, dollars] item per price band (the COARSE set, owner decision: visits $0 / up to $50 / $200 / $1,000 / above; low-cost fills up to $10 / $25 / the low band's cut; stays by 0-2 / 3-4 / 5-7 / 8+ nights); listed preventive fills apart (`<band>Listed`: the medicine classes of IRS Notice 2019-45's Appendix, strict codes, incretin mimetic (GLP-1) class left out, see `PREVENTIVE_RX_GROUPS` and `EXCLUDED_RX_CLASSES`); the three within-family rank correlations; and the birth-year bands (`specialBands.birthMother`, `specialBands.newborn`). See `SHAPE_V2` in the script. The default (`v1`) writes the old shape (no longer read by the app). `meps_compute.py` also writes `doctorFeeShare` (the doctor part of emergency, hospital-stay and hospital outpatient payments), which `export_tables.py` ships as a `doctorFeeShare` section of the price table.
- `bin_bias_harness.py` (LOCAL ONLY: run it only by hand on the maintainer's machine; its output, and above all `--dump-sample` files, which hold surveyed people's own bills, are never committed and are written only outside the repository or under the gitignored `local/`; delete dumps after use): prices invented plan designs on each surveyed person's own events and on the binned table (v1, v2 and variants), per age band and for an example family, and reports the differences in mean out-of-pocket cost and in the share of people for whom each plan is cheapest. Writes only to a folder outside the repository (or under `local/`); `--dump-sample N` also writes N people's bills and the plans so a TypeScript script can check its pricing against `lib/calculator.ts`.
- `meps_extras.py` (LOCAL ONLY; output for review, never committed as is): within-family rank correlation of spending positions, the preventive-medicine shares of prescription fills and payments, and the birth-year figures, each with its unweighted n and whether it passes the publication rules.
- `mepslib.py`: helper module (SAS-layout parsing, fixed-width reading, weighted statistics) used by `meps_compute.py`.
- `trend.py`: writes the medical-trend table the app ships (`data/trend/<release>.json`) from the CMS National Health Expenditure projections tables a maintainer downloaded by hand: private health insurance spending by type of service (Tables 6, 7, 9, 11), private health insurance enrollment (Table 17) and the price indexes (Table 18); derives spending per enrollee and the factors from the survey year, and prints checks against the tables' own growth rates (figures only, nothing from `local/` is committed).
- `inflation.py`: SUPERSEDED by `trend.py` (kept for reference; its output is not used). Built inflation factors from the MEPS data year to a target year from a CMS NHE Table 18 .xlsx and a local BLS CPI JSON file.
- `state_indices.py`: builds state indices from a CMS Medicare Geographic Variation CSV, BEA regional price parity files and `census_regions.json`.
- `xlsx_min.py`: minimal .xlsx reader used by `trend.py` and `inflation.py`.
- `census_regions.json`: state to census region mapping (MEPS HC-256 documentation, Table 5).

## MEPS 2024 files (download by hand)
Human-facing page: https://meps.ahrq.gov/data_stats/download_data_files.jsp

The robots.txt of meps.ahrq.gov disallows automated retrieval of these files, so a person downloads them in a browser. For each file ID below, download the data file in ASCII format, the SAS programming statements (`<id>su.txt`) and the codebook:

| Release | File ID | Contents |
|---|---|---|
| HC-256 | h256 | Full Year Consolidated |
| HC-254A | h254a | Prescribed Medicines |
| HC-254D | h254d | Hospital Inpatient Stays |
| HC-254E | h254e | Emergency Room Visits |
| HC-254F | h254f | Outpatient Visits |
| HC-254G | h254g | Office-Based Medical Provider Visits |

Save and unzip the data files (`h256.dat`, `h254a.dat`, ...) into `local/data/meps/2024/data/`. Save the `<id>su.txt` files and codebooks into `local/data/meps/2024/docs/`.

```
python3 -I meps_compute.py --config meps_config_2024.json \
    --data ../../../local/data/meps/2024/data --docs ../../../local/data/meps/2024/docs --out results.json
```

Then, to write the shipped tables (the results file itself stays in `local/` and is never committed):

```
python3 -I export_tables.py --results ../../../local/data/meps/2024/out/results.json \
    --downloaded-on 2026-12-01 --out-dir ../..
```

Then, for the population estimate's profiles:

```
python3 -I build_profiles.py --config meps_config_2024.json \
    --data ../../../local/data/meps/2024/data --docs ../../../local/data/meps/2024/docs \
    --downloaded-on 2026-12-01 --out ../../profiles/2024.json --shape v2
```

Since 2026-12-03 the shipped tables are the v2 profiles (`--shape v2`) and the price table with `doctorFeeShare`; rerun all three in this order (`meps_compute.py`, `export_tables.py`, `build_profiles.py --shape v2`). The local-only checks (2026-12-03 run: for the example family of two adults 30-44 and children 6-12 and 2-5 on three invented plans, mean out-of-pocket cost against pricing each surveyed person's own bills was +16% / +19% / +2% on the v1 averages and +6% / +3% / -2.5% on the shipped v2 table; the TypeScript engine reproduces both within about a point):

```
python3 -I bin_bias_harness.py --config meps_config_2024.json \
    --data ../../../local/data/meps/2024/data --docs ../../../local/data/meps/2024/docs --out-dir <folder outside the repo>
python3 -I meps_extras.py --config meps_config_2024.json \
    --data ../../../local/data/meps/2024/data --docs ../../../local/data/meps/2024/docs --out-dir <folder outside the repo>
```

Any output written into the repo must carry the AHRQ citation and be labelled "computed by this project": "Source: Agency for Healthcare Research and Quality, Medical Expenditure Panel Survey (MEPS), <brief or file>, <URL>. Estimates computed by this project from MEPS public-use data."

## Other inputs
- CMS NHE projections tables (the ZIP of every table, .xlsx inside): download by hand from https://www.cms.gov/data-research/statistics-trends-and-reports/national-health-expenditure-data/projected into `local/data/cms-nhe/<release>/` and unzip there (the 2026 release was downloaded on 2026-12-03).
- BLS CPI-U medical care series (CUUR0000SAM, CUUR0000SAM2): read from the BLS CPI pages (https://www.bls.gov/cpi/) and save as a local JSON file in the shape described in the `inflation.py` docstring, in `local/data/bls/<year>/`.
- CMS Medicare Geographic Variation public use file (CSV): download by hand from the CMS site into `local/data/cms-gv/<year>/`.
- BEA regional price parities and real personal income (state CSVs): download by hand from https://www.bea.gov/data/prices-inflation/regional-price-parities-state-and-metro-area into `local/data/bea/<year>/` and unzip.

```
# from the repo root: the shipped trend table (base year = the MEPS survey year)
python3 -I data/research/scripts/trend.py --tables-dir local/data/cms-nhe/2026 --base-year 2024 --out data/trend/2026.json

# superseded
python3 -I inflation.py --nhe-table18 ../../../local/data/cms-nhe/<year>/<Table 18>.xlsx \
    --bls-json ../../../local/data/bls/<year>/bls.json --base-year 2024 --target-year 2027 --out inflation.json

python3 -I state_indices.py --gv ../../../local/data/cms-gv/<year>/<GV file>.csv --gv-year <year> \
    --bea-dir ../../../local/data/bea/<year> --bea-year <year> --regions census_regions.json --out ../state-indices.json
```
