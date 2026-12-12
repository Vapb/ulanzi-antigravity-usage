$ErrorActionPreference = "Stop"

$SourcePlugin = Join-Path $PSScriptRoot "com.ulanzi.antigravityusage.ulanziPlugin"
$PluginsRoot  = Join-Path $env:APPDATA "Ulanzi\UlanziDeck\Plugins"
$DestPlugin   = Join-Path $PluginsRoot "com.ulanzi.antigravityusage.ulanziPlugin"

if (-not (Test-Path $PluginsRoot)) {
    New-Item -ItemType Directory -Path $PluginsRoot -Force | Out-Null
}

if (-not (Test-Path $DestPlugin)) {
    New-Item -ItemType Directory -Path $DestPlugin -Force | Out-Null
}

Copy-Item -Path "$SourcePlugin\*" -Destination $DestPlugin -Recurse -Force
Write-Host "Plugin instalado com sucesso em: $DestPlugin" -ForegroundColor Green

# Garantir que %LOCALAPPDATA%\agy\bin esteja no PATH do usuario
$AgyBin = Join-Path $env:LOCALAPPDATA "agy\bin"
if (Test-Path $AgyBin) {
    $UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
    if ($null -eq $UserPath) { $UserPath = "" }
    $Parts = $UserPath -split ";" | Where-Object { $_ -ne "" }
    if ($Parts -notcontains $AgyBin) {
        $NewPath = ($Parts + $AgyBin) -join ";"
        [Environment]::SetEnvironmentVariable("Path", $NewPath, "User")
        Write-Host "Adicionado ao PATH do usuario: $AgyBin" -ForegroundColor Cyan
    }
}

Write-Host ""
Write-Host "Para carregar o plugin no Ulanzi Studio:" -ForegroundColor Yellow
Write-Host "1. Feche completamente o Ulanzi Studio (inclusive pelo icone na bandeja do Windows / System Tray)."
Write-Host "2. Abra o Ulanzi Studio novamente e procure a categoria 'Antigravity' -> 'Antigravity Usage'."
