import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import express from 'express';
import httpProxy from 'http-proxy';
import { ensureTlsCertificates } from './certs.js';
import { CONFIG, getLocalIPv4Addresses } from './config.js';
import { PastoStore } from './db.js';
import { createApiRouter } from './routes.js';
import { RealtimeHub } from './ws.js';

const store = new PastoStore();
// Clear any stale host claim left over from an ungraceful shutdown or reboot
store.releaseHost();
const hub = new RealtimeHub(store);
const app = express();

// Allow Tauri / Vite dev origins during development
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }
  next();
});

// Proxy HTTP requests under /livekit/* -> local LiveKit SFU (http://127.0.0.1:7880/*)
const lkProxy = httpProxy.createProxyServer({
  target: CONFIG.livekitUrl,
  ws: true,
  changeOrigin: true,
});

lkProxy.on('error', (err, _req, res) => {
  console.error('[LiveKit Proxy Error]', err.message);
  if (res && 'writeHead' in res && !res.headersSent) {
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'LiveKit SFU indisponível. Verifique se livekit-server está rodando.' }));
  }
});

app.use('/livekit', (req, res) => {
  lkProxy.web(req, res);
});

// REST API
app.use('/api', createApiRouter(store, hub));

// Serve built frontend if present
if (fs.existsSync(CONFIG.clientDistDir)) {
  app.use(express.static(CONFIG.clientDistDir));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(CONFIG.clientDistDir, 'index.html'));
  });
}

const certs = ensureTlsCertificates();
const server = https.createServer(
  {
    key: certs.key,
    cert: certs.cert,
  },
  app
);

server.on('upgrade', (req, socket, head) => {
  const url = req.url ?? '/';
  if (url.startsWith('/ws')) {
    hub.wss.handleUpgrade(req, socket, head, (ws) => {
      hub.wss.emit('connection', ws, req);
    });
    return;
  }

  if (url.startsWith('/livekit')) {
    req.url = url.replace(/^\/livekit/, '') || '/';
    lkProxy.ws(req, socket, head);
    return;
  }

  socket.destroy();
});

server.listen(CONFIG.port, CONFIG.host, () => {
  const ips = getLocalIPv4Addresses();
  console.log(`\n[Pasto] Servidor HTTPS rodando!`);
  console.log(`  Local:   https://localhost:${CONFIG.port}`);
  for (const ip of ips) {
    console.log(`  Rede/VPN: https://${ip}:${CONFIG.port}`);
  }
  console.log(`  LiveKit SFU esperado em: ${CONFIG.livekitUrl}\n`);
});

function handleShutdown() {
  try {
    store.releaseHost();
  } catch {
    // Ignore errors during shutdown
  }
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on('SIGINT', handleShutdown);
process.on('SIGTERM', handleShutdown);
