"""Install the locked MSYS2 native libraries and launch the Windows app."""
import hashlib
from http.client import IncompleteRead
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
LOCK_PATH = ROOT / "server/native-runtime.lock.json"
SOURCE_REPOSITORY = "https://repo.msys2.org/mingw/sources/"
NATIVE_ITEMS = ("pango", "msys2-packages.txt", "SOURCES.json", "DEPENDENCY-LICENSES.md", "native-runtime.lock.json")


def read_lock():
    return json.loads(LOCK_PATH.read_text(encoding="utf-8"))


def required_files(lock):
    return [Path("pango", *PurePosixPath(name).parts[1:])
            for package in lock["packages"] for name in package["files"]]


def native_present(runtime, lock):
    try:
        recorded = json.loads((runtime / "native-runtime.lock.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    return recorded == lock and all((runtime / name).exists() for name in NATIVE_ITEMS) and all(
        (runtime / name).is_file() for name in required_files(lock)
    )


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
            print(f"Downloaded: {path.name}", flush=True)
            return {"file": path.name, "url": url, "sha256": digest}
        except (OSError, ValueError, IncompleteRead) as error:
            path.unlink(missing_ok=True)
            if attempt == 2 or getattr(error, "code", None) == 404:
                raise
            time.sleep(2 ** attempt)


def native_packages(lock):
    groups = {}
    for package in lock["packages"]:
        groups.setdefault(package["source"], []).append({
            key: package[key] for key in ("name", "version", "licenses", "homepage")
        })
    return groups


def write_metadata(staged, lock):
    (staged / "native-runtime.lock.json").write_text(
        json.dumps(lock, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    (staged / "msys2-packages.txt").write_text(
        "".join(f"{p['name']} {p['version']}\n" for p in lock["packages"]), encoding="utf-8")
    sources = [{"file": filename, "url": SOURCE_REPOSITORY + filename, "packages": packages}
               for filename, packages in native_packages(lock).items()]
    (staged / "SOURCES.json").write_text(
        json.dumps({"msys2Sources": sources}, indent=2) + "\n", encoding="utf-8")
    lines = ["# MSYS2 native runtime licenses", "",
             "| Package | Version | License | Source |", "| --- | --- | --- | --- |"]
    for package in lock["packages"]:
        name = package["name"]
        license = "; ".join(package["licenses"]).replace("|", r"\|") or "See upstream license"
        lines.append(f"| {name} | {package['version']} | {license} | [Package](https://packages.msys2.org/packages/{name}) |")
    lines += ["", "Original licenses: pango/share/licenses/. Corresponding source URLs: SOURCES.json.", ""]
    (staged / "DEPENDENCY-LICENSES.md").write_text("\n".join(lines), encoding="utf-8")


def extract_package(package, archive, work):
    # Use the OS archive utility (libarchive on Windows); do not install MSYS2
    # or run any package installation scripts on the user's machine.
    tar = Path(os.environ["SystemRoot"]) / "System32/tar.exe" if os.name == "nt" else "tar"
    # Windows tar.exe can mangle Unicode absolute paths passed to -T.
    # Let CreateProcess set the working directory; all archive arguments are ASCII.
    subprocess.run([str(tar), "-xf", archive.name, "-C", "extracted",
                    "--", *package["files"]], cwd=work, check=True)


def download_native(runtime, lock):
    runtime.mkdir(parents=True, exist_ok=True)
    total = sum(p["size"] for p in lock["packages"])
    print(f"Installing {len(lock['packages'])} locked MSYS2 packages ({total / 1048576:.1f} MiB)...", flush=True)
    with tempfile.TemporaryDirectory(prefix="native-", dir=runtime) as temp:
        work = Path(temp)
        extracted = work / "extracted"
        extracted.mkdir()
        for package in lock["packages"]:
            archive = work / package["archive"]
            download(lock["repository"] + package["archive"], archive, package["sha256"])
            extract_package(package, archive, work)
            archive.unlink()
        staged = work / "staged"
        staged.mkdir()
        (extracted / "ucrt64").rename(staged / "pango")
        write_metadata(staged, lock)
        if not native_present(staged, lock):
            raise ValueError("Verified packages are missing locked native runtime files.")
        # Don't touch the existing runtime until download and extraction pass.
        backup = work / "backup"
        backup.mkdir()
        moved = []
        installed = []
        try:
            for name in NATIVE_ITEMS:
                target = runtime / name
                if target.exists():
                    target.rename(backup / name)
                    moved.append(name)
                (staged / name).rename(target)
                installed.append(name)
        except OSError:
            for name in reversed(installed):
                (runtime / name).rename(staged / name)
            for name in reversed(moved):
                (backup / name).rename(runtime / name)
            raise
    print("Native rendering libraries ready.", flush=True)


def ensure_native(runtime, lock=None):
    lock = read_lock() if lock is None else lock
    if native_present(runtime, lock):
        return False
    download_native(runtime, lock)
    return True


def configure_native(runtime):
    dlls = str((runtime / "pango/bin").resolve())
    os.environ["WEASYPRINT_DLL_DIRECTORIES"] = dlls
    os.environ["FONTCONFIG_PATH"] = "runtime/pango/etc/fonts"
    os.environ["FONTCONFIG_FILE"] = "fonts.conf"
    os.environ["PATH"] = os.pathsep.join((dlls, os.environ.get("PATH", "")))


def main():
    runtime = ROOT / "runtime"
    try:
        lock = read_lock()
        downloaded = ensure_native(runtime, lock)
        configure_native(runtime)
        if "--check" in sys.argv[1:]:
            # Existing real rendering check, in a separate process so a failed
            # DLL import does not affect a retry with the restored runtime.
            command = [sys.executable, "-X", "utf8", str(ROOT / "server/app.py"), "--check"]
            if subprocess.run(command, cwd=ROOT).returncode == 0:
                return 0
            if not downloaded:
                download_native(runtime, lock)
                return subprocess.run(command, cwd=ROOT).returncode
            return 1
    except (OSError, ValueError, subprocess.CalledProcessError, IncompleteRead) as error:
        print(f"Native runtime setup failed: {error}", file=sys.stderr, flush=True)
        return 1
    # The app imports WeasyPrint; configure DLL discovery before importing it.
    from app import main as start
    start()
    return 0


if __name__ == "__main__":
    sys.exit(main())
