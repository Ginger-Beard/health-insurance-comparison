#!/usr/bin/env python3
"""Build data/research/state-indices.json from public-domain federal files.

Usage:
  python3 -I state_indices.py --gv GV.csv --gv-year 2024 --bea-dir DIR --bea-year 2024 \
      --regions census_regions.json --out ../state-indices.json

Inputs
  GV.csv   CMS "Medicare Geographic Variation - by National, State & County" PUF (CSV)
  DIR      folder with the unzipped BEA regional price parity and real personal income state files
           (SARPP_STATE_*.csv and SARPI_STATE_*.csv), downloaded by hand from
           https://www.bea.gov/data/prices-inflation/regional-price-parities-state-and-metro-area
This script reads only local files given by path. It does no network access. Default save location:
local/data/<source>/<year>/ (gitignored, repo root).
  census_regions.json  state -> MEPS census region (copied from MEPS HC-256 documentation, Table 5)
"""
import argparse
import csv
import glob
import json
import os

STATE_NAMES = {
    "AL": "Alabama", "AK": "Alaska", "AZ": "Arizona", "AR": "Arkansas", "CA": "California", "CO": "Colorado",
    "CT": "Connecticut", "DE": "Delaware", "DC": "District of Columbia", "FL": "Florida", "GA": "Georgia",
    "HI": "Hawaii", "ID": "Idaho", "IL": "Illinois", "IN": "Indiana", "IA": "Iowa", "KS": "Kansas",
    "KY": "Kentucky", "LA": "Louisiana", "ME": "Maine", "MD": "Maryland", "MA": "Massachusetts",
    "MI": "Michigan", "MN": "Minnesota", "MS": "Mississippi", "MO": "Missouri", "MT": "Montana",
    "NE": "Nebraska", "NV": "Nevada", "NH": "New Hampshire", "NJ": "New Jersey", "NM": "New Mexico",
    "NY": "New York", "NC": "North Carolina", "ND": "North Dakota", "OH": "Ohio", "OK": "Oklahoma",
    "OR": "Oregon", "PA": "Pennsylvania", "RI": "Rhode Island", "SC": "South Carolina", "SD": "South Dakota",
    "TN": "Tennessee", "TX": "Texas", "UT": "Utah", "VT": "Vermont", "VA": "Virginia", "WA": "Washington",
    "WV": "West Virginia", "WI": "Wisconsin", "WY": "Wyoming",
}


def f(x):
    try:
        return float(x)
    except (TypeError, ValueError):
        return None


def r4(x):
    return None if x is None else round(x, 4)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--gv", required=True)
    ap.add_argument("--gv-year", required=True)
    ap.add_argument("--gv-url", default="")
    ap.add_argument("--bea-dir", required=True)
    ap.add_argument("--bea-year", required=True)
    ap.add_argument("--regions", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    reg = json.load(open(a.regions))
    state_region = {}
    for region, names in reg["regions"].items():
        for n in names:
            state_region[n] = region
    abbr_by_name = {v: k for k, v in STATE_NAMES.items()}

    # ---------------- CMS Medicare Geographic Variation (age level 'All')
    gv = {}
    nat = None
    for x in csv.DictReader(open(a.gv, encoding="utf-8-sig")):
        if x["YEAR"] != a.gv_year or x["BENE_AGE_LVL"] != "All":
            continue
        if x["BENE_GEO_LVL"] == "National":
            nat = x
        elif x["BENE_GEO_LVL"] == "State" and x["BENE_GEO_DESC"] in STATE_NAMES:
            gv[x["BENE_GEO_DESC"]] = x
    assert nat is not None and len(gv) == 51, (nat is None, len(gv))
    nat_price = f(nat["TOT_MDCR_PYMT_AMT"]) / f(nat["TOT_MDCR_STDZD_PYMT_AMT"])
    util_vars = {"erVisits": "ER_VISITS_PER_1000_BENES", "inpatientStays": "IP_CVRD_STAYS_PER_1000_BENES",
                 "evaluationManagementEvents": "EM_EVNTS_PER_1000_BENES"}
    # regional aggregates (Original Medicare beneficiary-weighted)
    regagg = {}
    for ab, x in gv.items():
        r = state_region[STATE_NAMES[ab]]
        g = regagg.setdefault(r, {"act": 0.0, "std": 0.0, "bene": 0.0, **{k: 0.0 for k in util_vars}})
        g["act"] += f(x["TOT_MDCR_PYMT_AMT"])
        g["std"] += f(x["TOT_MDCR_STDZD_PYMT_AMT"])
        b = f(x["BENES_OM_CNT"])
        g["bene"] += b
        for k, v in util_vars.items():
            g[k] += f(x[v]) * b

    # ---------------- BEA RPP (line 1 all items, line 5 services: other), population from SARPI
    rpp_file = glob.glob(os.path.join(a.bea_dir, "SARPP_STATE_*.csv"))[0]
    rpi_file = glob.glob(os.path.join(a.bea_dir, "SARPI_STATE_*.csv"))[0]
    rpp = {}
    for x in csv.DictReader(open(rpp_file, encoding="latin-1")):
        name = (x.get("GeoName") or "").strip()
        if name in abbr_by_name or name == "United States":
            rpp.setdefault(name, {})[x["LineCode"].strip()] = f(x.get(a.bea_year))
    pop = {}
    tmp = {}
    for x in csv.DictReader(open(rpi_file, encoding="latin-1")):
        name = (x.get("GeoName") or "").strip()
        if name in abbr_by_name:
            tmp.setdefault(name, {})[x["LineCode"].strip()] = f(x.get(a.bea_year))
    for name, d in tmp.items():
        pop[name] = d["1"] * 1e6 / d["2"]  # real personal income / real per capita personal income
    bea_reg = {}
    for name, d in rpp.items():
        if name == "United States":
            continue
        r = state_region[name]
        g = bea_reg.setdefault(r, {"pop": 0.0, "all": 0.0, "svc": 0.0})
        g["pop"] += pop[name]
        g["all"] += d["1"] * pop[name]
        g["svc"] += d["5"] * pop[name]

    states = {}
    for ab in sorted(STATE_NAMES):
        name = STATE_NAMES[ab]
        r = state_region[name]
        x = gv[ab]
        price = f(x["TOT_MDCR_PYMT_AMT"]) / f(x["TOT_MDCR_STDZD_PYMT_AMT"])
        g = regagg[r]
        rp = g["act"] / g["std"]
        util = {}
        for k, v in util_vars.items():
            val = f(x[v])
            util[k] = {"per1000Beneficiaries": round(val, 2), "vsNational": r4(val / f(nat[v])),
                       "vsCensusRegion": r4(val / (g[k] / g["bene"]))}
        b = bea_reg[r]
        states[ab] = {
            "name": name, "censusRegion": r,
            "medicarePriceIndex": {
                "actualOverStandardizedPerCapita": r4(price),
                "vsNational": r4(price / nat_price),
                "vsCensusRegion": r4(price / rp),
            },
            "medicareUtilization": util,
            "medicareAdvantageParticipationRate": f(x["MA_PRTCPTN_RATE"]),
            "beaRegionalPriceParity": {
                "allItems": rpp[name]["1"], "servicesOther": rpp[name]["5"],
                "allItemsVsCensusRegion": r4(rpp[name]["1"] / (b["all"] / b["pop"])),
                "servicesOtherVsCensusRegion": r4(rpp[name]["5"] / (b["svc"] / b["pop"])),
            },
        }
    out = {
        "asOf": reg.get("asOf"),
        "status": "Relative indices only. No state-level commercial price or utilization file in the public domain was "
                  "obtainable; see 'indices' for what each one measures.",
        "censusRegionSource": reg["source"],
        "indices": {
            "medicarePriceIndex": {
                "measures": "Ratio of actual to geographically standardized Original Medicare per-capita payment for the "
                            "state, i.e. how much Medicare's own geographic payment adjusters (wage index, GPCIs, etc.) "
                            "raise or lower payment for the same services. vsNational divides by the national ratio; "
                            "vsCensusRegion divides by the Original-Medicare-beneficiary-weighted ratio of the state's "
                            "census region (sum of actual / sum of standardized payments).",
                "formula": "(TOT_MDCR_PYMT_AMT / TOT_MDCR_STDZD_PYMT_AMT)_state / same ratio for National or region",
                "doesNotMeasure": "Commercial (employer-plan) prices. Commercial prices vary across states far more than "
                                  "Medicare's administered adjusters; this index captures input-cost geography only.",
                "population": "Original Medicare (fee-for-service) beneficiaries, all ages (BENE_AGE_LVL='All')",
                "source": {"publisher": "CMS", "title": "Medicare Geographic Variation - by National, State & County",
                           "file": os.path.basename(a.gv), "url": a.gv_url, "dataYear": a.gv_year,
                           "variables": ["TOT_MDCR_PYMT_AMT", "TOT_MDCR_STDZD_PYMT_AMT", "BENES_OM_CNT"]},
            },
            "medicareUtilization": {
                "measures": "Original Medicare ER visits (ER_VISITS_PER_1000_BENES), inpatient covered stays "
                            "(IP_CVRD_STAYS_PER_1000_BENES) and evaluation & management events "
                            "(EM_EVNTS_PER_1000_BENES) per 1,000 beneficiaries, relative to national and to the "
                            "beneficiary-weighted census-region rate.",
                "doesNotMeasure": "Use by people under 65 with employer coverage. Medicare is mostly 65+, and states with high "
                                  "Medicare Advantage participation have a more selected fee-for-service population.",
                "source": "same file as medicarePriceIndex",
            },
            "beaRegionalPriceParity": {
                "measures": "BEA Regional Price Parities by state (US = 100): all items (line 1) and 'Services: Other' "
                            "(line 5, which includes medical services among other non-housing services). BEA does not "
                            "publish a state RPP for medical care alone. vsCensusRegion divides by the population-weighted "
                            "regional mean; population = real personal income / real per capita personal income (SARPI "
                            "lines 1 and 2).",
                "source": {"publisher": "U.S. Bureau of Economic Analysis", "title": "SARPP: Regional price parities by state; "
                           "SARPI: Real personal income", "file": "SARPP_STATE_*.csv, SARPI_STATE_*.csv", "url": "https://www.bea.gov/data/prices-inflation/regional-price-parities-state-and-metro-area",
                           "dataYear": a.bea_year},
            },
        },
        "recommendedUse": {
            "prices": "price(state) = MEPS census-region price for the event (prices.json byRegion) x "
                      "medicarePriceIndex.vsCensusRegion for the state. Keep the MEPS regional figure as the level; the "
                      "Medicare index only redistributes within the region (it is health-care specific: hospital wage "
                      "index and physician GPCIs). beaRegionalPriceParity.servicesOtherVsCensusRegion is a general "
                      "price-level cross-check, not a health-care index; it varies much less across states.",
            "utilization": "Use the MEPS census-region rates (utilization-v2.json byRegion) without a state adjustment. The "
                           "Medicare utilization indices describe a 65+ fee-for-service population and are offered only as "
                           "an optional, clearly labelled sensitivity (e.g. ER rate x erVisits.vsCensusRegion).",
            "caveats": [
                "No public-domain source gives state commercial prices; the adjustment is an input-cost proxy and will "
                "understate true commercial price variation.",
                "MEPS regional prices for small categories (delivery, imaging) have n < 60 in some regions; use national "
                "figures there (see reliability flags in prices.json).",
                "Indices are for the stated data years; refresh annually (sources.md).",
            ],
        },
        "regionalAggregates": {
            r: {"medicareActualOverStandardized": r4(g["act"] / g["std"]),
                "medicarePriceIndexVsNational": r4((g["act"] / g["std"]) / nat_price),
                "beaRppAllItems": r4(bea_reg[r]["all"] / bea_reg[r]["pop"]),
                "beaRppServicesOther": r4(bea_reg[r]["svc"] / bea_reg[r]["pop"])}
            for r, g in regagg.items()},
        "states": states,
    }
    with open(a.out, "w") as fh:
        json.dump(out, fh, indent=1)
    print("wrote", a.out, len(states), "states")


if __name__ == "__main__":
    main()
