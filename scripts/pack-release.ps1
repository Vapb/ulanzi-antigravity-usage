$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent $PSScriptRoot
$PluginDir = Join-Path $RootDir "com.ulanzi.antigravityusage.ulanziPlugin"
$OutZip = Join-Path $RootDir "com.ulanzi.antigravityusage.ulanziPlugin.zip"

# Remove any runtime temporary PNGs before packaging
$RuntimeDir = Join-Path $PluginDir "assets\runtime"
if (Test-Path $RuntimeDir) {
    Get-ChildItem -Path $RuntimeDir -Filter "*.png" -ErrorAction SilentlyContinue | Remove-Item -Force
}

if (Test-Path $OutZip) {
    Remove-Item $OutZip -Force
}

Compress-Archive -Path $PluginDir -DestinationPath $OutZip -Force
Write-Host "Release package created: $OutZip" -ForegroundColor Green
