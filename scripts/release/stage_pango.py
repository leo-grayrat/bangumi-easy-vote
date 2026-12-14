"""Stage only the Windows DLL closure of WeasyPrint's native entry points."""
import argparse
from pathlib import Path
import shutil
import subprocess
import pefile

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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--msys-root", type=Path, required=True)
    parser.add_argument("--runtime", type=Path, required=True)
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
        for item in installed:
            if item.startswith("ucrt64/share/licenses/") and not item.endswith("/"):
                src = msys / item
                if src.is_file():
                    target = pango / src.relative_to(ucrt)
                    target.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(src, target)
    if wanted - covered:
        raise RuntimeError(f"Files without package ownership: {sorted(wanted - covered)}")
    (runtime / "msys2-packages.txt").write_text(
        "".join(f"{name} {version}\n" for name, version in sorted(owners)), encoding="utf-8"
    )
    print(f"Native DLL closure: {len(dlls)} files, {len(owners)} packages", flush=True)


if __name__ == "__main__":
    main()
