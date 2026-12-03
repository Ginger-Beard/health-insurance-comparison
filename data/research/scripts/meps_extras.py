#!/usr/bin/env python3
"""LOCAL ANALYSES for proposed profile-table additions. Output is for review, never committed as is.

  python3 -I meps_extras.py --config meps_config_2024.json \
      --data ../../../local/data/meps/2024/data --docs ../../../local/data/meps/2024/docs \
      --out-dir <a folder outside the repository>

Reads the local MEPS public-use files (through build_profiles.load_people plus a few extra
columns) and writes extras.json / extras.txt to --out-dir (refused inside the repository unless
under local/). Every figure is an aggregate; each carries its unweighted n so the publication rules
(at least 60 events or persons and a relative standard error of at most 30% for an estimate; bins
of at least 11 people) can be checked before anything is copied into a shipped table.

  family      rank correlation of annual spending positions (percentile within the person's
              profile age band) between two covered adults of one family (any two adults 18-64,
              and spouse pairs), between an adult and a child (0-17), and between two children;
              Pearson correlation of the mid-rank percentiles (= Spearman within band), weighted by
              the mean of the two person weights, with a family-level bootstrap 95% interval; the
              matching Gaussian-copula parameter 2 sin(pi rho_s / 6). Also checks whether each
              band's bins, in the order written, are ordered by spending.
  preventiveRx shares of prescription fills and payments in the preventive-medicine groups of
              build_profiles.PREVENTIVE_RX_GROUPS (strict notice classes and the wider list), by
              cost band, nationally and per adult band x spending range.
  birthYear   the childbirth stay (mother), prenatal visits, the newborn's own stay and first-year
              office visits.
Care is described, never conditions.
"""
import argparse
import bisect
import json
import math
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_profiles as BP  # noqa: E402
import mepslib as M  # noqa: E402

REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", ".."))
MIN_N = 60
MAX_RSE = 0.30


def wmean(xs, ws):
    s = sum(ws)
    return sum(x * w for x, w in zip(xs, ws)) / s if s else None


def wcorr(x, y, w):
    mx, my = wmean(x, w), wmean(y, w)
    sxy = sum(wi * (a - mx) * (b - my) for a, b, wi in zip(x, y, w))
    sxx = sum(wi * (a - mx) ** 2 for a, wi in zip(x, w))
    syy = sum(wi * (b - my) ** 2 for b, wi in zip(y, w))
    return sxy / math.sqrt(sxx * syy) if sxx > 0 and syy > 0 else None


def rank_corr(x, y):
    """Unweighted Spearman (average ranks for ties)."""
    def ranks(v):
        order = sorted(range(len(v)), key=lambda i: v[i])
        r = [0.0] * len(v)
        i = 0
        while i < len(order):
            j = i
            while j + 1 < len(order) and v[order[j + 1]] == v[order[i]]:
                j += 1
            for k in range(i, j + 1):
                r[order[k]] = (i + j) / 2.0
            i = j + 1
        return r
    return wcorr(ranks(x), ranks(y), [1.0] * len(x))


def band_of(age):
    for key, lo, hi in BP.TARGET_BANDS:
        if lo <= age <= hi:
            return key
    return None


def passes(n, rse):
    return n is not None and n >= MIN_N and rse is not None and rse <= MAX_RSE


DESIGN = []  # one dummy record per person in the population, so every PSU counts (domain estimation)


def ratio(records, dom, y, x=lambda r: 1.0):
    recs = list(records) + DESIGN
    d = lambda r: not r.get("_design") and dom(r)
    t = M.taylor_ratio(recs, d, y, x, w="w", strat="VARSTR", psu="VARPSU")
    return {"estimate": t["estimate"], "se": t["se"], "rse": t["rse"], "n": t["n_unweighted"],
            "passes": passes(t["n_unweighted"], t["rse"])}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    ap.add_argument("--data", required=True)
    ap.add_argument("--docs", required=True)
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--boot", type=int, default=1000)
    ap.add_argument("--profiles", help="a profile table to check bin order on (default: the shipped one)")
    a = ap.parse_args()
    out = os.path.abspath(a.out_dir)
    if out.startswith(REPO + os.sep) and not out.startswith(os.path.join(REPO, "local") + os.sep):
        raise SystemExit("--out-dir must be outside the repository (or under local/)")
    os.makedirs(out, exist_ok=True)
    cfg = json.load(open(a.config))
    yy = cfg["yy"]
    persons, info = BP.load_people(cfg, a.data, a.docs, keep_events=True)
    cut80, cut95 = info["cut80"], info["cut95"]
    lines = []
    res = {}
    for pid, p in persons.items():
        p["pid"] = pid
        p["VARSTR"], p["VARPSU"] = p["varstr"], p["varpsu"]
        p["band"] = band_of(p["age"])
    DESIGN.extend({"_design": True, "w": p["w"], "VARSTR": p["varstr"], "VARPSU": p["varpsu"]} for p in persons.values())

    # ------------------------------------------------------------------ family correlation
    extra = {r["DUPERSID"]: r for r in BP.load(cfg, a.data, a.docs, "fyc", ["DUPERSID", "PID", "SPOUID" + yy, "DOBYY"])}
    by_band = {}
    for p in persons.values():
        by_band.setdefault(p["band"], []).append(p)
    for key, ppl in by_band.items():
        ppl.sort(key=BP.total)
        W = sum(p["w"] for p in ppl)
        i = 0
        cum = 0.0
        while i < len(ppl):  # mid-rank percentile, ties share their range
            j = i
            tw = ppl[i]["w"]
            while j + 1 < len(ppl) and BP.total(ppl[j + 1]) == BP.total(ppl[i]):
                j += 1
                tw += ppl[j]["w"]
            mid = (cum + tw / 2) / W
            for k in range(i, j + 1):
                ppl[k]["pct"] = mid
            cum += tw
            i = j + 1
    fams = {}
    for p in persons.values():
        fams.setdefault((p["duid"], p["famid"]), []).append(p)

    def pairs(kind):
        out_ = []
        for fk, mem in fams.items():
            ad = [p for p in mem if p["age"] >= 18]
            ch = [p for p in mem if p["age"] < 18]
            if kind == "adultAdult":
                pp = [(ad[i], ad[j]) for i in range(len(ad)) for j in range(i + 1, len(ad))]
            elif kind == "spouses":
                pp = []
                for x in ad:
                    sp = extra.get(x["pid"], {}).get("SPOUID" + yy)
                    if sp and sp > 0:
                        y = persons.get(x["duid"] + "%03d" % int(sp)) if isinstance(x["duid"], str) else persons.get("%d%03d" % (int(x["duid"]), int(sp)))
                        if y is not None and y["age"] >= 18 and x["pid"] < y["pid"]:
                            pp.append((x, y))
            elif kind == "adultChild":
                pp = [(x, y) for x in ad for y in ch]
            else:
                pp = [(ch[i], ch[j]) for i in range(len(ch)) for j in range(i + 1, len(ch))]
            for x, y in pp:
                out_.append((fk, x, y))
        return out_

    fam_res = {}
    rng = random.Random(20240101)
    for kind in ("adultAdult", "spouses", "adultChild", "childChild"):
        pr = pairs(kind)
        if not pr:
            fam_res[kind] = {"pairs": 0}
            continue
        x = [p[1]["pct"] for p in pr]
        y = [p[2]["pct"] for p in pr]
        w = [(p[1]["w"] + p[2]["w"]) / 2 for p in pr]
        rho = wcorr(x, y, w)
        rho_u = rank_corr([BP.total(p[1]) for p in pr], [BP.total(p[2]) for p in pr])
        rho_bandpct_u = wcorr(x, y, [1.0] * len(x))
        keys = sorted({p[0] for p in pr})
        idx = {}
        for i, p in enumerate(pr):
            idx.setdefault(p[0], []).append(i)
        boots = []
        for _ in range(a.boot):
            sel = [i for k in (keys[rng.randrange(len(keys))] for _ in keys) for i in idx[k]]
            boots.append(wcorr([x[i] for i in sel], [y[i] for i in sel], [w[i] for i in sel]))
        boots.sort()
        lo, hi = boots[int(0.025 * len(boots))], boots[int(0.975 * len(boots)) - 1]
        fam_res[kind] = {"pairs": len(pr), "families": len(keys), "persons": len({id(p[1]) for p in pr} | {id(p[2]) for p in pr}),
                         "spearmanBandPercentile": round(rho, 4), "ci95": [round(lo, 4), round(hi, 4)],
                         "unweightedBandPercentile": round(rho_bandpct_u, 4), "unweightedSpearmanRawSpending": round(rho_u, 4),
                         "copulaRho": round(2 * math.sin(math.pi * rho / 6), 4),
                         "copulaRhoCI": [round(2 * math.sin(math.pi * lo / 6), 4), round(2 * math.sin(math.pi * hi / 6), 4)]}
    res["family"] = fam_res
    lines.append("== C. within-family rank correlation of band spending percentiles")
    for k, v in fam_res.items():
        lines.append("  %-11s %s" % (k, json.dumps(v)))

    # bin order check on a profile table
    prof_path = a.profiles or os.path.join(REPO, "data", "profiles", "%s.json" % cfg["year"])
    table = json.load(open(prof_path))
    order = {}
    for key, bins in table["bands"].items():
        tot = [sum(v[1] for v in b["values"].values()) if isinstance(next(iter(b["values"].values()), [0, 0])[0], (int, float)) else None for b in bins]
        mids = [(b["pLo"] + b["pHi"]) / 2 for b in bins]
        listed_mono = all(tot[i] is None or tot[i + 1] is None or tot[i] <= tot[i + 1] + 1 for i in range(len(bins) - 1))
        plo_mono = all(bins[i]["pLo"] <= bins[i + 1]["pLo"] for i in range(len(bins) - 1))
        first_stay = next((i for i, b in enumerate(bins) if b.get("hospitalStay") is True), None)
        order[key] = {"bins": len(bins), "listedOrderMonotoneInMeanSpending": listed_mono, "listedOrderMonotoneInPLo": plo_mono,
                      "firstStayBinIndex": first_stay,
                      "sortedByMidpointMonotoneInSpending": all(
                          t1 is None or t2 is None or t1 <= t2 * 1.5 + 50
                          for (_, t1), (_, t2) in zip(sorted(zip(mids, tot))[:-1], sorted(zip(mids, tot))[1:]))}
    res["binOrder"] = {"table": os.path.relpath(prof_path, REPO) if prof_path.startswith(REPO) else "scratch table", "bands": order}
    lines.append("== bin order (%s)" % res["binOrder"]["table"])
    for k, v in order.items():
        lines.append("  %-6s %s" % (k, json.dumps(v)))

    # ------------------------------------------------------------------ preventive medicines
    def cost_band(amt):
        return "low" if amt <= cut80 else ("middle" if amt <= cut95 else "high")
    cells = {}

    def add_cell(k, amt, w, grp, pid):
        c = cells.setdefault(k, {"fills": 0.0, "dollars": 0.0, "n": 0, "people": set(),
                                 "strictFills": 0.0, "strictDollars": 0.0, "wideFills": 0.0, "wideDollars": 0.0,
                                 "acaFills": 0.0, "acaDollars": 0.0, "groups": {}})
        c["fills"] += w
        c["dollars"] += w * amt
        c["n"] += 1
        c["people"].add(pid)
        if grp is not None:
            if grp.startswith("aca:"):
                c["acaFills"] += w
                c["acaDollars"] += w * amt
            else:
                c["wideFills"] += w
                c["wideDollars"] += w * amt
                g = c["groups"].setdefault(grp, [0.0, 0.0, 0])
                g[0] += w
                g[1] += w * amt
                g[2] += 1
    # strict membership needs the codes again: re-read the fills with their class codes
    rxv = ["DUPERSID", "RXXP%sX" % yy] + BP.TC_VARS
    for r in BP.load(cfg, a.data, a.docs, "rx", rxv):
        p = persons.get(r["DUPERSID"])
        if p is None:
            continue
        amt = max(0.0, r["RXXP%sX" % yy] or 0.0)
        grp = BP.preventive_group(r)
        strict = BP.preventive_group(r, strict=True)
        rngk = "0-50" if p["pct"] < 0.5 else "50-80" if p["pct"] < 0.8 else "80-95" if p["pct"] < 0.95 else "95-100"
        for k in (("all", cost_band(amt)), ("all", "any"), (p["band"], rngk, cost_band(amt)), (p["band"], rngk, "any")):
            add_cell(k, amt, p["w"], grp, r["DUPERSID"])
            if strict is not None and not strict.startswith("aca:"):
                c = cells[k]
                c["strictFills"] += p["w"]
                c["strictDollars"] += p["w"] * amt
    prev = {}
    for k, c in cells.items():
        key = "|".join(k)
        ok = c["n"] >= MIN_N and len(c["people"]) >= 11
        prev[key] = {"fillsN": c["n"], "people": len(c["people"]), "publishable": ok}
        if ok:
            prev[key].update({
                "strictShareFills": round(c["strictFills"] / c["fills"], 4), "strictShareDollars": round(c["strictDollars"] / c["dollars"], 4) if c["dollars"] else None,
                "wideShareFills": round(c["wideFills"] / c["fills"], 4), "wideShareDollars": round(c["wideDollars"] / c["dollars"], 4) if c["dollars"] else None,
                "acaShareFills": round(c["acaFills"] / c["fills"], 4), "acaShareDollars": round(c["acaDollars"] / c["dollars"], 4) if c["dollars"] else None})
            if k[0] == "all":
                prev[key]["groups"] = {g: {"shareFills": round(v[0] / c["fills"], 4), "shareDollars": round(v[1] / c["dollars"], 4) if c["dollars"] else None,
                                           "fillsN": v[2], "meanPayment": round(v[1] / v[0], 2)} for g, v in sorted(c["groups"].items())}
    res["preventiveRx"] = {"cut80": cut80, "cut95": cut95, "cells": prev,
                           "groups": {g: {"label": v[0], "strictCodes": sorted(v[1]), "widerCodes": sorted(v[2])} for g, v in BP.PREVENTIVE_RX_GROUPS.items()},
                           "acaGroups": {g: {"label": v[0], "codes": sorted(v[1])} for g, v in BP.ACA_RX_GROUPS.items()}}
    lines.append("== D. preventive medicines (shares of fills / dollars)")
    for key in sorted(prev):
        v = prev[key]
        if not v["publishable"]:
            lines.append("  %-28s n=%d people=%d SUPPRESSED" % (key, v["fillsN"], v["people"]))
            continue
        lines.append("  %-28s n=%5d strict %.3f/%.3f wide %.3f/%.3f aca %.3f/%.3f" % (
            key, v["fillsN"], v["strictShareFills"], v["strictShareDollars"] or 0, v["wideShareFills"], v["wideShareDollars"] or 0,
            v["acaShareFills"], v["acaShareDollars"] or 0))
        for g, gv in (v.get("groups") or {}).items():
            lines.append("      %-16s fills %.3f dollars %.3f n=%d mean $%.0f" % (g, gv["shareFills"], gv["shareDollars"] or 0, gv["fillsN"], gv["meanPayment"]))

    # ------------------------------------------------------------------ birth year
    C = cfg["codes"]
    ipv = ["DUPERSID", "EVNTIDX", "FFEEIDX", "RSNINHOS", "NUMNIGHX", "IPBEGMM", "IPXP%sX" % yy, "IPFXP%sX" % yy, "IPDXP%sX" % yy]
    stays = [dict(r, w=persons[r["DUPERSID"]]["w"], VARSTR=persons[r["DUPERSID"]]["varstr"], VARPSU=persons[r["DUPERSID"]]["varpsu"])
             for r in BP.load(cfg, a.data, a.docs, "ip", ipv) if r["DUPERSID"] in persons]
    IPX = "IPXP%sX" % yy
    nonff = lambda r: r["FFEEIDX"] in ("-1", "")
    births = [r for r in stays if r["RSNINHOS"] == C["rsnGiveBirthMother"]]
    mothers = {r["DUPERSID"]: r for r in births}
    born = [r for r in stays if r["RSNINHOS"] == 5]
    E = {}
    dom_b = lambda r: r["RSNINHOS"] == C["rsnGiveBirthMother"] and nonff(r) and (r[IPX] or 0) > 0
    E["deliveryStayPayment"] = ratio(stays, dom_b, lambda r: r[IPX])
    E["deliveryStayNights"] = ratio(stays, dom_b, lambda r: r["NUMNIGHX"] or 0)
    vals = [(r["NUMNIGHX"] or 0, r["w"]) for r in stays if dom_b(r)]
    E["deliveryStayNights"]["median"] = M.wquantiles([v for v, _ in vals], [w for _, w in vals], [0.5])[0]
    E["mothers"] = {"n": len(mothers), "ages": [min(persons[m]["age"] for m in mothers), max(persons[m]["age"] for m in mothers)] if mothers else None,
                    "possibleProfileBins": len(mothers) // BP.MIN_BIN}
    # prenatal visits (VSTCTGRY 8) of mothers, by delivery month
    vv = ["DUPERSID", "EVNTIDX", "FFEEIDX", "VSTCTGRY"]
    prenatal = []
    for key, X in (("ob", "OBXP%sX" % yy), ("op", "OPXP%sX" % yy)):
        for r in BP.load(cfg, a.data, a.docs, key, vv + [X]):
            if r["VSTCTGRY"] == 8 and r["DUPERSID"] in persons:
                p = persons[r["DUPERSID"]]
                prenatal.append(dict(r, amt=r[X] or 0.0, w=p["w"], VARSTR=p["varstr"], VARPSU=p["varpsu"], file=key))
    cnt = {}
    for r in prenatal:
        cnt[r["DUPERSID"]] = cnt.get(r["DUPERSID"], 0) + 1
    mrecs = [dict(persons[m], n_pre=cnt.get(m, 0), month=mothers[m]["IPBEGMM"]) for m in mothers]
    E["prenatalVisitsPerMother"] = ratio(mrecs, lambda r: True, lambda r: r["n_pre"])
    E["prenatalVisitsPerMotherDeliveringJulDec"] = ratio(mrecs, lambda r: (r["month"] or 0) >= 7, lambda r: r["n_pre"])
    E["prenatalVisitsPerMotherDeliveringJanJun"] = ratio(mrecs, lambda r: 0 < (r["month"] or 0) < 7, lambda r: r["n_pre"])
    dom_pv = lambda r: nonff(r) and r["amt"] > 0
    E["prenatalVisitPayment"] = ratio(prenatal, dom_pv, lambda r: r["amt"])
    pv = [(r["amt"], r["w"]) for r in prenatal if dom_pv(r)]
    E["prenatalVisitPayment"]["median"] = M.wquantiles([v for v, _ in pv], [w for _, w in pv], [0.5])[0]
    E["prenatalVisitShareFlatFeeOrUnpaid"] = round(sum(r["w"] for r in prenatal if not dom_pv(r)) / sum(r["w"] for r in prenatal), 4) if prenatal else None
    E["prenatalVisitsAllPeople"] = {"events": len(prenatal), "people": len(cnt)}
    # mothers' whole year
    mt = [(BP.total(persons[m]), persons[m]["w"]) for m in mothers]
    E["motherYearTotal"] = ratio([persons[m] for m in mothers], lambda r: True, lambda r: BP.total(r))
    E["motherYearTotal"]["median"] = M.wquantiles([v for v, _ in mt], [w for _, w in mt], [0.5])[0] if mt else None
    # newborns: age 0 at the end of the year
    infants = [p for p in persons.values() if p["age"] == 0]
    for p in infants:
        p["dobyy"] = extra.get(p["pid"], {}).get("DOBYY")
        p["ownStay"] = any(r["DUPERSID"] == p["pid"] for r in born)
    E["infantsAge0"] = {"n": len(infants), "bornThisYear": sum(1 for p in infants if p["dobyy"] == int(cfg["year"])),
                        "possibleProfileBins": len(infants) // BP.MIN_BIN}
    E["shareAge0WithOwnBirthStay"] = ratio(infants, lambda r: True, lambda r: 1.0 if r["ownStay"] else 0.0)
    dom_n = lambda r: r["RSNINHOS"] == 5 and nonff(r) and (r[IPX] or 0) > 0
    E["newbornStayPayment"] = ratio(stays, dom_n, lambda r: r[IPX])
    E["newbornStayNights"] = ratio(stays, dom_n, lambda r: r["NUMNIGHX"] or 0)
    nb = [(r[IPX], r["w"]) for r in stays if dom_n(r)]
    nn = [(r["NUMNIGHX"] or 0, r["w"]) for r in stays if dom_n(r)]
    if nb:
        E["newbornStayPayment"]["median"], E["newbornStayPayment"]["p75"] = M.wquantiles([v for v, _ in nb], [w for _, w in nb], [0.5, 0.75])
        E["newbornStayNights"]["median"], E["newbornStayNights"]["p75"] = M.wquantiles([v for v, _ in nn], [w for _, w in nn], [0.5, 0.75])
    E["newbornStayRecords"] = {"all": len(born), "paidNonFlatFee": len(nb)}
    # first-year office visits of age-0 children
    for p in infants:
        p["wellVisits"] = sum(1 for e in p["ev"] if e[0] == "preventive")
        p["sickVisits"] = sum(1 for e in p["ev"] if e[0] in ("pcp", "specialist", "otherOffice", "telehealth"))
        p["allVisits"] = p["wellVisits"] + p["sickVisits"]
    for nm, dom in (("allAge0", lambda r: True), ("bornJanJun", lambda r: r["dobmm"] is not None and 0 < r["dobmm"] <= 6)):
        E["infantVisits_" + nm] = {k: ratio(infants, dom, lambda r, k=k: r[k]) for k in ("wellVisits", "sickVisits", "allVisits")}
        E["infantYearTotal_" + nm] = ratio(infants, dom, lambda r: BP.total(r))
    # well-child visit payment, age 0 (office, positive payment)
    wells = []
    for p in infants:
        for e in p["ev"]:
            if e[0] == "preventive" and e[1] > 0:
                wells.append({"amt": e[1], "w": p["w"], "VARSTR": p["varstr"], "VARPSU": p["varpsu"], "DUPERSID": p["pid"]})
    E["infantWellVisitPayment"] = ratio(wells, lambda r: True, lambda r: r["amt"])
    res["birthYear"] = E

    def fmt(v):
        if isinstance(v, dict) and "estimate" in v:
            return "%s (n=%s, RSE=%s, %s)%s" % (None if v["estimate"] is None else round(v["estimate"], 2), v["n"],
                                               None if v["rse"] is None else round(v["rse"], 3), "passes" if v["passes"] else "FAILS",
                                               "" if "median" not in v else " median %s" % v["median"])
        return json.dumps(v)
    lines.append("== E. birth year")
    for k, v in E.items():
        if isinstance(v, dict) and all(isinstance(x, dict) and "estimate" in x for x in v.values()):
            for kk, vv2 in v.items():
                lines.append("  %-40s %s" % (k + "." + kk, fmt(vv2)))
        else:
            lines.append("  %-40s %s" % (k, fmt(v)))
    with open(os.path.join(out, "extras.json"), "w") as fh:
        json.dump(res, fh, indent=1, default=str)
    with open(os.path.join(out, "extras.txt"), "w") as fh:
        fh.write("\n".join(lines) + "\n")
    print("\n".join(lines))


if __name__ == "__main__":
    main()
