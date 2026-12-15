"""Collect corresponding sources for the locked native DLLs."""
import argparse
import concurrent.futures
import json
from pathlib import Path
import shutil
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "server"))
from setup_native import download, native_packages, read_lock, SOURCE_REPOSITORY


def pacman_fields(path):
    fields = {}
    for section in path.read_text(encoding="utf-8").strip().split("\n\n"):
        lines = section.splitlines()
        if lines:
            fields[lines[0].strip("%")] = lines[1:]
    return fields


def native_source(item, directory):
    filename, packages = item
    record = download(SOURCE_REPOSITORY + filename, directory / filename)
    record["packages"] = packages
    return record


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runtime", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    runtime, output = args.runtime.resolve(), args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    packages = native_packages(read_lock())
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        records = list(pool.map(lambda i: native_source(i, output / "msys2"), packages.items()))
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    subprocess.run(["git", "archive", "--format=zip", f"--output={output / 'application-source.zip'}", "HEAD"], check=True)
    manifest = {
        "applicationCommit": commit,
        "applicationSource": "application-source.zip",
        "msys2Sources": records,
        "installedByUser": {
            "pythonPackages": "server/requirements.lock",
            "packageIndex": "https://pypi.org/",
            "uv": "https://github.com/astral-sh/uv/releases",
            "python": "https://github.com/astral-sh/python-build-standalone/releases",
        },
    }
    (output / "SOURCES.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    shutil.copy2(output / "SOURCES.json", runtime / "SOURCES.json")
    inventory = runtime / "DEPENDENCY-LICENSES.md"
    shutil.copy2(inventory, output / inventory.name)
    for name in ("LICENSE", "THIRD_PARTY_NOTICES.md"):
        shutil.copy2(name, output / name)


if __name__ == "__main__":
    main()
