"""Build the Windows installation ZIP and its corresponding source ZIP."""
import argparse
import hashlib
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parent.parent
APPLICATION = (
    "LICENSE", "README.md", "THIRD_PARTY_NOTICES.md", "Start.bat",
    "package.json", "package-lock.json", "index.html", "images.html", "poster.html",
    "styles.css", "poster.css", "bangumi-components.css", "form-import-findings.md",
    "src", "scripts", "tools/ranking-poster", "skills",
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
    parser.add_argument("--msys-root", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    output = args.output.resolve()
    msys = args.msys_root.resolve()
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="easyvote-package-") as temp:
        work = Path(temp)
        stage = work / "application"
        runtime = stage / "runtime"
        source = work / "corresponding-source"
        archive = work / "application.zip"
        optional = subprocess.check_output(["git", "ls-tree", "--name-only", "HEAD", "--", "docs/development.md"], cwd=ROOT, text=True).splitlines()
        subprocess.run(["git", "archive", "--format=zip", f"--output={archive}",
                        "HEAD", "--", *APPLICATION, *optional], cwd=ROOT, check=True)
        with zipfile.ZipFile(archive) as application:
            application.extractall(stage)
        for script, extra in [
            ("stage-pango.py", []),
            ("collect-release-sources.py", ["--output", str(source)]),
        ]:
            subprocess.run([sys.executable, str(ROOT / "scripts" / script),
                            "--msys-root", str(msys),
                            "--runtime", str(runtime), *extra], cwd=ROOT, check=True)
        write_zip(source, output / "Bangumi-Easy-Vote-corresponding-source.zip")
        write_zip(stage, output / "Bangumi-Easy-Vote-win-x64.zip")


if __name__ == "__main__":
    main()
