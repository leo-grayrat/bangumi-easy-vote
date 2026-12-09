param(
    [Parameter(Mandatory=$true)][ValidateSet('Install','Start')][string]$Mode,
    [switch]$Yes,
    [switch]$NoBrowser
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $root
$runtime = Join-Path $root 'runtime'
$venv = Join-Path $root '.venv'
$python = Join-Path $venv 'Scripts/python.exe'
$owner = Join-Path $venv '.easyvote-managed'
$ready = Join-Path $venv '.easyvote-ready'
$lock = Join-Path $PSScriptRoot 'yuc-renderer-requirements.lock'
$nodeLocal = Join-Path $runtime 'node/node.exe'
$uvLocal = Join-Path $runtime 'tools/uv.exe'
$pango = Join-Path $runtime 'pango'
$nodeVersion = '24.24.0'
$uvVersion = '0.13.13'
$uvSha = 'b656d0fee47bfac6d2656743c74131b248aaadcfa7359fa0b0c05b07d8ed576a'

function Run($exe, [string[]]$arguments) {
    & $exe @arguments
    if ($LASTEXITCODE -ne 0) { throw "命令失败 ($LASTEXITCODE): $exe $($arguments -join ' ')" }
}
function Probe($exe, [string[]]$arguments) {
    if (!$exe) { return $null }
    try {
        $result = & $exe @arguments 2>$null
        if ($LASTEXITCODE -eq 0) { return ($result | Select-Object -Last 1) }
    } catch {}
    return $null
}
function Find-Node {
    $candidates = @((Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source), $nodeLocal)
    foreach ($exe in $candidates) {
        if ($exe -and (Probe $exe @('-p','Number(process.versions.node.split(''.'')[0]) >= 20 && process.arch === ''x64'' ? ''ok'' : ''no''')) -eq 'ok') { return $exe }
    }
    return $null
}
function Find-UV {
    foreach ($exe in @((Get-Command uv.exe -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source), $uvLocal)) {
        $version = Probe $exe @('--version')
        if ($version -match '^uv (\d+)\.(\d+)\.(\d+)') {
            if ([version]("$($Matches[1]).$($Matches[2]).$($Matches[3])") -ge [version]'0.9.18') { return $exe }
        }
    }
    return $null
}
function Test-Python($exe) {
    return (Probe $exe @('-I','-c','import sys,platform; print(''ok'' if sys.implementation.name==''cpython'' and sys.version_info[:2]==(3,13) and platform.machine().lower() in (''amd64'',''x86_64'') else ''no'')')) -eq 'ok'
}
function Find-Python($uv) {
    # Existing compatible project environment or system CPython first.
    if ((Test-Path $owner) -and (Test-Python $python)) { return $python }
    # Do not invoke the Windows Store / Python install manager aliases:
    # they may install a missing interpreter before the confirmation prompt.
    $system = Get-Command python.exe -ErrorAction SilentlyContinue
    if ($system -and $system.Source -notmatch '\\WindowsApps\\' -and (Test-Python $system.Source)) { return $system.Source }
    if ($uv) {
        $candidate = Probe $uv @('--no-config','python','find','--system','--no-python-downloads','3.13')
        if (Test-Python $candidate) { return $candidate }
    }
    return $null
}
function Fetch-Zip($url, $sha, $filename) {
    $temp = Join-Path ([IO.Path]::GetTempPath()) ('easyvote-' + [guid]::NewGuid())
    New-Item -ItemType Directory -Path $temp | Out-Null
    try {
        $zip = Join-Path $temp $filename
        Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $zip
        if ((Get-FileHash $zip -Algorithm SHA256).Hash.ToLowerInvariant() -ne $sha.ToLowerInvariant()) { throw "下载校验失败: $filename" }
        Expand-Archive -Path $zip -DestinationPath (Join-Path $temp 'unpacked')
        return $temp
    } catch {
        Remove-Item $temp -Recurse -Force
        throw
    }
}
function Install-Node {
    $name = "node-v$nodeVersion-win-x64"
    $url = "https://nodejs.org/dist/v$nodeVersion"
    $sums = (Invoke-WebRequest -UseBasicParsing "$url/SHASUMS256.txt").Content -split '\r?\n'
    $line = @($sums | Where-Object { $_ -match ('^[a-f0-9]{64}\s+\*?' + [regex]::Escape("$name.zip") + '$') })
    if ($line.Count -ne 1) { throw '无法获取 Node.js 校验值' }
    $temp = Fetch-Zip "$url/$name.zip" (($line[0] -split '\s+')[0]) "$name.zip"
    try {
        $dir = Join-Path $runtime 'node'
        New-Item -ItemType Directory -Force $dir | Out-Null
        foreach ($file in @('node.exe','LICENSE')) {
            Copy-Item (Join-Path $temp "unpacked/$name/$file") (Join-Path $dir $file) -Force
        }
    } finally { Remove-Item $temp -Recurse -Force }
}
function Install-UV {
    $name = 'uv-x86_64-pc-windows-msvc.zip'
    $temp = Fetch-Zip "https://github.com/astral-sh/uv/releases/download/$uvVersion/$name" $uvSha $name
    try {
        $exe = @(Get-ChildItem (Join-Path $temp 'unpacked') -Recurse -File -Filter uv.exe)
        if ($exe.Count -ne 1) { throw 'uv 发行包结构异常' }
        New-Item -ItemType Directory -Force (Split-Path $uvLocal) | Out-Null
        Copy-Item $exe[0].FullName $uvLocal -Force
        Get-ChildItem $exe[0].DirectoryName -File | Where-Object { $_.Name -match '^(LICENSE|COPYING|NOTICE)' } |
            Copy-Item -Destination (Split-Path $uvLocal) -Force
    } finally { Remove-Item $temp -Recurse -Force }
}
function Set-LocalEnvironment {
    foreach ($name in @('PYTHONHOME','PYTHONPATH','VIRTUAL_ENV','CONDA_PREFIX','UV_SYSTEM_PYTHON','UV_TARGET','UV_PREFIX','UV_PYTHON','UV_PROJECT_ENVIRONMENT','UV_BREAK_SYSTEM_PACKAGES')) {
        Remove-Item "Env:$name" -ErrorAction SilentlyContinue
    }
    $env:UV_PYTHON_INSTALL_DIR = Join-Path $runtime 'managed-python'
    $env:UV_PYTHON_BIN_DIR = Join-Path $runtime 'tools'
    $env:UV_NO_MODIFY_PATH = '1'
    $env:UV_PYTHON_INSTALL_REGISTRY = '0'
    $env:UV_PYTHON_INSTALL_BIN = '0'
    $env:UV_PYTHON_PREFERENCE = 'system'
    $env:BANGUMI_VOTE_PYTHON = $python
    $env:WEASYPRINT_DLL_DIRECTORIES = Join-Path $pango 'bin'
    $env:FONTCONFIG_PATH = Join-Path $pango 'etc/fonts'
    $env:FONTCONFIG_FILE = Join-Path $env:FONTCONFIG_PATH 'fonts.conf'
    $env:PATH = "$env:WEASYPRINT_DLL_DIRECTORIES;$env:PATH"
}
function Test-Ready {
    return (Test-Path $owner) -and (Test-Path $ready) -and (Test-Python $python) -and
        ((Get-Content $ready -Raw).Trim() -eq (Get-FileHash $lock -Algorithm SHA256).Hash)
}

try {
    if (![Environment]::Is64BitOperatingSystem) { throw '需要 Windows x64' }
    if (!(Test-Path (Join-Path $pango 'bin/libpango-1.0-0.dll'))) { throw '缺少 Pango 运行库，请从 Release 解压完整安装包。' }
    if (!(Test-Path $lock)) { throw '缺少依赖版本清单。' }
    Set-LocalEnvironment
    $node = Find-Node
    if ($Mode -eq 'Start') {
        if (!$node -or !(Test-Ready)) { throw '环境未安装或依赖版本已更新，请先运行 Install.bat。' }
        $arguments = @((Join-Path $PSScriptRoot 'start-portable.mjs'))
        if ($NoBrowser) { $arguments += '--no-browser' }
        Run $node $arguments
        exit 0
    }
    if ((Test-Path $venv) -and !(Test-Path $owner)) { throw '检测到非本项目创建的 .venv，安装不会修改它。请先移动该目录。' }
    $uv = Find-UV
    $base = Find-Python $uv
    Write-Host 'Bangumi Easy Vote 安装'
    if ($node) { Write-Host "[已有] Node.js: $node" } else { Write-Host '[待下载] Node.js -> runtime/node' }
    if ($uv) { Write-Host "[已有] uv: $uv" } else { Write-Host '[待下载] uv -> runtime/tools' }
    if ($base) { Write-Host "[已有] Python: $base" } else { Write-Host '[待安装] Python 3.13 x64 -> runtime/managed-python（uv 将再次检测）' }
    Write-Host '[就绪] Pango 排版运行库'
    if (Test-Ready) { Write-Host '[已有] .venv 与锁定依赖（再次同步检查）' } else { Write-Host '[待配置] .venv 与锁定依赖' }
    Write-Host '仅配置项目目录和 uv 下载缓存，不修改系统 PATH 或全局 Python 包。'
    if (!$Yes -and ((Read-Host '继续安装？[y/N]') -notmatch '^(y|yes) { Write-Host '已取消。'; exit 0 }

    if (!$node) { Install-Node; $node = Find-Node; if (!$node) { throw 'Node.js 安装失败' } }
    if (!$uv) { Install-UV; $uv = Find-UV; if (!$uv) { throw 'uv 安装失败' } }
    if (!(Test-Python $python)) {
        $base = Find-Python $uv
        if (!$base) {
            Run $uv @('--no-config','python','install','3.13','--no-bin','--no-registry')
            $base = Probe $uv @('--no-config','python','find','--managed-python','--no-python-downloads','3.13')
        }
        if (!(Test-Python $base)) { throw '没有找到兼容的 Python 3.13 x64。' }
        # Only repair environments previously created by this installer.
        if (Test-Path $owner) { Remove-Item $venv -Recurse -Force }
        Run $uv @('--no-config','venv','--no-python-downloads','--python',$base,$venv)
        New-Item -ItemType File -Path $owner -Force | Out-Null
    }
    Remove-Item $ready -Force -ErrorAction SilentlyContinue
    Run $uv @('--no-config','pip','sync','--python',$python,'--only-binary',':all:','--strict',$lock)
    Run $uv @('--no-config','pip','check','--python',$python)
    Run $python @('-I','-c','import pymupdf,lxml,requests; from weasyprint import HTML; HTML(string=''Easy Vote'').write_pdf()')
    (Get-FileHash $lock -Algorithm SHA256).Hash | Set-Content $ready -Encoding ascii
    Write-Host '安装完成。日常使用请双击 Start.bat。'
    exit 0
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
}
)) { Write-Host '已取消。'; exit 0 }

    if (!$node) { Install-Node; $node = Find-Node; if (!$node) { throw 'Node.js 安装失败' } }
    if (!$uv) { Install-UV; $uv = Find-UV; if (!$uv) { throw 'uv 安装失败' } }
    if (!(Test-Python $python)) {
        $base = Find-Python $uv
        if (!$base) {
            Run $uv @('--no-config','python','install','3.13','--no-bin','--no-registry')
            $base = Probe $uv @('--no-config','python','find','--managed-python','--no-python-downloads','3.13')
        }
        if (!(Test-Python $base)) { throw '没有找到兼容的 Python 3.13 x64。' }
        # Only repair environments previously created by this installer.
        if (Test-Path $owner) { Remove-Item $venv -Recurse -Force }
        Run $uv @('--no-config','venv','--no-python-downloads','--python',$base,$venv)
        New-Item -ItemType File -Path $owner -Force | Out-Null
    }
    Remove-Item $ready -Force -ErrorAction SilentlyContinue
    Run $uv @('--no-config','pip','sync','--python',$python,'--only-binary',':all:','--strict',$lock)
    Run $uv @('--no-config','pip','check','--python',$python)
    Run $python @('-I','-c','import pymupdf,lxml,requests; from weasyprint import HTML; HTML(string=''Easy Vote'').write_pdf()')
    (Get-FileHash $lock -Algorithm SHA256).Hash | Set-Content $ready -Encoding ascii
    Write-Host '安装完成。日常使用请双击 Start.bat。'
    exit 0
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
}
