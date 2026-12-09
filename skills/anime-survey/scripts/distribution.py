"""Compute paired distributions, tail summaries and gaps; never select thresholds."""
import argparse
from survey_stats import read_json, write_json, moments, index
from statistics import median
from math import isfinite


def finite(x):
    return isinstance(x, (float, int)) and not isinstance(x, bool) and isfinite(x)


def analyze(works, left, right, min_voters=0, tails=()):
    index(works)
    records, omitted = [], []
    for row in works:
        if min_voters and (not finite(row.get("voters")) or row["voters"] < min_voters):
            omitted.append({"id": row["id"], "reason": "voters"})
            continue
        a, b = row.get(left), row.get(right)
        if not finite(a) or not finite(b):
            omitted.append({"id": row["id"], "reason": "missing comparison"})
            continue
        records.append({"id": row["id"], "title": row["title"], "left": a, "right": b,
                        "delta": a-b, "voters": row.get("voters")})
    def summary(rows):
        a, b, d = ([r[k] for r in rows] for k in ("left", "right", "delta"))
        am, asd = moments(a)
        bm, bsd = moments(b)
        dm, dsd = moments(d)
        return {"count": len(rows), "leftMean": am, "leftSD": asd, "rightMean": bm, "rightSD": bsd,
                "deltaMean": dm, "deltaSD": dsd, "deltaMedian": median(d) if d else None,
                "deltaMin": min(d, default=None), "deltaMax": max(d, default=None),
                "positive": sum(x>0 for x in d), "negative": sum(x<0 for x in d),
                "zero": sum(x==0 for x in d)}
    by_delta = sorted(records, key=lambda r: r["delta"])
    voters = lambda r: r["voters"] if finite(r["voters"]) else 0
    by_left = sorted(records, key=lambda r: (-r["left"], -voters(r)))
    gaps = [{"lower": a, "upper": b, "gap": b["delta"]-a["delta"]}
            for a,b in zip(by_delta, by_delta[1:])]
    groups = {}
    # Explicit tail sizes; avoid overlapping high/low groups.
    for n in tails:
        if not isinstance(n, int) or n < 1 or 2*n > len(records):
            raise ValueError(f"tail size {n} invalid for {len(records)} comparable works")
        high = by_left[:n]
        high_ids = {r["id"] for r in high}
        low = sorted((r for r in records if r["id"] not in high_ids),
                     key=lambda r: (r["left"], -voters(r)))[:n]
        groups[str(n)] = {"high": summary(high), "low": summary(low),
                          "highRows": high, "lowRows": low}
    return {"summary": summary(records), "byDelta": by_delta, "byLeft": by_left,
            "gaps": sorted(gaps, key=lambda x: -x["gap"]), "tails": groups, "omitted": omitted}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("input", help="JSON object with works array")
    p.add_argument("--left", required=True)
    p.add_argument("--right", required=True)
    p.add_argument("--min-voters", type=int, default=0)
    p.add_argument("--tails", type=int, nargs="*", default=[])
    p.add_argument("-o", "--output")
    a = p.parse_args()
    if a.min_voters < 0:
        p.error("min-voters must be nonnegative")
    write_json(analyze(read_json(a.input)["works"], a.left, a.right, a.min_voters, a.tails), a.output)


if __name__ == "__main__":
    main()
