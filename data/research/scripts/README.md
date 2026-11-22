# Research scripts

Source rules: docs/SOURCE_POLICIES.md; procedure: docs/DATA_REFRESH.md.

All scripts read only local files given by path on the command line. None of them access the network. Run with `python3 -I` from this folder. Inputs go in `local/data/<source>/<year>/` at the repo root (gitignored).

## What each script does
- `meps_compute.py`: computes per-event prices and per-person utilization from MEPS public-use files, using the file IDs and codes in `meps_config_2024.json`. Writes estimates with Taylor-linearized SE, RSE, unweighted n and percentiles.
- `export_tables.py`: turns the local `results.json` into the two small tables the app ships (`data/prices/<year>.json`, `data/utilization/<year>.json`): only the estimates the app uses, national and by census region, cells under 60 cases or with a relative standard error above 30% suppressed, with the AHRQ citation and the download date.
- `build_profiles.py`: builds the population estimate's year profiles (`data/profiles/<year>.json`) from the same local MEPS files: each privately insured person's year as events and payments by care category, collapsed within each age band (target under 2, 2-5, 6-12, 13-17, 18-29, 30-44, 45-54, 55-64; a thin band merges with a neighbour in its coarse group, see `BAND_RULE`) into weighted spending bins of at least 11 people (bin averages only, no identifiers). Prints and checks, per band, respondents, bins, the smallest bin, mean spending, the zero-spending share, any merges, and that the bins reproduce the person-level means. The category definitions and the category-to-plan-rule mapping are documented at the top of the script.
- `mepslib.py`: helper module (SAS-layout parsing, fixed-width reading, weighted statistics) used by `meps_compute.py`.
- `inflation.py`: builds inflation factors from the MEPS data year to a target year from a CMS NHE Table 18 .xlsx and a local BLS CPI JSON file.
- `state_indices.py`: builds state indices from a CMS Medicare Geographic Variation CSV, BEA regional price parity files and `census_regions.json`.
- `xlsx_min.py`: minimal .xlsx reader used by `inflation.py`.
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
    --downloaded-on 2026-12-01 --out ../../profiles/2024.json
```

Any output written into the repo must carry the AHRQ citation and be labelled "computed by this project": "Source: Agency for Healthcare Research and Quality, Medical Expenditure Panel Survey (MEPS), <brief or file>, <URL>. Estimates computed by this project from MEPS public-use data."

## Other inputs
- CMS NHE projections, Table 18 (.xlsx): download by hand from https://www.cms.gov/data-research/statistics-trends-and-reports/national-health-expenditure-data/projected into `local/data/cms-nhe/<year>/`.
- BLS CPI-U medical care series (CUUR0000SAM, CUUR0000SAM2): read from the BLS CPI pages (https://www.bls.gov/cpi/) and save as a local JSON file in the shape described in the `inflation.py` docstring, in `local/data/bls/<year>/`.
- CMS Medicare Geographic Variation public use file (CSV): download by hand from the CMS site into `local/data/cms-gv/<year>/`.
- BEA regional price parities and real personal income (state CSVs): download by hand from https://www.bea.gov/data/prices-inflation/regional-price-parities-state-and-metro-area into `local/data/bea/<year>/` and unzip.

```
python3 -I inflation.py --nhe-table18 ../../../local/data/cms-nhe/<year>/<Table 18>.xlsx \
    --bls-json ../../../local/data/bls/<year>/bls.json --base-year 2024 --target-year 2027 --out inflation.json

python3 -I state_indices.py --gv ../../../local/data/cms-gv/<year>/<GV file>.csv --gv-year <year> \
    --bea-dir ../../../local/data/bea/<year> --bea-year <year> --regions census_regions.json --out ../state-indices.json
```
