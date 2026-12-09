"""Count original comment cells after semantic classification by the agent."""
import argparse
from collections import Counter, defaultdict
from statistics import median
from survey_stats import read_json, write_json, index, validate, summarize

CATEGORIES = ("true", "low", "placeholder", "blank")


def ratio(a, b):
    return a / b if b else None


def char_count(text):
    return sum(not ch.isspace() for ch in text)


def analyze(data, exclusions=()):
    works, people, _ = validate(data)
    questions = index(data["questions"])
    for q in questions.values():
        if not set(q["workIds"]) <= works.keys():
            raise ValueError("unknown question work")
    # Each actual opportunity must have a row, including empty cells.
    expected = set()
    for pid, person in people.items():
        ids = person['eligibleQuestionIds']
        if not isinstance(ids, list) or len(ids) != len(set(ids)) or not set(ids) <= questions.keys():
            raise ValueError(f'invalid eligibleQuestionIds: {pid}')
        expected.update((pid, qid) for qid in ids)
    seen, rows = set(), []
    for row in data["comments"]:
        pid, qid = row["respondentId"], row["questionId"]
        if (pid, qid) not in expected or (pid, qid) in seen:
            raise ValueError(f"invalid/duplicate comment cell: {pid}, {qid}")
        seen.add((pid, qid))
        raw = row["text"]
        if not isinstance(raw, str):
            raise ValueError("comment text must be a string (empty cell: empty string)")
        category = row.get("category", "blank" if not raw.strip() else "unclassified")
        if category not in (*CATEGORIES, "unclassified") or (category == "blank") != (not raw.strip()):
            raise ValueError(f"invalid category: {row}")
        rows.append({**row, "category": category, "characters": char_count(raw)})
    if seen != expected:
        raise ValueError(f"missing actual comment opportunities: {sorted(expected-seen)}")
    excluded = {(r["respondentId"], r["workId"])
                for r in summarize(data, exclusions)["excludedRatings"]}
    watched = defaultdict(set)
    for r in data["ratings"]:
        if (r["respondentId"], r["workId"]) not in excluded:
            watched[r["respondentId"]].add(r["workId"])

    def summary(selected):
        lengths = [r["characters"] for r in selected]
        per = Counter()
        for r in selected:
            per[r["respondentId"]] += r["characters"]
        total = sum(lengths)
        return {"cells": len(selected), "participants": len(per),
                "participantRate": ratio(len(per), len(people)),
                "characters": total, "charactersPerRespondent": ratio(total, len(people)),
                "cellsPerRespondent": ratio(len(selected), len(people)),
                "meanLength": ratio(total, len(lengths)), "medianLength": median(lengths) if lengths else None,
                "longCells": sum(n>=100 for n in lengths),
                "longShare": ratio(sum(n>=100 for n in lengths), len(lengths)),
                "topThreeCharacterShare": ratio(sum(v for _, v in per.most_common(3)), total)}
    nonempty = [r for r in rows if r["category"] != "blank"]
    counts = Counter(r["category"] for r in rows)
    groups = {"nonempty": nonempty, "wide": [r for r in rows if r["category"] in ("true", "low")],
              "true": [r for r in rows if r["category"] == "true"]}
    people_rows = []
    for pid in people:
        row = {"id": pid}
        for label, group in groups.items():
            matches = [r for r in group if r["respondentId"] == pid]
            row[label] = {"cells": len(matches), "characters": sum(r["characters"] for r in matches)}
        people_rows.append(row)
    question_rows = []
    for qid, q in questions.items():
        cells = [r for r in rows if r["questionId"] == qid]
        viewers = {r["respondentId"] for r in cells if watched[r["respondentId"]] & set(q["workIds"])}
        row = {"id": qid, "opportunities": len(cells), "viewersByRating": len(viewers)}
        for label, group in groups.items():
            matches = [r for r in group if r["questionId"] == qid]
            viewers_writing = sum(r["respondentId"] in viewers for r in matches)
            row[label] = {"cells": len(matches), "characters": sum(r["characters"] for r in matches),
                          "viewersWriting": viewers_writing, "viewerWritingRate": ratio(viewers_writing, len(viewers))}
        question_rows.append(row)
    return {"respondentCount": len(people), "opportunities": len(rows),
            "classificationComplete": counts["unclassified"] == 0,
            "categories": {k: {"count": counts[k], "shareAll": ratio(counts[k], len(rows)),
                               "shareNonempty": ratio(counts[k], len(nonempty)) if k != "blank" else None}
                           for k in (*CATEGORIES, "unclassified")},
            "summaries": {k: summary(v) for k,v in groups.items()},
            "respondents": people_rows, "questions": question_rows}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("input")
    p.add_argument("--exclude", help="same rating exclusions as survey_stats.py, for viewer denominators")
    p.add_argument("-o", "--output")
    a = p.parse_args()
    result = analyze(read_json(a.input), read_json(a.exclude) if a.exclude else [])
    write_json(result, a.output)


if __name__ == "__main__":
    main()
