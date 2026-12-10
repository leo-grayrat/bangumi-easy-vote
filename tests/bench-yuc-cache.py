"""One-off comparison: same source and cards, with and without persistent caching."""
import json
import pathlib
import subprocess
import sys
import tempfile
import time
from collections import Counter

import requests
from lxml import html

ROOT = pathlib.Path(__file__).resolve().parents[1]
WORKER = ROOT / "scripts" / "yuc-renderer.py"

def sample(season, workspace):
    source = requests.get(f"https://yuc.wiki/{season}/", timeout=30)
    source.raise_for_status()
    doc = html.fromstring(source.content)
    titles = [p.text_content().strip() for p in doc.xpath("//p")
              if any(c.startswith("title_cn_r") for c in p.get("class", "").split())]
    # Representative first and later chunks; use same input for all comparisons.
    jobs = [{"index": i, "title": t} for i,t in enumerate(titles)]
    if len(jobs) < 25:
        raise RuntimeError("Unexpected YUC catalog size")
    report = []
    for label, persistent in [("cold", True), ("warm", True), ("without-cache", False),
                               ("without-cache-repeat", False)]:
        out = workspace / (season + "-" + label)
        out.mkdir()
        request = {"sourceUrl":source.url, "sourceHtml":source.text,
                   "outputDirectory":str(out), "jobs":jobs}
        if persistent:
            request["publicCacheDirectory"] = str(workspace / (season + "-cache"))
        started = time.monotonic()
        first = None
        with subprocess.Popen([sys.executable, str(WORKER)], stdin=subprocess.PIPE,
                              stdout=subprocess.DEVNULL) as child:
            child.stdin.write(json.dumps(request,ensure_ascii=False).encode("utf-8"))
            child.stdin.close()
            while child.poll() is None:
                if first is None and any(out.glob("*.png")):
                    first = time.monotonic() - started
                time.sleep(.05)
            if child.returncode:
                raise RuntimeError(f"worker exited: {child.returncode}")
        profile = json.loads((out / "profile.json").read_text(encoding="utf-8"))
        results = [json.loads((out / f"{j['index']}.json").read_text(encoding="utf-8"))
                   for j in jobs]
        counts = Counter(r["status"] for r in results)
        metrics = {"season":season,"mode":label,"total_seconds":round(time.monotonic()-started,3),
                   "first_seconds":first,"results":dict(counts),
                   "requests":dict(Counter(r["origin"] for r in profile["requests"])),
                   "phases":profile["phases"]}
        report.append(metrics)
        print(json.dumps(metrics,ensure_ascii=False),flush=True)
    return report

with tempfile.TemporaryDirectory() as d:
    report = [item for season in ("202607","202610") for item in sample(season,pathlib.Path(d))]
pathlib.Path("cache-benchmark.json").write_text(json.dumps(report,indent=2),encoding="utf-8")
if any(r["results"].get("error",0) for r in report):
    raise SystemExit("At least one render failed; inspect measurements before deciding.")
