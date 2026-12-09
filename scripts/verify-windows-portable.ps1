param([Parameter(Mandatory=$true)][string]$Zip)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$work = Join-Path ([IO.Path]::GetTempPath()) ('easyvote verify ' + [guid]::NewGuid())
$root = Join-Path $work '测试 便携版'
$oldPath = $env:PATH
try {
    Expand-Archive $Zip $root
    $runtime = Join-Path $root 'runtime'
    foreach ($file in @('LICENSE','THIRD_PARTY_NOTICES.md','runtime/DEPENDENCIES.txt','runtime/SOURCES.json','runtime/DEPENDENCY-LICENSES.md','runtime/NODE-LICENSE.txt','runtime/python/LICENSE.txt')) {
        if (!(Test-Path (Join-Path $root $file))) { throw "Missing license or source record: $file" }
    }
    $node = Join-Path $runtime 'node.exe'
    $python = Join-Path $runtime 'python/python.exe'
    $dll = Join-Path $runtime 'pango/bin'
    # Deliberately remove the runner's Python, Node, MSYS2 and other toolchains.
    $env:PATH = "$env:SystemRoot\System32;$env:SystemRoot"
    foreach ($name in @('PYTHONHOME','PYTHONPATH','VIRTUAL_ENV','CONDA_PREFIX','BANGUMI_VOTE_PYTHON','WEASYPRINT_DLL_DIRECTORIES','FONTCONFIG_FILE','FONTCONFIG_PATH')) {
        Remove-Item "Env:$name" -ErrorAction SilentlyContinue
    }
    & $node (Join-Path $repo 'tests/portable-launcher-smoke.mjs') $root
    $env:BANGUMI_VOTE_PYTHON = $python
    $env:WEASYPRINT_DLL_DIRECTORIES = $dll
    $env:FONTCONFIG_PATH = Join-Path $runtime 'pango/etc/fonts'
    $env:FONTCONFIG_FILE = Join-Path $env:FONTCONFIG_PATH 'fonts.conf'
    $env:PATH = "$dll;$env:PATH"
    # Confirm the actual loaded libraries are bundled, not found on the runner.
    $check = @'
import ctypes, pathlib, sys
from weasyprint import HTML
import fitz, lxml, requests
HTML(string='<p>Portable 中文</p>').write_pdf()
kernel = ctypes.windll.kernel32
kernel.GetModuleHandleW.argtypes = [ctypes.c_wchar_p]
kernel.GetModuleHandleW.restype = ctypes.c_void_p
kernel.GetModuleFileNameW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_uint]
root = pathlib.Path(sys.executable).resolve().parent.parent
for name in ('libpango-1.0-0.dll','libfontconfig-1.dll'):
    handle = kernel.GetModuleHandleW(name)
    assert handle, name
    buffer = ctypes.create_unicode_buffer(32768)
    assert kernel.GetModuleFileNameW(handle, buffer, len(buffer))
    actual = pathlib.Path(buffer.value).resolve()
    assert actual.is_relative_to(root), actual
    print(actual)
assert pathlib.Path(fitz.__file__).resolve().is_relative_to(root)
'@
    & $python -X utf8 -c $check
    # Tests are copied only into the extracted test copy, not the shipped ZIP.
    Copy-Item (Join-Path $repo 'tests') $root -Recurse
    Push-Location $root
    try {
        & $node --test tests/poster-page.test.mjs tests/poster-renderer.test.mjs tests/poster-six-modes.test.mjs
        & $python -X utf8 -m unittest discover -s tools/ranking-poster -p test_render.py
        & $node --test tests/yuc-source-renderer.integration.mjs
        & $python -X utf8 tests/yuc-renderer-unit.py
        & $node tests/yuc-live-validation.mjs 202607 sample
    } finally { Pop-Location }
} finally {
    $env:PATH = $oldPath
    if (Test-Path $work) { Remove-Item $work -Recurse -Force }
}
