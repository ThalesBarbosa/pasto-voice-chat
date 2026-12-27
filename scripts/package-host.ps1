$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$Root = Split-Path -Parent $PSScriptRoot
$PastoExe = Join-Path $Root "client\src-tauri\target\release\pasto.exe"
$ServerDir = Join-Path $Root "server"
$ServerDist = Join-Path $ServerDir "dist"
$ServerModules = Join-Path $ServerDir "node_modules"
$LiveKitExe = Join-Path $ServerDir "bin\livekit-server.exe"
$LiveKitCfg = Join-Path $ServerDir "livekit.yaml"
$ClientDist = Join-Path $Root "client\dist"

$ReleaseDir = Join-Path $Root "release"
$StagingRoot = Join-Path $ReleaseDir "_staging_host"
$BundleDir = Join-Path $StagingRoot "Pasto-Host"
$ZipPath = Join-Path $ReleaseDir "Pasto-Host.zip"

if (-not (Test-Path $PastoExe)) {
  throw "pasto.exe não encontrado em $PastoExe. Execute 'npm.cmd run tauri:build' primeiro."
}

if (-not (Test-Path (Join-Path $ServerDist "index.js"))) {
  Write-Host "[Pasto] server/dist não encontrado. Compilando servidor..."
  Push-Location $ServerDir
  try {
    npm.cmd run build
  } finally {
    Pop-Location
  }
}

if (-not (Test-Path $ClientDist)) {
  Write-Host "[Pasto] client/dist não encontrado. Compilando cliente..."
  Push-Location (Join-Path $Root "client")
  try {
    npm.cmd run build
  } finally {
    Pop-Location
  }
}

if (-not (Test-Path $LiveKitExe)) {
  Write-Host "[Pasto] livekit-server.exe não encontrado. Executando setup-livekit.ps1..."
  & (Join-Path $PSScriptRoot "setup-livekit.ps1")
}

if (-not (Test-Path $ServerModules)) {
  Write-Host "[Pasto] server/node_modules não encontrado. Instalando dependências do servidor..."
  Push-Location $ServerDir
  try {
    npm.cmd install
  } finally {
    Pop-Location
  }
}

Write-Host "[Pasto] Montando pacote Pasto-Host..."
if (Test-Path $StagingRoot) {
  Remove-Item -Path $StagingRoot -Recurse -Force
}
New-Item -ItemType Directory -Path $BundleDir -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $BundleDir "scripts") -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $BundleDir "server\bin") -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $BundleDir "client") -Force | Out-Null

Copy-Item -Path $PastoExe -Destination (Join-Path $BundleDir "pasto.exe") -Force
Copy-Item -Path (Join-Path $PSScriptRoot "start-local.ps1") -Destination (Join-Path $BundleDir "scripts\start-local.ps1") -Force
Copy-Item -Path (Join-Path $PSScriptRoot "setup-livekit.ps1") -Destination (Join-Path $BundleDir "scripts\setup-livekit.ps1") -Force

Copy-Item -Path (Join-Path $ServerDir "package.json") -Destination (Join-Path $BundleDir "server\package.json") -Force
Copy-Item -Path $LiveKitCfg -Destination (Join-Path $BundleDir "server\livekit.yaml") -Force
Copy-Item -Path $LiveKitExe -Destination (Join-Path $BundleDir "server\bin\livekit-server.exe") -Force
Copy-Item -Path $ServerDist -Destination (Join-Path $BundleDir "server\dist") -Recurse -Force
Copy-Item -Path $ServerModules -Destination (Join-Path $BundleDir "server\node_modules") -Recurse -Force
Copy-Item -Path $ClientDist -Destination (Join-Path $BundleDir "client\dist") -Recurse -Force

$UserReadme = @"
============================================================
PASTO — GUIA RÁPIDO PARA RODAR COMO HOST
============================================================

1. PRÉ-REQUISITOS NA SUA MÁQUINA
- Windows 10 (build 20348 ou superior) ou Windows 11
  (necessário para transmissão de tela com áudio isolado por aplicativo)
- Node.js 24 ou superior instalado: https://nodejs.org/
- Conexão com os amigos via VPN (ex.: Radmin VPN, Tailscale, ZeroTier)
  ou rede local / roteador com as portas abaixo liberadas no Firewall:
  * 8443/TCP (HTTPS, chat, API e sinalização)
  * 7881/TCP e 50000-50100/UDP (áudio, vídeo e tela WebRTC)

2. COMO INICIAR COMO HOST
1) Extraia TODO o conteúdo deste arquivo .zip para uma pasta
   (ex.: C:\Pasto-Host\). NÃO execute o pasto.exe de dentro do .zip
   sem extrair, e NÃO mova o pasto.exe para fora dessa pasta.
2) Abra o arquivo "pasto.exe".
3) Na tela inicial, clique na aba "Ser o Host".
4) Entre com sua conta (ou crie uma conta).
   - Se você já conectou ao grupo antes neste computador, seus
     servidores, canais e histórico serão restaurados automaticamente.
   - O aplicativo iniciará o servidor local e o LiveKit em segundo plano.
5) Depois de entrar, clique no botão "Conectado em <ip>" (perto da sua
   foto de perfil) para copiar o endereço e enviar para os amigos.

3. TRANSMISSÃO DE TELA (1080p 60fps)
- Ao clicar em "Transmitir Tela", escolha o modo de áudio:
  * Tela inteira: captura o áudio do sistema excluindo Pasto e Discord.
  * Apenas um aplicativo específico: captura só o áudio do app escolhido.

4. ENCERRAMENTO
- Quando você fechar o aplicativo ou sair da conta como Host, o Pasto
  atualiza os dados de todos os usuários conectados, desconecta os
  participantes e encerra todos os processos locais automaticamente.
"@

[System.IO.File]::WriteAllText((Join-Path $BundleDir "LEIA-ME.txt"), $UserReadme, [System.Text.UTF8Encoding]::new($false))

if (Test-Path $ZipPath) {
  Remove-Item -Path $ZipPath -Force
}

Write-Host "[Pasto] Compactando $ZipPath..."
Compress-Archive -Path $BundleDir -DestinationPath $ZipPath -CompressionLevel Optimal -Force

Remove-Item -Path $StagingRoot -Recurse -Force
$SizeMB = [math]::Round((Get-Item $ZipPath).Length / 1MB, 2)
Write-Host "[Pasto] Pacote pronto: $ZipPath ($SizeMB MB)"
