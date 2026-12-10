"""Collect corresponding sources and license records for the shipped native DLLs."""
import argparse
import concurrent.futures
import hashlib
from http.client import IncompleteRead
import json
from pathlib import Path
import re
import shutil
import subprocess
import time
import urllib.request

USER_AGENT = "Bangumi-Easy-Vote release (https://github.com/leo-grayrat/bangumi-easy-vote)"

def request(url):
    return urllib.request.urlopen(
        urllib.request.Request(url, headers={"User-Agent": USER_AGENT}), timeout=120
    )


def download(url, path, expected=None):
    path.parent.mkdir(parents=True, exist_ok=True)
    for attempt in range(3):
        try:
            with request(url) as response, path.open("wb") as output:
                length = response.headers.get("Content-Length")
                shutil.copyfileobj(response, output)
            if length is not None and path.stat().st_size != int(length):
                raise ValueError(f"Incomplete download: {url}")
            with path.open("rb") as stream:
                digest = hashlib.file_digest(stream, "sha256").hexdigest()
            if expected and digest != expected:
                raise ValueError(f"SHA256 mismatch: {url}")
            print(f"Source: {path.name}", flush=True)
            return {"file": path.name, "url": url, "sha256": digest}
        except (OSError, ValueError, IncompleteRead) as error:
            path.unlink(missing_ok=True)
            if attempt == 2 or getattr(error, "code", None) == 404:
                raise
            time.sleep(2 ** attempt)


def pacman_fields(path):
    fields = {}
    for section in path.read_text(encoding="utf-8").strip().split("\n\n"):
        lines = section.splitlines()
        if lines:
            fields[lines[0].strip("%")] = lines[1:]
    return fields


def native_packages(msys_root, runtime):
    # The local pacman database records the package base for split packages
    # (for example, gcc-libs and libwinpthread), not just the binary name.
    db = {}
    for desc in (msys_root / "var/lib/pacman/local").glob("*/desc"):
        fields = pacman_fields(desc)
        if fields.get("NAME"):
            db[fields["NAME"][0]] = fields
    names = (runtime / "msys2-packages.txt").read_text(encoding="utf-8-sig").splitlines()
    packages = {}
    for line in names:
        name, version = line.split()
        fields = db[name]
        if fields["VERSION"][0] != version:
            raise RuntimeError(f"MSYS2 package changed: {name}")
        base = fields.get("BASE", [name])[0]
        base = re.sub(r"^mingw-w64-(?:ucrt-)?x86_64-", "mingw-w64-", base)
        # Epoch is a package-manager comparison field, not part of archive names.
        version_file = version.split(":")[-1]
        packages.setdefault((base, version_file), []).append({
            "name": name, "version": version,
            "licenses": fields.get("LICENSE", []),
            "homepage": fields.get("URL", [""])[0],
        })
    if not packages:
        raise RuntimeError("No native packages recorded")
    return packages


def native_source(item, directory):
    (base, version), packages = item
    filename = f"{base}-{version}.src.tar.zst"
    url = f"https://repo.msys2.org/mingw/sources/{filename}"
    record = download(url, directory / filename)
    record["packages"] = packages
    return record


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runtime", type=Path, required=True)
    parser.add_argument("--msys-root", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    runtime, output = args.runtime.resolve(), args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    packages = native_packages(args.msys_root, runtime)
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        records = list(pool.map(lambda i: native_source(i, output / "msys2"), packages.items()))
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    subprocess.run(["git", "archive", "--format=zip", f"--output={output / 'application-source.zip'}", "HEAD"], check=True)
    manifest = {
        "applicationCommit": commit,
        "applicationSource": "application-source.zip",
        "msys2Sources": records,
        "installedByUser": {
            "pythonPackages": "scripts/yuc-renderer-requirements.lock",
            "packageIndex": "https://pypi.org/",
            "node": "https://nodejs.org/dist/",
            "uv": "https://github.com/astral-sh/uv/releases",
            "python": "https://github.com/astral-sh/python-build-standalone/releases",
        },
    }
    (output / "SOURCES.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    shutil.copy2(output / "SOURCES.json", runtime / "SOURCES.json")
    lines = ["# 随包原生运行库许可清单", "",
             "| 软件包 | 版本 | 上游许可 | 来源 |", "| --- | --- | --- | --- |"]
    for p in sorted((p for group in packages.values() for p in group), key=lambda p: p["name"]):
        name = p["name"]
        license = "; ".join(p["licenses"]).replace("|", r"\|") or "见上游许可文件"
        lines.append(f"| {name} | {p['version']} | {license} | [软件包](https://packages.msys2.org/package/{name}) |")
    lines += ["", "原始许可文件见 pango/share/licenses/，对应源码见 SOURCES.json。",
              "Node.js、uv、Python 及 Python 依赖不随安装包分发，由 Start.bat 复用或从上游获取。",
              "Python 依赖的锁定版本见 scripts/yuc-renderer-requirements.lock；安装后的原始许可见 .venv/Lib/site-packages/ 内的发行包元数据。", ""]
    inventory = runtime / "DEPENDENCY-LICENSES.md"
    inventory.write_text("\n".join(lines), encoding="utf-8")
    shutil.copy2(inventory, output / inventory.name)
    for name in ("LICENSE", "THIRD_PARTY_NOTICES.md"):
        shutil.copy2(name, output / name)


if __name__ == "__main__":
    main()
