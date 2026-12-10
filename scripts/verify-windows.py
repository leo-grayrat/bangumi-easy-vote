"""Exercise the extracted package with existing and missing Windows runtimes."""
import argparse
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parent.parent
SYSTEM = Path(os.environ["SystemRoot"])
SMOKE = ROOT / "tests/portable-launcher-smoke.mjs"


def run(*args, cwd, env, **kwargs):
    subprocess.run([str(arg) for arg in args], cwd=cwd, env=env, check=True, **kwargs)


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def digest(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def smoke(node, directory, env, first=False):
    run(node, SMOKE, directory, *(["--first-launch"] if first else []), cwd=directory, env=env)


def font_probe(directory, env):
    dll = directory / "runtime/pango/bin"
    python = directory / ".venv/Scripts/python.exe"
    env = dict(env, WEASYPRINT_DLL_DIRECTORIES=str(dll),
               FONTCONFIG_PATH="runtime/pango/etc/fonts", FONTCONFIG_FILE="fonts.conf",
               PATH=os.pathsep.join([str(dll), env["PATH"]]))
    result = subprocess.run([str(python), "-X", "utf8", "-c", """
import hashlib
import pymupdf
from weasyprint import HTML
pdf = HTML(string='<p style="font-family:sans-serif">Portable 中文 日本語 ABC 123</p>'
                  '<p style="font-family:serif">Portable 中文 日本語 ABC 123</p>').write_pdf()
with pymupdf.open(stream=pdf, filetype='pdf') as doc:
    page = doc[0]
    assert '中文' in page.get_text(), page.get_text()
    print(hashlib.sha256(page.get_pixmap().samples).hexdigest())
"""], cwd=directory, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace", check=True)
    check("Fontconfig error" not in result.stderr, result.stderr)
    check(len(result.stdout.strip()) == 64, result.stdout)
    return result.stdout.strip()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--zip", type=Path, required=True)
    parser.add_argument("--old-node", type=Path, required=True)
    parser.add_argument("--old-python", type=Path, required=True)
    args = parser.parse_args()
    node = Path(shutil.which("node.exe"))
    python = Path(sys.executable)
    cmd = SYSTEM / "System32/cmd.exe"
    clean = dict(os.environ)
    for key in ("PYTHONHOME", "PYTHONPATH", "VIRTUAL_ENV", "CONDA_PREFIX", "BANGUMI_VOTE_PYTHON",
                "WEASYPRINT_DLL_DIRECTORIES", "FONTCONFIG_PATH", "FONTCONFIG_FILE"):
        clean.pop(key, None)
    system_path = [str(SYSTEM / "System32"), str(SYSTEM)]
    with tempfile.TemporaryDirectory(prefix="easyvote verify ") as temp:
        existing = Path(temp) / "existing"
        root = Path(temp) / "测试 安装版"
        for directory in (existing, root):
            with zipfile.ZipFile(args.zip) as archive:
                archive.extractall(directory)
            for file in ("LICENSE", "THIRD_PARTY_NOTICES.md", "runtime/SOURCES.json",
                         "runtime/DEPENDENCY-LICENSES.md", "Start.bat"):
                check((directory / file).is_file(), f"Missing {file}")
            for file in ("runtime/node", "runtime/python", "runtime/managed-python", "runtime/tools", ".venv"):
                check(not (directory / file).exists(), f"Unexpected bundled runtime: {file}")
        env = dict(clean, PATH=os.pathsep.join([str(node.parent), str(python.parent), *system_path]))
        smoke(node, existing, env, first=True)
        check(not (existing / "runtime/node").exists(), "Compatible Node.js was not reused")
        managed = existing / "runtime/managed-python"
        check(not managed.exists() or not any(managed.iterdir()), "Compatible Python was not reused")
        smoke(node, existing, env)

        old_node, old_python = args.old_node, args.old_python
        hashes = digest(old_node), digest(old_python)
        env = dict(clean, PATH=os.pathsep.join([str(old_node.parent), str(old_python.parent), *system_path]),
                   UV_PYTHON_NO_REGISTRY="1")
        foreign = root / ".venv"
        foreign.mkdir()
        (foreign / "foreign.txt").write_text("keep me", encoding="utf-8")
        result = subprocess.run([str(node), "scripts/launch.mjs", "--yes", "--no-browser"],
                                cwd=root, env=env, timeout=30)
        check(result.returncode != 0 and (foreign / "foreign.txt").read_text() == "keep me", "Foreign venv not protected")
        shutil.rmtree(foreign)
        smoke(node, root, env, first=True)
        local_node = root / "runtime/node/node.exe"
        local_python = root / ".venv/Scripts/python.exe"
        ready = root / ".venv/.easyvote-ready"
        check(local_node.is_file(), "Missing private Node.js")
        check(any((root / "runtime/managed-python").iterdir()), "Missing private Python")
        check((digest(old_node), digest(old_python)) == hashes, "External runtime modified")
        tracked = [local_node, local_python, ready]
        times = [file.stat().st_mtime_ns for file in tracked]
        smoke(local_node, root, env)
        check([file.stat().st_mtime_ns for file in tracked] == times, "Normal startup repeated installation")
        run(cmd, "/d", "/c", "Start.bat", "--yes", "--repair", cwd=root, env=env)
        dll = root / "runtime/pango/bin"
        check(font_probe(existing, env) == font_probe(root, env), "Font rendering differs in Unicode installation path")
        print("Fontconfig: ASCII and Unicode installation paths render identical text", flush=True)
        env.update(BANGUMI_VOTE_PYTHON=str(local_python), WEASYPRINT_DLL_DIRECTORIES=str(dll),
                   FONTCONFIG_PATH="runtime/pango/etc/fonts", FONTCONFIG_FILE="fonts.conf",
                   PATH=os.pathsep.join([str(dll), env["PATH"]]))
        run(local_python, "-X", "utf8", "-c", """
import ctypes, pathlib, sys, os
from weasyprint import HTML
import pymupdf, lxml, requests
HTML(string='<p>Portable 中文</p>').write_pdf()
kernel = ctypes.windll.kernel32
kernel.GetModuleHandleW.argtypes = [ctypes.c_wchar_p]
kernel.GetModuleHandleW.restype = ctypes.c_void_p
kernel.GetModuleFileNameW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_uint]
root = pathlib.Path(os.environ['WEASYPRINT_DLL_DIRECTORIES']).resolve()
for name in ('libpango-1.0-0.dll','libfontconfig-1.dll'):
    handle = kernel.GetModuleHandleW(name)
    assert handle, name
    buffer = ctypes.create_unicode_buffer(32768)
    assert kernel.GetModuleFileNameW(handle, buffer, len(buffer))
    assert pathlib.Path(buffer.value).resolve().is_relative_to(root), buffer.value
assert pathlib.Path(pymupdf.__file__).resolve().is_relative_to(pathlib.Path(sys.prefix).resolve())
""", cwd=root, env=env)
        shutil.copytree(ROOT / "tests", root / "tests")
        run(local_node, "--test", "tests/poster-page.test.mjs", "tests/poster-renderer.test.mjs",
            "tests/poster-six-modes.test.mjs", cwd=root, env=env)
        run(local_python, "-X", "utf8", "-m", "unittest", "discover", "-s", "tools/ranking-poster",
            "-p", "test_render.py", cwd=root, env=env)
        run(local_node, "--test", "tests/yuc-source-renderer.integration.mjs", cwd=root, env=env)
        run(local_python, "-X", "utf8", "tests/yuc-renderer-unit.py", cwd=root, env=env)
        run(local_node, "tests/yuc-live-validation.mjs", "202607", "sample", cwd=root, env=env)


if __name__ == "__main__":
    main()
