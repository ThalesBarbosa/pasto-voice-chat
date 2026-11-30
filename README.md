# Pasto

Aplicativo estilo Discord **self-hosted para Windows**, focado em **baixo consumo de memória e CPU**, com **salas de texto**, **salas de áudio/vídeo com streaming de tela**, **SFU local (LiveKit)**, **HTTPS automático** e **supressão de ruído por IA local (RNNoise WASM)**.

## Arquitetura

- **Backend (`server/`)**: Node.js 24+ com TypeScript, `node:sqlite` nativo (sem compilação C++), WebSocket (`/ws`) para chat em tempo real e presença de voz, HTTPS automático com certificado autoassinado (`server/certs/`) e proxy `/livekit` para o SFU.
- **SFU (`server/bin/livekit-server.exe`)**: Binário único em Go (~30 MB de RAM), suporta múltiplos usuários com câmera e compartilhamento de tela simultâneos.
- **Frontend (`client/`)**: React + Vite + TypeScript + `livekit-client` + `@sapphi-red/web-noise-suppressor` (RNNoise WASM via AudioWorklet 48 kHz).
- **Desktop Nativo (`client/src-tauri/`)**: Wrapper Tauri v2 usando WebView2 nativo do Windows.

## Permissões e Perfis

- **Membro (`member`)**: Perfil padrão obrigatório ao entrar em um servidor via código de convite. Pode conversar nas salas de texto e entrar/comunicar-se nas salas de áudio/vídeo.
- **Administrador (`admin`)**: Pode criar e excluir salas de texto e áudio/vídeo.
- **Dono (`owner`)**: Criador do servidor. Pode criar/excluir salas e promover/rebaixar membros para `admin`.

---

## 1. Setup do Ambiente de Desenvolvimento

### Pré-requisitos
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

### Gerar o executável `.exe` (Tauri v2)
```powershell
npm.cmd run tauri:build
```

---

## 2. Execução do Serviço na Máquina do Host

1. Certifique-se de que o projeto foi compilado (`npm.cmd run build`).
2. Inicie o LiveKit SFU e o servidor HTTPS juntos:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\start-local.ps1
   ```
3. O terminal exibirá os endereços disponíveis, por exemplo:
   - `https://localhost:8443` (acesso local)
   - `https://192.168.x.x:8443` (rede local)
   - `https://26.x.x.x:8443` (VPN, como Radmin VPN / Tailscale / ZeroTier)
4. **Libere as portas no Firewall do Windows** (entrada):
   - `8443/TCP`: HTTPS, API, chat de texto e sinalização do LiveKit
   - `7881/TCP` e `50000-50100/UDP`: tráfego de mídia WebRTC (áudio, vídeo e tela)
5. Se os amigos não estiverem na mesma rede local ou VPN, configure *Port Forwarding* das portas acima no roteador para o IP local da sua máquina.

---

## 3. Guia para Usuários que Forem Conectar

### Pelo Navegador (sem instalar nada)
1. Acesse o endereço HTTPS informado pelo host (ex: `https://26.x.x.x:8443`).
2. Na primeira vez, o navegador exibirá um aviso de **certificado autoassinado** ("Sua conexão não é particular"): clique em **Avançado** -> **Ir para o site**. Isso é necessário para liberar microfone, câmera e compartilhamento de tela.
3. Crie sua conta ou faça login.
4. Clique no ícone de **bússola** na barra lateral esquerda para entrar em um servidor usando o **código de convite** fornecido pelo Dono.

### Pelo App Desktop (`.exe` Tauri)
1. Abra o aplicativo **Pasto**.
2. Na tela de login, informe o **Endereço do Servidor** passado pelo host (ex: `https://26.x.x.x:8443`).
3. Crie sua conta ou faça login e entre no servidor usando o código de convite.
