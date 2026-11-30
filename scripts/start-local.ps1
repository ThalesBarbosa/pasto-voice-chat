$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
$ServerDir = Join-Path $Root "server"
$LiveKitExe = Join-Path $ServerDir "bin\livekit-server.exe"
$LiveKitCfg = Join-Path $ServerDir "livekit.yaml"

if (-not (Test-Path $LiveKitExe)) {
  Write-Host "[Pasto] livekit-server.exe não encontrado. Executando setup-livekit.ps1..."
  & (Join-Path $PSScriptRoot "setup-livekit.ps1")
}

Write-Host "[Pasto] Iniciando LiveKit SFU em segundo plano..."
$lkProc = Start-Process -FilePath $LiveKitExe -ArgumentList "--config `"$LiveKitCfg`"" -NoNewWindow -PassThru

try {
  Write-Host "[Pasto] Iniciando servidor HTTPS Pasto..."
  Push-Location $ServerDir
  if (-not (Test-Path "dist\index.js")) {
    Write-Host "[Pasto] dist\index.js não encontrado. Compilando servidor..."
    npm.cmd run build
  }
  node dist/index.js
} finally {
  Pop-Location
  if ($lkProc -and -not $lkProc.HasExited) {
    Write-Host "`n[Pasto] Encerrando LiveKit SFU..."
    Stop-Process -Id $lkProc.Id -Force
  }
}
