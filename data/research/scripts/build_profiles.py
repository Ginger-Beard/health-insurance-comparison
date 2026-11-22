#!/usr/bin/env python3
"""Build the year-profile table the population estimate replays (data/profiles/<year>.json).

  python3 -I build_profiles.py --config meps_config_2024.json \
      --data ../../../local/data/meps/2024/data --docs ../../../local/data/meps/2024/docs \
      --downloaded-on 2026-12-01 --out ../../profiles/2024.json

Reads only local MEPS public-use files a person downloaded by hand (see README.md). No network
access. Writes no person-level rows: every number in the output is a weighted average over a bin
of at least MIN_BIN people (the script refuses to write otherwise).

What it does
  1. Population: people with any private insurance during the year and under 65 (INSURC = 1),
     positive person weight, ages 0-64, in fine age bands (target: under 2, 2-5, 6-12, 13-17,
     18-29, 30-44, 45-54, 55-64; adjacent bands merge within their coarse group, under 2 / 2-17 /
     18-64, when the data are too thin: see BAND_RULE).
  2. Each person's year becomes a vector of bills by category (see CATEGORIES below): for each
     category the number of events and the total paid by all sources (insurer, patient, others;
     the event files' XP variables), plus nights for hospital stays.
  3. Within each age band people are sorted by their total across the categories and collapsed
     into weighted quantile bins: one bin for people with no spending and no events, then bins
     cut at shares of the band's weight, coarse in the bulk and fine in the upper tail. A bin
     with fewer than MIN_BIN people is merged into its lower neighbour. In the top fifth, when
     at least MIN_BIN people with and MIN_BIN without a hospital stay are there, the two groups
     are binned separately (same cuts and merge rule), so averaging does not blend stays into
     everyone's year. (Up to the 2024 table built on 2026-12-01 each tail bin was split in two
     only when both halves kept MIN_BIN people; with the finer age bands that rarely held.)
  3a. Bands: a band is kept when it passes BAND_RULE; otherwise it merges with its smaller
     neighbour in the same coarse group and the test repeats. Merges are printed and recorded.
  4. Each bin's profile is the weighted average vector of its members. Values are rounded
     (events to 3 decimals, dollars to whole dollars).
  5. Checks printed (and the script stops on failure): bin counts, minimum bin size, weights per
     band sum to the band's population, and the weighted mean of the total and of every category
     recomputed from the bins matches the person-level mean within rounding (0.5% or $1 / 0.002
     events, whichever is larger).

Category -> plan rule mapping (also in data/profiles/<year>.json and lib/populationSim.ts):
  preventive   office or outpatient visits whose category is a general check-up (VSTCTGRY 1),
               immunization (6) or well-child exam (9)            -> no charge (preventive)
  prenatal     pregnancy-related office/outpatient visits (VSTCTGRY 8) -> no charge (most plans
               cover routine prenatal visits in full; an approximation)
  pcp          in-person office visits with a primary-care-type doctor (DRSPLTY 6, 8, 10, 14, 21,
               24) or a nurse practitioner / physician assistant without a doctor (MEDPTYPE 8, 11),
               any remaining visit category                              -> pcp
  specialist   in-person office visits with a specialist doctor (the config's specialist list)
                                                                         -> specialist
  otherOffice  any other in-person office visit (other provider types, doctors with other or
               unknown specialty)                                        -> specialist rule
  telehealth   office or outpatient events flagged telehealth, other than counseling
                                                                         -> telehealth
  mentalHealth counseling/psychotherapy visits (VSTCTGRY 4), psychiatrist (DRSPLTY 28) or a
               counselor, psychologist or social worker (MEDPTYPE 6, 13, 14), office or
               outpatient, in person or telehealth                       -> mentalHealth
  physicalTherapy  physical/occupational therapist (MEDPTYPE 10), office or outpatient
                                                                         -> physicalTherapy
  chiro        chiropractor or acupuncturist (MEDPTYPE 2, 1)             -> chiroAcupuncture
  imaging      office or outpatient events with an MRI/CT (MRI_M18 = 1) and no surgery, no doctor
               seen or the scan as the only service                      -> imaging
  tests        office or outpatient events with no doctor seen whose only services are lab work,
               X-rays, ultrasound, mammogram or EKG                      -> labXray
  er           emergency room visits that did not end in an admission (ERHEVIDX = -1), facility
               plus doctor                                               -> emergencyRoom
  inpatient    hospital stays other than giving birth (RSNINHOS != 4), facility plus doctor, plus
               the payment of any emergency visit that led to the stay; stays and nights kept
                                                                         -> inpatient
  delivery     stays to give birth (RSNINHOS = 4, mother's record, which carries the newborn's
               routine care)                                             -> inpatient (maternity)
  opSurgery    hospital outpatient events with a surgical procedure (SURGPROC = 1)
                                                                         -> outpatientSurgery
  opOther      other hospital outpatient department events (clinic visits, infusions, therapy
               not listed above)                                         -> specialist rule
               (approximation: many plans charge a facility coinsurance instead)
  rxGenericLike   prescription fills at or below the 80th weighted percentile of payment per
                  fill                                                   -> rxGeneric
  rxBrandLike     fills above the 80th and at or below the 95th          -> rxPreferred
  rxSpecialtyLike fills above the 95th percentile                        -> rxSpecialty
                  (cost bands, not formulary tiers: the survey has no tier, brand or specialty
                  flag; the cut-points are the ones export_tables.py uses, computed over fills
                  with a positive payment excluding diabetic supplies)
Not included: vision exams and laser eye surgery (VSTCTGRY 7, 10), dental, home health, other
medical equipment and supplies (files not used), and over-the-counter purchases.
"""
import argparse
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mepslib as M  # noqa: E402

MIN_BIN = 11
MEPS_URL = "https://meps.ahrq.gov/data_stats/download_data_files.jsp"
COMPUTED = "Estimates computed by this project from MEPS public-use data."
# Target age bands (whole years at the end of the year; key, first age, last age). The data decides
# the final set: see BAND_RULE below. Each band belongs to one of the three coarse groups the
# detailed estimate uses (infant under 2, child 2-17, adult 18-64); bands merge only within a group.
TARGET_BANDS = [("0-1", 0, 1), ("2-5", 2, 5), ("6-12", 6, 12), ("13-17", 13, 17),
                ("18-29", 18, 29), ("30-44", 30, 44), ("45-54", 45, 54), ("55-64", 55, 64)]
MIN_BAND_PEOPLE = 300  # respondents a band needs
MIN_BINS = 12          # bins (including the zero-spending bin) a band needs
BAND_RULE = ("Target bands under 2, 2-5, 6-12, 13-17, 18-29, 30-44, 45-54 and 55-64. A band is kept when it has at "
             "least %d respondents, its binning yields at least %d bins (none under %d people) and, for bands of "
             "people 18 and over, the upper tail keeps separate bins for people with and without a hospital "
             "stay (at least %d of each in the top fifth; the coarse child and infant bands never had one). Otherwise it is merged with its smaller "
             "neighbour in the same coarse group (under 2, 2-17, 18-64) and the test repeats. The under-2 band is the "
             "only band of its coarse group and is kept as it is." % (MIN_BAND_PEOPLE, MIN_BINS, 11, 11))


def coarse_group(lo):
    return "infant" if lo < 2 else ("child" if lo < 18 else "adult")

# category -> (service key whose cost-share rule applies, has nights, plain label)
CATEGORIES = {
    "preventive": ("preventive", False, "Check-ups, well-child exams and shots"),
    "prenatal": ("preventive", False, "Prenatal visits"),
    "pcp": ("pcp", False, "Primary care visits"),
    "specialist": ("specialist", False, "Specialist visits"),
    "otherOffice": ("specialist", False, "Other office visits"),
    "telehealth": ("telehealth", False, "Telehealth visits"),
    "mentalHealth": ("mentalHealth", False, "Counseling and mental health visits"),
    "physicalTherapy": ("physicalTherapy", False, "Physical therapy visits"),
    "chiro": ("chiroAcupuncture", False, "Chiropractic and acupuncture visits"),
    "imaging": ("imaging", False, "MRI and CT scans"),
    "tests": ("labXray", False, "Lab tests, X-rays and other tests"),
    "er": ("emergencyRoom", False, "Emergency room visits (not admitted)"),
    "inpatient": ("inpatient", True, "Hospital stays"),
    "delivery": ("inpatient", True, "Childbirth stays"),
    "opSurgery": ("outpatientSurgery", False, "Outpatient surgery"),
    "opOther": ("specialist", False, "Other hospital outpatient visits"),
    "rxGenericLike": ("rxGeneric", False, "Prescriptions, low-cost band"),
    "rxBrandLike": ("rxPreferred", False, "Prescriptions, middle-cost band"),
    "rxSpecialtyLike": ("rxSpecialty", False, "Prescriptions, high-cost band"),
}
CATS = list(CATEGORIES)

# Bin edges as cumulative shares of the weight of people with any spending (0 to 1).
EDGES = ([i / 10 for i in range(0, 5)] + [0.5 + i * 0.05 for i in range(0, 6)] + [0.8 + i * 0.02 for i in range(0, 5)]
         + [0.9 + i * 0.01 for i in range(0, 7)] + [0.97 + i * 0.005 for i in range(0, 4)]
         + [0.99 + i * 0.0025 for i in range(0, 4)] + [1.0])
SPLIT_FROM = 0.8  # bins starting at or above this share are split by "had a hospital stay"


def load(cfg, data_dir, docs_dir, key, names, keep=None):
    fid = cfg["files"][key]["id"]
    layout = M.parse_sas_layout(os.path.join(docs_dir, fid + "su.txt"))
    dat = os.path.join(data_dir, cfg["files"][key].get("dat", fid + ".dat"))
    return M.read_fixed(dat, layout, names, keep)


def in_population(age):
    return 0 <= age <= TARGET_BANDS[-1][2]


def empty_vec():
    v = {}
    for c in CATS:
        v[c] = {"n": 0.0, "amt": 0.0}
        if CATEGORIES[c][1]:
            v[c]["nights"] = 0.0
    return v


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    ap.add_argument("--data", required=True)
    ap.add_argument("--docs", required=True)
    ap.add_argument("--downloaded-on", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", a.downloaded_on):
        raise SystemExit("--downloaded-on must be YYYY-MM-DD")
    cfg = json.load(open(a.config))
    yy = cfg["yy"]
    C = cfg["codes"]
    PCP = set(C["pcpSpecialties"])
    SPEC = set(C["specialistSpecialties"])
    NPPA = set(C["npPaTypes"])
    THERAPISTS = {6, 13, 14}
    PSYCHIATRY = 28

    # ------------------------------------------------------------------ persons
    pv = ["DUPERSID", "PERWT%sF" % yy, "INSURC" + yy, "AGE%sX" % yy, "AGELAST"]
    persons = {}
    for r in load(cfg, a.data, a.docs, "fyc", pv, keep=lambda r: r["PERWT%sF" % yy] > 0):
        if r["INSURC" + yy] != C["insurcAnyPrivateUnder65"]:
            continue
        age = r["AGE%sX" % yy] if r["AGE%sX" % yy] >= 0 else r["AGELAST"]
        if not in_population(age):
            continue
        persons[r["DUPERSID"]] = {"w": r["PERWT%sF" % yy], "age": age, "v": empty_vec()}

    def add(pid, cat, amt, n=1.0, nights=None):
        p = persons.get(pid)
        if p is None:
            return
        c = p["v"][cat]
        c["n"] += n
        c["amt"] += max(0.0, amt or 0.0)
        if nights is not None:
            c["nights"] += nights

    flags = ["LABTEST_M18", "SONOGRAM_M18", "XRAYS_M18", "MAMMOG_M18", "MRI_M18", "EKG_M18", "RCVVAC_M18"]
    test_flags = ["LABTEST_M18", "SONOGRAM_M18", "XRAYS_M18", "MAMMOG_M18", "EKG_M18"]

    def classify_visit(r, outpatient):
        vc = r["VSTCTGRY"]
        doc = r["SEEDOC_M18"] == 1
        mp = r["MEDPTYPE_M18"]
        sp = r["DRSPLTY_M18"]
        tele = r["TELEHEALTHFLAG"] == 1
        if vc in (7, 10):
            return None  # vision: not included
        if vc in (1, 6, 9):
            return "preventive"
        if vc == 8:
            return "prenatal"
        if vc == 4 or (doc and sp == PSYCHIATRY) or ((not doc) and mp in THERAPISTS):
            return "mentalHealth"
        if outpatient and r["SURGPROC"] == 1:
            return "opSurgery"
        if tele:
            return "telehealth"
        if (not doc) and mp == C["medpPT"]:
            return "physicalTherapy"
        if (not doc) and mp in (C["medpChiro"], C["medpAcupuncture"]):
            return "chiro"
        if r["MRI_M18"] == 1 and r["SURGPROC"] != 1 and (not doc or all(r[f] != 1 for f in flags if f != "MRI_M18")):
            return "imaging"
        if (not doc) and r["SURGPROC"] != 1 and any(r[f] == 1 for f in test_flags) and all(
                r[f] != 1 for f in ("MRI_M18", "RCVVAC_M18")) and mp not in NPPA:
            return "tests"
        if outpatient:
            return "opOther"
        if doc and sp in PCP:
            return "pcp"
        if (not doc) and mp in NPPA:
            return "pcp"
        if doc and sp in SPEC:
            return "specialist"
        return "otherOffice"

    visit_vars = ["DUPERSID", "SEEDOC_M18", "DRSPLTY_M18", "MEDPTYPE_M18", "VSTCTGRY", "SURGPROC", "TELEHEALTHFLAG"] + flags
    vision_w = 0.0
    for r in load(cfg, a.data, a.docs, "ob", visit_vars + ["OBXP%sX" % yy]):
        cat = classify_visit(r, False)
        if cat is None:
            continue
        add(r["DUPERSID"], cat, r["OBXP%sX" % yy])
    for r in load(cfg, a.data, a.docs, "op", visit_vars + ["OPXP%sX" % yy]):
        cat = classify_visit(r, True)
        if cat is None:
            continue
        add(r["DUPERSID"], cat, r["OPXP%sX" % yy])

    # Stays first, so emergency visits that led to a stay can be added to that stay.
    stay_by_er = {}
    for r in load(cfg, a.data, a.docs, "ip", ["DUPERSID", "EVNTIDX", "ERHEVIDX", "RSNINHOS", "NUMNIGHX", "IPXP%sX" % yy]):
        cat = "delivery" if r["RSNINHOS"] == C["rsnGiveBirthMother"] else "inpatient"
        add(r["DUPERSID"], cat, r["IPXP%sX" % yy], 1.0, r["NUMNIGHX"] or 0)
        if r["ERHEVIDX"] not in ("-1", ""):
            stay_by_er[r["ERHEVIDX"]] = cat
    linked = 0
    for r in load(cfg, a.data, a.docs, "er", ["DUPERSID", "EVNTIDX", "ERHEVIDX", "ERXP%sX" % yy]):
        if r["ERHEVIDX"] in ("-1", ""):
            add(r["DUPERSID"], "er", r["ERXP%sX" % yy])
        else:
            cat = stay_by_er.get(r["EVNTIDX"], "inpatient")
            add(r["DUPERSID"], cat, r["ERXP%sX" % yy], n=0.0, nights=0.0)
            linked += 1

    # Prescriptions: cost bands with the export_tables.py cut-points (80th and 95th weighted
    # percentile of payment per fill, positive payments, diabetic supplies excluded).
    rx = list(load(cfg, a.data, a.docs, "rx", ["DUPERSID", "RXXP%sX" % yy, "DIABEQUIP", "PERWT%sF" % yy]))
    RXX = "RXXP%sX" % yy
    pool = sorted((r[RXX], r["PERWT%sF" % yy]) for r in rx
                  if r["DUPERSID"] in persons and (r[RXX] or 0) > 0 and r["DIABEQUIP"] != 1)
    tot = sum(w for _, w in pool)
    cut80 = cut95 = None
    cum = 0.0
    for v, w in pool:
        mid = (cum + w / 2) / tot
        cum += w
        if mid < 0.80:
            cut80 = v
        if mid < 0.95:
            cut95 = v
    for r in rx:
        amt = r[RXX] or 0.0
        cat = "rxGenericLike" if amt <= cut80 else ("rxBrandLike" if amt <= cut95 else "rxSpecialtyLike")
        add(r["DUPERSID"], cat, amt)

    # ------------------------------------------------------------------ bins
    def total(p):
        return sum(p["v"][c]["amt"] for c in CATS)

    def any_events(p):
        return any(p["v"][c]["n"] > 0 for c in CATS)

    def had_stay(p):
        return p["v"]["inpatient"]["n"] + p["v"]["delivery"]["n"] > 0

    def bin_band(band, ppl, quiet=False):
        """Bin one band's people; returns (rows, check entry). Stops on a failed check."""
        W = sum(p["w"] for p in ppl)
        # The zero-spending bin holds people with no payments and no events; people with events that
        # were paid nothing sort first among the rest, so their events stay in the means.
        zero = [p for p in ppl if total(p) <= 0 and not any_events(p)]
        pos = sorted((p for p in ppl if total(p) > 0 or any_events(p)), key=total)
        if len(zero) < MIN_BIN:
            # too few people with no spending for a bin of their own: they join the lowest bin
            if not quiet:
                print("  %s: only %d people with no spending; folded into the lowest bin" % (band, len(zero)))
            pos = zero + pos
            zero = []
        Wz = sum(p["w"] for p in zero)
        Wp = W - Wz
        # each person's position in the band's spending order (share of the band's weight)
        pos_of = {}
        cumw = Wz
        for p in pos:
            pos_of[id(p)] = (cumw / W, (cumw + p["w"]) / W)
            cumw += p["w"]
        # assign each positive spender to an edge interval by the midpoint of its weight
        groups = [[] for _ in range(len(EDGES) - 1)]
        cum = 0.0
        for p in pos:
            mid = (cum + p["w"] / 2) / Wp
            cum += p["w"]
            k = 0
            while k < len(EDGES) - 2 and mid >= EDGES[k + 1]:
                k += 1
            groups[k].append(p)
        tail = [k for k in range(len(groups)) if EDGES[k] >= SPLIT_FROM - 1e-9]
        tail_stay = sum(1 for k in tail for p in groups[k] if had_stay(p))
        tail_none = sum(1 for k in tail for p in groups[k] if not had_stay(p))
        split = tail_stay >= MIN_BIN and tail_none >= MIN_BIN

        def merged(seq):
            """Merge bins under MIN_BIN people downward from the top, then a small bottom bin upward."""
            bins = [b for b in seq]
            i = len(bins) - 1
            while i > 0:
                if len(bins[i]["m"]) < MIN_BIN:
                    bins[i - 1] = dict(bins[i - 1], m=bins[i - 1]["m"] + bins[i]["m"], hi=bins[i]["hi"],
                                       stay=bins[i - 1]["stay"] if bins[i - 1]["stay"] == bins[i]["stay"] else None)
                    del bins[i]
                i -= 1
            bins = [b for b in bins if b["m"]]
            while len(bins) > 1 and len(bins[0]["m"]) < MIN_BIN:
                bins[1] = dict(bins[1], m=bins[0]["m"] + bins[1]["m"], lo=bins[0]["lo"],
                               stay=bins[1]["stay"] if bins[0]["stay"] == bins[1]["stay"] else None)
                del bins[0]
            return bins

        if split:
            # From SPLIT_FROM up, people with and without a hospital stay are binned separately (same
            # edges, same merge rule), so averaging does not blend stays into everyone's year.
            main_seq = [{"lo": EDGES[k], "hi": EDGES[k + 1], "stay": None if k not in tail else False,
                         "m": g if k not in tail else [p for p in g if not had_stay(p)]} for k, g in enumerate(groups)]
            stay_seq = [{"lo": EDGES[k], "hi": EDGES[k + 1], "stay": True, "m": [p for p in groups[k] if had_stay(p)]}
                        for k in tail]
            final = merged(main_seq) + merged(stay_seq)
        else:
            final = merged([{"lo": EDGES[k], "hi": EDGES[k + 1], "stay": None, "m": g} for k, g in enumerate(groups)])
        # each bin's range of the band's spending percentiles, from its members' positions
        for b in final:
            b["plo"] = min(pos_of[id(p)][0] for p in b["m"])
            b["phi"] = max(pos_of[id(p)][1] for p in b["m"])

        zshare = Wz / W

        def profile(members):
            ww = sum(p["w"] for p in members)
            vec = {}
            for c in CATS:
                n = sum(p["w"] * p["v"][c]["n"] for p in members) / ww
                amt = sum(p["w"] * p["v"][c]["amt"] for p in members) / ww
                if n == 0 and amt == 0:
                    continue
                cell = [round(n, 4), int(round(amt))]
                if CATEGORIES[c][1]:
                    cell.append(round(sum(p["w"] * p["v"][c]["nights"] for p in members) / ww, 3))
                vec[c] = cell
            return ww, vec

        rows = []
        if zero:
            rows.append({"pLo": 0.0, "pHi": round(zshare, 5), "weight": int(round(Wz)), "n": len(zero), "values": {}})
        for b in final:
            ww, vec = profile(b["m"])
            row = {"pLo": round(b["plo"], 5), "pHi": round(b["phi"], 5),
                   "weight": int(round(ww)), "n": len(b["m"]), "values": vec}
            if b["stay"] is not None:
                row["hospitalStay"] = b["stay"]
            rows.append(row)
        if min(r["n"] for r in rows) < MIN_BIN:
            raise SystemExit("%s: a bin has fewer than %d people" % (band, MIN_BIN))

        # person-level means vs means rebuilt from the bins
        means = {"total": sum(p["w"] * total(p) for p in ppl) / W}
        for c in CATS:
            means[c] = [sum(p["w"] * p["v"][c]["n"] for p in ppl) / W, sum(p["w"] * p["v"][c]["amt"] for p in ppl) / W]
        BW = sum(r["weight"] for r in rows)
        rebuilt = {"total": sum(r["weight"] * sum(v[1] for v in r["values"].values()) for r in rows) / BW}
        for c in CATS:
            rebuilt[c] = [sum(r["weight"] * r["values"].get(c, [0, 0])[0] for r in rows) / BW,
                          sum(r["weight"] * r["values"].get(c, [0, 0])[1] for r in rows) / BW]
        ok = True

        def close(x, y, abs_tol):
            return abs(x - y) <= max(abs_tol, 0.005 * abs(x))

        if not close(means["total"], rebuilt["total"], 1.0):
            ok = False
        for c in CATS:
            if not close(means[c][0], rebuilt[c][0], 0.002) or not close(means[c][1], rebuilt[c][1], 1.0):
                ok = False
                print("  MISMATCH %s %s person %s bins %s" % (band, c, means[c], rebuilt[c]))
        if not quiet:
            print("%s: %d people (weight %d), %d bins, smallest bin %d people, zero-spending share %.4f, %d hospital-stay bins" % (
                band, len(ppl), round(W), len(rows), min(r["n"] for r in rows),
                sum(p["w"] for p in ppl if total(p) <= 0) / W, sum(1 for r in rows if r.get("hospitalStay") is True)))
            print("  mean total per person: person-level %.2f, from bins %.2f (diff %.3f%%)" % (
                means["total"], rebuilt["total"], 100 * (rebuilt["total"] - means["total"]) / means["total"]))
            worst = max(abs(rebuilt[c][1] - means[c][1]) for c in CATS)
            print("  largest category mean difference: $%.2f" % worst)
        if not ok:
            raise SystemExit("%s: bins do not reproduce the person-level means" % band)
        if abs(BW - W) > len(rows):
            raise SystemExit("%s: bin weights do not add up to the population" % band)
        return rows, {
            "people": len(ppl), "population": int(round(W)), "zeroSpendingShare": round(sum(p["w"] for p in ppl if total(p) <= 0) / W, 5),
            "zeroSpendingBin": bool(zero),
            "zeroBinShare": round(zshare, 5),
            "bins": len(rows),
            "smallestBin": min(r["n"] for r in rows),
            "hospitalStayBins": sum(1 for r in rows if r.get("hospitalStay") is True),
            "meanTotal": round(means["total"], 2),
            "means": {c: [round(means[c][0], 4), round(means[c][1], 2)] for c in CATS},
        }

    # ------------------------------------------------------------------ bands (see BAND_RULE)
    def members(lo, hi):
        return [p for p in persons.values() if lo <= p["age"] <= hi]

    def band_ok(lo, hi):
        ppl = members(lo, hi)
        if coarse_group(lo) == "infant":
            return True, "only band of its group"
        if len(ppl) < MIN_BAND_PEOPLE:
            return False, "%d respondents (fewer than %d)" % (len(ppl), MIN_BAND_PEOPLE)
        rows, chk = bin_band("%d-%d" % (lo, hi), ppl, quiet=True)
        if chk["bins"] < MIN_BINS:
            return False, "%d bins (fewer than %d)" % (chk["bins"], MIN_BINS)
        if coarse_group(lo) == "adult" and chk["hospitalStayBins"] == 0:
            return False, "too few people with a hospital stay in the top fifth for separate stay bins"
        return True, "ok"

    spans = [[lo, hi] for _, lo, hi in TARGET_BANDS]
    merges = []
    while True:
        bad = None
        for i, (lo, hi) in enumerate(spans):
            ok, why = band_ok(lo, hi)
            if not ok:
                bad = (i, why)
                break
        if bad is None:
            break
        i, why = bad
        grp = coarse_group(spans[i][0])
        nbrs = [j for j in (i - 1, i + 1) if 0 <= j < len(spans) and coarse_group(spans[j][0]) == grp]
        if not nbrs:
            raise SystemExit("band %d-%d fails (%s) and has no neighbour in its group to merge with" % (spans[i][0], spans[i][1], why))
        j = min(nbrs, key=lambda k: len(members(*spans[k])))
        first, last = sorted((i, j))
        msg = "merged %d-%d into %d-%d: %s" % (spans[i][0], spans[i][1], spans[j][0], spans[j][1], why)
        print("  " + msg)
        merges.append(msg)
        spans[first] = [spans[first][0], spans[last][1]]
        del spans[last]

    def band_key(lo, hi):
        return "%d-%d" % (lo, hi)

    def band_label(lo, hi):
        return "under %d" % (hi + 1) if lo == 0 else "%d to %d" % (lo, hi)

    out_bands = {}
    checks = {}
    band_list = []
    for lo, hi in spans:
        key = band_key(lo, hi)
        rows, chk = bin_band(key, members(lo, hi))
        out_bands[key] = rows
        checks[key] = chk
        band_list.append({"key": key, "ageLo": lo, "ageHi": hi, "label": band_label(lo, hi), "group": coarse_group(lo)})

    files = cfg["files"]
    keys = ("fyc", "rx", "ip", "er", "op", "ob")
    titles = ", ".join("%s (%s)" % (files[k]["title"], files[k]["puf"]) for k in keys)
    doc = {
        "dataYear": int(cfg["year"]),
        "population": "People under 65 with any private health insurance during %s (MEPS INSURC%s = 1), positive person "
                      "weight, all census regions." % (cfg["year"], yy),
        "fileIds": [files[k]["id"] for k in keys],
        "downloadedOn": a.downloaded_on,
        "source": "Agency for Healthcare Research and Quality, Medical Expenditure Panel Survey (MEPS)",
        "citation": "Source: Agency for Healthcare Research and Quality, Medical Expenditure Panel Survey (MEPS), %s, %s. %s"
                    % (titles, MEPS_URL, COMPUTED),
        "computedBy": COMPUTED,
        "generatedBy": "data/research/scripts/build_profiles.py",
        "dollars": "Total payments from all sources (insurer, patient and others) in %s dollars, not adjusted for inflation." % cfg["year"],
        "minBinSize": MIN_BIN,
        "binning": "Within each age band (see ageBands and bandRule): one bin for people with no spending and no visits or fills (folded into the lowest bin when it would have fewer than %d people), then people sorted by total spending and cut "
                   "at shares of the band's weight (10%% steps to the median, 5%% to the 80th percentile, 2%% to the 90th, "
                   "1%% to the 97th, 0.5%% to the 99th, 0.25%% above), with a bin of fewer than %d people merged into the "
                   "one below. From the 80th percentile up, when at least %d people with and %d without a hospital stay are "
                   "there, the two groups are binned separately (same cuts, same merge rule), so a stay is not blended into "
                   "everyone's year; their percentile ranges then overlap. Each bin's values are the weighted average of its members, so a bin can hold "
                   "a fraction of a stay. pLo/pHi: the bin's range of the band's spending percentiles (0-1); weight: people "
                   "represented; n: people surveyed." % (MIN_BIN, MIN_BIN, MIN_BIN, MIN_BIN),
        "valuesFormat": "values[category] = [events per person, dollars per person] (stays add nights per person); categories "
                        "with no events are left out.",
        "ageBands": band_list,
        "bandRule": BAND_RULE,
        "bandMerges": merges,
        "rxCostBands": {
            "lowMax": round(cut80, 2), "middleMax": round(cut95, 2),
            "note": "Fills ranked by total payment: low band up to the 80th weighted percentile of payment per fill, middle "
                    "band to the 95th, high band above (positive payments, diabetic supplies excluded when finding the "
                    "cut-points). Cost bands, not formulary tiers: the survey has no tier, brand or specialty flag."},
        "categories": {c: {"service": CATEGORIES[c][0], "label": CATEGORIES[c][2]} for c in CATS},
        "notIncluded": "Dental, vision exams and laser eye surgery, home health, other medical equipment and supplies, "
                       "and over-the-counter purchases.",
        "checks": checks,
        "bands": out_bands,
    }
    with open(a.out, "w") as fh:
        json.dump(doc, fh, separators=(",", ":"))
        fh.write("\n")
    print("rx cost-band cut-points: low <= %.2f, middle <= %.2f; ER visits added to a stay: %d" % (cut80, cut95, linked))
    print("wrote %s (%d bytes)" % (a.out, os.path.getsize(a.out)))


if __name__ == "__main__":
    main()
