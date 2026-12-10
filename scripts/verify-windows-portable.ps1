param([Parameter(Mandatory=$true)][string]$Zip)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$work = Join-Path ([IO.Path]::GetTempPath()) ('easyvote verify ' + [guid]::NewGuid())
$root = Join-Path $work '测试 安装版'
$existing = Join-Path $work 'existing'
$oldPath = $env:PATH
$systemPython = (Get-Command python.exe).Source
$systemNode = (Get-Command node.exe).Source
try {
    Expand-Archive $Zip $root
    $runtime = Join-Path $root 'runtime'
    foreach ($file in @('LICENSE','THIRD_PARTY_NOTICES.md','runtime/SOURCES.json','runtime/DEPENDENCY-LICENSES.md','Install.bat','Start.bat')) {
        if (!(Test-Path (Join-Path $root $file))) { throw "Missing license or source record: $file" }
    }
    foreach ($file in @('runtime/node','runtime/python','runtime/managed-python','runtime/tools','runtime/node.exe','.venv')) {
        if (Test-Path (Join-Path $root $file)) { throw "Unexpected bundled language runtime: $file" }
    }
    # Verify reuse of a known compatible external environment.
    Expand-Archive $Zip $existing
    Push-Location $existing
    try {
        $env:PATH = "$(Split-Path $systemNode);$(Split-Path $systemPython);$env:SystemRoot\System32;$env:SystemRoot"
        & $systemNode (Join-Path $repo 'tests/portable-launcher-smoke.mjs') $existing --first-launch
        if (Test-Path 'runtime/node/node.exe') { throw 'Compatible Node.js was not reused' }
        if (Test-Path 'runtime/managed-python') {
            if (Get-ChildItem 'runtime/managed-python' -Directory -ErrorAction SilentlyContinue) { throw 'Compatible Python was not reused' }
        }
        & $systemNode (Join-Path $repo 'tests/portable-launcher-smoke.mjs') $existing
    } finally { Pop-Location }

    # Incompatible external runtimes must be left unchanged. Hide the runner's
    # other installations from uv discovery to exercise the private fallback.
    $oldNode = $env:EASYVOTE_TEST_OLD_NODE
    $oldPython = $env:EASYVOTE_TEST_OLD_PYTHON
    if (!$oldNode -or !$oldPython) { throw 'Missing incompatible runtime test fixtures' }
    $oldNodeHash = (Get-FileHash $oldNode).Hash
    $oldPythonHash = (Get-FileHash $oldPython).Hash
    $env:PATH = "$(Split-Path $oldNode);$(Split-Path $oldPython);$env:SystemRoot\System32;$env:SystemRoot"
    $env:UV_PYTHON_NO_REGISTRY = '1'
    foreach ($name in @('PYTHONHOME','PYTHONPATH','VIRTUAL_ENV','CONDA_PREFIX','BANGUMI_VOTE_PYTHON','WEASYPRINT_DLL_DIRECTORIES','FONTCONFIG_FILE','FONTCONFIG_PATH')) {
        Remove-Item "Env:$name" -ErrorAction SilentlyContinue
    }
    Push-Location $root
    try {
        # A foreign venv must never be overwritten.
        New-Item -ItemType Directory '.venv' | Out-Null
        Set-Content '.venv/foreign.txt' 'keep me'
        $PSNativeCommandUseErrorActionPreference = $false
        & cmd.exe /d /c Start.bat -Yes -NoBrowser
        if ($LASTEXITCODE -eq 0 -or (Get-Content '.venv/foreign.txt') -ne 'keep me') { throw 'Foreign venv not protected' }
        $PSNativeCommandUseErrorActionPreference = $true
        Remove-Item '.venv' -Recurse -Force
        & $systemNode (Join-Path $repo 'tests/portable-launcher-smoke.mjs') $root --first-launch
        $node = Join-Path $runtime 'node/node.exe'
        $python = Join-Path $root '.venv/Scripts/python.exe'
        if (!(Test-Path $node)) { throw 'Missing private Node.js' }
        if (!(Get-ChildItem (Join-Path $runtime 'managed-python') -Directory)) { throw 'Missing private Python' }
        if ((Get-FileHash $oldNode).Hash -ne $oldNodeHash -or (Get-FileHash $oldPython).Hash -ne $oldPythonHash) { throw 'External runtime modified' }
        $nodeTime = (Get-Item $node).LastWriteTimeUtc
        $pythonTime = (Get-Item $python).LastWriteTimeUtc
        $readyTime = (Get-Item (Join-Path $root '.venv/.easyvote-ready')).LastWriteTimeUtc
        & $node (Join-Path $repo 'tests/portable-launcher-smoke.mjs') $root
        if ((Get-Item (Join-Path $root '.venv/.easyvote-ready')).LastWriteTimeUtc -ne $readyTime) { throw 'Normal startup repeated installation' }
        if ((Get-Item $node).LastWriteTimeUtc -ne $nodeTime -or (Get-Item $python).LastWriteTimeUtc -ne $pythonTime) {
            throw 'Repeat installation replaced an existing runtime'
        }
        & cmd.exe /d /c Install.bat -Yes
        $dll = Join-Path $runtime 'pango/bin'
        $env:BANGUMI_VOTE_PYTHON = $python
        $env:WEASYPRINT_DLL_DIRECTORIES = $dll
        $env:FONTCONFIG_PATH = Join-Path $runtime 'pango/etc/fonts'
        $env:FONTCONFIG_FILE = Join-Path $env:FONTCONFIG_PATH 'fonts.conf'
        $env:PATH = "$dll;$env:PATH"
        $check = @'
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
'@
        & $python -X utf8 -c $check
        Copy-Item (Join-Path $repo 'tests') $root -Recurse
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
