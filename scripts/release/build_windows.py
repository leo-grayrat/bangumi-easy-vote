"""Build the Windows installation ZIP and its corresponding source ZIP."""
import argparse
import hashlib
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "server"))
from setup_native import ensure_native
APPLICATION = (
    "LICENSE", "README.md", "THIRD_PARTY_NOTICES.md", "Start.bat",
    "package.json", "web", "server", "skills",
    "docs/development.md", "docs/form-import-findings.md", "docs/poster.md",
)


def write_zip(directory, destination):
    with zipfile.ZipFile(destination, "w", zipfile.ZIP_DEFLATED) as archive:
        for file in sorted(directory.rglob("*")):
            if file.is_file():
                archive.write(file, file.relative_to(directory).as_posix())
    with destination.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    destination.with_suffix(".zip.sha256").write_text(
        f"{digest}  {destination.name}\n", encoding="ascii"
    )
    print(f"Built {destination} ({destination.stat().st_size} bytes)", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="easyvote-package-") as temp:
        work = Path(temp)
        stage = work / "application"
        runtime = stage / "runtime"
        source = work / "corresponding-source"
        archive = work / "application.zip"
        subprocess.run(["git", "archive", "--format=zip", f"--output={archive}",
                        "HEAD", "--", *APPLICATION], cwd=ROOT, check=True)
        with zipfile.ZipFile(archive) as application:
            application.extractall(stage)
        # Both the source launcher and the release install the exact same lock.
        ensure_native(runtime)
        # Investigation runs may generate an untracked lock; remove this
        # explicit copy once the real lock has been committed.
        import shutil
        shutil.copy2(ROOT / "server/native-runtime.lock.json", stage / "server/native-runtime.lock.json")
        subprocess.run([sys.executable, str(ROOT / "scripts/release/collect_sources.py"),
                        "--runtime", str(runtime), "--output", str(source)], cwd=ROOT, check=True)
        write_zip(source, output / "Bangumi-Easy-Vote-corresponding-source.zip")
        write_zip(stage, output / "Bangumi-Easy-Vote-win-x64.zip")


if __name__ == "__main__":
    main()
