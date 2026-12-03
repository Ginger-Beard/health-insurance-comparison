#!/usr/bin/env python3
"""Spending-trend factors from the survey year to the plan year, from the CMS NHE projections.

  python3 -I data/research/scripts/trend.py --tables-dir local/data/cms-nhe/<release> \
      --base-year 2024 --out data/trend/<release>.json [--accessed YYYY-MM-DD] [--report report.txt]

Reads only local files. No network access. The maintainer downloads the projections ZIP by hand
from https://www.cms.gov/data-research/statistics-trends-and-reports/national-health-expenditure-data/projected
(docs/SOURCE_POLICIES.md: CMS is "ship, but download by hand" for this ZIP) into the gitignored
local/data/cms-nhe/<release>/ and unzips it there. Nothing from that folder is committed: the output
is a small table of figures read from the tables plus the per-enrollee levels derived from them.

What it measures
  Private health insurance (PHI) spending per PHI enrollee, by type of service. This is growth in
  what private insurers pay per covered person: price plus use plus intensity (mix), not price
  alone. Inputs, all from the projections tables:
    * hospital             Table 6  (Hospital Care), column "Private Health Insurance", Amount in Billions
    * physicianClinical    Table 7  (Physician and Clinical Services), same column
    * otherProfessional    Table 9  (Other Professional Services), same column
    * prescriptionDrugs    Table 11 (Prescription Drug Expenditures), same column
    * enrollment           Table 17, "Enrollment (in millions)", row "Private Health Insurance"
  overall = the sum of the four categories / enrollment (the services the app prices; dental, home
  health, nursing homes, equipment and insurers' administration are left out).

  Per-enrollee level L[c][y] = spending[c][y] * 1000 / enrollment[y] (dollars). Factor from survey
  year s to plan year p = L[c][p] / L[c][s]. Years after the "Projected" marker are projections.

The output also carries Table 18's price-index levels for the same service types (all payers,
price only), for prices that multiply counts the user typed, where use growth must not be added.

Checks printed (and written to --report): the tables' own "Annual Percent Change" for the PHI
column against growth computed from the amounts; Table 17's PHI spending per enrollee against its
spending / enrollment; and, for comparison only, Table 18's price indexes (price-only growth) for
the same service types, so the use-and-intensity part of the per-enrollee growth is visible.
"""
import argparse
import datetime
import glob
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from xlsx_min import read_xlsx  # noqa: E402

URL = "https://www.cms.gov/data-research/statistics-trends-and-reports/national-health-expenditure-data/projected"

# category -> (table prefix, table number, table title as printed, Table 18 row label)
CATEGORIES = {
    "hospital": ("Table06", 6, "Hospital Care Expenditures", "Hospital Care"),
    "physicianClinical": ("Table07", 7, "Physician and Clinical Services Expenditures", "Physician and Clinical Services"),
    "otherProfessional": ("Table09", 9, "Other Professional Services Expenditures", "Other Professional Services"),
    "prescriptionDrugs": ("Table11", 11, "Prescription Drug Expenditures", "Prescription Drugs"),
}
PHI = "Private Health Insurance"


def num(s):
    s = (s or "").strip()
    if s in ("", "-", "—", "–"):
        return None
    try:
        return float(s)
    except ValueError:
        return None


def find_table(tables_dir, prefix):
    hits = sorted(glob.glob(os.path.join(tables_dir, prefix + "*.xlsx")))
    if not hits:
        sys.exit("no %s*.xlsx in %s" % (prefix, tables_dir))
    return hits[0]


def label(r, i=0):
    return r[i].strip() if len(r) > i else ""


def read_source_of_funds(path):
    """Tables 5-15: rows are years; sections 'Amount in Billions', ..., 'Annual Percent Change ...'.
    Returns (title, phi_column_header, amounts{year: v}, pct{year: v}, projected_years set)."""
    rows = read_xlsx(path)
    title = label(rows[1]) if len(rows) > 1 else ""
    header = next(r for r in rows if label(r) == "Year" or label(r).startswith("Year"))
    col = next(i for i, h in enumerate(header) if h.strip() == PHI)
    amounts, pct, projected = {}, {}, set()
    section, in_projected = None, False
    for r in rows:
        first = label(r)
        rest = " ".join(x.strip() for x in r[1:3]).strip()
        if first in ("Historical Estimates", "Projected"):
            in_projected = first == "Projected"
            if rest:
                section = rest
            continue
        if first.isdigit() and len(first) == 4 and section:
            y = int(first)
            v = num(r[col]) if len(r) > col else None
            if in_projected:
                projected.add(y)
            if section.startswith("Amount in Billions") and v is not None:
                amounts[y] = v
            elif section.startswith("Annual Percent Change") and v is not None:
                pct[y] = v
    if not amounts:
        sys.exit("no 'Amount in Billions' rows found in %s" % path)
    return title, header[col].strip(), amounts, pct, projected


def year_columns(rows):
    """Tables 17/18: a header row of years; a row above it marks the first projected column."""
    hi = next(i for i, r in enumerate(rows) if sum(1 for x in r[1:] if x.strip().isdigit() and len(x.strip()) == 4) > 5)
    header = rows[hi]
    years = {i: int(x.strip()) for i, x in enumerate(header) if x.strip().isdigit() and len(x.strip()) == 4}
    first_projected = None
    for r in rows[max(0, hi - 3):hi]:
        for i, x in enumerate(r):
            if x.strip() == "Projected" and i in years:
                first_projected = years[i]
    return years, first_projected


def row_values(r, years):
    return {y: num(r[i]) for i, y in years.items() if i < len(r) and num(r[i]) is not None}


def read_table17(path):
    rows = read_xlsx(path)
    years, first_projected = year_columns(rows)
    section, sub = None, None
    out = {}
    for r in rows:
        first = label(r)
        if not first:
            continue
        if first in ("Spending ($ billions)", "Enrollment (in millions)", "Spending per Enrollee ($)", "Annual Growth Rates (%)"):
            section, sub = first, None
            continue
        if section == "Annual Growth Rates (%)" and first in ("Spending", "Enrollment", "Spending per Enrollee"):
            sub = first
            continue
        key = None
        if first.startswith("Private Health Insurance spending per enrollee"):
            key = "perEnrolleeExclMedigap"
        elif first.startswith(PHI):
            key = "phi"
        elif first.startswith("Employer-sponsored"):
            key = "esi"
        elif first.startswith("Direct Purchase"):
            key = "direct"
        if not key:
            continue
        where = section if section != "Annual Growth Rates (%)" else "growth:" + (sub or "")
        if key == "perEnrolleeExclMedigap":
            where, key = "perEnrolleeExclMedigap", "phi"
        out.setdefault(where, {})[key] = row_values(r, years)
    return out, first_projected


def read_table18_price_index(path):
    rows = read_xlsx(path)
    years, first_projected = year_columns(rows)
    want = {v[3] for v in CATEGORIES.values()} | {"Personal Health Care"}
    idx, in_price = {}, False
    for r in rows:
        if len(r) > 1 and r[1].strip() == "Price Index":
            in_price = True
            continue
        if in_price and "Continued" in " ".join(r):
            break
        if in_price and label(r) in want and label(r) not in idx:
            idx[label(r)] = row_values(r, years)
    return idx, first_projected


def growth(series, y):
    return (series[y] / series[y - 1] - 1) * 100 if y in series and (y - 1) in series else None


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--tables-dir", required=True)
    ap.add_argument("--base-year", type=int, required=True, help="survey data year (MEPS year), e.g. 2024")
    ap.add_argument("--out", required=True)
    ap.add_argument("--release", help="release label (default: the tables folder name, e.g. 2026)")
    ap.add_argument("--released", default="2026-06", help="month CMS published the projections (YYYY-MM)")
    ap.add_argument("--accessed", help="date the ZIP was downloaded (default: the ZIP's file date)")
    ap.add_argument("--report", help="also write the printed checks to this file")
    a = ap.parse_args()

    tdir = a.tables_dir
    release = a.release or os.path.basename(os.path.normpath(tdir))
    accessed = a.accessed
    if not accessed:
        zips = glob.glob(os.path.join(tdir, "*.zip"))
        src = zips[0] if zips else find_table(tdir, "Table17")
        accessed = datetime.date.fromtimestamp(os.path.getmtime(src)).isoformat()

    lines = []

    def say(s=""):
        lines.append(s)
        print(s)

    # --- read -------------------------------------------------------------------------------
    spend, pct, projected_sets, titles = {}, {}, {}, {}
    for c, (prefix, num_, _title, _) in CATEGORIES.items():
        title, colname, amounts, pcts, proj = read_source_of_funds(find_table(tdir, prefix))
        spend[c], pct[c], projected_sets[c], titles[c] = amounts, pcts, proj, title
        if colname != PHI:
            sys.exit("Table %d: expected column %r, found %r" % (num_, PHI, colname))
    t5_title, _, t5_amounts, t5_pct, _ = read_source_of_funds(find_table(tdir, "Table05"))
    t17, t17_first_proj = read_table17(find_table(tdir, "Table17"))
    t18, t18_first_proj = read_table18_price_index(find_table(tdir, "Table18"))

    enroll = t17["Enrollment (in millions)"]["phi"]
    enroll_esi = t17["Enrollment (in millions)"]["esi"]
    years = sorted(set.intersection(*(set(s) for s in spend.values())) & set(enroll))
    first_projected = min(set.intersection(*projected_sets.values()))
    if t17_first_proj != first_projected or t18_first_proj != first_projected:
        say("WARNING: first projected year differs: Tables 6-11 %s, Table 17 %s, Table 18 %s"
            % (first_projected, t17_first_proj, t18_first_proj))
    last_actual, last_projected = first_projected - 1, max(years)
    by = a.base_year
    if by not in years:
        sys.exit("base year %d not in the tables (%d-%d)" % (by, years[0], years[-1]))

    spend["overall"] = {y: sum(spend[c][y] for c in CATEGORIES) for y in years}
    cats = list(CATEGORIES) + ["overall"]
    per = {c: {y: spend[c][y] * 1000.0 / enroll[y] for y in years} for c in cats}
    factors = {c: {y: per[c][y] / per[c][by] for y in years if y > by} for c in cats}

    # --- report -----------------------------------------------------------------------------
    say("CMS National Health Expenditure Projections, release %s (accessed %s)" % (release, accessed))
    say("Years %d-%d; actual (historical estimates) through %d, projected %d-%d. Base (survey) year %d."
        % (years[0], years[-1], last_actual, first_projected, last_projected, by))
    for c, (_, n, _, _) in CATEGORIES.items():
        say("  %-18s Table %-2d %s | column '%s', section 'Amount in Billions'" % (c, n, titles[c][:70], PHI))
    say("  %-18s Table 17, 'Enrollment (in millions)', row 'Private Health Insurance' (ESI + direct purchase, incl. Medigap)" % "enrollment")
    say()
    say("PHI spending ($bn) and enrollment (m):")
    say("  year  " + "".join("%11s" % c[:10] for c in cats) + "   enroll  ESIenr")
    for y in years:
        say("  %d%s" % (y, "p" if y >= first_projected else " ") + " " +
            "".join("%11.1f" % spend[c][y] for c in cats) + "  %7.1f %7.1f" % (enroll[y], enroll_esi[y]))
    say()
    say("Per-enrollee PHI spending ($):")
    for y in years:
        say("  %d%s " % (y, "p" if y >= first_projected else " ") + "".join("%11.2f" % per[c][y] for c in cats))
    say()
    say("Cumulative factors from %d (per enrollee):" % by)
    say("  to    " + "".join("%11s" % c[:10] for c in cats))
    for y in years:
        if y > by:
            say("  %d%s " % (y, "p" if y >= first_projected else " ") + "".join("%11.4f" % factors[c][y] for c in cats))
    say()

    # check 1: the tables' own annual percent change (PHI column, total spending)
    say("Check 1: annual % change of PHI spending, computed from amounts vs the table's own row (diff pp):")
    worst = 0.0
    for c in CATEGORIES:
        diffs = []
        for y in years:
            g = growth(spend[c], y)
            if g is not None and y in pct[c]:
                diffs.append(g - pct[c][y])
        m = max(abs(d) for d in diffs)
        worst = max(worst, m)
        say("  %-18s max |diff| %.3f pp over %d years" % (c, m, len(diffs)))
    say("  -> %s" % ("OK (rounding only)" if worst <= 0.15 else "MISMATCH: check the parse"))
    say()

    # check 2: Table 17's own per-enrollee PHI figure
    t17_spend = t17["Spending ($ billions)"]["phi"]
    t17_per = t17["Spending per Enrollee ($)"]["phi"]
    t17_per_esi = t17["Spending per Enrollee ($)"]["esi"]
    t17_per_xm = t17["perEnrolleeExclMedigap"]["phi"]
    t17_growth_per = t17["growth:Spending per Enrollee"]["phi"]
    say("Check 2: Table 17 PHI spending/enrollment vs its 'Spending per Enrollee' row ($):")
    worst = max(abs(t17_spend[y] * 1000 / enroll[y] - t17_per[y]) for y in years)
    # CMS divides unrounded figures; enrollment is printed to 0.1 million, so a few dollars is rounding.
    say("  max |diff| $%.1f -> %s" % (worst, "OK (rounding of the printed inputs)" if worst < 5 else "MISMATCH"))
    worst = max(abs(growth(t17_per, y) - t17_growth_per[y]) for y in years if y - 1 in t17_per and y in t17_growth_per)
    say("  per-enrollee growth vs its 'Annual Growth Rates' row: max |diff| %.2f pp" % worst)
    say()

    say("Annual per-enrollee growth (%%), this table vs Table 18 price index (price only), %d-%d:" % (by + 1, last_projected))
    say("  year  " + "".join("%20s" % c[:12] for c in CATEGORIES) + "%20s" % "overall/PHC")
    for y in years:
        if y <= by:
            continue
        cells = []
        for c in CATEGORIES:
            cells.append("%9.1f /%6.1f   " % (growth(per[c], y), growth(t18[CATEGORIES[c][3]], y)))
        cells.append("%9.1f /%6.1f   " % (growth(per["overall"], y), growth(t18["Personal Health Care"], y)))
        say("  %d " % y + "".join("%20s" % x for x in cells))
    say()
    say("Price-only factor (Table 18 price index) from %d vs per-enrollee factor:" % by)
    for y in [y for y in years if y > by][:4] + [last_projected]:
        say("  %d " % y + "  ".join("%s %.4f/%.4f" % (c[:8], t18[CATEGORIES[c][3]][y] / t18[CATEGORIES[c][3]][by], factors[c][y]) for c in CATEGORIES))
    say()
    say("Comparisons for the overall factor (from %d):" % by)
    for y in [y for y in years if y > by][:4] + [last_projected]:
        phc = (t5_amounts[y] / enroll[y]) / (t5_amounts[by] / enroll[by])
        say("  %d four-category %.4f | all personal health care (Table 5 PHI) %.4f | Table 17 PHI incl. admin %.4f"
            " | ESI only %.4f | excl. Medigap %.4f"
            % (y, factors["overall"][y], phc, t17_per[y] / t17_per[by], t17_per_esi[y] / t17_per_esi[by], t17_per_xm[y] / t17_per_xm[by]))
    say()
    say("Enrollment shifts (Table 17, PHI / ESI / direct purchase, millions, annual %):")
    dp = t17["Enrollment (in millions)"]["direct"]
    for y in years:
        if y > by - 2:
            say("  %d  %.1f (%+.1f%%)  %.1f (%+.1f%%)  %.1f (%+.1f%%)" % (
                y, enroll[y], growth(enroll, y) or 0, enroll_esi[y], growth(enroll_esi, y) or 0, dp[y], growth(dp, y) or 0))

    # --- output -----------------------------------------------------------------------------
    r2 = lambda v: round(v, 2)  # noqa: E731
    doc = {
        "release": release,
        "title": "National Health Expenditure Projections %d-%d" % (first_projected, last_projected),
        "publisher": "Centers for Medicare & Medicaid Services, Office of the Actuary",
        "url": URL,
        "released": a.released,
        "accessed": accessed,
        "attribution": "Source: Centers for Medicare & Medicaid Services, National Health Expenditure Projections %d-%d, "
                       "Tables 6, 7, 9, 11, 17 and 18, %s (accessed %s). Per-enrollee growth and price-index factors computed by this project."
                       % (first_projected, last_projected, URL, accessed),
        "measure": "Private health insurance spending per private health insurance enrollee, by type of service "
                   "(price, use and intensity together).",
        "lastActualYear": last_actual,
        "firstProjectedYear": first_projected,
        "lastProjectedYear": last_projected,
        "categories": {
            **{c: {"label": CATEGORIES[c][3], "table": CATEGORIES[c][1],
                   "read": "Table %d, column 'Private Health Insurance', Amount in Billions" % CATEGORIES[c][1]}
               for c in CATEGORIES},
            "overall": {"label": "Hospital, physician and clinical, other professional services and prescription drugs",
                        "table": None, "read": "sum of the four categories"},
        },
        "enrollment": {"read": "Table 17, Enrollment (in millions), row 'Private Health Insurance'",
                       "millions": {str(y): enroll[y] for y in years}},
        "spendingBillions": {c: {str(y): round(spend[c][y], 1) for y in years} for c in CATEGORIES},
        "perEnrollee": {c: {str(y): r2(per[c][y]) for y in years} for c in cats},
        "priceIndex": {
            "read": "Table 18, Price Index section (chain-weighted, 2017 = 100), rows Hospital Care, Physician and "
                    "Clinical Services, Other Professional Services, Prescription Drugs; overall = Personal Health Care. "
                    "All payers, price only: for unit prices times counts the user gave (the detailed estimate).",
            "levels": {**{c: {str(y): t18[CATEGORIES[c][3]][y] for y in years} for c in CATEGORIES},
                       "overall": {str(y): t18["Personal Health Care"][y] for y in years}},
        },
        "factorsFromBaseYear": {"baseYear": by,
                                "factors": {c: {str(y): round(factors[c][y], 4) for y in years if y > by} for c in cats}},
    }
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    with open(a.out, "w") as f:
        json.dump(doc, f, indent=2)
        f.write("\n")
    if a.report:
        with open(a.report, "w") as f:
            f.write("\n".join(lines) + "\n")
    print("\nwrote %s" % a.out)


if __name__ == "__main__":
    main()
