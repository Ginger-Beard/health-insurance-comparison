#!/usr/bin/env python3
"""Turn the local MEPS results into the two small tables the app ships.

  python3 -I export_tables.py --results ../../../local/data/meps/2024/out/results.json \
      --downloaded-on 2026-12-01 --out-dir ../..

writes  <out-dir>/prices/<year>.json  and  <out-dir>/utilization/<year>.json

This script reads only the local results file written by meps_compute.py (itself computed from
MEPS public-use files a person downloaded by hand). It does no network access and copies no
survey rows: every number it writes is an aggregate estimate (a weighted mean, median, quartile,
rate or share) over at least 60 events or persons.

Rules
  * Only the estimates the app uses are written (national and the four census regions).
  * A cell is suppressed (written as {"suppressed": reason}, with no numbers) when it rests on fewer
    than 60 events/persons, meps_compute.py flagged it unreliable (relative standard error of the
    mean above 30%), or the relative standard error of its median (Woodruff method) is above 30%.
    A cell the survey was never broken down for is written as {"suppressed": "not estimated"}.
    The app tells the two apart, then falls back to the national cell, then to a labelled
    unsourced default.
  * Dollar figures are rounded to whole dollars; rates and shares to 5 decimals.
  * Ratio estimates whose denominator is a count of stays or users (nights per stay by age band,
    visits per user) carry a misleading person count in results.json, so the app does not use the
    per-band versions; nights per stay come from the stay-level table instead.
"""
import argparse
import json
import os
import re

MIN_N = 60
REGIONS = ["Northeast", "Midwest", "South", "West"]
BANDS = ["infant", "child", "adult"]
MEPS_URL = "https://meps.ahrq.gov/data_stats/download_data_files.jsp"
COMPUTED = "Estimates computed by this project from MEPS public-use data."

# shipped measure -> (results.json price key, description)
PRICE_MEASURES = {
    "pcpVisit": ("pcpSickVisitInPerson", "In-person office visit to a primary care doctor for a problem (not a check-up); total payment for the visit."),
    "specialistVisit": ("specialistVisitInPerson", "In-person office visit to a non-primary-care specialist doctor for a problem; total payment for the visit."),
    "specialistVisitExclOncHem": ("specialistVisitInPersonExclOncHem", "As specialistVisit, excluding oncology and hematology visits, which include treatment and average about twice the other specialties; used for the high level."),
    "telehealthVisit": ("telehealthVisitNonMentalHealth", "Telehealth (phone or video) office-based visit other than counseling; total payment."),
    "mentalHealthVisit": ("mentalHealthVisitOfficeAll", "Office-based psychotherapy or counseling visit, in person or telehealth, any provider type; total payment."),
    "physicalTherapyVisit": ("physicalTherapyVisit", "Office-based visit with a physical or occupational therapist; total payment."),
    "chiropractorVisit": ("chiropractorVisit", "Office-based visit with a chiropractor; total payment."),
    "officeUltrasound": ("officeVisitWithUltrasoundOnly", "Office-based visit where an ultrasound was the only test or service reported; total payment for the visit, including the test."),
    "hospitalOutpatientUltrasound": ("outpatientDeptWithUltrasoundOnly", "Hospital outpatient department visit where an ultrasound was the only test or service reported; facility plus doctor payment."),
    "officeMriCt": ("officeVisitWithMriCtOnly", "Office-based visit where an MRI or CT scan was the only test or service reported; total payment for the visit."),
    "hospitalOutpatientMriCt": ("outpatientDeptWithMriCtOnly", "Hospital outpatient department visit where an MRI or CT scan was the only test or service reported; facility plus doctor payment."),
    "erVisitNotAdmitted": ("erVisitNotAdmitted", "Emergency room visit that did not end in a hospital admission; facility plus doctor payment."),
    "outpatientSurgery": ("outpatientSurgery", "Hospital outpatient department visit with a surgical procedure; facility plus doctor payment."),
    "inpatientStayNonChildbirth": ("inpatientStayNonChildbirth", "Hospital stay not related to childbirth or pregnancy; facility plus doctor payment for the whole stay."),
    "deliveryStay": ("inpatientStayChildbirthMother", "Hospital stay to give birth (mother's record, which carries the newborn's routine care unless the baby stayed longer); facility plus doctor payment."),
}


def suppress_reason(n, reliability):
    if n is None or n < MIN_N:
        return "fewer than %d events or persons" % MIN_N
    if reliability != "reliable":
        if "RSE" in reliability:
            return "relative standard error above 30%"
        return "flagged unreliable"
    return None


def money(v):
    return None if v is None else int(round(v))


def price_cell(c):
    """A shipped price cell from a results.json event summary, or a suppressed marker."""
    if not c:
        return {"suppressed": "not estimated"}
    why = suppress_reason(c.get("nEvents"), c.get("reliability", ""))
    if not why and c.get("medianRSE") is not None and c["medianRSE"] > 0.30:
        why = "median too uncertain (relative standard error above 30%)"
    if why:
        return {"suppressed": why}
    return {
        "mean": money(c["mean"]),
        "median": money(c["median"]),
        "p25": money(c["p25"]),
        "p75": money(c["p75"]),
        "n": c["nEvents"],
        "reliability": "reliable",
    }


def ratio_cell(c, nd=0):
    """A shipped cell for a ratio estimate (mean only), e.g. payment per night."""
    if not c:
        return {"suppressed": "not estimated"}
    why = suppress_reason(c.get("nPersons"), c.get("reliability", ""))
    if why:
        return {"suppressed": why}
    est = c["estimate"]
    return {"mean": money(est) if nd == 0 else round(est, nd), "median": None, "p25": None, "p75": None,
            "n": c["nPersons"], "reliability": "reliable"}


def rate_cell(c, scale=1.0, nd=5):
    if not c or c.get("estimate") is None:
        return {"suppressed": "not estimated"}
    why = suppress_reason(c.get("nPersons"), c.get("reliability", ""))
    if why:
        return {"suppressed": why}
    return {
        "estimate": round(c["estimate"] * scale, nd),
        "se": None if c.get("se") is None else round(c["se"] * scale, nd + 1),
        "n": c["nPersons"],
        "reliability": "reliable",
    }


def share_cell(c):
    """A shipped doctor-fee share cell (payment-weighted mean share, median for reference), or suppressed."""
    if not c:
        return {"suppressed": "not estimated"}
    why = suppress_reason(c.get("nEvents"), c.get("reliability", ""))
    if why:
        return {"suppressed": why}
    return {"share": round(c["share"], 3), "medianShare": round(c["medianShare"], 3),
            "p25Share": round(c["p25Share"], 3), "p75Share": round(c["p75Share"], 3),
            "n": c["nEvents"], "reliability": "reliable"}


# shipped doctor-fee share -> (results.json doctorFeeShare key, description)
DOCTOR_FEE_MEASURES = {
    "erVisitNotAdmitted": ("erVisitNotAdmitted", "Emergency room visits not ending in an admission."),
    "inpatientStayNonChildbirth": ("inpatientStayNonChildbirth", "Hospital stays not related to childbirth or pregnancy."),
    "deliveryStay": ("inpatientStayChildbirthMother", "Stays to give birth (mother's record)."),
    "outpatientSurgery": ("outpatientSurgery", "Hospital outpatient department visits with a surgical procedure."),
    "hospitalOutpatientOther": ("outpatientDeptNonSurgery", "Other hospital outpatient department visits (no surgical procedure)."),
}


def by_region(entry, make):
    return {
        "national": make(entry.get("national")),
        "byRegion": {r: make((entry.get("byRegion") or {}).get(r)) for r in REGIONS},
    }


def header(cfg, downloaded_on, population):
    files = cfg["files"]
    ids = [files[k]["id"] for k in ("fyc", "rx", "ip", "er", "op", "ob")]
    titles = ", ".join("%s (%s)" % (files[k]["title"], files[k]["puf"]) for k in ("fyc", "rx", "ip", "er", "op", "ob"))
    return {
        "dataYear": int(cfg["year"]),
        "population": population,
        "fileIds": ids,
        "downloadedOn": downloaded_on,
        "source": "Agency for Healthcare Research and Quality, Medical Expenditure Panel Survey (MEPS)",
        "citation": "Source: Agency for Healthcare Research and Quality, Medical Expenditure Panel Survey (MEPS), %s, %s. %s"
                    % (titles, MEPS_URL, COMPUTED),
        "computedBy": COMPUTED,
        "suppression": "Cells resting on fewer than %d events or persons, or with a relative standard error above 30%%, "
                       "are suppressed (no numbers); the app falls back to the national figure, then to a labelled "
                       "unsourced default." % MIN_N,
        "dollars": "Total payments from all sources (insurer, patient and others) in %s dollars, not adjusted for "
                   "inflation." % cfg["year"],
        "generatedBy": "data/research/scripts/export_tables.py",
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--results", required=True, help="results.json written by meps_compute.py")
    ap.add_argument("--downloaded-on", required=True, help="date (YYYY-MM-DD) the maintainer downloaded the MEPS files")
    ap.add_argument("--out-dir", required=True, help="the repository's data/ folder")
    a = ap.parse_args()
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", a.downloaded_on):
        raise SystemExit("--downloaded-on must be YYYY-MM-DD")
    res = json.load(open(a.results))
    cfg = res["config"]
    year = cfg["year"]
    pop = ("People under 65 with any private health insurance during %s (MEPS INSURC%s = 1), all census "
           "regions; events with a positive total payment, flat-fee legs excluded." % (year, cfg["yy"]))
    P = res["prices"]

    # ------------------------------------------------------------------ prices
    measures = {}
    for name, (key, desc) in PRICE_MEASURES.items():
        m = by_region(P[key], price_cell)
        m["description"] = desc
        m["mepsDomain"] = key
        measures[name] = m

    stay = P["inpatientStayNonChildbirth"]["nights"]
    measures["inpatientPaymentPerNight"] = {
        "national": ratio_cell(stay["national"]["paymentPerNight_ratioOfTotals"]),
        "byRegion": {r: ratio_cell(stay["byRegion"][r]["paymentPerNight_ratioOfTotals"]) for r in REGIONS},
        "description": "Average payment per night across non-childbirth hospital stays (total payments divided by total nights; a mean, no median).",
        "mepsDomain": "inpatientStayNonChildbirth (ratio of totals)",
    }
    n_stays = P["inpatientStayNonChildbirth"]["national"]["nEvents"]
    nd = stay["national"]["nightsDistribution"]
    mean_n = stay["national"]["meanNightsPerStay"]
    nights_cell = ({"suppressed": suppress_reason(n_stays, "reliable")} if n_stays < MIN_N else
                   {"mean": round(mean_n["estimate"], 1), "median": nd["median"], "p25": nd["p25"], "p75": nd["p75"],
                    "n": n_stays, "reliability": "reliable"})
    measures["inpatientNightsPerStay"] = {
        "national": nights_cell,
        "byRegion": {r: {"suppressed": "not estimated"} for r in REGIONS},
        "description": "Nights per non-childbirth hospital stay (national only).",
        "mepsDomain": "inpatientStayNonChildbirth (NUMNIGHX)",
    }

    bands = P["prescriptionFill"]["percentileBands"]["bands"]

    def band_cell(b):
        if b["nFills"] < MIN_N:
            return {"suppressed": suppress_reason(b["nFills"], "reliable")}
        return {"mean": money(b["meanPayment"]), "median": money(b["medianPayment"]), "p25": None, "p75": None,
                "n": b["nFills"], "reliability": "reliable"}

    lo = next(b for b in bands if b["weightedShareOfFills"] == [0, 0.8])
    mid = next(b for b in bands if b["weightedShareOfFills"] == [0.8, 0.95])
    for name, b, desc in [
        ("rxFillLowCost", lo, "Prescription fills ranked by total payment: the cheapest 80% of all fills (national only). The survey has no generic, brand or tier flag."),
        ("rxFillMidCost", mid, "Prescription fills ranked by total payment: fills between the 80th and 95th percentile (national only). The survey has no generic, brand or tier flag."),
    ]:
        measures[name] = {"national": band_cell(b), "byRegion": {r: {"suppressed": "not estimated"} for r in REGIONS},
                          "description": desc, "mepsDomain": "prescriptionFill (percentile band)"}

    # ------------------------------------------------------- doctor-fee shares
    # Used as a plan's deductibleShare when its SBC charges the facility a copay but sends the
    # "physician/surgeon fees" row through the deductible: the share of the event's total payment
    # that went to separately billing doctors. Payment-weighted mean share (sum of doctor payments /
    # sum of total payments); the median per-event share is given for reference only (often 0:
    # most events carry no separate doctor bill). Same suppression rule as the prices.
    fees = {}
    DF = res.get("doctorFeeShare")
    if DF:
        for name, (key, desc) in DOCTOR_FEE_MEASURES.items():
            m = by_region(DF[key], share_cell)
            m["description"] = desc
            m["mepsDomain"] = key
            fees[name] = m

    prices = header(cfg, a.downloaded_on, pop)
    prices["units"] = "Dollars per event (per stay for stays, per night for inpatientPaymentPerNight, nights for inpatientNightsPerStay)."
    prices["measures"] = measures
    if fees:
        prices["doctorFeeShare"] = {
            "description": "Share of the total payment for the event that went to separately billing doctors (the survey splits "
                           "each event's payments into facility and doctor parts). share: payment-weighted mean share; "
                           "medianShare, p25Share, p75Share: per-event shares, for reference. Doctors employed by the facility "
                           "bill through it, so their fees are in the facility part: this is a lower bound on the professional "
                           "part of a bill.",
            "measures": fees,
        }

    # ------------------------------------------------------------- utilization
    U = res["utilization"]
    util_measures = {
        "primaryCareSickVisits": ("primaryCareSickVisitsInPerson", 1.0, 5,
                                  "UPPER BOUND, kept for review: in-person problem visits per person per year to a primary care doctor, or to a nurse practitioner or physician assistant in any office (the survey gives no specialty for them, so specialty-clinic nurse care is included)."),
        "pcpSickVisitsDoctor": ("pcpSickVisitsInPerson", 1.0, 5,
                                "In-person visits per person per year to a primary care doctor for a problem (not a check-up); used for the sick-visit odds."),
        "erVisitsNotAdmitted": ("erVisitsNotAdmittedPer100", 0.01, 5,
                                "Emergency room visits that did not end in an admission, per person per year."),
        "shareWithNonChildbirthStay": ("shareAnyNonChildbirthStay", 1.0, 5,
                                       "Share of people with at least one hospital stay not related to childbirth or pregnancy during the year (kept for review; the odds use stays per person)."),
        "staysNonChildbirth": ("inpatientStaysNonChildbirthPer1000", 0.001, 5,
                               "Hospital stays not related to childbirth or pregnancy per person per year (repeat stays counted); used for the hospital-stay odds."),
        "shareWithOutpatientSurgery": ("shareAnyOutpatientDeptSurgery", 1.0, 5,
                                       "Share of people with at least one hospital outpatient department visit with a surgical procedure during the year."),
    }
    util = header(cfg, a.downloaded_on, pop.replace("; events with a positive total payment, flat-fee legs excluded", ""))
    util["ageBands"] = {"infant": "under 2", "child": "2 to 17", "adult": "18 to 64"}
    util["note"] = "Per-person rates and shares by age band. The app uses the national figures; regional cells are recorded for review."
    out_bands = {}
    for band in BANDS:
        out_bands[band] = {}
        for name, (key, scale, ndp, desc) in util_measures.items():
            src = U[band]
            out_bands[band][name] = {
                "national": rate_cell(src["national"].get(key), scale, ndp),
                "byRegion": {r: rate_cell(src["byRegion"][r].get(key), scale, ndp) for r in REGIONS},
            }
    util["descriptions"] = {name: v[3] for name, v in util_measures.items()}
    util["bands"] = out_bands
    util["stays"] = {"nightsPerNonChildbirthStay": nights_cell,
                     "description": "Nights per non-childbirth hospital stay, all ages under 65 (stay-level, national only)."}

    for sub, doc in (("prices", prices), ("utilization", util)):
        d = os.path.join(a.out_dir, sub)
        os.makedirs(d, exist_ok=True)
        path = os.path.join(d, "%s.json" % year)
        with open(path, "w") as fh:
            json.dump(doc, fh, indent=1)
            fh.write("\n")
        print("wrote", path)


if __name__ == "__main__":
    main()
