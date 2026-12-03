#!/usr/bin/env python3
"""LOCAL ONLY: measure how much pricing bin averages (the profile table) differs from pricing
each surveyed person's own events. Its output is never committed.

  python3 -I bin_bias_harness.py --config meps_config_2024.json \
      --data ../../../local/data/meps/2024/data --docs ../../../local/data/meps/2024/docs \
      --out-dir <a folder outside the repository, e.g. a scratch folder>

Reads the local MEPS files through build_profiles.load_people (person-level rows stay in memory)
and writes to --out-dir only (refuses a folder inside the repository unless it is under local/):
  bias.json        per age band and representation: mean out-of-pocket per plan, share of people
                   for whom each plan is cheapest, differences from the event-level truth, the same
                   with one category group removed at a time (attribution), and a family example.
  bias.txt         the same as a readable table.
  bills-sample.json, plans.json (with --dump-sample N): N people's events as engine bills and
                   the synthetic plans as PlanDoc documents, so a TypeScript script can price them
                   with lib/calculator.ts and check this file's Python pricing (local use only).

Representations priced (every person carries the representation of their own bin):
  event   each event its own bill (quantity 1, its own price, its own nights): the truth.
  person  the person's events summed per category (what a table with one person per bin gives).
  v1      the shipped shape: the bin's average events and dollars per category.
  v2*     the v2 shape (build_profiles.profile_v2) with the edge sets in V2_VARIANTS.

The pricing below mirrors lib/calculator.ts (evaluate + priceItems) for the cost-share kinds the
synthetic plans use; --dump-sample lets you check it against the TypeScript engine. Plans are
invented (no real employer or insurer).
"""
import argparse
import json
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_profiles as BP  # noqa: E402

REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", ".."))

# category -> (engine service, category group for attribution). Mirrors CATEGORY_RULES in
# lib/populationSim.ts (opOther uses the outpatient facility rule there).
SERVICE = {
    "preventive": "preventive", "prenatal": "preventive", "pcp": "pcp", "specialist": "specialist",
    "otherOffice": "specialist", "telehealth": "telehealth", "mentalHealth": "mentalHealth",
    "physicalTherapy": "physicalTherapy", "chiro": "chiroAcupuncture", "imaging": "imaging", "tests": "labXray",
    "er": "emergencyRoom", "inpatient": "inpatient", "delivery": "inpatient", "opSurgery": "outpatientSurgery",
    "opOther": "outpatientSurgery", "rxGenericLike": "rxGeneric", "rxBrandLike": "rxPreferred",
    "rxSpecialtyLike": "rxSpecialty",
}
for _c in BP.RX_CATS:
    SERVICE[BP.V2_LISTED[_c]] = SERVICE[_c]
GROUPS = {
    "rx": ["rxGenericLike", "rxBrandLike", "rxSpecialtyLike"],
    "officeVisits": ["pcp", "specialist", "otherOffice", "telehealth", "mentalHealth", "physicalTherapy", "chiro"],
    "er": ["er"], "inpatient": ["inpatient"], "delivery": ["delivery"],
    "opSurgery": ["opSurgery"], "opOther": ["opOther"], "imagingTests": ["imaging", "tests"],
}

# Synthetic plans (invented numbers). Annual premium and employer HSA are for the employee tier;
# the family example uses the *_fam figures.
PLANS = [
    {"id": "copay", "name": "Copay 500", "ded": 500, "dedFam": 1000, "oop": 3000, "oopFam": 6000, "acc": "embedded",
     "prem": 2600, "premFam": 7800, "hsa": 0, "hsaFam": 0,
     "services": {"pcp": ("copay", 25), "specialist": ("copay", 50), "telehealth": ("copay", 10),
                  "urgentCare": ("copay", 50), "mentalHealth": ("copay", 25), "physicalTherapy": ("copay", 40),
                  "chiroAcupuncture": ("copay", 30), "emergencyRoom": ("copay", 300),
                  "inpatient": ("perDayCopay", 250, 4), "outpatientSurgery": ("copay", 200),
                  "labXray": ("coinsurance", 0.2), "echo": ("copay", 100), "imaging": ("copay", 150),
                  "rxGeneric": ("copay", 10), "rxPreferred": ("copay", 40), "rxNonPreferred": ("copay", 70),
                  "rxSpecialty": ("specialty", 0.2, 250, False)}},
    {"id": "ppo", "name": "PPO 1500", "ded": 1500, "dedFam": 3000, "oop": 5000, "oopFam": 10000, "acc": "embedded",
     "prem": 1300, "premFam": 5200, "hsa": 0, "hsaFam": 0,
     "services": {"pcp": ("copay", 30), "specialist": ("copay", 60), "telehealth": ("copay", 15),
                  "urgentCare": ("copay", 60), "mentalHealth": ("copay", 30), "physicalTherapy": ("coinsurance", 0.2),
                  "chiroAcupuncture": ("copay", 40), "emergencyRoom": ("copayPlusCoinsurance", 250, 0.2),
                  "inpatient": ("coinsurance", 0.2), "outpatientSurgery": ("coinsurance", 0.2),
                  "labXray": ("coinsurance", 0.2), "echo": ("coinsurance", 0.2), "imaging": ("coinsurance", 0.2),
                  "rxGeneric": ("copay", 15), "rxPreferred": ("copay", 50), "rxNonPreferred": ("copay", 80),
                  "rxSpecialty": ("specialty", 0.25, 350, False)}},
    {"id": "hdhp", "name": "HDHP 3400", "ded": 3400, "dedFam": 6800, "oop": 6500, "oopFam": 13000, "acc": "aggregate",
     "prem": 520, "premFam": 2600, "hsa": 750, "hsaFam": 1500,
     "services": {k: ("coinsurance", 0.2) for k in ("pcp", "specialist", "telehealth", "urgentCare", "mentalHealth",
                                                     "physicalTherapy", "chiroAcupuncture", "emergencyRoom", "inpatient",
                                                     "outpatientSurgery", "labXray", "echo", "imaging", "rxGeneric",
                                                     "rxPreferred", "rxNonPreferred")}},
]
PLANS[2]["services"]["rxSpecialty"] = ("specialty", 0.2, 400, True)

PRESENCE_DRAWS = 400  # Monte Carlo draws per bin for the presence variants

# v2 edge-set variants tried (keyword arguments of build_profiles.profile_v2).
V2_VARIANTS = {
    "v2": {},
    "v2-fine": {"visit_edges": [10, 20, 35, 50, 75, 100, 150, 250, 400, 700, 1500, 3000],
                "rx_low": [3, 6, 9, 12, 15, 20, 25, 35, 50], "rx_mid": [150, 300, 600], "rx_high": [2500, 5000, 10000],
                "stay": [1, 2, 3, 4, 5, 6, 9, 13], "min_people": 1},
    "v2-coarse": {"visit_edges": [50, 200, 1000], "rx_low": [10, 25], "rx_mid": [], "rx_high": [],
                  "stay": [2, 4, 7]},
    "v2-zeroOnly": {"visit_edges": [], "rx_low": [], "rx_mid": [], "rx_high": [], "stay": []},
    "v2-noListed": {},
    "v2-fine3": {"visit_edges": [10, 20, 35, 50, 75, 100, 150, 250, 400, 700, 1500, 3000],
                 "rx_low": [3, 6, 9, 12, 15, 20, 25, 35, 50], "rx_mid": [150, 300, 600], "rx_high": [2500, 5000, 10000],
                 "stay": [1, 2, 3, 4, 5, 6, 9, 13], "min_people": 3},
    "v2-mp2": {"min_people": 2},  # as v2 but listed fills folded back (to see the split's size cost)
}


# ------------------------------------------------------------------ pricing (mirrors lib/calculator.ts)
def evaluate(share, q, unit, days, ctx):
    """(fixed, deductibleSubject, afterDeductible) for one item."""
    allowed = q * unit
    k = share[0]
    if k == "free":
        return 0.0, 0.0, 0.0
    if k == "copay":
        return q * min(share[1], unit), 0.0, 0.0
    if k == "copayPlusCoinsurance":
        c = min(share[1], unit)
        return q * (c + share[2] * (unit - c)), 0.0, 0.0
    if k == "perDayCopay":
        per_stay = min(share[1] * min(days, share[2]), unit)
        return q * per_stay, 0.0, 0.0
    if k == "coinsurance":
        return 0.0, allowed, allowed * share[1]
    if k == "copayAfterDeductible":
        return 0.0, allowed, q * min(share[1], unit)
    if k == "specialty":
        per = min(unit * share[1], share[2])
        return (0.0, allowed, q * per) if share[3] else (q * per, 0.0, 0.0)
    raise ValueError(k)


def person_parts(plan, items):
    """Sum of one person's items: (fixed, subject, after). items: (service, q, unit, days)."""
    f = s = a = 0.0
    ctx = {}
    for service, q, unit, days in items:
        if q <= 0 and unit <= 0:
            continue
        q = max(0.001, q)
        share = ("free",) if service == "preventive" else plan["services"][service]
        x, y, z = evaluate(share, q, unit, days, ctx)
        f += x
        s += y
        a += z
    return f, s, a


def household_oop(plan, parts, family):
    ded = plan["dedFam"] if family else plan["ded"]
    oop = plan["oopFam"] if family else plan["oop"]
    aggregate = family and plan["acc"] == "aggregate"
    tot_s = sum(p[1] for p in parts)
    if aggregate:
        paid = min(tot_s, ded)
        dp = [paid * p[1] / tot_s if tot_s > 0 else 0.0 for p in parts]
    else:
        dp = [min(p[1], plan["ded"], max(0.0, plan["oop"] - p[0])) for p in parts]
        sm = sum(dp)
        if family and sm > ded:
            dp = [d * ded / sm for d in dp]
    tot = 0.0
    for (f, s, a), d in zip(parts, dp):
        before = d / s if s > 0 else 0.0
        unc = f + d + a * (1 - before)
        tot += unc if aggregate else min(unc, plan["oop"])
    return min(tot, oop)


def net(plan, oop, family):
    return (plan["premFam"] if family else plan["prem"]) + oop - (plan["hsaFam"] if family else plan["hsa"])


# ------------------------------------------------------------------ representations -> items
def items_event(p, drop=()):
    return [(SERVICE[c], 1.0, amt, max(1.0, nights)) for c, amt, nights, _ in p["ev"] if c not in drop]


def items_person(p, drop=()):
    out = []
    for c in BP.CATS:
        if c in drop:
            continue
        v = p["v"][c]
        if v["n"] <= 0 and v["amt"] <= 0:
            continue
        q = max(0.001, v["n"])
        out.append((SERVICE[c], q, v["amt"] / q, max(1.0, v.get("nights", 0.0) / q)))
    return out


def items_v1(members, drop=()):
    ww = sum(p["w"] for p in members)
    out = []
    for c in BP.CATS:
        if c in drop:
            continue
        n = sum(p["w"] * p["v"][c]["n"] for p in members) / ww
        amt = sum(p["w"] * p["v"][c]["amt"] for p in members) / ww
        if n == 0 and amt == 0:
            continue
        n, amt = round(n, 4), int(round(amt))  # as written to the table
        q = max(0.001, n)
        nights = sum(p["w"] * p["v"][c].get("nights", 0.0) for p in members) / ww
        out.append((SERVICE[c], q, amt / q, max(1.0, round(nights, 3) / q)))
    return out


def items_v2(members, cut80, cut95, opts, drop=(), fold_listed=False):
    opts = dict(opts)
    mp = opts.pop("min_people", None)
    _, vec = BP.profile_v2(members, cut80, cut95, min_people=mp, split_listed=not fold_listed, **opts)
    out = []
    for c, items in vec.items():
        base = c[:-6] if c.endswith("Listed") else c
        if base in drop:
            continue
        for it in items:
            q = max(0.001, it[0])
            nights = it[2] if len(it) > 2 else 0.0
            out.append((SERVICE[c], q, it[1] / q, max(1.0, nights / q)))
    return out


def presence_profile(members, cut80, cut95, opts):
    """[(share, items)] for a bin under the presence variant of v2 (build_profiles.profile_v2)."""
    opts = dict(opts)
    mp = opts.pop("min_people", None)
    _, vec = BP.profile_v2(members, cut80, cut95, min_people=mp, presence=True, **opts)
    out = []
    for c, (share, items) in vec.items():
        its = []
        for it in items:
            q = max(0.001, it[0])
            nights = it[2] if len(it) > 2 else 0.0
            its.append((SERVICE[c], q, it[1] / q, max(1.0, nights / q)))
        out.append((share, its))
    return out


def presence_draw(prof, rng):
    """One simulated year from a bin: each category present with its share, independently."""
    items = []
    for share, its in prof:
        if share >= 1 or rng.random() < share:
            items.extend(its)
    return items


def strip(p, drop):
    """A shallow copy of a person without the dropped categories (for v1/v2 recomputation)."""
    if not drop:
        return p
    q = dict(p)
    q["ev"] = [e for e in p["ev"] if e[0] not in drop]
    q["v"] = {c: (p["v"][c] if c not in drop else {"n": 0.0, "amt": 0.0, "nights": 0.0}) for c in BP.CATS}
    return q


def band_members(persons, lo, hi):
    return [p for p in persons.values() if lo <= p["age"] <= hi]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    ap.add_argument("--data", required=True)
    ap.add_argument("--docs", required=True)
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--dump-sample", type=int, default=0)
    ap.add_argument("--family-draws", type=int, default=20000)
    ap.add_argument("--no-attribution", action="store_true")
    a = ap.parse_args()
    out = os.path.abspath(a.out_dir)
    if out.startswith(REPO + os.sep) and not out.startswith(os.path.join(REPO, "local") + os.sep):
        raise SystemExit("--out-dir must be outside the repository (or under local/): this output is never committed")
    os.makedirs(out, exist_ok=True)
    cfg = json.load(open(a.config))
    persons, info = BP.load_people(cfg, a.data, a.docs, keep_events=True)
    cut80, cut95 = info["cut80"], info["cut95"]

    # sanity: events add up to the category vectors
    for p in persons.values():
        for c in BP.CATS:
            s = sum(e[1] for e in p["ev"] if e[0] == c)
            if abs(s - p["v"][c]["amt"]) > 0.01:
                raise SystemExit("event sum mismatch %s" % c)

    # binnings: keyword arguments of build_profiles.bin_band
    binnings = {
        "base": {"mix_k": 1, "tail_groups": None},
        "mix3": {"mix_k": 3, "tail_groups": None},
        "tail3": {"mix_k": 1, "tail_groups": BP.V2_TAIL_GROUPS, "tail_from": 0.8},
        "tail3@50": {"mix_k": 1, "tail_groups": BP.V2_TAIL_GROUPS, "tail_from": 0.5},
        "tail3+mix3": {"mix_k": 3, "tail_groups": BP.V2_TAIL_GROUPS, "tail_from": 0.8},
        "tail3@50+mix3": {"mix_k": 3, "tail_groups": BP.V2_TAIL_GROUPS, "tail_from": 0.5},
        "tail3@50+mix2": {"mix_k": 2, "tail_groups": BP.V2_TAIL_GROUPS, "tail_from": 0.5},
        "mix6": {"mix_k": 6, "tail_groups": None},
        "mixMax": {"mix_k": 99, "tail_groups": None},
        "tail3@50+mixMax": {"mix_k": 99, "tail_groups": BP.V2_TAIL_GROUPS, "tail_from": 0.5},
    }
    # (name, binning, values shape); a shape ending in "+p" is the presence variant (Monte Carlo)
    reps = [("event", None, None), ("person", None, None), ("v1", "base", "v1"), ("v2", "base", "v2"),
            ("v2p", "base", "v2+p"), ("v2p-fine3", "base", "v2-fine3+p"), ("v2p-mp2", "base", "v2-mp2+p"),
            ("v2p-fine", "base", "v2-fine+p"), ("v2p+mix3", "mix3", "v2+p")]
    rep_names = [r[0] for r in reps]
    result = {"plans": [{k: v for k, v in pl.items() if k != "services"} for pl in PLANS], "bands": {}, "family": {}}
    lines = []
    members_by = {}   # (band, mix_k) -> rows' members
    bin_of = {}       # (mix_k, id(person)) -> (band, bin index)

    def binned_items(m, shape, drop=()):
        mm = [strip(p, drop) for p in m] if drop else m
        if shape == "v1":
            return items_v1(mm)
        return items_v2(mm, cut80, cut95, V2_VARIANTS[shape], fold_listed=(shape == "v2-noListed"))

    def summarize(per, W, plans=PLANS):
        oop = [0.0] * len(plans)
        win = [0.0] * len(plans)
        for w, parts in per:
            costs = []
            for i, pl in enumerate(plans):
                o = household_oop(pl, [parts[i]], False)
                oop[i] += w * o
                costs.append(net(pl, o, False))
            win[min(range(len(plans)), key=lambda i: costs[i])] += w
        return {"meanOOP": {pl["id"]: round(oop[i] / W, 2) for i, pl in enumerate(plans)},
                "shareCheapest": {pl["id"]: round(win[i] / W, 4) for i, pl in enumerate(plans)}}

    def price_band(key, ppl, plans=PLANS, only=None):
        W = sum(p["w"] for p in ppl)
        stats = {}
        for name, mk, shape in reps:
            if only and name not in only:
                continue
            per = []
            if mk is None:
                for p in ppl:
                    it = items_event(p) if name == "event" else items_person(p)
                    per.append((p["w"], [person_parts(pl, it) for pl in plans]))
            elif shape.endswith("+p"):
                rng = random.Random(11)
                for m in members_by[(key, mk)]:
                    prof = presence_profile(m, cut80, cut95, V2_VARIANTS[shape[:-2]])
                    wm = sum(p["w"] for p in m) / PRESENCE_DRAWS
                    for _ in range(PRESENCE_DRAWS):
                        it = presence_draw(prof, rng)
                        per.append((wm, [person_parts(pl, it) for pl in plans]))
            else:
                for m in members_by[(key, mk)]:
                    it = binned_items(m, shape)
                    per.append((sum(p["w"] for p in m), [person_parts(pl, it) for pl in plans]))
            stats[name] = summarize(per, W, plans)
        return stats

    def exact_group(key, ppl, cats, mk="base", shape="v1"):
        """v1 bins, except that one category group is each person's own (person-level) bills."""
        W = sum(p["w"] for p in ppl)
        per = []
        for m in members_by[(key, mk)]:
            base = binned_items(m, shape, drop=set(cats))
            for p in m:
                own = items_person(p, drop=set(BP.CATS) - set(cats))
                it = base + own
                per.append((p["w"], [person_parts(pl, it) for pl in PLANS]))
        return summarize(per, W)

    # mechanism plans: the PPO without its deductible, and without its out-of-pocket maximum
    ppo = PLANS[1]
    mech_plans = [dict(ppo, id="ppo", ded=1500, dedFam=3000),
                  dict(ppo, id="ppoNoDed", ded=0, dedFam=0),
                  dict(ppo, id="ppoNoOopMax", oop=1e12, oopFam=1e12),
                  dict(ppo, id="ppoNeither", ded=0, dedFam=0, oop=1e12, oopFam=1e12)]

    for lo, hi in [(b[1], b[2]) for b in BP.TARGET_BANDS]:
        key = "%d-%d" % (lo, hi)
        ppl = band_members(persons, lo, hi)
        for mk in sorted({r[1] for r in reps if r[1]}):
            lst = []
            BP.bin_band(key, ppl, quiet=True, members_out=lst, **binnings[mk])
            members_by[(key, mk)] = lst
            for k, m in enumerate(lst):
                if min(len(x) for x in [m]) < BP.MIN_BIN:
                    raise SystemExit("small bin")
                for p in m:
                    bin_of[(mk, id(p))] = (key, k)
        entry = {"people": len(ppl), "bins": {mk: len(members_by[(key, mk)]) for mk in binnings if (key, mk) in members_by},
                 "all": price_band(key, ppl), "exactGroup": {}, "mechanism": None}
        if not a.no_attribution:
            for g, cats in GROUPS.items():
                entry["exactGroup"][g] = exact_group(key, ppl, cats)
            entry["mechanism"] = price_band(key, ppl, plans=mech_plans, only=("event", "person", "v1", "v2", "v2p"))
        result["bands"][key] = entry
        print("band %s done" % key, flush=True)

    # family example: two adults 30-44, children 6-12 and 2-5, family tier; each person drawn at a
    # uniform position of their band's spending order; the binned versions use that person's bin.
    import bisect
    rng = random.Random(20240101)
    comp = ["30-44", "30-44", "6-12", "2-5"]
    order = {}
    for key in set(comp):
        lo, hi = map(int, key.split("-"))
        ppl = sorted(band_members(persons, lo, hi), key=BP.total)
        cum, acc = [], 0.0
        for p in ppl:
            acc += p["w"]
            cum.append(acc)
        order[key] = (ppl, [c / acc for c in cum])
    fam_reps = [r for r in reps if r[0] in ("event", "person", "v1", "v2", "v2+tail3@50+mix3", "v2p", "v2p-coarse", "v2p+mix3")]
    prof_cache = {}
    frng = random.Random(5)
    cache = {}

    def parts_for(rep, p, i):
        name, mk, shape = rep
        k = (name, id(p) if mk is None else bin_of[(mk, id(p))], i)
        if k not in cache:
            if mk is None:
                it = items_event(p) if name == "event" else items_person(p)
            else:
                band, b = bin_of[(mk, id(p))]
                it = binned_items(members_by[(band, mk)][b], shape)
            cache[k] = person_parts(PLANS[i], it)
        return cache[k]

    fam = {r[0]: {"oop": [0.0] * len(PLANS), "win": [0] * len(PLANS)} for r in fam_reps}
    for _ in range(a.family_draws):
        drawn = []
        for key in comp:
            ppl, cum = order[key]
            drawn.append(ppl[min(len(ppl) - 1, bisect.bisect_left(cum, rng.random()))])
        for rep in fam_reps:
            costs = []
            if rep[2] and rep[2].endswith("+p"):
                its = []
                for p in drawn:
                    kk = (rep[0], bin_of[(rep[1], id(p))])
                    if kk not in prof_cache:
                        band, b = kk[1]
                        prof_cache[kk] = presence_profile(members_by[(band, rep[1])][b], cut80, cut95, V2_VARIANTS[rep[2][:-2]])
                    its.append(presence_draw(prof_cache[kk], frng))
            for i, pl in enumerate(PLANS):
                if rep[2] and rep[2].endswith("+p"):
                    o = household_oop(pl, [person_parts(pl, it) for it in its], True)
                else:
                    o = household_oop(pl, [parts_for(rep, p, i) for p in drawn], True)
                fam[rep[0]]["oop"][i] += o
                costs.append(net(pl, o, True))
            fam[rep[0]]["win"][min(range(len(PLANS)), key=lambda i: costs[i])] += 1
    result["family"] = {"composition": comp, "draws": a.family_draws,
                        "reps": {r: {"meanOOP": {pl["id"]: round(fam[r]["oop"][i] / a.family_draws, 2) for i, pl in enumerate(PLANS)},
                                     "shareCheapest": {pl["id"]: round(fam[r]["win"][i] / a.family_draws, 4) for i, pl in enumerate(PLANS)}}
                                 for r in fam}}

    # readable table
    ids = [pl["id"] for pl in PLANS]

    def row(name, s, ids=ids, ref=None):
        txt = "%-14s %s | %s" % (name, " ".join("%8.0f" % s["meanOOP"][i] for i in ids),
                                 " ".join("%7.3f" % s["shareCheapest"][i] for i in ids))
        if ref:
            txt += " || bias %s | %s" % (" ".join("%+6.1f%%" % (100 * (s["meanOOP"][i] / ref["meanOOP"][i] - 1)) for i in ids),
                                         " ".join("%+6.3f" % (s["shareCheapest"][i] - ref["shareCheapest"][i]) for i in ids))
        return txt

    hdr = "%-14s %s | %s" % ("rep", " ".join("%8s" % ("oop." + i) for i in ids), " ".join("%7s" % ("win." + i) for i in ids))
    for key, e in result["bands"].items():
        lines.append("== band %s (%d people; bins %s)" % (key, e["people"], ", ".join("%s %d" % (k, v) for k, v in e["bins"].items())))
        lines.append(hdr)
        for name in rep_names:
            lines.append(row(name, e["all"][name], ref=e["all"]["event"]))
        if e["exactGroup"]:
            lines.append("  v1 with one category group priced from each person's own bills (bias vs event):")
            for g, st in e["exactGroup"].items():
                lines.append("  " + row("exact:" + g, st, ref=e["all"]["event"]))
        if e["mechanism"]:
            mids = [pl["id"] for pl in mech_plans]
            lines.append("  mechanism (PPO variants): " + " ".join(mids))
            for name, st in e["mechanism"].items():
                lines.append("  " + row(name, st, ids=mids, ref=e["mechanism"]["event"]))
    lines.append("== family %s, %d draws" % (",".join(comp), a.family_draws))
    lines.append(hdr)
    for r in fam:
        lines.append(row(r, result["family"]["reps"][r], ref=result["family"]["reps"]["event"]))
    with open(os.path.join(out, "bias.json"), "w") as fh:
        json.dump(result, fh, indent=1)
    with open(os.path.join(out, "bias.txt"), "w") as fh:
        fh.write("\n".join(lines) + "\n")
    print("\n".join(lines))

    if a.dump_sample:
        rng = random.Random(7)
        sample = rng.sample(list(persons.values()), a.dump_sample)
        bills = []
        for p in sample:
            bills.append({"event": [{"service": SERVICE[c], "quantity": 1, "allowedTotal": amt, "nights": nights}
                                    for c, amt, nights, _ in p["ev"]],
                          "v1": [{"service": s, "quantity": q, "allowedTotal": q * u, "nights": d * q}
                                 for s, q, u, d in items_v1(members_by[(bin_of[("base", id(p))][0], "base")][bin_of[("base", id(p))][1]])]})
        py = [{r: [household_oop(pl, [person_parts(pl, [(b["service"], b["quantity"], b["allowedTotal"] / max(0.001, b["quantity"]),
                                                       max(1.0, b["nights"] / max(0.001, b["quantity"]))) for b in x[r]])], False)
                   for pl in PLANS] for r in ("event", "v1")} for x in bills]
        with open(os.path.join(out, "bills-sample.json"), "w") as fh:
            json.dump({"people": bills, "python": py}, fh)
        with open(os.path.join(out, "plans.json"), "w") as fh:
            json.dump([plan_doc(pl) for pl in PLANS], fh, indent=1)
        print("wrote sample of %d people" % a.dump_sample)


def plan_doc(pl):
    def share(t):
        k = t[0]
        if k == "copay":
            return {"kind": "copay", "amount": t[1]}
        if k == "coinsurance":
            return {"kind": "coinsurance", "rate": t[1]}
        if k == "copayPlusCoinsurance":
            return {"kind": "copayPlusCoinsurance", "copay": t[1], "rate": t[2]}
        if k == "perDayCopay":
            return {"kind": "perDayCopay", "amount": t[1], "maxDays": t[2]}
        if k == "specialty":
            return {"kind": "specialty", "rate": t[1], "maxPerFill": t[2], "afterDeductible": t[3]}
        if k == "copayAfterDeductible":
            return {"kind": "copayAfterDeductible", "amount": t[1]}
        raise ValueError(k)
    tiers = ("employee", "employeeSpouse", "employeeChildren", "family")
    return {"id": pl["id"], "name": pl["name"], "type": "PPO", "hsaEligible": pl["id"] == "hdhp",
            "hasOutOfNetworkCoverage": False, "deductibleIndividual": pl["ded"], "deductibleFamily": pl["dedFam"],
            "oopMaxIndividual": pl["oop"], "oopMaxFamily": pl["oopFam"], "familyAccumulation": pl["acc"],
            "premiumPerPaycheck": {t: (pl["prem"] if t == "employee" else pl["premFam"]) / 26 for t in tiers},
            "employerHSA": {t: (pl["hsa"] if t == "employee" else pl["hsaFam"]) for t in tiers},
            "services": {k: share(v) for k, v in pl["services"].items()},
            "mailOrder": {k: share(pl["services"][k]) for k in ("rxGeneric", "rxPreferred", "rxNonPreferred")},
            "notes": []}


if __name__ == "__main__":
    main()
