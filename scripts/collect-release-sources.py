"""Collect exact upstream sources for the distributed Windows runtime."""
import argparse
import concurrent.futures
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import time
import urllib.error
import urllib.request
import zipfile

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
                shutil.copyfileobj(response, output)
            with path.open("rb") as stream:
                digest = hashlib.file_digest(stream, "sha256").hexdigest()
            if expected and digest != expected:
                raise ValueError(f"SHA256 mismatch: {url}")
            print(f"Source: {path.name}", flush=True)
            return {"file": path.name, "url": url, "sha256": digest}
        except (OSError, ValueError) as error:
            path.unlink(missing_ok=True)
            if attempt == 2 or getattr(error, "code", None) == 404:
                raise
            time.sleep(2 ** attempt)


def python_source(item, directory):
    meta = item["metadata"]
    name, version = meta["name"], meta["version"]
    with request(f"https://pypi.org/pypi/{name}/{version}/json") as response:
        release = json.load(response)
    sources = [x for x in release["urls"] if x["packagetype"] == "sdist"]
    if not sources:
        raise RuntimeError(f"No source distribution for {name}=={version}")
    source = sources[0]
    path = directory / source["filename"]
    record = download(source["url"], path, source["digests"]["sha256"])
    record.update(name=name, version=version, binary=item["download_info"])
    return record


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


def write_license_inventory(runtime, output, report, packages):
    """Use the metadata of the installed distributions, rather than a fixed license list."""
    def cell(value):
        return str(value or "见发行包许可文件").replace("|", r"\|").replace("\r", " ").replace("\n", " ")

    lines = [
        "# 便携版依赖许可清单", "",
        "根据本次安装的 Python 发行包及 MSYS2 软件包元数据生成。",
        "许可表达式为上游声明；完整许可及附属组件声明以随包原文为准。", "",
        "## Python 发行包", "",
        "| 组件 | 版本 | 许可（上游元数据） | 来源 | 随包许可文件 |",
        "| --- | --- | --- | --- | --- |",
    ]
    site = runtime / "python/Lib/site-packages"
    def key(name):
        return re.sub(r"[-_.]+", "-", name).lower()
    from email.parser import BytesParser
    installed = {}
    for dist in site.glob("*.dist-info"):
        metadata_path = dist / "METADATA"
        if metadata_path.is_file():
            metadata = BytesParser().parsebytes(metadata_path.read_bytes())
            installed[key(metadata["Name"])] = (dist, metadata)
    for item in sorted(report["install"], key=lambda x: key(x["metadata"]["name"])):
        name = item["metadata"]["name"]
        dist, metadata = installed[key(name)]
        assert metadata["Version"] == item["metadata"]["version"]
        expression = metadata.get("License-Expression")
        if not expression:
            classifiers = [c.removeprefix("License :: ") for c in metadata.get_all("Classifier", [])
                           if c.startswith("License :: ")]
            expression = "; ".join(classifiers)
        if not expression:
            legacy = (metadata.get("License") or "").strip()
            expression = legacy if len(legacy) < 160 and "\n" not in legacy else "见 METADATA 及许可文件"
        paths = sorted(p.relative_to(runtime).as_posix() for p in dist.rglob("*")
                       if p.is_file() and (p.name.upper().startswith(("LICENSE", "LICENCE", "COPYING", "NOTICE", "COPYRIGHT"))
                       or "licenses" in p.relative_to(dist).parts))
        links = "<br>".join("[" + cell(Path(p).name) + "](" + p.replace(" ", "%20") + ")" for p in paths)
        if not links:
            p = (dist / "METADATA").relative_to(runtime).as_posix()
            links = "[METADATA](" + p + ")"
        lines.append(f"| {cell(name)} | {cell(metadata['Version'])} | {cell(expression)} | "
                     f"[PyPI](https://pypi.org/project/{name}/{metadata['Version']}/) | {links} |")
    lines.extend(["", "## MSYS2 UCRT64 软件包", "",
                  "名称保留完整软件包标识，以便定位许可及源码。", "",
                  "| 软件包 | 版本 | 许可（上游元数据） | 来源 |",
                  "| --- | --- | --- | --- |"])
    for package in sorted((p for group in packages.values() for p in group), key=lambda p: p["name"]):
        name = package["name"]
        licenses = "; ".join(package["licenses"])
        lines.append(f"| {cell(name)} | {cell(package['version'])} | {cell(licenses)} | "
                     f"[软件包](https://packages.msys2.org/package/{name}) |")
    lines.extend(["", "MSYS2 许可原文位于 pango/share/licenses/；对应源码记录见 SOURCES.json。",
                  "Node.js 与 CPython 的许可原文分别位于 NODE-LICENSE.txt 和 python/LICENSE.txt。", ""])
    path = runtime / "DEPENDENCY-LICENSES.md"
    path.write_text("\n".join(lines), encoding="utf-8")
    shutil.copy2(path, output / path.name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runtime", type=Path, required=True)
    parser.add_argument("--msys-root", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    runtime, output = args.runtime.resolve(), args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    report = json.loads((runtime / "python-dependencies.json").read_text(encoding="utf-8-sig"))
    packages = native_packages(args.msys_root, runtime)
    write_license_inventory(runtime, output, report, packages)
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        python_records = list(pool.map(lambda i: python_source(i, output / "python"), report["install"]))
        native_records = list(pool.map(lambda i: native_source(i, output / "msys2"), packages.items()))

    # PyMuPDF wheels link MuPDF. Use the upstream source release embedded in
    # the sdist when present; otherwise obtain the exact runtime MuPDF version.
    pymupdf = next(x for x in python_records if x["name"].lower() == "pymupdf")
    with tarfile.open(output / "python" / pymupdf["file"]) as archive:
        has_mupdf = any(Path(member.name).name == "mupdf.tgz" for member in archive)
    if not has_mupdf:
        version = subprocess.check_output(
            [str(runtime / "python/python.exe"), "-c", "import pymupdf; print(pymupdf.VersionFitz)"],
            text=True,
        ).strip()
        if not re.fullmatch(r"\d+\.\d+\.\d+", version):
            raise RuntimeError(f"Unexpected MuPDF version: {version!r}")
        filename = f"mupdf-{version}-source.tar.gz"
        record = download(f"https://mupdf.com/downloads/archive/{filename}", output / "python" / filename)
        python_records.append({"name": "MuPDF", "version": version, **record})

    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    subprocess.run(["git", "archive", "--format=zip", f"--output={output / 'application-source.zip'}", "HEAD"], check=True)
    manifest = {
        "applicationCommit": commit,
        "applicationSource": "application-source.zip",
        "pythonSources": python_records,
        "msys2Sources": native_records,
    }
    (output / "SOURCES.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    shutil.copy2(output / "SOURCES.json", runtime / "SOURCES.json")
    shutil.copy2(runtime / "DEPENDENCIES.txt", output / "DEPENDENCIES.txt")
    for name in ("LICENSE", "THIRD_PARTY_NOTICES.md"):
        shutil.copy2(name, output / name)


if __name__ == "__main__":
    main()
