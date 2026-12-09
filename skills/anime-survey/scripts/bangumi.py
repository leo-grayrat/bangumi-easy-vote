"""Bangumi public subject API and histogram calculations for the survey skill."""

import argparse
import json
from math import sqrt, isfinite
from pathlib import Path
from datetime import datetime, timezone
from time import sleep
from urllib.error import HTTPError, URLError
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


def check_subject(source):
    rating = source["rating"]
    n, mean, sd = histogram_stats(rating["count"])
    total, score = rating.get("total"), rating.get("score")
    count_ok = isinstance(total, int) and not isinstance(total, bool) and total == n
    score_ok = (mean is not None and isinstance(score, (int, float))
                and not isinstance(score, bool) and abs(mean-score) <= 0.050000001)
    return {"histogramTotal": n, "publishedTotal": total, "publishedScore": score,
            "bgmScore": mean, "bgmStdDev": sd, "countMatches": count_ok,
            "scoreMatches": score_ok, "internallyConsistent": n > 0 and count_ok and score_ok}


def fetch_with_retry(subject_id, attempts=3):
    for i in range(attempts):
        try:
            return get_subject(subject_id)
        except (HTTPError, URLError, TimeoutError) as err:
            if isinstance(err, HTTPError) and err.code not in (429, 500, 502, 503, 504):
                raise
            if i == attempts - 1:
                raise
            delay = 2**(i+1)
            if isinstance(err, HTTPError):
                retry_after = err.headers.get("Retry-After", "")
                if retry_after.isdigit():
                    # Do not hammer an API asking for a long pause.
                    if int(retry_after) > 60:
                        raise
                    delay = max(delay, int(retry_after))
            sleep(delay)


def batch(mapping, output_dir, interval=0.5):
    """Collect raw snapshots and report checks; do not pick a current source automatically."""
    if not isinstance(mapping, list) or not mapping:
        raise ValueError("mapping must be a nonempty array")
    if not isfinite(interval) or interval < 0:
        raise ValueError("interval must be nonnegative")
    ids = set()
    for row in mapping:
        wid, sid = row["id"], row["subjectId"]
        if not isinstance(wid, str) or not wid.strip() or wid in ids:
            raise ValueError(f"invalid/duplicate work id: {wid}")
        if not isinstance(sid, int) or isinstance(sid, bool) or sid <= 0:
            raise ValueError(f"invalid subjectId: {sid}")
        ids.add(wid)
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=False)
    results, cache = [], {}
    for row in mapping:
        sid = row["subjectId"]
        if sid not in cache:
            record = {"subjectId": sid, "url": f"{BASE}/v0/subjects/{sid}"}
            try:
                source = fetch_with_retry(sid)
                record["retrievedAt"] = datetime.now(timezone.utc).isoformat()
                raw = f"subject-{sid}.json"
                (output_dir / raw).write_text(json.dumps(source, ensure_ascii=False, indent=2,
                                                          allow_nan=False)+"\n", encoding="utf-8")
                record["rawFile"] = raw
                if not isinstance(source, dict) or source.get("id") != sid or source.get("type") != 2:
                    raise ValueError("returned subject ID/type does not match requested anime")
                record.update(check_subject(source))
                record["status"] = "ok" if record["internallyConsistent"] else "review"
            except (OSError, ValueError, KeyError, TypeError) as err:
                record["status"] = "error"
                record["error"] = str(err)
            cache[sid] = record
            if interval:
                sleep(interval)
        results.append({"id": row["id"], **cache[sid]})
    report = {"source": "Bangumi API", "sourceUrl": "https://bgm.tv/",
              "copyrightUrl": "https://bgm.tv/about/copyright",
              "freshnessVerified": False, "works": results}
    (output_dir / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2,
                                                        allow_nan=False)+"\n", encoding="utf-8")
    return report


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
    bulk = sub.add_parser("batch", help="fetch confirmed subject IDs; save raw snapshots and checks")
    bulk.add_argument("mapping", type=Path)
    bulk.add_argument("--out-dir", required=True, type=Path)
    bulk.add_argument("--interval", type=float, default=0.5)
    args = parser.parse_args()
    if args.command == "batch":
        result = batch(json.loads(args.mapping.read_text(encoding="utf-8-sig")), args.out_dir, args.interval)
        print(json.dumps({"outputDir": str(args.out_dir), "statuses": {k: sum(r["status"] == k for r in result["works"]) for k in ("ok", "review", "error")}}, ensure_ascii=False))
        return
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
