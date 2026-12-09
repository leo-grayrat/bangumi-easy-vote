"""Bangumi public subject API and histogram calculations for the survey skill."""

import argparse
import json
from math import sqrt
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen

BASE = "https://api.bgm.tv"
HEADERS = {
    "User-Agent": "leo-grayrat/bangumi-easy-vote (https://github.com/leo-grayrat/bangumi-easy-vote)",
    "Accept": "application/json",
}


def request_json(path, payload=None):
    headers = HEADERS.copy()
    data = None
    if payload is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    request = Request(BASE + path, data=data, headers=headers)
    with urlopen(request, timeout=20) as response:
        return json.load(response)


def search_subjects(keyword, limit=20, offset=0):
    query = urlencode({"limit": limit, "offset": offset})
    return request_json(
        "/v0/search/subjects?" + query,
        {"keyword": keyword, "sort": "match", "filter": {"type": [2]}},
    )


def get_subject(subject_id):
    return request_json(f"/v0/subjects/{int(subject_id)}")


def histogram_stats(count):
    # A missing bin is not automatically zero; verify the source first.
    c = [count[str(k)] for k in range(1, 11)]
    if any(not isinstance(v, int) or isinstance(v, bool) or v < 0 for v in c):
        raise ValueError("invalid vote counts")
    n = sum(c)
    if not n:
        return n, None, None
    mean = sum(k * v for k, v in enumerate(c, 1)) / n
    sd = sqrt(sum(v * (k - mean)**2 for k, v in enumerate(c, 1)) / n)
    return n, mean, sd


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    search = sub.add_parser("search", help="search anime subjects")
    search.add_argument("keyword")
    search.add_argument("--limit", type=int, default=20)
    search.add_argument("--offset", type=int, default=0)
    subject = sub.add_parser("subject", help="fetch complete subject JSON")
    subject.add_argument("subject_id", type=int)
    stats = sub.add_parser("stats", help="calculate from subject JSON or a ten-bin JSON object")
    stats.add_argument("input", type=Path)
    for command in (search, subject, stats):
        command.add_argument("-o", "--output", type=Path)
    args = parser.parse_args()
    if args.command == "search":
        result = search_subjects(args.keyword, args.limit, args.offset)
    elif args.command == "subject":
        result = get_subject(args.subject_id)
    else:
        source = json.loads(args.input.read_text(encoding="utf-8"))
        count = source["rating"]["count"] if "rating" in source else source
        n, mean, sd = histogram_stats(count)
        result = {"histogramTotal": n, "mean": mean, "stdDev": sd}
    output = json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    if args.output:
        args.output.write_text(output, encoding="utf-8")
    else:
        print(output, end="")


if __name__ == "__main__":
    main()
