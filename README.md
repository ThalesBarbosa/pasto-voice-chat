# Pasto

Aplicativo estilo Discord **self-hosted para Windows**, focado em **baixo consumo de memória e CPU**, com **salas de texto**, **salas de áudio/vídeo com streaming de tela**, **SFU local (LiveKit)**, **HTTPS automático**, **supressão de ruído por IA local (RNNoise WASM)** e **sincronização distribuída de histórico entre amigos**.

## Arquitetura e Funcionalidades

- **Backend (`server/`)**: Node.js 24+ com TypeScript, `node:sqlite` nativo (sem compilação C++), WebSocket (`/ws`) para chat em tempo real e presença de voz, HTTPS automático com certificado autoassinado (`server/certs/`) e proxy `/livekit` para o SFU.
- **SFU (`server/bin/livekit-server.exe`)**: Binário único em Go (~30 MB de RAM), suporta múltiplos usuários com câmera e compartilhamento de tela simultâneos.
- **Frontend (`client/`)**: React + Vite + TypeScript + `livekit-client` + `@sapphi-red/web-noise-suppressor` (RNNoise WASM via AudioWorklet 48 kHz).
- **Desktop Nativo (`client/src-tauri/`)**: Wrapper Tauri v2 usando WebView2 nativo do Windows, capaz de iniciar e encerrar automaticamente `scripts/start-local.ps1`, capturar áudio isolado por processo via **WASAPI Process Loopback** (48 kHz estéreo) e executar o encerramento ordenado do Host.
- **Streaming de Tela (1080p 60fps) com Áudio Isolado**:
  - No App Desktop, ao clicar em **Transmitir Tela**, você escolhe se o áudio virá da **Tela inteira** (áudio do sistema excluindo automaticamente **Pasto** e **Discord**) ou de **Apenas um aplicativo específico** (capturando exclusivamente o processo escolhido), sem filtros de voz e com vídeo em **1080p 60fps**.
  - Para quem assiste na sala, tanto o vídeo quanto o áudio da transmissão só começam após clicar em **Assistir** e são interrompidos imediatamente ao sair da transmissão.
- **Host Rotativo sem Conflitos**:
  - Tela inicial separada em duas abas (**Conectar ao Host** e **Ser o Host**) usando o mesmo login/cadastro, com opção **"Salvar credenciais"** armazenada apenas localmente.
  - Validação automática contra hosts conhecidos do grupo (`/api/host/status`) antes de iniciar como Host, bloqueando duplicidade e exibindo o IP correto do host ativo para conexão em um clique.
  - Botão **"Conectado em `<ip>`"** próximo à foto de perfil para copiar rapidamente o IP de conexão (exibindo o próprio IP de rede/VPN para o Host).
- **Cópia Sincronizada e Fotos de Perfil**:
  - Réplica local em IndexedDB sincronizada via `/api/sync/snapshot`, `/api/sync/import` e `/api/sync/bootstrap`, mantendo usuários (com mesmo login entre hosts), avatares, servidores, membros, canais (incluindo exclusões) e mensagens consistentes entre todos do grupo.
  - Upload e edição de foto de perfil (`128x128`) e nome de exibição na aba **Perfil** das Configurações, propagados em tempo real.
- **Chamada de Voz Persistente**:
  - Alternar para salas de texto para ler ou enviar mensagens mantém a conexão com a sala de áudio/vídeo ativa; a desconexão só ocorre pelo botão de desconectar ou ao trocar para outra sala de áudio.

## Permissões e Perfis

- **Membro (`member`)**: Perfil padrão obrigatório ao entrar em um servidor via código de convite. Pode conversar nas salas de texto e entrar/comunicar-se nas salas de áudio/vídeo.
- **Administrador (`admin`)**: Pode criar e excluir salas de texto e áudio/vídeo.
- **Dono (`owner`)**: Criador do servidor. Pode criar/excluir salas e promover/rebaixar membros para `admin`.

---

## 1. Setup do Ambiente de Desenvolvimento

### Pré-requisitos
- **Windows 10 (build 20348+) ou Windows 11** (necessário para captura nativa de áudio por processo via WASAPI no App Desktop; versões anteriores ou navegador web usam apenas o `getDisplayMedia` padrão do navegador)
- **Node.js 24+** e **npm**
- **Microsoft Edge WebView2 Runtime** (já vem instalado no Windows 10/11)
- **Git** (opcional, para versionamento)
- **Para compilar o App Desktop (Tauri v2)**:
  - **Rust (`rustup`)**: https://rustup.rs/
  - **Visual Studio C++ Build Tools**: https://visualstudio.microsoft.com/pt-br/visual-cpp-build-tools/ (marcar *"Desenvolvimento para desktop com C++"*)

### Instalação e Build
```powershell
# Instalar dependências do servidor e do cliente
npm.cmd run install:all

# Compilar o frontend e o backend
npm.cmd run build

# Baixar o binário do LiveKit SFU (Windows x64)
powershell -ExecutionPolicy Bypass -File .\scripts\setup-livekit.ps1
```

### Modo Desenvolvimento
Em dois terminais separados:
```powershell
# Terminal 1: Servidor HTTPS + LiveKit SFU
powershell -ExecutionPolicy Bypass -File .\scripts\start-local.ps1

# Terminal 2: Frontend Vite com hot-reload (ou Tauri dev)
npm.cmd run dev:client
# ou: npm.cmd run tauri:dev
```

### Gerar o executável `.exe` e o pacote de Host (`.zip`)
```powershell
npm.cmd run tauri:build
```
Ao final do `tauri:build`, além do `pasto.exe` e dos instaladores NSIS/MSI, o script [scripts/package-host.ps1](scripts/package-host.ps1) gera automaticamente o arquivo **`release/Pasto-Host.zip`** pronto para compartilhar com quem for rodar como Host.

#### Quando gerar um novo build
- **Alterou `client/` ou `client/src-tauri/`:** execute `npm.cmd run tauri:build` para atualizar o `pasto.exe`, os instaladores e o `release/Pasto-Host.zip` juntos.
- **Alterou apenas `server/` ou `scripts/`:** execute `npm.cmd run build:server` e depois `npm.cmd run package:host` (regera apenas o `.zip`, sem recompilar o binário Rust).

#### O que o `release/Pasto-Host.zip` inclui
- `pasto.exe`, `scripts/` (`start-local.ps1` e `setup-livekit.ps1`), `server/` (`dist/`, `node_modules/`, `livekit.yaml`, `bin/livekit-server.exe`), `client/dist/` (acesso opcional via navegador) e um arquivo **`LEIA-ME.txt`** com o passo a passo para o usuário que receber o pacote.
- Banco local (`pasto.db*`) e certificados (`server/certs/`) **não** são incluídos — cada Host gera os seus automaticamente.

Caso queira gerar apenas o `.zip` novamente sem recompilar o binário Rust:
```powershell
npm.cmd run package:host
```

---

## 2. Execução na Máquina do Host

### Pelo App Desktop (`.exe` Tauri — autossuficiente)
1. Abra o aplicativo **Pasto**.
2. Na tela inicial, selecione a aba **Ser o Host**.
3. O aplicativo validará se outro amigo do grupo já está hospedando. Caso não haja conflito, ao entrar, ele iniciará `scripts/start-local.ps1` automaticamente em segundo plano, restaurará sua cópia local sincronizada (se existir) e assumirá como Host.
4. Ao fechar o aplicativo ou sair da conta como Host, o Pasto executa o encerramento ordenado: envia o snapshot atualizado dos dados para todos os usuários conectados, desconecta os participantes com aviso na tela inicial e para todos os processos locais (`start-local.ps1`, servidor Node, captura de áudio e `livekit-server.exe`).
5. Após o login, clique no botão **"Conectado em `<ip>`"** próximo à sua foto de perfil para copiar e enviar seu IP aos amigos.

### Manualmente (Terminal / Navegador)
1. Certifique-se de que o projeto foi compilado (`npm.cmd run build`).
2. Inicie o LiveKit SFU e o servidor HTTPS juntos:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\start-local.ps1
   ```
3. O terminal exibirá os endereços disponíveis, por exemplo:
   - `https://localhost:8443` (acesso local)
   - `https://192.168.x.x:8443` (rede local)
   - `https://26.x.x.x:8443` (VPN, como Radmin VPN / Tailscale / ZeroTier)

### Firewall e Rede
- **Libere as portas no Firewall do Windows** (entrada):
  - `8443/TCP`: HTTPS, API, chat de texto e sinalização do LiveKit
  - `7881/TCP` e `50000-50100/UDP`: tráfego de mídia WebRTC (áudio, vídeo e tela)
- Se os amigos não estiverem na mesma rede local ou VPN, configure *Port Forwarding* das portas acima no roteador para o IP local da sua máquina.

---

## 3. Guia para Usuários que Forem Conectar

### Pelo Navegador (sem instalar nada)
1. Acesse o endereço HTTPS informado pelo host (ex: `https://26.x.x.x:8443`).
2. Na primeira vez, o navegador exibirá um aviso de **certificado autoassinado** ("Sua conexão não é particular"): clique em **Avançado** -> **Ir para o site**. Isso é necessário para liberar microfone, câmera e compartilhamento de tela.
3. Na aba **Conectar ao Host**, crie sua conta ou faça login (você pode marcar **Salvar credenciais** para preencher automaticamente nas próximas aberturas).
4. Clique no ícone de **bússola** na barra lateral esquerda para entrar em um servidor usando o **código de convite** fornecido pelo Dono.

### Pelo App Desktop (`.exe` Tauri)
1. Abra o aplicativo **Pasto** na aba **Conectar ao Host**.
2. Informe o **Endereço do Host** (ou selecione um host ativo detectado na lista de hosts salvos do grupo, que já exibe o usuário host e o IP correto).
3. Entre com sua conta (ou cadastre-se) e use o código de convite se ainda não estiver no servidor.
