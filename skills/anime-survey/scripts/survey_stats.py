"""Statistics on explicitly normalized survey records. No automatic cleaning."""
import argparse
import csv
import json
from collections import Counter, defaultdict
from math import sqrt, isfinite
from pathlib import Path


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8-sig"))


def write_json(data, path=None):
    value = json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    if path:
        Path(path).write_text(value, encoding="utf-8")
    else:
        print(value, end="")


def index(records, field="id"):
    out = {}
    for record in records:
        key = record[field]
        if not isinstance(key, str) or not key.strip() or key in out:
            raise ValueError(f"invalid or duplicate {field}: {key!r}")
        out[key] = record
    return out


def number(value, lo, hi):
    return (isinstance(value, (int, float)) and not isinstance(value, bool)
            and isfinite(value) and lo <= value <= hi)


def moments(values):
    n = len(values)
    if not n:
        return None, None
    mean = sum(values) / n
    return mean, sqrt(sum((v - mean)**2 for v in values) / n)


def histogram(values):
    c = Counter(values)
    return {str(k): c[k] for k in range(1, 11)}


def validate(data):
    works = index(data["works"])
    people = index(data["respondents"])
    eligible = {}
    for pid, person in people.items():
        ids = person["eligibleWorkIds"]
        if not isinstance(ids, list) or len(ids) != len(set(ids)) or not set(ids) <= works.keys():
            raise ValueError(f"invalid eligibleWorkIds: {pid}")
        eligible[pid] = set(ids)
    for work in works.values():
        if not isinstance(work.get("title"), str) or not work["title"].strip():
            raise ValueError("every work needs a title")
    for field, maximum, value_field in (("ratings", 10, "score"), ("favorites", 5, "rank")):
        seen, ranks = set(), set()
        for row in data[field]:
            pid, wid, value = row["respondentId"], row["workId"], row[value_field]
            if pid not in people or wid not in works or (field == "ratings" and wid not in eligible[pid]):
                raise ValueError(f"unknown/ineligible record: {row}")
            if not number(value, 1, maximum) or int(value) != value:
                raise ValueError(f"invalid {value_field}: {row}")
            if (pid, wid) in seen:
                raise ValueError(f"duplicate {field}: {pid}, {wid}")
            seen.add((pid, wid))
            if field == "favorites":
                if (pid, value) in ranks:
                    raise ValueError(f"duplicate rank: {pid}, {value}")
                ranks.add((pid, value))
    return works, people, eligible


def summarize(data, exclusions=()):
    """Exclusions are explicit selectors, only applied to ratings in this run.

    Every selector requires respondentId and may include workId and/or score.
    Unmatched selectors are errors, not silently ignored.
    """
    works, people, eligible = validate(data)
    excluded = set()
    for selector in exclusions:
        if (not isinstance(selector, dict) or "respondentId" not in selector
                or not set(selector) <= {"respondentId", "workId", "score"}):
            raise ValueError(f"invalid exclusion: {selector}")
        matches = {i for i, row in enumerate(data["ratings"])
                   if all(row[k] == v for k, v in selector.items())}
        if not matches:
            raise ValueError(f"unmatched exclusion: {selector}")
        excluded |= matches
    by_work, by_person = defaultdict(list), defaultdict(list)
    for i, row in enumerate(data["ratings"]):
        if i not in excluded:
            by_work[row["workId"]].append(row)
            by_person[row["respondentId"]].append(row)
    fav = defaultdict(list)
    for row in data["favorites"]:
        fav[row["workId"]].append(row["rank"])
    work_stats, person_stats = [], []
    for wid, work in works.items():
        scores = [row["score"] for row in by_work[wid]]
        mean, sd = moments(scores)
        ranks = fav[wid]
        work_stats.append({
            **work, "voters": len(scores), "score": mean, "stdDev": sd,
            "histogram": histogram(scores), "minScore": min(scores, default=None),
            "maxScore": max(scores, default=None),
            "favoritePoints": sum(6-r for r in ranks), "top5Count": len(ranks),
            "rankCounts": {str(k): ranks.count(k) for k in range(1, 6)},
        })
    totals = {wid: sum(row["score"] for row in rows) for wid, rows in by_work.items()}
    favorite_counts = Counter(row["respondentId"] for row in data["favorites"])
    for pid, person in people.items():
        rows = by_person[pid]
        scores = [row["score"] for row in rows]
        mean, sd = moments(scores)
        c = histogram(scores)
        peak = max(c.values())
        modes = [int(k) for k, v in c.items() if v == peak] if scores else []
        deviations = []
        for row in rows:
            wid, score = row["workId"], row["score"]
            n = len(by_work[wid])
            if n > 1:
                deviations.append(score - (totals[wid] - score) / (n-1))
        person_stats.append({
            "id": pid, "ratedWorks": len(scores), "eligibleWorks": len(eligible[pid]),
            "coverage": len(scores)/len(eligible[pid]) if eligible[pid] else None,
            "mean": mean, "stdDev": sd, "histogram": c,
            "minScore": min(scores, default=None), "maxScore": max(scores, default=None),
            "modalScores": modes, "modalShare": peak/len(scores) if scores else None,
            "comparisonCount": len(deviations),
            "meanSignedDeviation": sum(deviations)/len(deviations) if deviations else None,
            "meanAbsoluteDeviation": sum(map(abs, deviations))/len(deviations) if deviations else None,
            "top5Count": favorite_counts[pid],
        })
    return {"works": work_stats, "respondents": person_stats,
            "excludedRatings": [row for i, row in enumerate(data["ratings"]) if i in excluded],
            "ratingCount": len(data["ratings"]) - len(excluded),
            "favoriteCount": len(data["favorites"])}


def sensitivity(data, exclusions):
    before, after = summarize(data), summarize(data, exclusions)
    old = index(before["works"])
    affected = [{"id": w["id"], "title": w["title"],
                 "before": {k: old[w["id"]][k] for k in ("voters", "score", "stdDev")},
                 "after": {k: w[k] for k in ("voters", "score", "stdDev")}}
                for w in after["works"] if w["voters"] != old[w["id"]]["voters"]]
    return {"before": before, "after": after, "affected": affected}


def low_vote_sources(data, min_mean, max_vote, exclusions=()):
    stats = summarize(data, exclusions)
    selected = {w["id"] for w in stats["works"]
                if w["score"] is not None and w["score"] >= min_mean}
    # Select using exact row identity, without changing the input.
    removed = {(r["respondentId"], r["workId"]) for r in stats["excludedRatings"]}
    rows = [r for r in data["ratings"] if r["workId"] in selected and r["score"] <= max_vote
            and (r["respondentId"], r["workId"]) not in removed]
    counts = defaultdict(list)
    for row in rows:
        counts[row["respondentId"]].append(row["score"])
    return {"selectedWorks": sorted(selected), "records": rows,
            "respondents": [{"id": pid, "count": len(scores), "histogram": histogram(scores)}
                            for pid, scores in sorted(counts.items(), key=lambda x: -len(x[1]))]}


def inspect_table(path, header_row=1):
    """Inspect actual headers and typed value frequencies without inferring question types."""
    path = Path(path)
    if header_row < 1:
        raise ValueError("header row must be positive")

    def describe(rows, name):
        for i, header in enumerate(rows, 1):
            if i == header_row:
                break
        else:
            raise ValueError(f"missing header row: {name}")
        header = list(header)
        frequencies = [Counter() for _ in header]
        row_count = 0
        for row in rows:
            row = list(row)
            if not any(v not in (None, "") for v in row):
                continue
            row_count += 1
            if len(row) > len(header):
                extra = len(row)-len(header)
                header.extend([None]*extra)
                frequencies.extend(Counter({("blank", ""):row_count-1}) for _ in range(extra))
            for j in range(len(header)):
                value = row[j] if j < len(row) else None
                key = ("blank","") if value in (None,"") else (type(value).__name__, str(value))
                frequencies[j][key] += 1
        columns = []
        for j, (label, counts) in enumerate(zip(header, frequencies),1):
            types = Counter()
            for (kind,_), n in counts.items():
                types[kind] += n
            columns.append({"column":j,"header":None if label is None else str(label),
                            "types":dict(types),"distinctValues":len(counts),
                            "topValues":[{"type":k,"value":v,"count":n}
                                         for (k,v),n in counts.most_common(12)]})
        return {"sheet":name,"headerRow":header_row,"nonemptyDataRows":row_count,"columns":columns}

    if path.suffix.lower() == ".csv":
        with path.open(encoding="utf-8-sig",newline="") as stream:
            return {"sheets":[describe(csv.reader(stream),path.name)]}
    if path.suffix.lower() in (".xlsx",".xlsm"):
        try:
            from openpyxl import load_workbook
        except ImportError as err:
            raise RuntimeError("Install openpyxl to inspect Excel files: python -m pip install openpyxl") from err
        wb = load_workbook(path,read_only=True,data_only=True)
        try:
            return {"sheets":[describe(ws.iter_rows(values_only=True),ws.title) for ws in wb.worksheets]}
        finally:
            wb.close()
    raise ValueError("supported inputs: .csv, .xlsx, .xlsm")


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("command", choices=["inspect", "summarize", "sensitivity", "low-votes"])
    p.add_argument("input")
    p.add_argument("--header-row", type=int, default=1, help="inspect: 1-based header row")
    p.add_argument("--exclude", help="JSON array of explicit selectors")
    p.add_argument("--min-mean", type=float)
    p.add_argument("--max-vote", type=float)
    p.add_argument("-o", "--output")
    a = p.parse_args()
    if a.command == "inspect":
        write_json(inspect_table(a.input, a.header_row), a.output)
        return
    data = read_json(a.input)
    exclusions = read_json(a.exclude) if a.exclude else []
    if not isinstance(exclusions, list):
        p.error("--exclude must contain an array")
    if a.command == "summarize":
        result = summarize(data, exclusions)
    elif a.command == "sensitivity":
        if not a.exclude:
            p.error("sensitivity requires --exclude")
        result = sensitivity(data, exclusions)
    else:
        if not number(a.min_mean, 1, 10) or not number(a.max_vote, 1, 10):
            p.error("low-votes requires --min-mean and --max-vote in [1,10]")
        result = low_vote_sources(data, a.min_mean, a.max_vote, exclusions)
    write_json(result, a.output)


if __name__ == "__main__":
    main()
