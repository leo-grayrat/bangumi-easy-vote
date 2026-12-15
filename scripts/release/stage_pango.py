"""Stage only the Windows DLL closure of WeasyPrint's native entry points."""
import argparse
import hashlib
import json
import re
import tarfile
import tempfile
from pathlib import Path
import shutil
import subprocess
import pefile
from collect_sources import pacman_fields

# Explicit dynamic loads performed by WeasyPrint's text/ffi.py.
ROOTS = (
    "libgobject-2.0-0.dll", "libpango-1.0-0.dll",
    "libpangoft2-1.0-0.dll", "libharfbuzz-0.dll",
    "libharfbuzz-subset-0.dll", "libfontconfig-1.dll",
)


def dll_closure(directory):
    available = {p.name.lower(): p for p in directory.glob("*.dll")}
    pending = list(ROOTS)
    result = {}
    while pending:
        name = pending.pop().lower()
        if name in result:
            continue
        path = available.get(name)
        if path is None:
            raise RuntimeError(f"Missing native entry point: {name}")
        result[name] = path
        with pefile.PE(str(path), fast_load=True) as pe:
            pe.parse_data_directories(directories=[
                pefile.DIRECTORY_ENTRY["IMAGE_DIRECTORY_ENTRY_IMPORT"],
                pefile.DIRECTORY_ENTRY["IMAGE_DIRECTORY_ENTRY_DELAY_IMPORT"],
            ])
            for attr in ("DIRECTORY_ENTRY_IMPORT", "DIRECTORY_ENTRY_DELAY_IMPORT"):
                for entry in getattr(pe, attr, []):
                    dependency = entry.dll.decode("ascii").lower()
                    # Imports outside the distribution are Windows system DLLs.
                    if dependency in available:
                        pending.append(dependency)
    return list(result.values())


def read_sync_records(msys):
    database = msys / "var/lib/pacman/sync/ucrt64.db"
    # MSYS2 sync metadata supplies the exact archive filenames and hashes.
    def records(entries):
        result = {}
        for text in entries:
            fields = {}
            for section in text.strip().split("\n\n"):
                lines = section.splitlines()
                if lines:
                    fields[lines[0].strip("%")] = lines[1:]
            if fields.get("NAME"):
                result[fields["NAME"][0]] = fields
        return result
    try:
        with tarfile.open(database, "r:*") as archive:
            return records(archive.extractfile(member).read().decode("utf-8")
                           for member in archive if member.isfile() and member.name.endswith("/desc"))
    except tarfile.ReadError:
        with tempfile.TemporaryDirectory() as temp:
            subprocess.run(["tar.exe", "-xf", str(database), "-C", temp], check=True)
            return records(path.read_text(encoding="utf-8") for path in Path(temp).glob("*/desc"))


def write_lock(msys, packages, output):
    sync = read_sync_records(msys)
    result = []
    for local, files in sorted(packages, key=lambda pair: pair[0]["NAME"][0]):
        name, version = local["NAME"][0], local["VERSION"][0]
        fields = sync[name]
        if fields["VERSION"][0] != version:
            raise RuntimeError(f"Installed and repository versions differ: {name}")
        base = local.get("BASE", [name])[0]
        base = re.sub(r"^mingw-w64-(?:ucrt-)?x86_64-", "mingw-w64-", base)
        result.append({
            "name": name, "version": version,
            "archive": fields["FILENAME"][0],
            "sha256": fields["SHA256SUM"][0],
            "size": int(fields["CSIZE"][0]),
            "source": f"{base}-{version.split(':')[-1]}.src.tar.zst",
            "licenses": local.get("LICENSE", []),
            "homepage": local.get("URL", [""])[0],
            "files": sorted(files),
        })
    lock = {"repository": "https://repo.msys2.org/mingw/ucrt64/", "packages": result}
    output.write_text(json.dumps(lock, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print("NATIVE_LOCK=" + json.dumps(lock, separators=(",", ":"), ensure_ascii=True), flush=True)
    print(f"Native downloads: {sum(p['size'] for p in result):,} bytes", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--msys-root", type=Path, required=True)
    parser.add_argument("--runtime", type=Path, required=True)
    parser.add_argument("--lock-output", type=Path)
    args = parser.parse_args()
    msys = args.msys_root
    runtime = args.runtime
    ucrt = msys / "ucrt64"
    pango = runtime / "pango"
    (pango / "bin").mkdir(parents=True)
    dlls = dll_closure(ucrt / "bin")
    files = dlls[:]
    for path in dlls:
        shutil.copy2(path, pango / "bin" / path.name)
    for relative in ("etc/fonts", "share/fontconfig"):
        source = ucrt / relative
        if source.is_dir():
            shutil.copytree(source, pango / relative)
            files.extend(p for p in source.rglob("*") if p.is_file())
    wanted = {p.relative_to(msys).as_posix().lower() for p in files}
    owners = set()
    covered = set()
    packages = []
    for listing in (msys / "var/lib/pacman/local").glob("*/files"):
        # pacman local database lists the installed files in its %FILES% section.
        installed = listing.read_text(encoding="utf-8").splitlines()
        matches = wanted.intersection(p.lower() for p in installed)
        if not matches:
            continue
        covered.update(matches)
        desc = (listing.parent / "desc").read_text(encoding="utf-8").splitlines()
        name = desc[desc.index("%NAME%") + 1]
        version = desc[desc.index("%VERSION%") + 1]
        owners.add((name, version))
        selected = {item for item in installed if item.lower() in matches}
        for item in installed:
            if item.startswith("ucrt64/share/licenses/") and not item.endswith("/"):
                src = msys / item
                if src.is_file():
                    target = pango / src.relative_to(ucrt)
                    target.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(src, target)
                    selected.add(item)
        packages.append((pacman_fields(listing.parent / "desc"), selected))
    if wanted - covered:
        raise RuntimeError(f"Files without package ownership: {sorted(wanted - covered)}")
    (runtime / "msys2-packages.txt").write_text(
        "".join(f"{name} {version}\n" for name, version in sorted(owners)), encoding="utf-8"
    )
    print(f"Native DLL closure: {len(dlls)} files, {len(owners)} packages", flush=True)
    if args.lock_output:
        write_lock(msys, packages, args.lock_output)


if __name__ == "__main__":
    main()
