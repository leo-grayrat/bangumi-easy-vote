param(
    [Parameter(Mandatory=$true)][string]$MsysRoot,
    [Parameter(Mandatory=$true)][string]$OutputDirectory
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$work = Join-Path ([IO.Path]::GetTempPath()) ('easyvote-package-' + [guid]::NewGuid())
$out = [IO.Path]::GetFullPath($OutputDirectory)
$stage = Join-Path $work 'Bangumi-Easy-Vote'
$runtime = Join-Path $stage 'runtime'

function Write-Zip($Directory, $Name) {
    $zip = Join-Path $out $Name
    if (Test-Path $zip) { Remove-Item $zip }
    Compress-Archive -Path (Join-Path $Directory '*') -DestinationPath $zip -CompressionLevel Optimal
    $hash = (Get-FileHash -Algorithm SHA256 $zip).Hash.ToLowerInvariant()
    "$hash  $Name" | Set-Content "$zip.sha256" -Encoding ascii
    Write-Host "Built $zip ($((Get-Item $zip).Length) bytes)"
}
New-Item -ItemType Directory -Force $work,$stage,$out | Out-Null
Push-Location $root
try {
    # Application files only; Node, Python, uv and user data are not bundled.
    $sourceZip = Join-Path $work 'application.zip'
    git archive --format=zip "--output=$sourceZip" HEAD -- LICENSE README.md THIRD_PARTY_NOTICES.md Install.bat Start.bat package.json index.html images.html poster.html credits.html styles.css poster.css bangumi-components.css form-import-findings.md src scripts tools/ranking-poster skills docs/development.md
    Expand-Archive $sourceZip $stage
    python scripts/stage-pango.py --msys-root $MsysRoot --runtime $runtime
    $sourceDirectory = Join-Path $work 'corresponding-source'
    python scripts/collect-release-sources.py --runtime $runtime --msys-root $MsysRoot --output $sourceDirectory
    Write-Zip $sourceDirectory 'Bangumi-Easy-Vote-corresponding-source.zip'
    Write-Zip $stage 'Bangumi-Easy-Vote-win-x64.zip'
} finally {
    Pop-Location
    Remove-Item $work -Recurse -Force
}
