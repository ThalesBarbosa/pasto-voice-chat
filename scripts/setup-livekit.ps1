$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
$BinDir = Join-Path $Root "server\bin"
$TargetExe = Join-Path $BinDir "livekit-server.exe"

if (Test-Path $TargetExe) {
  Write-Host "[Pasto] livekit-server.exe já está instalado em $TargetExe"
  exit 0
}

New-Item -ItemType Directory -Force -Path $BinDir | Out-Null

Write-Host "[Pasto] Consultando última versão do LiveKit Server para Windows..."
$Release = Invoke-RestMethod -Uri "https://api.github.com/repos/livekit/livekit/releases/latest"
$Asset = $Release.assets | Where-Object { $_.name -match "windows_amd64\.zip$" } | Select-Object -First 1

if (-not $Asset) {
  throw "Não foi possível localizar o pacote windows_amd64.zip na release do LiveKit."
}

$ZipPath = Join-Path $BinDir $Asset.name
Write-Host "[Pasto] Baixando $($Asset.name)..."
Invoke-WebRequest -Uri $Asset.browser_download_url -OutFile $ZipPath

Write-Host "[Pasto] Extraindo livekit-server.exe..."
Expand-Archive -Path $ZipPath -DestinationPath $BinDir -Force
Remove-Item $ZipPath -Force

if (-not (Test-Path $TargetExe)) {
  throw "livekit-server.exe não encontrado após extração."
}

Write-Host "[Pasto] LiveKit SFU pronto em $TargetExe"
