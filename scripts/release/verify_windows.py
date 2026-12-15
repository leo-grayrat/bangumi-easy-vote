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

ROOT = Path(__file__).resolve().parents[2]
SYSTEM = Path(os.environ["SystemRoot"])
SMOKE = ROOT / "tests/release/portable-launcher-smoke.mjs"


def run(*args, cwd, env, **kwargs):
    subprocess.run([str(arg) for arg in args], cwd=cwd, env=env, check=True, **kwargs)


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def digest(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def smoke(node, directory, env, first=False):
    flags = ["--first-launch"] if first else ["--browser-check"]
    run(node, SMOKE, directory, *flags, cwd=directory, env=env)


def uv_command(directory, env, *args):
    uv = directory / "runtime/tools/uv.exe"
    if not uv.exists():
        uv = shutil.which("uv.exe",path=env["PATH"])
    check(uv, "uv not found")
    dll = directory / "runtime/pango/bin"
    env = dict(env, UV_CACHE_DIR=str(directory/"runtime/uv-cache"),
               UV_PYTHON_INSTALL_DIR=str(directory/"runtime/managed-python"),
               UV_PYTHON_BIN_DIR=str(directory/"runtime/tools"),
               UV_NO_MODIFY_PATH="1", UV_PYTHON_INSTALL_REGISTRY="0",
               UV_PYTHON_INSTALL_BIN="0", UV_PYTHON_PREFERENCE="system",
               WEASYPRINT_DLL_DIRECTORIES=str(dll),
               FONTCONFIG_PATH="runtime/pango/etc/fonts", FONTCONFIG_FILE="fonts.conf",
               PATH=os.pathsep.join([str(dll),env["PATH"]]))
    command = [str(uv),"run","--no-config","--no-project","--isolated",
               "--python","cpython-3.13-windows-x86_64-none","--with-requirements",
               "server/requirements.lock","--no-build",*map(str,args)]
    return command,env

def uv_run(directory,env,*args,**kwargs):
    command,env = uv_command(directory,env,*args)
    return subprocess.run(command,cwd=directory,env=env,check=True,**kwargs)

def font_probe(directory, env):
    result = uv_run(directory,env,"python","-X","utf8","-c","""
import hashlib
import pymupdf
from weasyprint import HTML
pdf = HTML(string='<p style="font-family:sans-serif">Portable 中文 日本語 ABC 123</p>'
                  '<p style="font-family:serif">Portable 中文 日本語 ABC 123</p>').write_pdf()
with pymupdf.open(stream=pdf, filetype='pdf') as doc:
    page = doc[0]
    assert '中文' in page.get_text(), page.get_text()
    print(hashlib.sha256(page.get_pixmap().samples).hexdigest())
""", capture_output=True, text=True, encoding="utf-8", errors="replace")
    check("Fontconfig error" not in result.stderr, result.stderr)
    check(len(result.stdout.strip()) == 64, result.stdout)
    return result.stdout.strip()


def verify_source_checkout(node, python, cmd, clean, system_path, temp, packaged):
    source = Path(temp) / "测试 源码"
    archive = Path(temp) / "checkout.zip"
    subprocess.run(["git", "archive", "--format=zip", f"--output={archive}", "HEAD"], cwd=ROOT, check=True)
    with zipfile.ZipFile(archive) as checkout:
        checkout.extractall(source)
    check(not (source / "runtime").exists(), "Source checkout unexpectedly has runtime")
    app_hash = digest(source / "server/app.py")
    env = dict(clean, PATH=os.pathsep.join([str(python.parent), *system_path]))
    smoke(node, source, env, first=True)
    pango = source / "runtime/pango/bin/libpango-1.0-0.dll"
    check(pango.is_file(), "Missing automatically installed Pango")
    native_hash = digest(pango)
    check(native_hash == digest(packaged / 'runtime/pango/bin/libpango-1.0-0.dll'), 'Source and release Pango differ')
    native_mtime = pango.stat().st_mtime_ns
    smoke(node, source, env)
    check(pango.stat().st_mtime_ns == native_mtime, "Native runtime unexpectedly reinstalled")
    check(font_probe(source, env), "Source native rendering failed")
    # Repair must also handle a DLL which exists but cannot be loaded.
    pango.write_bytes(b"corrupt")
    run(cmd, "/d", "/c", "Start.bat", "--yes", "--repair", cwd=source, env=env)
    check(digest(pango) == native_hash, "Corrupt Pango was not restored")
    font_probe(source, env)
    pango.unlink()
    run(cmd, "/d", "/c", "Start.bat", "--yes", "--repair", cwd=source, env=env)
    check(digest(pango) == native_hash, "Missing Pango was not restored")
    check(digest(source / "server/app.py") == app_hash, "Source code was overwritten")
    print("Clean source checkout startup, native reuse, and repair passed", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--zip", type=Path, required=True)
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
                         "runtime/DEPENDENCY-LICENSES.md", "runtime/native-runtime.lock.json",
                         "server/native-runtime.lock.json", "Start.bat"):
                check((directory / file).is_file(), f"Missing {file}")
            for file in ("scripts", "tests", "docs/history.md", "package-lock.json"):
                check(not (directory / file).exists(), f"Unexpected development file: {file}")
            for file in ("package.json", "skills/anime-survey/SKILL.md", "docs/poster.md",
                         "server/requirements.lock", "web/src/poster/model.js"):
                check((directory / file).is_file(), f"Missing {file}")
            for file in ("runtime/node", "runtime/python", "runtime/managed-python", "runtime/tools", ".venv"):
                check(not (directory / file).exists(), f"Unexpected bundled runtime: {file}")
        # The test harness has Node, but the launched package never sees it on PATH.
        env = dict(clean, PATH=os.pathsep.join([str(python.parent),*system_path]))
        smoke(node, existing, env, first=True)
        check(not (existing / "runtime/node").exists(),"Unexpected Node installation")
        managed = existing / "runtime/managed-python"
        check(not managed.exists() or not any(managed.iterdir()),"Compatible Python was not reused")
        smoke(node, existing, env)

        old_python = args.old_python
        old_hash = digest(old_python)
        env = dict(clean, PATH=os.pathsep.join([str(old_python.parent),*system_path]),
                   UV_PYTHON_NO_REGISTRY="1")
        foreign = root / ".venv"
        foreign.mkdir()
        (foreign / "foreign.txt").write_text("keep me",encoding="utf-8")
        smoke(node,root,env,first=True)
        check((foreign/"foreign.txt").read_text()=="keep me","Foreign venv modified")
        check(not (root/"runtime/node").exists(),"Unexpected Node installation")
        check(any((root/"runtime/managed-python").iterdir()),"Missing private Python")
        check(digest(old_python)==old_hash,"External Python modified")
        smoke(node,root,env)
        # A second invocation must be able to use the installed cached environment offline.
        uv_run(root,env,"--offline","python","-c","import flask,waitress,weasyprint,pymupdf,diskcache")
        run(cmd,"/d","/c","Start.bat","--yes","--repair",cwd=root,env=env)
        check(font_probe(existing,env)==font_probe(root,env),"Font rendering differs in Unicode installation path")
        print("Fontconfig: ASCII and Unicode installation paths render identical text",flush=True)
        uv_run(root,env,"python","-X","utf8","-c","""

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
cache = pathlib.Path(os.environ['UV_CACHE_DIR']).resolve()
assert sys.prefix != sys.base_prefix, "Expected an isolated Python environment"
for module in (pymupdf, lxml, requests):
    location = pathlib.Path(module.__file__).resolve()
    assert location.is_relative_to(cache), location
""")
        # Exercise the packaged native renderer and server, not the full source unit suite.
        for relative in ("tests/integration/test_yuc_renderer.py",
                         "tests/integration/yuc-live-validation.mjs", "tests/unit/test_server.py"):
            destination = root / relative
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(ROOT / relative, destination)
        uv_run(root,env,"python","-X","utf8","tests/integration/test_yuc_renderer.py")
        uv_run(root,env,"python","-X","utf8","tests/unit/test_server.py")
        uv_run(root,env,node,"tests/integration/yuc-live-validation.mjs","202607","sample")
        verify_source_checkout(node, python, cmd, clean, system_path, temp, existing)


if __name__ == "__main__":
    main()
