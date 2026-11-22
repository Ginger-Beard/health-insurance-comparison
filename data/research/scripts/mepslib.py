"""Standard-library helpers for reading MEPS ASCII public use files and computing
weighted statistics. No pandas/numpy: this machine did not have them, and the
fixed-width ASCII release plus the published SAS INPUT statements are enough.

Column positions are NEVER hard-coded: they are parsed from the SAS programming
statements file (hNNNsu.txt) that AHRQ publishes next to each ASCII data file.
"""
import math
import re

# ---------------------------------------------------------------------------
# Layout + reader
# ---------------------------------------------------------------------------

_INPUT_LINE = re.compile(r"@(\d+)\s+([A-Z0-9_]+)\s+(\$?)(\d+)\.(\d+)?")


def parse_sas_layout(su_path):
    """Return {name: (start0, width, decimals, is_char)} from a MEPS SAS user file.

    Reads the 'INPUT @1 ...;' block of Section D. Positions are 1-based in the
    file; returned start is 0-based for slicing.
    """
    text = open(su_path, encoding="latin-1").read()
    m = re.search(r"INPUT\s+(@1\s.*?);", text, re.S)
    if not m:
        raise ValueError("no INPUT block in %s" % su_path)
    layout = {}
    for start, name, dollar, width, dec in _INPUT_LINE.findall(m.group(1)):
        layout[name] = (int(start) - 1, int(width), int(dec or 0), dollar == "$")
    if not layout:
        raise ValueError("empty INPUT block in %s" % su_path)
    return layout


def read_fixed(dat_path, layout, names, keep=None):
    """Yield dicts with the requested variables from a fixed-width ASCII file.

    SAS w.d informat semantics: if the field contains an explicit decimal point
    it is used as written; otherwise d implied decimals are applied.
    `keep` is an optional predicate on the parsed row.
    """
    missing = [n for n in names if n not in layout]
    if missing:
        raise KeyError("variables not in layout (check the codebook): %s" % missing)
    spec = [(n,) + layout[n] for n in names]
    with open(dat_path, encoding="latin-1") as fh:
        for line in fh:
            row = {}
            for n, s, w, d, is_char in spec:
                raw = line[s:s + w].strip()
                if is_char:
                    row[n] = raw
                elif raw == "" or raw == ".":
                    row[n] = None
                elif "." in raw or d == 0:
                    row[n] = float(raw)
                else:
                    row[n] = float(raw) / (10 ** d)
            if keep is None or keep(row):
                yield row


# ---------------------------------------------------------------------------
# Weighted statistics
# ---------------------------------------------------------------------------

def wquantiles(values, weights, probs):
    """Weighted quantiles (inverse of the weighted empirical CDF, no interpolation).

    q(p) = smallest x such that the cumulative weight share of values <= x is >= p.
    """
    pairs = sorted((v, w) for v, w in zip(values, weights) if w > 0)
    if not pairs:
        return [None for _ in probs]
    total = sum(w for _, w in pairs)
    out = []
    for p in probs:
        target = p * total
        cum = 0.0
        q = pairs[-1][0]
        for v, w in pairs:
            cum += w
            if cum >= target - 1e-9 * total:
                q = v
                break
        out.append(q)
    return out


def taylor_ratio(records, domain, y, x, w="w", strat="VARSTR", psu="VARPSU"):
    """Taylor-series linearized estimate of R = sum(w*y) / sum(w*x) over a domain.

    records: iterable of dicts carrying the weight, VARSTR, VARPSU (ALL records
    of the file, so that strata/PSUs outside the domain still count: domain
    estimation as recommended in the MEPS variance documentation).
    domain(r) -> bool; y(r), x(r) -> float.
    Variance: with-replacement PSU approximation,
      z_i = w_i * d_i * (y_i - R x_i) / X,
      V = sum_h n_h/(n_h-1) * sum_j (z_hj - zbar_h)^2.
    Returns dict(estimate, se, rse, n_unweighted, sum_w).
    """
    recs = list(records)
    Y = X = 0.0
    n = 0
    for r in recs:
        if domain(r):
            Y += r[w] * y(r)
            X += r[w] * x(r)
            n += 1
    if X == 0:
        return {"estimate": None, "se": None, "rse": None, "n_unweighted": n, "sum_w": X}
    R = Y / X
    totals = {}
    for r in recs:
        key = (r[strat], r[psu])
        z = 0.0
        if domain(r):
            z = r[w] * (y(r) - R * x(r)) / X
        totals[key] = totals.get(key, 0.0) + z
    by_h = {}
    for (h, _), z in totals.items():
        by_h.setdefault(h, []).append(z)
    var = 0.0
    for zs in by_h.values():
        nh = len(zs)
        if nh < 2:
            continue  # singleton PSU stratum contributes nothing (documented limitation)
        zbar = sum(zs) / nh
        var += nh / (nh - 1) * sum((z - zbar) ** 2 for z in zs)
    se = math.sqrt(var)
    return {
        "estimate": R,
        "se": se,
        "rse": (se / abs(R)) if R else None,
        "n_unweighted": n,
        "sum_w": X,
    }


def reliability(n_events, rse, min_n=60, max_rse=0.30):
    flags = []
    if n_events is None or n_events < min_n:
        flags.append("n<%d" % min_n)
    if rse is not None and rse > max_rse:
        flags.append("RSE>%d%%" % int(max_rse * 100))
    return "reliable" if not flags else "UNRELIABLE (" + ", ".join(flags) + ")"


def rnd(v, nd=0):
    if v is None:
        return None
    r = round(v, nd)
    return int(r) if nd == 0 else r
