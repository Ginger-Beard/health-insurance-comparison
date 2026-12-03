#!/usr/bin/env python3
"""Build the year-profile table the population estimate replays (data/profiles/<year>.json).

  python3 -I build_profiles.py --config meps_config_2024.json \
      --data ../../../local/data/meps/2024/data --docs ../../../local/data/meps/2024/docs \
      --downloaded-on 2026-12-01 --out ../../profiles/2024.json

  --shape v2 writes the proposed v2 table (see SHAPE_V2 below); the default v1 is the shipped shape.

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

# Preventive-medicine groups: Multum therapeutic class codes (the prescribed-medicines file's TC1,
# TC1S1, TC1S1_1, ... variables; codes read from the HC-254A SAS format TCF). A fill belongs to a group
# when any of its class codes is in the group's set. The groups are the medicine classes in the Appendix
# of IRS Notice 2019-45 (preventive care an HSA-qualified plan may cover before the deductible),
# https://www.irs.gov/pub/irs-drop/n-19-45.pdf, read 2026-12-03: ACE inhibitors, anti-resorptive
# therapy, beta-blockers, inhaled corticosteroids, insulin and other glucose-lowering agents, SSRIs and
# statins (the Appendix's devices and tests are not medicines and are not split out). "strict" codes
# are the classes the notice names (owner decision: the shipped table uses the strict codes only);
# "wider" codes are classes some plans' own lists add, used only by meps_extras.py for comparison.
# EXCLUDED_RX_CLASSES are left out of the list by assumption (owner decision 2026-12-03): the incretin
# mimetic (GLP-1) class is a glucose-lowering agent, but plans' preventive lists commonly leave it out.
# Medicine classes only, never a condition: the labels name medicines, not what they treat.
EXCLUDED_RX_CLASSES = {373: "incretin mimetics (GLP-1 class)"}
PREVENTIVE_RX_GROUPS = {
    # group: (label, strict notice codes, wider-list codes)
    "aceInhibitors": ("ACE inhibitors (including combinations)", {42, 467, 476}, {56, 473, 479, 482}),
    "betaBlockers": ("Beta blockers (including combinations)", {47, 274, 275, 472, 474},
                     {48, 49, 154, 155, 156, 158, 55, 43, 44, 340, 342, 468, 469, 470, 475}),
    "statins": ("Statins", {173}, {174, 241, 252, 316, 317, 484, 231}),
    "glucoseLowering": ("Insulin and other glucose-lowering medicines (not the GLP-1 class)",
                        {215, 213, 214, 216, 271, 282, 309, 314, 371, 372, 458}, set()),
    "inhaledCorticosteroids": ("Inhaled corticosteroids", {296}, {180, 181, 299, 131, 298, 243}),
    "antiResorptive": ("Anti-resorptive (bone) medicines", {217, 409, 415, 411}, {417, 418}),
    "ssri": ("SSRI antidepressants", {208}, {308, 306, 307, 209, 250, 76}),
    "bloodThinners": ("Blood thinners (wider lists only)", set(), {82, 261, 262, 283, 285, 211}),
}
for _g, (_l, _s, _w) in PREVENTIVE_RX_GROUPS.items():
    assert not (_s | _w) & set(EXCLUDED_RX_CLASSES), _g
# Reported for information only (covered at no charge by most plans under the ACA preventive rules,
# whatever the plan type); not part of the listed-fill split.
ACA_RX_GROUPS = {"contraceptives": ("Contraceptives", {102}), "stopSmoking": ("Stop-smoking medicines", {320})}
TC_VARS = ["TC1", "TC1S1", "TC1S1_1", "TC1S1_2", "TC1S2", "TC1S2_1", "TC1S3", "TC1S3_1",
           "TC2", "TC2S1", "TC2S1_1", "TC2S1_2", "TC2S2", "TC3", "TC3S1", "TC3S1_1"]


def fill_codes(r):
    return {int(r[v]) for v in TC_VARS if r.get(v) is not None and r[v] > 0}


def preventive_group(r, strict=False):
    """The first preventive-medicine group a fill belongs to (None if none); "aca:<name>" for ACA groups.

    A fill with an excluded class code (EXCLUDED_RX_CLASSES) is never on the list.
    """
    codes = fill_codes(r)
    if codes & set(EXCLUDED_RX_CLASSES):
        codes = set()
    for g, (_, s_codes, w_codes) in PREVENTIVE_RX_GROUPS.items():
        if codes & s_codes or (not strict and codes & w_codes):
            return g
    for g, (_, a_codes) in ACA_RX_GROUPS.items():
        if codes & a_codes:
            return "aca:" + g
    return None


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


def load_people(cfg, data_dir, docs_dir, keep_events=False):
    """Every person in the population with their year as bills by category.

    Returns (persons, info). persons[DUPERSID] = {"w", "age", "v": {category: {"n", "amt"[, "nights"]}},
    plus the family and design fields "duid", "famid", "sex", "region", "dobmm", "varstr", "varpsu"}.
    With keep_events, each person also carries "ev": one tuple per event (category, amount, nights,
    tag), where tag is the preventive-medicine group of a fill (see PREVENTIVE_RX_GROUPS) or None.
    info = {"cut80", "cut95", "linked"}. Person-level data: never written anywhere by this module.
    """
    yy = cfg["yy"]
    C = cfg["codes"]
    PCP = set(C["pcpSpecialties"])
    SPEC = set(C["specialistSpecialties"])
    NPPA = set(C["npPaTypes"])
    THERAPISTS = {6, 13, 14}
    PSYCHIATRY = 28
    a = argparse.Namespace(data=data_dir, docs=docs_dir)

    # ------------------------------------------------------------------ persons
    pv = ["DUPERSID", "PERWT%sF" % yy, "INSURC" + yy, "AGE%sX" % yy, "AGELAST", "DUID", "FAMIDYR", "SEX",
          "REGION" + yy, "DOBMM", "VARSTR", "VARPSU"]
    persons = {}
    for r in load(cfg, a.data, a.docs, "fyc", pv, keep=lambda r: r["PERWT%sF" % yy] > 0):
        if r["INSURC" + yy] != C["insurcAnyPrivateUnder65"]:
            continue
        age = r["AGE%sX" % yy] if r["AGE%sX" % yy] >= 0 else r["AGELAST"]
        if not in_population(age):
            continue
        persons[r["DUPERSID"]] = {"w": r["PERWT%sF" % yy], "age": age, "v": empty_vec(),
                                  "duid": r["DUID"], "famid": r["FAMIDYR"], "sex": r["SEX"],
                                  "region": r["REGION" + yy], "dobmm": r["DOBMM"],
                                  "varstr": r["VARSTR"], "varpsu": r["VARPSU"]}
        if keep_events:
            persons[r["DUPERSID"]]["ev"] = []

    def add(pid, cat, amt, n=1.0, nights=None, tag=None, ev=None):
        p = persons.get(pid)
        if p is None:
            return
        c = p["v"][cat]
        c["n"] += n
        c["amt"] += max(0.0, amt or 0.0)
        if nights is not None:
            c["nights"] += nights
        if keep_events:
            if n > 0:
                p["ev"].append([cat, max(0.0, amt or 0.0), nights or 0.0, tag])
                if ev is not None:
                    ev_index[ev] = p["ev"][-1]
            elif ev is not None and ev in ev_index:
                ev_index[ev][1] += max(0.0, amt or 0.0)  # an emergency visit that led to a stay

    ev_index = {}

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
    stay_ev_by_er = {}
    for r in load(cfg, a.data, a.docs, "ip", ["DUPERSID", "EVNTIDX", "ERHEVIDX", "RSNINHOS", "NUMNIGHX", "IPXP%sX" % yy]):
        cat = "delivery" if r["RSNINHOS"] == C["rsnGiveBirthMother"] else "inpatient"
        add(r["DUPERSID"], cat, r["IPXP%sX" % yy], 1.0, r["NUMNIGHX"] or 0, ev=r["EVNTIDX"])
        if r["ERHEVIDX"] not in ("-1", ""):
            stay_by_er[r["ERHEVIDX"]] = cat
            stay_ev_by_er[r["ERHEVIDX"]] = r["EVNTIDX"]
    linked = 0
    for r in load(cfg, a.data, a.docs, "er", ["DUPERSID", "EVNTIDX", "ERHEVIDX", "ERXP%sX" % yy]):
        if r["ERHEVIDX"] in ("-1", ""):
            add(r["DUPERSID"], "er", r["ERXP%sX" % yy])
        else:
            cat = stay_by_er.get(r["EVNTIDX"], "inpatient")
            add(r["DUPERSID"], cat, r["ERXP%sX" % yy], n=0.0, nights=0.0, ev=stay_ev_by_er.get(r["EVNTIDX"]))
            linked += 1

    # Prescriptions: cost bands with the export_tables.py cut-points (80th and 95th weighted
    # percentile of payment per fill, positive payments, diabetic supplies excluded).
    rx = list(load(cfg, a.data, a.docs, "rx", ["DUPERSID", "RXXP%sX" % yy, "DIABEQUIP", "PERWT%sF" % yy] + TC_VARS))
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
        add(r["DUPERSID"], cat, amt, tag=preventive_group(r, strict=True) if keep_events else None)
    return persons, {"cut80": cut80, "cut95": cut95, "linked": linked}



# ------------------------------------------------------------------ bins
# ---------------------------------------------------------------------------------------------
# Shape v2 (see SHAPE_V2): per bin and category, a short list of items, each the bin's events in
# one price band (stays: one stay-length band) as [events per person, dollars per person] (stays add
# nights per person). Averaging then happens only inside a price band, so a copay compared with
# the price of a visit or fill (min(copay, price)), a per-day copay cap and a per-stay copay see
# prices and stay lengths close to the real ones. Listed preventive medicines (PREVENTIVE_RX_GROUPS)
# are kept in their own categories (<rx category>Listed), so an HSA-qualified plan that covers them
# before the deductible can price them apart.
# ---------------------------------------------------------------------------------------------
# Price-band edges (upper bounds, dollars per event; a band holds prices in (previous edge, edge],
# and a band of its own holds events paid nothing). rx bands are cut inside the three cost bands.
# The coarse set (owner decision 2026-12-03; bin_bias_harness.py's "v2-coarse"): about as close to
# person-level pricing as the finer sets tried, with fewer and less thin items.
V2_VISIT_EDGES = [50, 200, 1000]
V2_RX_EDGES_LOW = [10, 25]                          # plus the low band's upper cut (80th percentile)
V2_RX_EDGES_MID = []                                # plus the middle band's upper cut (95th percentile)
V2_RX_EDGES_HIGH = []
V2_STAY_NIGHTS = [2, 4, 7]                          # stay-length bands: 0-2, 3-4, 5-7, 8+ nights
V2_MIN_ITEM_PEOPLE = 3   # an item (bin x category x band) rests on at least this many people, else it
                         # merges with its neighbouring band (the one with fewer people first)
RX_CATS = ("rxGenericLike", "rxBrandLike", "rxSpecialtyLike")
V2_LISTED = {c: c + "Listed" for c in RX_CATS}
V2_CATS = CATS + [V2_LISTED[c] for c in RX_CATS]


def v2_edges(cat, cut80, cut95, visit_edges=None, rx_low=None, rx_mid=None, rx_high=None, stay=None):
    """Band upper edges for a category (stays: by nights)."""
    base = cat[:-6] if cat.endswith("Listed") else cat
    if base in ("inpatient", "delivery"):
        return list(V2_STAY_NIGHTS if stay is None else stay)
    if base == "rxGenericLike":
        return [e for e in (V2_RX_EDGES_LOW if rx_low is None else rx_low) if e < cut80] + [cut80]
    if base == "rxBrandLike":
        return [cut80] + [e for e in (V2_RX_EDGES_MID if rx_mid is None else rx_mid) if cut80 < e < cut95] + [cut95]
    if base == "rxSpecialtyLike":
        return [cut95] + [e for e in (V2_RX_EDGES_HIGH if rx_high is None else rx_high) if e > cut95]
    return list(V2_VISIT_EDGES if visit_edges is None else visit_edges)


def v2_band(cat, amt, nights, edges):
    """Band index of one event: 0 = paid nothing (not for stays), then 1.. by price (stays: by nights)."""
    base = cat[:-6] if cat.endswith("Listed") else cat
    if base in ("inpatient", "delivery"):
        x, k = nights, 0
    else:
        if amt <= 0:
            return 0
        x, k = amt, 1
    for e in edges:
        if x <= e + 1e-9:
            return k
        k += 1
    return k


def v2_event_cat(ev):
    cat, _, _, tag = ev
    if cat in V2_LISTED and tag is not None and not str(tag).startswith("aca:"):
        return V2_LISTED[cat]
    return cat


def v2_money(x):
    return round(x, 2) if x < 100 else int(round(x))


def profile_v2(members, cut80, cut95, min_people=None, split_listed=True, presence=False, **edge_opts):
    """One bin's v2 values per category.

    presence=False: {category: [[events, dollars(, nights)] per item]}, per person of the bin.
    presence=True:  {category: [share, [[events, dollars(, nights)] per item]]}: share = weighted share
    of the bin's people with any such event, items per such person. When fewer than min_people
    people had one, share is 1 and the items are per person of the bin (as presence=False), so
    the table never says how many of the bin's people had a rare kind of care.
    """
    mp = V2_MIN_ITEM_PEOPLE if min_people is None else min_people
    ww = sum(p["w"] for p in members)
    acc = {}
    users_w = {}
    edges_of = {c: v2_edges(c, cut80, cut95, **edge_opts) for c in V2_CATS}
    for p in members:
        seen = set()
        for ev in p["ev"]:
            c = v2_event_cat(ev) if split_listed else ev[0]
            b = v2_band(c, ev[1], ev[2], edges_of[c])
            cell = acc.setdefault(c, {}).setdefault(b, [0.0, 0.0, 0.0, set()])
            cell[0] += p["w"]
            cell[1] += p["w"] * ev[1]
            cell[2] += p["w"] * ev[2]
            cell[3].add(id(p))
            seen.add(c)
        for c in seen:
            users_w.setdefault(c, [0.0, 0])
            users_w[c][0] += p["w"]
            users_w[c][1] += 1
    vec = {}
    for c in V2_CATS:
        if c not in acc:
            continue
        cells = [[b] + acc[c][b] for b in sorted(acc[c])]
        # merge thin items into a neighbour until every item rests on at least mp people (or one item is left)
        while len(cells) > 1:
            thin = [i for i, x in enumerate(cells) if len(x[4]) < mp]
            if not thin:
                break
            i = min(thin, key=lambda k: len(cells[k][4]))
            nb = [j for j in (i - 1, i + 1) if 0 <= j < len(cells)]
            j = min(nb, key=lambda k: len(cells[k][4]))
            a, b = sorted((i, j))
            m = cells[a]
            m2 = cells[b]
            cells[a] = [m[0], m[1] + m2[1], m[2] + m2[2], m[3] + m2[3], m[4] | m2[4]]
            del cells[b]
        stay = c in ("inpatient", "delivery")
        uw, un = users_w.get(c, [ww, len(members)])
        share = 1.0
        denom = ww
        if presence and un >= mp and uw < ww:
            share = uw / ww
            denom = uw
        items = []
        for _, n, amt, nights, _ppl in cells:
            it = [round(n / denom, 4), v2_money(amt / denom)]
            if stay:
                it.append(round(nights / denom, 3))
            items.append(it)
        vec[c] = [round(share, 5), items] if presence else items
    return ww, vec


def total(p):
    return sum(p["v"][c]["amt"] for c in CATS)

def any_events(p):
    return any(p["v"][c]["n"] > 0 for c in CATS)

def had_stay(p):
    return p["v"]["inpatient"]["n"] + p["v"]["delivery"]["n"] > 0

# Shape v2 binning: each spending bin is further split by the share of its members' spending that
# went to facility-type care (MIX_CATS: care most plans charge through the deductible and
# coinsurance, as opposed to office visits and prescriptions, which most charge a copay), into up to
# V2_MIX_K sub-bins of at least MIN_BIN people. Pricing a bin's average year applies the deductible
# and the out-of-pocket maximum to an average of people whose spending is split very differently
# between those two kinds of care; that average pays the deductible more often than the people do
# (the deductible paid, min(spending through the deductible, deductible), is concave). Splitting by
# the mix keeps each bin's members alike in what a plan charges them.
MIX_CATS = ("er", "inpatient", "delivery", "opSurgery", "opOther", "imaging", "tests")
V2_MIX_K = 1   # sub-bins by mix are optional (tried: 3 roughly doubles the bins for a small further gain)


def mix_share(p):
    t = total(p)
    return sum(p["v"][c]["amt"] for c in MIX_CATS) / t if t > 0 else 0.0


def split_by_mix(members, k, min_bin=MIN_BIN):
    """Split one bin's members into up to k groups by mix_share (lowest first), each >= min_bin people."""
    k = min(k, len(members) // min_bin)
    if k < 2:
        return [members]
    srt = sorted(members, key=lambda p: (mix_share(p), total(p)))
    W = sum(p["w"] for p in srt)
    groups = [[] for _ in range(k)]
    cum = 0.0
    for p in srt:
        mid = (cum + p["w"] / 2) / W
        cum += p["w"]
        groups[min(k - 1, int(mid * k))].append(p)
    # people, not weight, must reach min_bin: move people across the cuts until every group has enough
    for i in range(k - 1):
        while len(groups[i]) < min_bin and groups[i + 1]:
            groups[i].append(groups[i + 1].pop(0))
    for i in range(k - 1, 0, -1):
        while len(groups[i]) < min_bin and groups[i - 1]:
            groups[i].insert(0, groups[i - 1].pop())
    groups = [g for g in groups if g]
    if any(len(g) < min_bin for g in groups):
        return [members]
    return groups


def rx_share(p):
    t = total(p)
    return sum(p["v"][c]["amt"] for c in RX_CATS) / t if t > 0 else 0.0


# Shape v2 tail groups: from V2_TAIL_FROM up, people are binned in separate sequences by what their
# year was mostly made of (first match): a hospital stay (as in v1), prescriptions (at least
# V2_RX_HEAVY of their spending), or anything else. Each group with at least MIN_BIN people in the
# tail gets its own sequence (same cuts and merge rule); a smaller group stays with "other".
V2_TAIL_FROM = 0.8
V2_RX_HEAVY = 0.5
V2_TAIL_GROUPS = [("stay", lambda p: had_stay(p)), ("rx", lambda p: rx_share(p) >= V2_RX_HEAVY)]


def assign_bins(band, ppl, quiet=False, mix_k=1, tail_groups=None, tail_from=None):
    """Split one band's people into bins (see the module docstring, step 3).

    Returns (W, Wz, zero, final): the band's weight, the zero bin's weight, the zero bin's members
    (empty when folded) and the other bins, each {"lo", "hi", "stay", "m": members, "plo", "phi"}
    (shape v2 with mix_k > 1: also "mix", the sub-bin's rank by facility-type share, 0 = lowest).
    """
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

    if tail_groups is not None:
        tf = V2_TAIL_FROM if tail_from is None else tail_from
        tail = [k for k in range(len(groups)) if EDGES[k] >= tf - 1e-9]

        def label(p):
            for name, pred in tail_groups:
                if pred(p):
                    return name
            return None
        counts = {}
        for k in tail:
            for p in groups[k]:
                counts[label(p)] = counts.get(label(p), 0) + 1
        kept = [name for name, _ in tail_groups if counts.get(name, 0) >= MIN_BIN]
        if counts.get(None, 0) < MIN_BIN and kept:
            kept = kept[:-1]  # "other" too thin: its last named group joins it

        def lab(p):
            x = label(p)
            return x if x in kept else None
        main_seq = [{"lo": EDGES[k], "hi": EDGES[k + 1], "stay": None if k not in tail else False, "group": None,
                     "m": g if k not in tail else [p for p in g if lab(p) is None]} for k, g in enumerate(groups)]
        final = merged(main_seq)
        for name in kept:
            seq = [{"lo": EDGES[k], "hi": EDGES[k + 1], "stay": name == "stay", "group": name,
                    "m": [p for p in groups[k] if lab(p) == name]} for k in tail]
            final += merged(seq)
    elif split:
        # From SPLIT_FROM up, people with and without a hospital stay are binned separately (same
        # edges, same merge rule), so averaging does not blend stays into everyone's year.
        main_seq = [{"lo": EDGES[k], "hi": EDGES[k + 1], "stay": None if k not in tail else False,
                     "m": g if k not in tail else [p for p in g if not had_stay(p)]} for k, g in enumerate(groups)]
        stay_seq = [{"lo": EDGES[k], "hi": EDGES[k + 1], "stay": True, "m": [p for p in groups[k] if had_stay(p)]}
                    for k in tail]
        final = merged(main_seq) + merged(stay_seq)
    else:
        final = merged([{"lo": EDGES[k], "hi": EDGES[k + 1], "stay": None, "m": g} for k, g in enumerate(groups)])
    if mix_k > 1:
        split = []
        for b in final:
            parts = split_by_mix(b["m"], mix_k)
            for i, g in enumerate(parts):
                split.append(dict(b, m=g, mix=i if len(parts) > 1 else None))
        final = split
    # each bin's range of the band's spending percentiles, from its members' positions
    for b in final:
        b["plo"] = min(pos_of[id(p)][0] for p in b["m"])
        b["phi"] = max(pos_of[id(p)][1] for p in b["m"])
    return W, Wz, zero, final


V2_USE_TAIL_GROUPS = False  # tail groups are optional too (tried: no gain once presence shares are kept)
V2_CUTS = {}  # the rx cost-band cut-points, set by main() before shape-v2 binning


def bin_band(band, ppl, quiet=False, shape="v1", members_out=None, mix_k=None, tail_groups="default", tail_from=None):
    """Bin one band's people; returns (rows, check entry). Stops on a failed check.

    members_out, when a list, receives each row's members (same order as rows); local use only.
    """
    if mix_k is None:
        mix_k = V2_MIX_K if shape == "v2" else 1
    if tail_groups == "default":
        tail_groups = V2_TAIL_GROUPS if (shape == "v2" and V2_USE_TAIL_GROUPS) else None
    W, Wz, zero, final = assign_bins(band, ppl, quiet, mix_k=mix_k, tail_groups=tail_groups, tail_from=tail_from)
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
        if members_out is not None:
            members_out.append(zero)
    for b in final:
        if members_out is not None:
            members_out.append(b["m"])
        if shape == "v2":
            ww, vec = profile_v2(b["m"], V2_CUTS["cut80"], V2_CUTS["cut95"], presence=True)
        else:
            ww, vec = profile(b["m"])
        row = {"pLo": round(b["plo"], 5), "pHi": round(b["phi"], 5),
               "weight": int(round(ww)), "n": len(b["m"]), "values": vec}
        if b["stay"] is not None:
            row["hospitalStay"] = b["stay"]
        if shape == "v2" and b.get("group") not in (None, "stay"):
            row["group"] = b["group"]
        if shape == "v2" and b.get("mix") is not None:
            row["mix"] = b["mix"]
        rows.append(row)
    if min(r["n"] for r in rows) < MIN_BIN:
        raise SystemExit("%s: a bin has fewer than %d people" % (band, MIN_BIN))

    # person-level means vs means rebuilt from the bins
    means = {"total": sum(p["w"] * total(p) for p in ppl) / W}
    for c in CATS:
        means[c] = [sum(p["w"] * p["v"][c]["n"] for p in ppl) / W, sum(p["w"] * p["v"][c]["amt"] for p in ppl) / W]
    BW = sum(r["weight"] for r in rows)
    if shape == "v2":
        def flat(r):
            """{base category: [events, dollars]} per person of the bin, from the v2 items."""
            f = {}
            for c, (share, items) in r["values"].items():
                base = c[:-6] if c.endswith("Listed") else c
                x = f.setdefault(base, [0.0, 0.0])
                x[0] += share * sum(it[0] for it in items)
                x[1] += share * sum(it[1] for it in items)
            return f
        flats = [flat(r) for r in rows]
    else:
        flats = [r["values"] for r in rows]
    rebuilt = {"total": sum(r["weight"] * sum(v[1] for v in f.values()) for r, f in zip(rows, flats)) / BW}
    for c in CATS:
        rebuilt[c] = [sum(r["weight"] * f.get(c, [0, 0])[0] for r, f in zip(rows, flats)) / BW,
                      sum(r["weight"] * f.get(c, [0, 0])[1] for r, f in zip(rows, flats)) / BW]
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



SHAPE_V2 = """Shape v2 (proposed; the engine must be changed to read it, see valuesFormat):
  * values[category] = [share, items]: share = weighted share of the bin's people with any event of
    the category (1 when fewer than V2_MIN_ITEM_PEOPLE had one, and then the items are per person of
    the bin); items = [[events, dollars] ...] per such person, one item per price band (stays:
    [stays, dollars, nights] per stay-length band). The engine draws, for each simulated person-year
    and each category with share < 1, whether the category is present (probability share,
    independently), and if so adds one bill per item. The mean is unchanged; the spread across
    people inside a bin, which pricing a single averaged year removes, is mostly restored.
  * <rx category>Listed: fills of the preventive-medicine list (PREVENTIVE_RX_GROUPS, strict codes),
    same cost band, so an HSA-qualified plan that covers them before the deductible can price them.
  * familyCorrelation: rank correlations of spending positions within a family, for a Gaussian copula.
  * specialBands.birthMother / .newborn: the years of privately insured women with a childbirth stay,
    and of children under 1 at the end of the year, binned as the other bands (bins of >= MIN_BIN).
"""


def family_correlation(persons, boot=1000, seed=20240101):
    """Spearman correlation of band spending percentiles within families (see meps_extras.py for variants).

    Returns {kind: {"spearman", "ci95", "pairs", "families", "copulaRho"}} for adultAdult, adultChild
    and childChild pairs (all pairs of covered people of one MEPS family, DUID + FAMIDYR).
    """
    import math
    import random
    by_band = {}
    for p in persons.values():
        key = next(k for k, lo, hi in TARGET_BANDS if lo <= p["age"] <= hi)
        by_band.setdefault(key, []).append(p)
    pct = {}
    for ppl in by_band.values():
        ppl = sorted(ppl, key=total)
        W = sum(p["w"] for p in ppl)
        i, cum = 0, 0.0
        while i < len(ppl):
            j, tw = i, ppl[i]["w"]
            while j + 1 < len(ppl) and total(ppl[j + 1]) == total(ppl[i]):
                j += 1
                tw += ppl[j]["w"]
            for k in range(i, j + 1):
                pct[id(ppl[k])] = (cum + tw / 2) / W
            cum += tw
            i = j + 1
    fams = {}
    for p in persons.values():
        fams.setdefault((p["duid"], p["famid"]), []).append(p)

    def corr(sel, x, y, w):
        sw = sum(w[i] for i in sel)
        mx = sum(w[i] * x[i] for i in sel) / sw
        my = sum(w[i] * y[i] for i in sel) / sw
        sxy = sum(w[i] * (x[i] - mx) * (y[i] - my) for i in sel)
        sxx = sum(w[i] * (x[i] - mx) ** 2 for i in sel)
        syy = sum(w[i] * (y[i] - my) ** 2 for i in sel)
        return sxy / math.sqrt(sxx * syy)
    out = {}
    rng = random.Random(seed)
    for kind in ("adultAdult", "adultChild", "childChild"):
        x, y, w, fam = [], [], [], []
        for fk, mem in fams.items():
            ad = [p for p in mem if p["age"] >= 18]
            ch = [p for p in mem if p["age"] < 18]
            if kind == "adultAdult":
                pp = [(ad[i], ad[j]) for i in range(len(ad)) for j in range(i + 1, len(ad))]
            elif kind == "adultChild":
                pp = [(u, v) for u in ad for v in ch]
            else:
                pp = [(ch[i], ch[j]) for i in range(len(ch)) for j in range(i + 1, len(ch))]
            for u, v in pp:
                x.append(pct[id(u)])
                y.append(pct[id(v)])
                w.append((u["w"] + v["w"]) / 2)
                fam.append(fk)
        idx = {}
        for i, f in enumerate(fam):
            idx.setdefault(f, []).append(i)
        keys = sorted(idx)
        rho = corr(range(len(x)), x, y, w)
        bs = sorted(corr([i for k in (keys[rng.randrange(len(keys))] for _ in keys) for i in idx[k]], x, y, w) for _ in range(boot))
        lo, hi = bs[int(0.025 * boot)], bs[int(0.975 * boot) - 1]
        out[kind] = {"spearman": round(rho, 3), "ci95": [round(lo, 3), round(hi, 3)], "pairs": len(x), "families": len(keys),
                     "copulaRho": round(2 * math.sin(math.pi * rho / 6), 3)}
    return out


def add_v2_header(doc, persons, cut80, cut95):
    """Shape-v2 header fields and special bands (see SHAPE_V2)."""
    doc["shape"] = "v2"
    doc["valuesFormat"] = ("values[category] = [share, items]. share: weighted share of the bin's people with any event of "
                           "the category (1 when fewer than %d of them had one; the items are then per person of the bin). "
                           "items: one [events, dollars] per price band (stays: [stays, dollars, nights] per stay-length "
                           "band), per person with the category. A simulated person-year includes a category with "
                           "probability share (independently across categories) and then every item as one bill. "
                           "<rx category>Listed: fills on the preventive-medicine list (see preventiveRx)." % V2_MIN_ITEM_PEOPLE)
    doc["priceBands"] = {
        "visits": V2_VISIT_EDGES, "rxLow": [e for e in V2_RX_EDGES_LOW if e < cut80] + [round(cut80, 2)],
        "rxMiddle": [e for e in V2_RX_EDGES_MID if cut80 < e < cut95] + [round(cut95, 2)], "rxHigh": [e for e in V2_RX_EDGES_HIGH if e > cut95],
        "stayNights": V2_STAY_NIGHTS, "minItemPeople": V2_MIN_ITEM_PEOPLE,
        "note": "Upper edges in dollars per event (stays: nights per stay); events paid nothing form their own band. An item "
                "resting on fewer than minItemPeople people is merged with its neighbouring band."}
    for c in RX_CATS:
        doc["categories"][V2_LISTED[c]] = {"service": CATEGORIES[c][0], "label": CATEGORIES[c][2] + " (preventive-medicine list)",
                                           "preventiveList": True}
    doc["preventiveRx"] = {
        "toBeConfirmed": False,
        "basis": "The medicine classes in the Appendix of IRS Notice 2019-45, https://www.irs.gov/pub/irs-drop/n-19-45.pdf "
                 "(read 2026-12-03), as Multum therapeutic classes.",
        "assumption": "Plans' own preventive-medicine lists vary; this uses the notice's classes only and leaves out "
                      "the incretin mimetic (GLP-1) class, which many plans' lists leave out.",
        "excludedClasses": {str(k): v for k, v in sorted(EXCLUDED_RX_CLASSES.items())},
        "groups": {g: {"label": v[0], "classes": sorted(v[1])} for g, v in PREVENTIVE_RX_GROUPS.items() if v[1]}}
    doc["familyCorrelation"] = dict(family_correlation(persons), use=(
        "Gaussian copula over each person's position in their band's spending order: z ~ N(0, R) with R[i][j] = copulaRho "
        "for the pair's kind (copulaRho = 2 sin(pi * spearman / 6)), u = Phi(z), then each person's bin is the one at u in "
        "their conditioned distribution with bins ordered by spending (percentile midpoint (pLo + pHi) / 2, then mean total)."))
    special = {}
    mothers = [p for p in persons.values() if p["v"]["delivery"]["n"] > 0]
    newborns = [p for p in persons.values() if p["age"] == 0]
    for key, ppl, label in (("birthMother", mothers, "women with a childbirth stay during the year"),
                            ("newborn", newborns, "children under 1 at the end of the year (born during it)")):
        if len(ppl) < 2 * MIN_BIN:
            continue
        rows, chk = bin_band(key, ppl, quiet=True, shape="v2", tail_groups=None)
        special[key] = {"label": label, "ages": [min(p["age"] for p in ppl), max(p["age"] for p in ppl)],
                        "check": chk, "bins": rows}
    doc["specialBands"] = special


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    ap.add_argument("--data", required=True)
    ap.add_argument("--docs", required=True)
    ap.add_argument("--downloaded-on", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--shape", choices=("v1", "v2"), default="v1",
                    help="v1: one averaged [events, dollars(, nights)] per category (the shipped 2024 table); "
                         "v2: per-category price-band items, stays by length, listed preventive fills apart, "
                         "family correlation and the birth-year bands (see SHAPE_V2)")
    a = ap.parse_args()
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", a.downloaded_on):
        raise SystemExit("--downloaded-on must be YYYY-MM-DD")
    cfg = json.load(open(a.config))
    yy = cfg["yy"]
    persons, info = load_people(cfg, a.data, a.docs, keep_events=(a.shape == "v2"))
    cut80, cut95, linked = info["cut80"], info["cut95"], info["linked"]
    V2_CUTS.update(info)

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
        rows, chk = bin_band(key, members(lo, hi), shape=a.shape)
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
    if a.shape == "v2":
        add_v2_header(doc, persons, cut80, cut95)
    with open(a.out, "w") as fh:
        json.dump(doc, fh, separators=(",", ":"))
        fh.write("\n")
    print("rx cost-band cut-points: low <= %.2f, middle <= %.2f; ER visits added to a stay: %d" % (cut80, cut95, linked))
    print("wrote %s (%d bytes)" % (a.out, os.path.getsize(a.out)))


if __name__ == "__main__":
    main()
