"""Windows startup: prepare native dependencies, then run the existing app."""
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1]
# Reuse the native files of the tested release, not its application code.
NATIVE_RELEASE = "v1.2.0"
NATIVE_URL = (
    "https://github.com/leo-grayrat/bangumi-easy-vote/releases/download/"
    f"{NATIVE_RELEASE}/Bangumi-Easy-Vote-win-x64.zip"
)
NATIVE_SHA256 = "838eb9b1c04396589f4d8a3596600f2c5dcb8532366bd5fbf8f3eae44373d3a1"
NATIVE_ITEMS = ("pango", "msys2-packages.txt", "SOURCES.json", "DEPENDENCY-LICENSES.md")
REQUIRED_FILES = (
    "pango/bin/libgobject-2.0-0.dll",
    "pango/bin/libpango-1.0-0.dll",
    "pango/bin/libpangoft2-1.0-0.dll",
    "pango/bin/libharfbuzz-0.dll",
    "pango/bin/libharfbuzz-subset-0.dll",
    "pango/bin/libfontconfig-1.dll",
    "pango/etc/fonts/fonts.conf",
    *NATIVE_ITEMS[1:],
)


def native_present(runtime):
    return all((runtime / name).is_file() for name in REQUIRED_FILES)


def download_native(runtime):
    runtime.mkdir(parents=True, exist_ok=True)
    print(f"Installing native rendering libraries from {NATIVE_RELEASE}...", flush=True)
    with tempfile.TemporaryDirectory(prefix="native-", dir=runtime) as temp:
        work = Path(temp)
        archive = work / "release.zip"
        with urllib.request.urlopen(NATIVE_URL, timeout=60) as response, archive.open("wb") as output:
            shutil.copyfileobj(response, output)
        with archive.open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != NATIVE_SHA256:
                raise ValueError("Native runtime download SHA256 mismatch.")
        with zipfile.ZipFile(archive) as package:
            members = [
                name for name in package.namelist()
                if name.startswith("runtime/pango/")
                or name in {f"runtime/{item}" for item in NATIVE_ITEMS[1:]}
            ]
            package.extractall(work / "staged", members)
        staged = work / "staged/runtime"
        if not native_present(staged):
            raise ValueError("Verified archive is missing native runtime files.")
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


def ensure_native(runtime):
    if native_present(runtime):
        return False
    download_native(runtime)
    return True


def configure_native(runtime):
    dlls = str((runtime / "pango/bin").resolve())
    os.environ["WEASYPRINT_DLL_DIRECTORIES"] = dlls
    os.environ["FONTCONFIG_PATH"] = str(runtime / "pango/etc/fonts")
    os.environ["FONTCONFIG_FILE"] = "fonts.conf"
    os.environ["PATH"] = os.pathsep.join((dlls, os.environ.get("PATH", "")))


def main():
    runtime = ROOT / "runtime"
    try:
        downloaded = ensure_native(runtime)
        configure_native(runtime)
        if "--check" in sys.argv[1:]:
            # Existing real rendering check, in a separate process so a failed
            # DLL import does not affect a retry with the restored runtime.
            command = [sys.executable, "-X", "utf8", str(ROOT / "server/app.py"), "--check"]
            if subprocess.run(command, cwd=ROOT).returncode == 0:
                return 0
            if not downloaded:
                download_native(runtime)
                return subprocess.run(command, cwd=ROOT).returncode
            return 1
    except (OSError, ValueError, zipfile.BadZipFile) as error:
        print(f"Native runtime setup failed: {error}", file=sys.stderr, flush=True)
        return 1
    # The app imports WeasyPrint; configure DLL discovery before importing it.
    from app import main as start
    start()
    return 0


if __name__ == "__main__":
    sys.exit(main())
