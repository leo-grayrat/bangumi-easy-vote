param(
    [Parameter(Mandatory=$true)][string]$MsysRoot,
    [Parameter(Mandatory=$true)][string]$OutputDirectory
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$nodeVersion = '24.24.0'
$pythonVersion = '3.13.17'
$pythonSha = '9e35319bffedab8b36ad44d8f377cb4f1733bcec257a0b6d04d94f01486ddb38'
$work = Join-Path ([IO.Path]::GetTempPath()) ('easyvote-package-' + [guid]::NewGuid())
$out = [IO.Path]::GetFullPath($OutputDirectory)
$stage = Join-Path $work 'Bangumi-Easy-Vote'
$runtime = Join-Path $stage 'runtime'
$zip = Join-Path $out 'Bangumi-Easy-Vote-win-x64.zip'

function Assert-Sha256($File, $Expected) {
    if ((Get-FileHash -Algorithm SHA256 $File).Hash.ToLowerInvariant() -ne $Expected.ToLowerInvariant()) {
        throw "SHA256 mismatch: $File"
    }
}
New-Item -ItemType Directory -Force $work,$stage,$out | Out-Null
Push-Location $root
try {
    # Include only tracked application files; never package local user data.
    $sourceZip = Join-Path $work 'application.zip'
    git archive --format=zip "--output=$sourceZip" HEAD -- LICENSE README.md THIRD_PARTY_NOTICES.md Start.bat package.json index.html images.html poster.html credits.html styles.css poster.css bangumi-components.css form-import-findings.md src scripts tools/ranking-poster skills docs/development.md
    Expand-Archive $sourceZip $stage
    New-Item -ItemType Directory -Force $runtime | Out-Null

    $nodeName = "node-v$nodeVersion-win-x64"
    $nodeZip = Join-Path $work "$nodeName.zip"
    $nodeDist = "https://nodejs.org/dist/v$nodeVersion"
    Invoke-WebRequest "$nodeDist/$nodeName.zip" -OutFile $nodeZip
    $sums = (Invoke-RestMethod "$nodeDist/SHASUMS256.txt") -split '\r?\n'
    $line = @($sums | Where-Object { $_ -match ('^[a-f0-9]{64}\s+\*?' + [regex]::Escape("$nodeName.zip") + '$') })
    if ($line.Count -ne 1) { throw 'Node checksum not found' }
    Assert-Sha256 $nodeZip (($line[0] -split '\s+')[0])
    Expand-Archive $nodeZip $work
    Copy-Item (Join-Path $work "$nodeName/node.exe") $runtime
    Copy-Item (Join-Path $work "$nodeName/LICENSE") (Join-Path $runtime 'NODE-LICENSE.txt')

    $pythonZip = Join-Path $work 'python.zip'
    Invoke-WebRequest "https://www.python.org/ftp/python/$pythonVersion/python-$pythonVersion-embed-amd64.zip" -OutFile $pythonZip
    Assert-Sha256 $pythonZip $pythonSha
    $pythonDir = Join-Path $runtime 'python'
    Expand-Archive $pythonZip $pythonDir
    $site = Join-Path $pythonDir 'Lib/site-packages'
    # The build interpreter installs matching Windows wheels, not a venv.
    # The shipped interpreter is the official relocatable embedded distribution.
    if ((python -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")') -ne '3.13') {
        throw 'Building the package requires Python 3.13 x64'
    }
    python -m pip install --only-binary=:all: --target $site --report (Join-Path $runtime 'python-dependencies.json') -r scripts/yuc-renderer-requirements.txt
    @('python313.zip','.','Lib\site-packages','..\..\scripts','import site') |
        Set-Content (Join-Path $pythonDir 'python313._pth') -Encoding ascii

    $ucrt = Join-Path $MsysRoot 'ucrt64'
    $pango = Join-Path $runtime 'pango'
    New-Item -ItemType Directory -Force (Join-Path $pango 'bin'),(Join-Path $pango 'etc'),(Join-Path $pango 'share') | Out-Null
    Copy-Item (Join-Path $ucrt 'bin/*.dll') (Join-Path $pango 'bin')
    Copy-Item (Join-Path $ucrt 'etc/fonts') (Join-Path $pango 'etc') -Recurse
    if (Test-Path (Join-Path $ucrt 'share/fontconfig')) {
        Copy-Item (Join-Path $ucrt 'share/fontconfig') (Join-Path $pango 'share') -Recurse
    }
    Copy-Item (Join-Path $ucrt 'share/licenses') (Join-Path $pango 'share') -Recurse
    $packages = & (Join-Path $MsysRoot 'usr/bin/pacman.exe') -Q
    $packages | Where-Object { $_ -like 'mingw-w64-ucrt-x86_64-*' } |
        Set-Content (Join-Path $runtime 'msys2-packages.txt') -Encoding utf8
    @(
        "Node.js $nodeVersion - https://nodejs.org/dist/v$nodeVersion/",
        "CPython $pythonVersion - https://www.python.org/downloads/",
        'Python packages: python-dependencies.json and python/Lib/site-packages/*.dist-info',
        'MSYS2 UCRT64 packages: msys2-packages.txt, https://packages.msys2.org/, https://github.com/msys2/MINGW-packages',
        'Native package licenses: pango/share/licenses',
        'PyMuPDF/MuPDF: AGPLv3; corresponding source accompanies the release.',
        'Corresponding source: Bangumi-Easy-Vote-corresponding-source.zip (same release or Actions artifact).',
        "Application commit: $(git rev-parse HEAD)"
    ) | Set-Content (Join-Path $runtime 'DEPENDENCIES.txt') -Encoding utf8
    $sourceDirectory = Join-Path $work 'corresponding-source'
    python scripts/collect-release-sources.py --runtime $runtime --msys-root $MsysRoot --output $sourceDirectory
    $sourceZip = Join-Path $out 'Bangumi-Easy-Vote-corresponding-source.zip'
    if (Test-Path $sourceZip) { Remove-Item $sourceZip }
    Compress-Archive -Path (Join-Path $sourceDirectory '*') -DestinationPath $sourceZip -CompressionLevel Fastest
    $sourceHash = (Get-FileHash -Algorithm SHA256 $sourceZip).Hash.ToLowerInvariant()
    "$sourceHash  $([IO.Path]::GetFileName($sourceZip))" | Set-Content "$sourceZip.sha256" -Encoding ascii
    Write-Host "Built $sourceZip ($((Get-Item $sourceZip).Length) bytes)"
    if (Test-Path $zip) { Remove-Item $zip }
    Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -CompressionLevel Optimal
    $hash = (Get-FileHash -Algorithm SHA256 $zip).Hash.ToLowerInvariant()
    "$hash  $([IO.Path]::GetFileName($zip))" | Set-Content "$zip.sha256" -Encoding ascii
    Write-Host "Built $zip ($((Get-Item $zip).Length) bytes)"
} finally {
    Pop-Location
    Remove-Item $work -Recurse -Force
}
