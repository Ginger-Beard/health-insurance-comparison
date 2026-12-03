#!/usr/bin/env python3
"""Compute per-event prices and per-person utilization from MEPS HC public use files.

Usage (run with -I so nothing is imported from the data directory):
  python3 -I meps_compute.py --config meps_config_2024.json --data DIR --docs DIR --out results.json

This script reads only local files given by path. It does no network access. The MEPS files are
downloaded by hand in a browser (see README.md in this folder); default location local/data/meps/2024/.

DIR layout expected:
  DATA: <fyc>.dat, <ob>.dat, <op>.dat, <er>.dat, <ip>.dat, <rx>.dat  (unzipped ASCII)
  DOCS: <id>su.txt (SAS programming statements, used for column positions)

Every number written carries: estimate, Taylor-linearized SE (VARSTR/VARPSU), RSE,
unweighted n, weighted quartiles/percentiles, and the domain definition.
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mepslib as M  # noqa: E402

PROBS = [0.25, 0.5, 0.75, 0.9, 0.95, 0.99]
PNAMES = ["p25", "median", "p75", "p90", "p95", "p99"]
MONTHS = ["JA", "FE", "MA", "AP", "MY", "JU", "JL", "AU", "SE", "OC", "NO", "DE"]


def load(cfg, data_dir, docs_dir, key, names, keep=None):
    fid = cfg["files"][key]["id"]
    layout = M.parse_sas_layout(os.path.join(docs_dir, fid + "su.txt"))
    dat = os.path.join(data_dir, cfg["files"][key].get("dat", fid + ".dat"))
    return list(M.read_fixed(dat, layout, names, keep))


def age_band(age, cfg):
    for band, (lo, hi) in cfg["ageBands"].items():
        if lo <= age <= hi:
            return band
    return None


def summarize_events(events, domain, value, cfg, label):
    """Weighted mean (Taylor SE), quantiles and n for event-level payments."""
    t = M.taylor_ratio(events, domain, value, lambda r: 1.0)
    vals, wts = [], []
    zero_w = all_w = 0.0
    for r in events:
        if domain(r):
            vals.append(value(r))
            wts.append(r["w"])
    q = M.wquantiles(vals, wts, PROBS)
    # Median reliability (Woodruff): Taylor SE of the share of events at or below the median, turned
    # into a confidence interval on that share, read back through the weighted quantile function.
    med = q[1]
    median_rse = None
    if med:
        tp = M.taylor_ratio(events, domain, lambda r: 1.0 if value(r) <= med else 0.0, lambda r: 1.0)
        if tp["se"] is not None:
            lo, hi = M.wquantiles(vals, wts, [max(0.0, 0.5 - 1.96 * tp["se"]), min(1.0, 0.5 + 1.96 * tp["se"])])
            median_rse = ((hi - lo) / (2 * 1.96)) / med
    out = {
        "medianRSE": M.rnd(median_rse, 3),
        "mean": M.rnd(t["estimate"], 2),
        "meanSE": M.rnd(t["se"], 2),
        "rse": M.rnd(t["rse"], 3),
        "nEvents": t["n_unweighted"],
        "nPersons": len({r["DUPERSID"] for r in events if domain(r)}),
        "weightedEvents": M.rnd(t["sum_w"]),
    }
    for k, v in zip(PNAMES, q):
        out[k] = M.rnd(v, 2)
    out["reliability"] = M.reliability(out["nEvents"], t["rse"])
    return out


def by_region(events, base_domain, value, cfg, label, summarizer=summarize_events):
    res = {"national": summarizer(events, base_domain, value, cfg, label)}
    res["byRegion"] = {}
    for code, name in cfg["regions"].items():
        c = int(code)
        res["byRegion"][name] = summarizer(
            events, lambda r, c=c: base_domain(r) and r["region"] == c, value, cfg, label)
    return res


def person_stat(persons, domain, y, x=lambda r: 1.0, scale=1.0, nd=5):
    t = M.taylor_ratio(persons, domain, y, x)
    est = None if t["estimate"] is None else t["estimate"] * scale
    se = None if t["se"] is None else t["se"] * scale
    return {
        "estimate": M.rnd(est, nd),
        "se": M.rnd(se, nd),
        "rse": M.rnd(t["rse"], 3),
        "nPersons": t["n_unweighted"],
        "weightedPersons": M.rnd(t["sum_w"]),
        "reliability": M.reliability(t["n_unweighted"], t["rse"]),
    }


def person_dist(persons, domain, y):
    vals = [y(r) for r in persons if domain(r)]
    wts = [r["w"] for r in persons if domain(r)]
    q = M.wquantiles(vals, wts, PROBS)
    t = M.taylor_ratio(persons, domain, y, lambda r: 1.0)
    tz = M.taylor_ratio(persons, domain, lambda r: 1.0 if y(r) == 0 else 0.0, lambda r: 1.0)
    out = {"mean": M.rnd(t["estimate"], 0), "meanSE": M.rnd(t["se"], 0),
           "zeroShare": M.rnd(tz["estimate"], 4), "zeroShareSE": M.rnd(tz["se"], 4),
           "nPersons": t["n_unweighted"]}
    for k, v in zip(PNAMES, q):
        out[k] = M.rnd(v, 0)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    ap.add_argument("--data", required=True)
    ap.add_argument("--docs", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    cfg = json.load(open(a.config))
    yy = cfg["yy"]
    C = cfg["codes"]

    # ------------------------------------------------------------------ persons
    pv = ["DUPERSID", "PERWT%sF" % yy, "VARSTR", "VARPSU", "INSURC" + yy, "AGE%sX" % yy, "AGELAST",
          "REGION" + yy, "REGION53", "REGION42", "REGION31",
          "OBTOTV" + yy, "OBDRV" + yy, "OPTOTV" + yy, "OPDRV" + yy, "ERTOT" + yy, "IPDIS" + yy,
          "IPNGTD" + yy, "RXTOT" + yy, "TOTEXP" + yy, "TOTSLF" + yy, "TOTPRV" + yy]
    pv += ["PRI%s%s" % (m, yy) for m in MONTHS]
    raw = load(cfg, a.data, a.docs, "fyc", pv, keep=lambda r: r["PERWT%sF" % yy] > 0)
    persons = []
    pmap = {}
    for r in raw:
        age = r["AGE%sX" % yy] if r["AGE%sX" % yy] >= 0 else r["AGELAST"]
        reg = next((r[v] for v in ("REGION" + yy, "REGION53", "REGION42", "REGION31") if r[v] and r[v] > 0), -1)
        months = [r["PRI%s%s" % (m, yy)] for m in MONTHS]
        inscope = [v for v in months if v is not None and v > 0]
        p = {
            "DUPERSID": r["DUPERSID"], "w": r["PERWT%sF" % yy], "VARSTR": r["VARSTR"], "VARPSU": r["VARPSU"],
            "pop": r["INSURC" + yy] == C["insurcAnyPrivateUnder65"],
            "fullYearPrivate": r["INSURC" + yy] == C["insurcAnyPrivateUnder65"] and len(inscope) > 0
            and all(v == 1 for v in inscope),
            "age": age, "band": age_band(age, cfg), "infant0": age == 0, "region": int(reg),
            "obtotv": r["OBTOTV" + yy], "obdrv": r["OBDRV" + yy], "optotv": r["OPTOTV" + yy],
            "opdrv": r["OPDRV" + yy], "ertot": r["ERTOT" + yy], "ipdis": r["IPDIS" + yy],
            "ipngtd": r["IPNGTD" + yy], "rxtot": r["RXTOT" + yy], "totexp": r["TOTEXP" + yy],
            "totslf": r["TOTSLF" + yy], "totprv": r["TOTPRV" + yy],
        }
        for k in ("pcpSickInPerson", "pcpSickTele", "npPaSickInPerson", "npPaSickTele",
                  "physProblemInPerson", "mhVisits", "ptVisits", "chiroVisits", "acupVisits",
                  "teleVisits", "opSurg", "obSurg", "erNoAdmit", "ipNonBirth", "ipNightsNonBirth",
                  "ipBirthMother", "ipNightsBirthMother", "ipViaER", "ipNightsViaER",
                  "officeInjuryProxy", "ipAll", "ipNightsAll"):
            p[k] = 0.0
        persons.append(p)
        pmap[p["DUPERSID"]] = p

    def attach(rows):
        out = []
        for r in rows:
            p = pmap.get(r["DUPERSID"])
            if p is None:
                continue  # zero-weight person
            r["w"] = r["PERWT%sF" % yy]
            r["pop"] = p["pop"]
            r["band"] = p["band"]
            r["region"] = p["region"]
            out.append(r)
        return out

    # ------------------------------------------------------------- office-based
    obv = ["DUPERSID", "EVNTIDX", "FFEEIDX", "SEEDOC_M18", "DRSPLTY_M18", "MEDPTYPE_M18", "VSTCTGRY",
           "LABTEST_M18", "SONOGRAM_M18", "XRAYS_M18", "MAMMOG_M18", "MRI_M18", "EKG_M18", "RCVVAC_M18",
           "SURGPROC", "TELEHEALTHFLAG", "VISITTYPE", "OBXP%sX" % yy, "OBSF%sX" % yy, "OBPV%sX" % yy,
           "PERWT%sF" % yy, "VARSTR", "VARPSU"]
    ob = attach(load(cfg, a.data, a.docs, "ob", obv))
    opv = ["DUPERSID", "EVNTIDX", "FFEEIDX", "SEEDOC_M18", "DRSPLTY_M18", "MEDPTYPE_M18", "VSTCTGRY",
           "LABTEST_M18", "SONOGRAM_M18", "XRAYS_M18", "MAMMOG_M18", "MRI_M18", "EKG_M18", "RCVVAC_M18",
           "SURGPROC", "TELEHEALTHFLAG", "OPXP%sX" % yy, "OPFXP%sX" % yy, "OPDXP%sX" % yy, "OPSF%s" % yy,
           "PERWT%sF" % yy, "VARSTR", "VARPSU"]
    # OP has facility/doctor self-pay split only; total self-pay = OPFSF + OPDSF
    opv = [v for v in opv if v != "OPSF%s" % yy] + ["OPFSF%sX" % yy, "OPDSF%sX" % yy]
    op = attach(load(cfg, a.data, a.docs, "op", opv))
    erv = ["DUPERSID", "EVNTIDX", "ERHEVIDX", "FFEEIDX", "VSTCTGRY", "LABTEST_M18", "XRAYS_M18", "MRI_M18",
           "ERXP%sX" % yy, "ERFXP%sX" % yy, "ERDXP%sX" % yy, "ERFSF%sX" % yy, "ERDSF%sX" % yy,
           "PERWT%sF" % yy, "VARSTR", "VARPSU"]
    er = attach(load(cfg, a.data, a.docs, "er", erv))
    ipv = ["DUPERSID", "EVNTIDX", "FFEEIDX", "NUMNIGHX", "EMERROOM", "RSNINHOS", "ANYOPER",
           "IPXP%sX" % yy, "IPFXP%sX" % yy, "IPDXP%sX" % yy, "IPFSF%sX" % yy, "IPDSF%sX" % yy,
           "IPBEGYR", "IPENDYR", "PERWT%sF" % yy, "VARSTR", "VARPSU"]
    ip = attach(load(cfg, a.data, a.docs, "ip", ipv))
    rxv = ["DUPERSID", "RXXP%sX" % yy, "RXSF%sX" % yy, "RXDAYSUP", "DIABEQUIP", "PERWT%sF" % yy,
           "VARSTR", "VARPSU"]
    rx = attach(load(cfg, a.data, a.docs, "rx", rxv))

    PCP = set(C["pcpSpecialties"])
    SPEC = set(C["specialistSpecialties"])
    PROB = set(C["problemVisitCategories"])
    NPPA = set(C["npPaTypes"])
    OBX, OPX, ERX, IPX, RXX = ("OBXP%sX" % yy, "OPXP%sX" % yy, "ERXP%sX" % yy, "IPXP%sX" % yy, "RXXP%sX" % yy)
    nonff = lambda r: r["FFEEIDX"] in ("-1", "")
    tele = lambda r: r["TELEHEALTHFLAG"] == 1
    inperson = lambda r: r["TELEHEALTHFLAG"] == 2

    # per-person counts (all events, incl. zero-payment and flat-fee legs)
    for r in ob:
        p = pmap[r["DUPERSID"]]
        doc = r["SEEDOC_M18"] == 1
        prob = r["VSTCTGRY"] in PROB
        if doc and r["DRSPLTY_M18"] in PCP and prob:
            p["pcpSickInPerson" if inperson(r) else "pcpSickTele"] += 1
        if (not doc) and r["MEDPTYPE_M18"] in NPPA and prob:
            p["npPaSickInPerson" if inperson(r) else "npPaSickTele"] += 1
        if doc and prob and inperson(r):
            p["physProblemInPerson"] += 1
        if r["VSTCTGRY"] == C["vstMentalHealth"]:
            p["mhVisits"] += 1
        if r["MEDPTYPE_M18"] == C["medpPT"]:
            p["ptVisits"] += 1
        if r["MEDPTYPE_M18"] == C["medpChiro"]:
            p["chiroVisits"] += 1
        if r["MEDPTYPE_M18"] == C["medpAcupuncture"]:
            p["acupVisits"] += 1
        if tele(r):
            p["teleVisits"] += 1
        if r["SURGPROC"] == 1:
            p["obSurg"] += 1
        if r["VSTCTGRY"] == C["vstEmergencyOffice"]:
            p["officeInjuryProxy"] += 1
    for r in op:
        p = pmap[r["DUPERSID"]]
        if r["VSTCTGRY"] == C["vstMentalHealth"]:
            p["mhVisits"] += 1
        if r["MEDPTYPE_M18"] == C["medpPT"]:
            p["ptVisits"] += 1
        if r["MEDPTYPE_M18"] == C["medpChiro"]:
            p["chiroVisits"] += 1
        if tele(r):
            p["teleVisits"] += 1
        if r["SURGPROC"] == 1:
            p["opSurg"] += 1
    for r in er:
        if r["ERHEVIDX"] in ("-1", ""):
            pmap[r["DUPERSID"]]["erNoAdmit"] += 1
    BIRTHREL = set(C["rsnBirthRelated"])
    for r in ip:
        p = pmap[r["DUPERSID"]]
        n = r["NUMNIGHX"] or 0
        p["ipAll"] += 1
        p["ipNightsAll"] += n
        if r["RSNINHOS"] == C["rsnGiveBirthMother"]:
            p["ipBirthMother"] += 1
            p["ipNightsBirthMother"] += n
        if r["RSNINHOS"] not in BIRTHREL:
            p["ipNonBirth"] += 1
            p["ipNightsNonBirth"] += n
            if r["EMERROOM"] == 1:
                p["ipViaER"] += 1
                p["ipNightsViaER"] += n

    # ------------------------------------------------------------------ prices
    pos = lambda X: (lambda r: r[X] is not None and r[X] > 0)
    val = lambda X: (lambda r: r[X])
    popev = lambda r: r["pop"]

    def ob_dom(extra):
        return lambda r: popev(r) and nonff(r) and pos(OBX)(r) and extra(r)

    def op_dom(extra):
        return lambda r: popev(r) and nonff(r) and pos(OPX)(r) and extra(r)

    flags = ["LABTEST_M18", "SONOGRAM_M18", "XRAYS_M18", "MAMMOG_M18", "MRI_M18", "EKG_M18", "RCVVAC_M18"]

    def only(flag):
        return lambda r: r[flag] == 1 and all(r[f] != 1 for f in flags if f != flag)

    prices = {}

    def add(key, events, dom, X, definition, file_key, extra=None):
        res = by_region(events, dom, val(X), cfg, key)
        res["definition"] = definition
        res["paymentVariable"] = X
        res["file"] = file_key
        if extra:
            res.update(extra)
        prices[key] = res

    add("pcpSickVisitInPerson", ob,
        ob_dom(lambda r: r["SEEDOC_M18"] == 1 and r["DRSPLTY_M18"] in PCP and r["VSTCTGRY"] in PROB and inperson(r)),
        OBX, "Office-based visit, person saw a medical doctor (SEEDOC_M18=1) whose specialty (DRSPLTY_M18) is "
        "family practice(6), general practice(8), internal medicine(14), pediatrician(24), geriatrics(10) or "
        "osteopathy(21); visit category (VSTCTGRY) diagnosis/treatment(2), emergency(3) or follow-up(5); "
        "in person (TELEHEALTHFLAG=2).", "ob")
    add("pcpSickVisitInPersonChild0to17", ob,
        ob_dom(lambda r: r["SEEDOC_M18"] == 1 and r["DRSPLTY_M18"] in PCP and r["VSTCTGRY"] in PROB
               and inperson(r) and r["band"] in ("infant", "child")),
        OBX, "As pcpSickVisitInPerson, persons aged 0-17.", "ob")
    add("npPaSickVisitInPerson", ob,
        ob_dom(lambda r: r["SEEDOC_M18"] != 1 and r["MEDPTYPE_M18"] in NPPA and r["VSTCTGRY"] in PROB and inperson(r)),
        OBX, "Office-based visit with a nurse/nurse practitioner(8) or physician assistant(11) (MEDPTYPE_M18), "
        "no medical doctor seen; VSTCTGRY in (2,3,5); in person.", "ob")
    add("specialistVisitInPerson", ob,
        ob_dom(lambda r: r["SEEDOC_M18"] == 1 and r["DRSPLTY_M18"] in SPEC and r["VSTCTGRY"] in PROB and inperson(r)),
        OBX, "Office-based visit to a medical doctor whose DRSPLTY_M18 is a non-primary-care specialty "
        "(codes %s; excludes psychiatry 28, anesthesiology 2, hospital residence 13, pathology 23, radiology 30, "
        "'other' 91 and don't know/refused); VSTCTGRY in (2,3,5); in person." % sorted(SPEC), "ob")
    ONCHEM = set(C.get("oncologyHematologySpecialties", [12, 18]))
    add("specialistVisitInPersonExclOncHem", ob,
        ob_dom(lambda r: r["SEEDOC_M18"] == 1 and r["DRSPLTY_M18"] in SPEC and r["DRSPLTY_M18"] not in ONCHEM
               and r["VSTCTGRY"] in PROB and inperson(r)),
        OBX, "As specialistVisitInPerson, excluding oncology and hematology (DRSPLTY_M18 %s), whose visits include "
        "treatment and average about twice the other specialties." % sorted(ONCHEM), "ob")
    noserv = lambda r: r["LABTEST_M18"] == 95 and r["SURGPROC"] != 1
    add("pcpSickVisitInPersonNoServices", ob,
        ob_dom(lambda r: r["SEEDOC_M18"] == 1 and r["DRSPLTY_M18"] in PCP and r["VSTCTGRY"] in PROB and inperson(r)
               and noserv(r)), OBX,
        "As pcpSickVisitInPerson, restricted to visits where the respondent reported no services received "
        "(service flags = 95: no lab, x-ray, sonogram, mammogram, MRI/CT, EKG or vaccination) and no surgical "
        "procedure (SURGPROC != 1). 'Plain' visit.", "ob")
    add("specialistVisitInPersonNoServices", ob,
        ob_dom(lambda r: r["SEEDOC_M18"] == 1 and r["DRSPLTY_M18"] in SPEC and r["VSTCTGRY"] in PROB and inperson(r)
               and noserv(r)), OBX,
        "As specialistVisitInPerson, restricted to visits with no services received (flags = 95) and no surgical "
        "procedure. 'Plain' specialist visit.", "ob")
    add("telehealthVisitAll", ob, ob_dom(tele), OBX,
        "Office-based event flagged TELEHEALTHFLAG=1 (phone, video or other), any provider, any visit category.", "ob")
    add("telehealthVisitPcpProblem", ob,
        ob_dom(lambda r: tele(r) and r["SEEDOC_M18"] == 1 and r["DRSPLTY_M18"] in PCP and r["VSTCTGRY"] in PROB), OBX,
        "Telehealth office-based event with a PCP-type physician (DRSPLTY_M18 in 6,8,10,14,21,24), VSTCTGRY in (2,3,5).", "ob")
    add("telehealthVisitNonMentalHealth", ob, ob_dom(lambda r: tele(r) and r["VSTCTGRY"] != C["vstMentalHealth"]),
        OBX, "Telehealth office-based event, excluding VSTCTGRY=4 (psychotherapy/mental health counseling).", "ob")
    add("telehealthVisitPhysicianNonMentalHealth", ob,
        ob_dom(lambda r: tele(r) and r["SEEDOC_M18"] == 1 and r["VSTCTGRY"] != C["vstMentalHealth"]),
        OBX, "Telehealth office-based event with a medical doctor, excluding VSTCTGRY=4.", "ob")
    add("mentalHealthVisitOfficeAll", ob, ob_dom(lambda r: r["VSTCTGRY"] == C["vstMentalHealth"]), OBX,
        "Office-based event with VSTCTGRY=4 (psychotherapy/mental health counseling), any provider, in person or telehealth.", "ob")
    add("mentalHealthVisitOfficeInPerson", ob,
        ob_dom(lambda r: r["VSTCTGRY"] == C["vstMentalHealth"] and inperson(r)), OBX,
        "As mentalHealthVisitOfficeAll, in person only.", "ob")
    add("mentalHealthVisitOfficeTelehealth", ob,
        ob_dom(lambda r: r["VSTCTGRY"] == C["vstMentalHealth"] and tele(r)), OBX,
        "As mentalHealthVisitOfficeAll, telehealth only.", "ob")
    add("mentalHealthVisitPsychiatrist", ob,
        ob_dom(lambda r: r["SEEDOC_M18"] == 1 and r["DRSPLTY_M18"] == 28), OBX,
        "Office-based event with a psychiatrist (DRSPLTY_M18=28), any category/modality.", "ob")
    add("mentalHealthVisitNonPhysicianTherapist", ob,
        ob_dom(lambda r: r["SEEDOC_M18"] != 1 and r["MEDPTYPE_M18"] in (6, 13, 14)), OBX,
        "Office-based event with a mental health counselor/marriage-family therapist(6), psychologist(13) or "
        "social worker(14) (MEDPTYPE_M18), any modality.", "ob")
    add("physicalTherapyVisit", ob, ob_dom(lambda r: r["SEEDOC_M18"] != 1 and r["MEDPTYPE_M18"] == C["medpPT"]),
        OBX, "Office-based event with a physical/occupational therapist (MEDPTYPE_M18=10; PT and OT are one code).", "ob")
    add("chiropractorVisit", ob, ob_dom(lambda r: r["SEEDOC_M18"] != 1 and r["MEDPTYPE_M18"] == C["medpChiro"]),
        OBX, "Office-based event with a chiropractor (MEDPTYPE_M18=2).", "ob")
    add("acupuncturistVisit", ob, ob_dom(lambda r: r["SEEDOC_M18"] != 1 and r["MEDPTYPE_M18"] == C["medpAcupuncture"]),
        OBX, "Office-based event with an acupuncturist (MEDPTYPE_M18=1).", "ob")
    add("officeEmergencyInjuryVisitUrgentCareProxy", ob,
        ob_dom(lambda r: r["VSTCTGRY"] == C["vstEmergencyOffice"] and inperson(r)), OBX,
        "PROXY ONLY: office-based in-person event whose visit category is 'emergency (e.g., accident or injury)' "
        "(VSTCTGRY=3). MEPS has no urgent-care-centre setting; this is NOT an urgent care price.", "ob")
    add("officeVisitNoServicesInPerson", ob,
        ob_dom(lambda r: inperson(r) and r["SEEDOC_M18"] == 1 and r["LABTEST_M18"] == 95), OBX,
        "Baseline for the service flags: in-person office-based physician visit where the respondent reported "
        "no services received (service flags = 95).", "ob")
    for f, nm in [("LABTEST_M18", "Lab"), ("XRAYS_M18", "Xray"), ("SONOGRAM_M18", "Ultrasound"),
                  ("MRI_M18", "MriCt"), ("EKG_M18", "Ekg"), ("MAMMOG_M18", "Mammogram")]:
        add("officeVisitWith%s" % nm, ob, ob_dom(lambda r, f=f: r[f] == 1), OBX,
            "Office-based event where %s=1 ('this visit did P have ...'), whatever else happened at the visit. "
            "Payment is for the whole visit event." % f, "ob")
        add("officeVisitWith%sOnly" % nm, ob, ob_dom(only(f)), OBX,
            "Office-based event where %s=1 and no other service flag (lab, sonogram, x-ray, mammogram, MRI/CT, "
            "EKG, vaccination) = 1. Payment is for the whole visit event." % f, "ob")
        add("outpatientDeptWith%sOnly" % nm, op, op_dom(only(f)), OPX,
            "Hospital outpatient department event where %s=1 and no other service flag = 1; payment = facility + "
            "separately billing doctor (OPXP)." % f, "op")
    add("outpatientSurgery", op, op_dom(lambda r: r["SURGPROC"] == 1), OPX,
        "Hospital outpatient department event with SURGPROC=1 ('was surgical procedure performed'); payment = "
        "facility (OPFXP) + separately billing doctor (OPDXP). Ambulatory surgery proxy.", "op")
    add("officeSurgicalProcedure", ob, ob_dom(lambda r: r["SURGPROC"] == 1), OBX,
        "Office-based event with SURGPROC=1 (includes minor in-office procedures and, possibly, free-standing "
        "ambulatory surgery centres reported as office-based providers).", "ob")
    add("outpatientDeptVisitAll", op, op_dom(lambda r: True), OPX,
        "Any hospital outpatient department event (facility + doctor).", "op")
    erdom = lambda r: popev(r) and nonff(r) and pos(ERX)(r) and r["ERHEVIDX"] in ("-1", "")
    add("erVisitNotAdmitted", er, erdom, ERX,
        "Emergency room event NOT linked to an inpatient stay (ERHEVIDX=-1); payment ERXP = facility (ERFXP) "
        "+ separately billing doctor (ERDXP).", "er")
    ipdom = lambda extra: (lambda r: popev(r) and nonff(r) and pos(IPX)(r) and extra(r))
    add("inpatientStayAll", ip, ipdom(lambda r: True), IPX,
        "Hospital inpatient stay, payment IPXP = facility (IPFXP) + separately billing doctor (IPDXP). Facility "
        "payments of a linked preceding ER visit are included in IPFXP.", "ip")
    add("inpatientStayChildbirthMother", ip, ipdom(lambda r: r["RSNINHOS"] == C["rsnGiveBirthMother"]), IPX,
        "Inpatient stay with RSNINHOS=4 ('give birth to a baby', mother's record). Per the HC-%s documentation the "
        "newborn's routine expenditures are on the mother's record unless the baby was discharged after the "
        "mother." % cfg["files"]["ip"]["id"][1:], "ip")
    add("inpatientStayNonChildbirth", ip, ipdom(lambda r: r["RSNINHOS"] not in BIRTHREL), IPX,
        "Inpatient stay with RSNINHOS not in (4 give birth, 5 to be born, 6 pregnancy complications).", "ip")
    add("inpatientStayNonChildbirthViaER", ip,
        ipdom(lambda r: r["RSNINHOS"] not in BIRTHREL and r["EMERROOM"] == 1), IPX,
        "Non-childbirth inpatient stay that began with an emergency room visit (EMERROOM=1): 'unplanned' proxy.", "ip")
    # nights and per-night ratio
    nights = {}
    for key, extra in [("inpatientStayAll", lambda r: True),
                       ("inpatientStayChildbirthMother", lambda r: r["RSNINHOS"] == C["rsnGiveBirthMother"]),
                       ("inpatientStayNonChildbirth", lambda r: r["RSNINHOS"] not in BIRTHREL),
                       ("inpatientStayNonChildbirthViaER", lambda r: r["RSNINHOS"] not in BIRTHREL and r["EMERROOM"] == 1)]:
        d = ipdom(extra)
        nat = {
            "meanNightsPerStay": person_stat(ip, d, lambda r: r["NUMNIGHX"], nd=2),
            "paymentPerNight_ratioOfTotals": person_stat(ip, d, lambda r: r[IPX], lambda r: r["NUMNIGHX"], nd=0),
            "nightsDistribution": dict(zip(PNAMES, M.wquantiles([r["NUMNIGHX"] for r in ip if d(r)],
                                                                [r["w"] for r in ip if d(r)], PROBS))),
        }
        reg = {}
        for code, name in cfg["regions"].items():
            c = int(code)
            dd = lambda r, c=c, d=d: d(r) and r["region"] == c
            reg[name] = {
                "meanNightsPerStay": person_stat(ip, dd, lambda r: r["NUMNIGHX"], nd=2),
                "paymentPerNight_ratioOfTotals": person_stat(ip, dd, lambda r: r[IPX], lambda r: r["NUMNIGHX"], nd=0),
            }
        prices[key]["nights"] = {"national": nat, "byRegion": reg,
                                 "formula": "meanNightsPerStay = sum(w*NUMNIGHX)/sum(w); paymentPerNight = "
                                            "sum(w*IPXP)/sum(w*NUMNIGHX) over the same stays"}
    # prescriptions
    rxdom = lambda r: popev(r) and pos(RXX)(r) and r["DIABEQUIP"] != 1
    add("prescriptionFill", rx, rxdom, RXX,
        "Prescribed medicine record (one fill or refill), positive total payment, excluding diabetic "
        "equipment/supplies (DIABEQUIP=1).", "rx")
    # illustrative percentile bands of payment per fill (NOT formulary tiers)
    vals = [(r[RXX], r["w"]) for r in rx if rxdom(r)]
    vals.sort()
    tot = sum(w for _, w in vals)
    cuts = cfg.get("rxBands", [[0, 0.80], [0.80, 0.95], [0.95, 0.99], [0.99, 1.0]])
    bands_out = []
    for lo, hi in cuts:
        cum = 0.0
        sel_v, sel_w = [], []
        for v, w in vals:
            share_mid = (cum + w / 2) / tot
            cum += w
            if lo <= share_mid < hi or (hi == 1.0 and share_mid >= lo):
                sel_v.append(v)
                sel_w.append(w)
        sw = sum(sel_w)
        bands_out.append({
            "weightedShareOfFills": [lo, hi],
            "nFills": len(sel_v),
            "minPayment": M.rnd(min(sel_v), 2), "maxPayment": M.rnd(max(sel_v), 2),
            "meanPayment": M.rnd(sum(v * w for v, w in zip(sel_v, sel_w)) / sw, 2),
            "medianPayment": M.rnd(M.wquantiles(sel_v, sel_w, [0.5])[0], 2),
        })
    prices["prescriptionFill"]["percentileBands"] = {
        "note": "Fills ranked by total payment (weighted). Bands are cut at weighted cumulative shares of fills. "
                "These are ILLUSTRATIVE cut-points for app defaults, not formulary tiers: MEPS has no tier, "
                "brand/generic, or specialty flag.",
        "bands": bands_out}
    rx30 = lambda r: rxdom(r) and r["RXDAYSUP"] is not None and 1 <= r["RXDAYSUP"] <= 990
    prices["prescriptionPer30DaySupply"] = by_region(rx, rx30, lambda r: r[RXX] * 30.0 / r["RXDAYSUP"], cfg, "rx30")
    prices["prescriptionPer30DaySupply"].update({
        "definition": "Payment per fill rescaled to a 30-day supply: RXXP * 30 / RXDAYSUP, fills with RXDAYSUP "
                      "1-990 (excludes don't know, refused, 0 and 999 'as needed').",
        "paymentVariable": RXX + " * 30 / RXDAYSUP", "file": "rx"})

    # zero-payment shares for key categories (same definition, payments >= 0)
    zs = {}
    for key, events, X, extra in [
        ("pcpSickVisitInPerson", ob, OBX, lambda r: r["SEEDOC_M18"] == 1 and r["DRSPLTY_M18"] in PCP and r["VSTCTGRY"] in PROB and inperson(r)),
        ("specialistVisitInPerson", ob, OBX, lambda r: r["SEEDOC_M18"] == 1 and r["DRSPLTY_M18"] in SPEC and r["VSTCTGRY"] in PROB and inperson(r)),
        ("telehealthVisitAll", ob, OBX, tele),
        ("erVisitNotAdmitted", er, ERX, lambda r: r["ERHEVIDX"] in ("-1", "")),
        ("prescriptionFill", rx, RXX, lambda r: r["DIABEQUIP"] != 1),
    ]:
        base = lambda r, extra=extra: popev(r) and r.get("FFEEIDX", "-1") in ("-1", "") and extra(r)
        t = M.taylor_ratio(events, base, lambda r, X=X: 1.0 if (r[X] or 0) <= 0 else 0.0, lambda r: 1.0)
        zs[key] = {"zeroPaymentShare": M.rnd(t["estimate"], 4), "se": M.rnd(t["se"], 4), "nEvents": t["n_unweighted"]}
    prices["_zeroPaymentShares"] = zs

    # ------------------------------------------------------------- utilization
    P = persons
    util = {}
    bands = list(cfg["ageBands"].keys()) + ["allUnder65"]

    def pdom(band, region=None, extra=None, popkey="pop"):
        def f(r):
            if not r[popkey]:
                return False
            if band != "allUnder65" and r["band"] != band:
                return False
            if band == "allUnder65" and r["band"] is None:
                return False
            if region is not None and r["region"] != region:
                return False
            return extra(r) if extra else True
        return f

    any_ = lambda k: (lambda r: 1.0 if r[k] > 0 else 0.0)
    cnt = lambda k: (lambda r: r[k])
    metrics = {
        "officeVisitsAllProviders": (cnt("obtotv"), None, 1, "OBTOTV%s per person" % yy),
        "officeVisitsPhysician": (cnt("obdrv"), None, 1, "OBDRV%s per person" % yy),
        "shareAnyOfficeVisit": (any_("obtotv"), None, 1, "share with OBTOTV%s>0" % yy),
        "pcpSickVisitsInPerson": (cnt("pcpSickInPerson"), None, 1, "OB events: PCP-type physician, VSTCTGRY 2/3/5, in person"),
        "primaryCareSickVisitsInPerson": ((lambda r: r["pcpSickInPerson"] + r["npPaSickInPerson"]), None, 1, "OB events, in person, VSTCTGRY 2/3/5: PCP-type physician OR (no MD and NP/nurse or PA)"),
        "primaryCareSickVisitsAllModes": ((lambda r: r["pcpSickInPerson"] + r["npPaSickInPerson"] + r["pcpSickTele"] + r["npPaSickTele"]), None, 1, "as primaryCareSickVisitsInPerson plus the same visits by telehealth"),
        "pcpSickVisitsTelehealth": (cnt("pcpSickTele"), None, 1, "OB events: PCP-type physician, VSTCTGRY 2/3/5, telehealth"),
        "npPaSickVisitsInPerson": (cnt("npPaSickInPerson"), None, 1, "OB events: NP/nurse or PA, no MD, VSTCTGRY 2/3/5, in person"),
        "npPaSickVisitsTelehealth": (cnt("npPaSickTele"), None, 1, "OB events: NP/nurse or PA, no MD, VSTCTGRY 2/3/5, telehealth"),
        "physicianProblemVisitsInPersonAnySpecialty": (cnt("physProblemInPerson"), None, 1, "OB events: any MD, VSTCTGRY 2/3/5, in person"),
        "telehealthVisitsOBplusOP": (cnt("teleVisits"), None, 1, "OB+OP events with TELEHEALTHFLAG=1"),
        "erVisitsPer100": (cnt("ertot"), None, 100, "ERTOT%s per 100 persons" % yy),
        "erVisitsNotAdmittedPer100": (cnt("erNoAdmit"), None, 100, "ER events with ERHEVIDX=-1, per 100 persons"),
        "shareAnyERVisit": (any_("ertot"), None, 1, "share with ERTOT%s>0" % yy),
        "inpatientDischargesPer1000": (cnt("ipdis"), None, 1000, "IPDIS%s per 1,000 persons" % yy),
        "inpatientStaysAllPer1000_eventFile": (cnt("ipAll"), None, 1000, "IP event records per 1,000 persons"),
        "inpatientStaysNonChildbirthPer1000": (cnt("ipNonBirth"), None, 1000, "IP events RSNINHOS not 4/5/6, per 1,000"),
        "inpatientStaysChildbirthMotherPer1000": (cnt("ipBirthMother"), None, 1000, "IP events RSNINHOS=4, per 1,000"),
        "shareAnyInpatientStay": (any_("ipAll"), None, 1, "share with >=1 IP event"),
        "shareAnyNonChildbirthStay": (any_("ipNonBirth"), None, 1, "share with >=1 IP event RSNINHOS not 4/5/6"),
        "shareAnyNonChildbirthStayViaER": (any_("ipViaER"), None, 1, "share with >=1 non-childbirth IP event with EMERROOM=1"),
        "meanNightsPerDischarge_FYC": (cnt("ipngtd"), cnt("ipdis"), 1, "sum(w*IPNGTD%s)/sum(w*IPDIS%s)" % (yy, yy)),
        "meanNightsPerNonChildbirthStay": (cnt("ipNightsNonBirth"), cnt("ipNonBirth"), 1, "sum(w*nights)/sum(w*stays), IP events RSNINHOS not 4/5/6"),
        "meanNightsPerNonChildbirthStayViaER": (cnt("ipNightsViaER"), cnt("ipViaER"), 1, "same, EMERROOM=1"),
        "meanNightsPerChildbirthStay": (cnt("ipNightsBirthMother"), cnt("ipBirthMother"), 1, "same, RSNINHOS=4"),
        "outpatientDeptVisits": (cnt("optotv"), None, 1, "OPTOTV%s per person" % yy),
        "shareAnyOutpatientDeptSurgery": (any_("opSurg"), None, 1, "share with >=1 OP event SURGPROC=1"),
        "shareAnyOfficeSurgicalProcedure": (any_("obSurg"), None, 1, "share with >=1 OB event SURGPROC=1"),
        "shareAnySurgicalProcedureOBorOP": ((lambda r: 1.0 if (r["opSurg"] + r["obSurg"]) > 0 else 0.0), None, 1, "share with >=1 OB or OP event SURGPROC=1"),
        "prescriptionFillsPerPerson": (cnt("rxtot"), None, 1, "RXTOT%s per person" % yy),
        "shareAnyPrescriptionFill": (any_("rxtot"), None, 1, "share with RXTOT%s>0" % yy),
        "shareAnyMentalHealthVisit": (any_("mhVisits"), None, 1, "share with >=1 OB/OP event VSTCTGRY=4"),
        "mentalHealthVisitsPerPerson": (cnt("mhVisits"), None, 1, "OB/OP events VSTCTGRY=4 per person"),
        "mentalHealthVisitsPerUser": (cnt("mhVisits"), any_("mhVisits"), 1, "OB/OP VSTCTGRY=4 events per person with >=1"),
        "shareAnyPhysicalTherapy": (any_("ptVisits"), None, 1, "share with >=1 OB/OP event MEDPTYPE_M18=10"),
        "physicalTherapyVisitsPerUser": (cnt("ptVisits"), any_("ptVisits"), 1, "PT/OT events per user"),
        "shareAnyChiropractor": (any_("chiroVisits"), None, 1, "share with >=1 OB/OP event MEDPTYPE_M18=2"),
        "chiropractorVisitsPerUser": (cnt("chiroVisits"), any_("chiroVisits"), 1, "chiropractor events per user"),
        "officeEmergencyInjuryVisitsPer100_urgentCareProxy": (cnt("officeInjuryProxy"), None, 100, "OB events VSTCTGRY=3 per 100 (PROXY, not urgent care)"),
    }
    for band in bands:
        util[band] = {"national": {}, "byRegion": {}}
        for mk, (y, x, scale, formula) in metrics.items():
            util[band]["national"][mk] = person_stat(P, pdom(band), y, x or (lambda r: 1.0), scale)
            util[band]["national"][mk]["formula"] = formula
        for code, name in cfg["regions"].items():
            util[band]["byRegion"][name] = {}
            for mk, (y, x, scale, formula) in metrics.items():
                util[band]["byRegion"][name][mk] = person_stat(P, pdom(band, int(code)), y, x or (lambda r: 1.0), scale)
        util[band]["national"]["totalSpending"] = person_dist(P, pdom(band), cnt("totexp"))
        util[band]["national"]["outOfPocketSpending"] = person_dist(P, pdom(band), cnt("totslf"))
        for code, name in cfg["regions"].items():
            util[band]["byRegion"][name]["totalSpending"] = person_dist(P, pdom(band, int(code)), cnt("totexp"))
            util[band]["byRegion"][name]["outOfPocketSpending"] = person_dist(P, pdom(band, int(code)), cnt("totslf"))
    # infant under 1 sensitivity
    util["infantUnder1"] = {"national": {}}
    for mk in ("officeVisitsPhysician", "primaryCareSickVisitsInPerson", "pcpSickVisitsInPerson", "npPaSickVisitsInPerson", "erVisitsPer100",
               "erVisitsNotAdmittedPer100", "shareAnyInpatientStay", "shareAnyNonChildbirthStay", "prescriptionFillsPerPerson"):
        y, x, scale, formula = metrics[mk]
        util["infantUnder1"]["national"][mk] = person_stat(P, pdom("allUnder65", extra=lambda r: r["infant0"]), y, x or (lambda r: 1.0), scale)
    # full-year-private sensitivity
    util["sensitivityFullYearPrivate"] = {}
    for band in bands:
        util["sensitivityFullYearPrivate"][band] = {}
        for mk in ("primaryCareSickVisitsInPerson", "pcpSickVisitsInPerson", "npPaSickVisitsInPerson", "erVisitsPer100", "erVisitsNotAdmittedPer100",
                   "shareAnyNonChildbirthStay", "shareAnyOutpatientDeptSurgery", "prescriptionFillsPerPerson"):
            y, x, scale, formula = metrics[mk]
            util["sensitivityFullYearPrivate"][band][mk] = person_stat(P, pdom(band, popkey="fullYearPrivate"), y, x or (lambda r: 1.0), scale)
        util["sensitivityFullYearPrivate"][band]["totalSpending"] = person_dist(P, pdom(band, popkey="fullYearPrivate"), cnt("totexp"))

    # ------------------------------------------------------------- doctor-fee share
    # Share of an event's total payment that went to separately billing doctors (the event files
    # split every payment into a facility part, xxFXP, and a doctor part, xxDXP; xxXP = their sum).
    # share = sum(w * DXP) / sum(w * XP) over the domain (payment-weighted mean share, a ratio
    # estimate with Taylor SE), plus the weighted median and quartiles of the per-event share.
    # Same domains as the matching price measures (positive total payment, flat-fee legs excluded).
    def fee_share_summary(events, domain, value, cfg_, label, D=None, X=None):
        t = M.taylor_ratio(events, domain, lambda r: max(0.0, r[D] or 0.0), lambda r: r[X])
        vals, wts = [], []
        for r in events:
            if domain(r):
                vals.append(min(1.0, max(0.0, (r[D] or 0.0) / r[X])))
                wts.append(r["w"])
        q = M.wquantiles(vals, wts, [0.25, 0.5, 0.75])
        zero = sum(w for v, w in zip(vals, wts) if v <= 0) / sum(wts) if wts else None
        return {"share": M.rnd(t["estimate"], 4), "se": M.rnd(t["se"], 4), "rse": M.rnd(t["rse"], 3),
                "nEvents": t["n_unweighted"], "nPersons": len({r["DUPERSID"] for r in events if domain(r)}),
                "medianShare": M.rnd(q[1], 4), "p25Share": M.rnd(q[0], 4), "p75Share": M.rnd(q[2], 4),
                "shareOfEventsWithNoDoctorFee": M.rnd(zero, 4),
                "reliability": M.reliability(t["n_unweighted"], t["rse"])}

    def fee(events, dom, X, D, definition):
        summ = lambda ev, d, v, c, l: fee_share_summary(ev, d, v, c, l, D=D, X=X)
        res = by_region(events, dom, None, cfg, "fee", summarizer=summ)
        res["definition"] = definition
        res["variables"] = {"total": X, "doctor": D}
        return res

    ERD, IPD, OPD = "ERDXP%sX" % yy, "IPDXP%sX" % yy, "OPDXP%sX" % yy
    doctor_fee = {
        "erVisitNotAdmitted": fee(er, erdom, ERX, ERD, "Emergency room visits not ending in an admission (as the erVisitNotAdmitted price)."),
        "inpatientStayNonChildbirth": fee(ip, ipdom(lambda r: r["RSNINHOS"] not in BIRTHREL), IPX, IPD,
                                          "Hospital stays not related to childbirth or pregnancy (as the inpatientStayNonChildbirth price)."),
        "inpatientStayChildbirthMother": fee(ip, ipdom(lambda r: r["RSNINHOS"] == C["rsnGiveBirthMother"]), IPX, IPD,
                                             "Stays to give birth, mother's record (as the inpatientStayChildbirthMother price)."),
        "outpatientSurgery": fee(op, op_dom(lambda r: r["SURGPROC"] == 1), OPX, OPD,
                                 "Hospital outpatient department events with a surgical procedure (as the outpatientSurgery price)."),
        "outpatientDeptNonSurgery": fee(op, op_dom(lambda r: r["SURGPROC"] != 1), OPX, OPD,
                                        "Other hospital outpatient department events (no surgical procedure)."),
        "outpatientDeptAll": fee(op, op_dom(lambda r: True), OPX, OPD, "All hospital outpatient department events."),
    }

    popn = {}
    for band in bands:
        popn[band] = {"nPersons": sum(1 for r in P if pdom(band)(r)),
                      "weightedPersons": M.rnd(sum(r["w"] for r in P if pdom(band)(r))),
                      "nPersonsFullYearPrivate": sum(1 for r in P if pdom(band, popkey="fullYearPrivate")(r))}
    popn["infantUnder1"] = {"nPersons": sum(1 for r in P if r["pop"] and r["infant0"])}
    out = {"config": cfg, "population": popn, "prices": prices, "utilization": util, "doctorFeeShare": doctor_fee}
    with open(a.out, "w") as fh:
        json.dump(out, fh, indent=1)
    print("wrote", a.out)


if __name__ == "__main__":
    main()
