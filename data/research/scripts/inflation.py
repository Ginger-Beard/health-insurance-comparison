#!/usr/bin/env python3
"""Inflation factors from the MEPS data year to a target year.

  python3 -I inflation.py --nhe-table18 local/data/cms-nhe/<year>/<Table 18 file>.xlsx \
      --bls-json local/data/bls/<year>/bls.json \
      --base-year 2024 --target-year 2027 --out inflation.json

This script reads only local files given by path. It does no network access.
Download the inputs by hand and pass the saved file paths (default location: local/data/<source>/<year>/,
a gitignored directory at the repo root).

Inputs
  * CMS National Health Expenditure Projections, Table 18 (price indexes, historical + projected).
    Download by hand from the CMS page
    https://www.cms.gov/data-research/statistics-trends-and-reports/national-health-expenditure-data/projected
    and pass the saved Table 18 .xlsx path.
  * BLS CPI-U Medical care (CUUR0000SAM) and Medical care services (CUUR0000SAM2). Read the monthly values by
    hand from the BLS CPI pages (https://www.bls.gov/cpi/) and save them in a local JSON file of the shape
    {"Results": {"series": [{"seriesID": "CUUR0000SAM", "data": [{"year": "2024", "period": "M01", "value": "123.4"}, ...]}]}},
    newest first. Pass that file's path.
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from xlsx_min import read_xlsx  # noqa: E402

ROWS = ["Personal Health Care", "Hospital Care", "Physician and Clinical Services",
        "Other Professional Services", "Prescription Drugs"]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--nhe-table18", required=True)
    ap.add_argument("--bls-json", required=True)
    ap.add_argument("--base-year", type=int, required=True)
    ap.add_argument("--target-year", type=int, required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()

    rows = read_xlsx(a.nhe_table18)
    header = next(r for r in rows if len(r) > 2 and r[1].strip() == "2018")
    years = [h.strip() for h in header]
    in_price = False
    nhe = {}
    for r in rows:
        if len(r) > 1 and r[1].strip() == "Price Index":
            in_price = True
            continue
        if in_price and r and r[0].strip() in ROWS and r[0].strip() not in nhe:
            nhe[r[0].strip()] = {years[i]: float(r[i]) for i in range(1, len(r)) if r[i] not in ("", "-")}
        if in_price and r and "Continued" in " ".join(r):
            break
    by, ty = str(a.base_year), str(a.target_year)
    factors = {k: {"index_base": v[by], "index_target": v[ty], "factor": round(v[ty] / v[by], 4)} for k, v in nhe.items()}

    bls = json.load(open(a.bls_json))
    cpi = {}
    for s in bls["Results"]["series"]:
        data = [(d["year"], d["period"], d["value"]) for d in s["data"]]
        base = [float(v) for y, p, v in data if y == by and p.startswith("M") and p != "M13" and v != "-"]
        latest = next((y, p, float(v)) for y, p, v in data if v != "-")
        cpi[s["seriesID"]] = {
            "baseYearAnnualAverage": round(sum(base) / len(base), 3), "monthsInBase": len(base),
            "latest": {"year": latest[0], "period": latest[1], "value": latest[2]},
            "factorBaseToLatest": round(latest[2] / (sum(base) / len(base)), 4),
        }
    out = {
        "baseYear": a.base_year, "targetYear": a.target_year,
        "recommended": "Multiply MEPS %s payments by the NHE projected price-index factor for the matching service "
                       "type (hospital: ER, inpatient, outpatient surgery, delivery; physician and clinical: office, "
                       "telehealth, imaging/lab visits; other professional: PT, chiropractic, non-physician mental "
                       "health; prescription drugs: fills). Personal Health Care is the all-services fallback." % by,
        "nheProjectedPriceIndexes": {
            "source": "CMS Office of the Actuary, National Health Expenditure Projections 2025-2034, Table 18 'National "
                      "Health Expenditures; Nominal Dollars, Real Dollars, Price Indexes, and Annual Percent Change', "
                      "price index rows (2017 = 100). %s value is projected." % ty,
            "file": os.path.basename(a.nhe_table18),
                        "landingPage": "https://www.cms.gov/data-research/statistics-trends-and-reports/national-health-expenditure-data/projected",
            "caveat": "All-payer price deflators (include Medicare/Medicaid administered prices); commercial prices may "
                      "grow faster. Target year is a projection, not an observation.",
            "formula": "factor = index[%s] / index[%s]" % (ty, by),
            "factors": factors,
        },
        "blsCpiObserved": {
            "source": "BLS CPI-U, U.S. city average, not seasonally adjusted: CUUR0000SAM Medical care; CUUR0000SAM2 "
                      "Medical care services (1982-84 = 100), read by hand from https://www.bls.gov/cpi/",
            "formula": "factorBaseToLatest = latest monthly index / mean of the 12 monthly indexes of the base year",
            "note": "Observed only up to the latest month; CPI medical care measures out-of-pocket-weighted consumer "
                    "prices and is a cross-check, not the recommended factor.",
            "series": cpi,
        },
    }
    json.dump(out, open(a.out, "w"), indent=1)
    print(json.dumps(out["nheProjectedPriceIndexes"]["factors"], indent=1))
    print(json.dumps(cpi, indent=1))


if __name__ == "__main__":
    main()
