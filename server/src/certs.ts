import fs from 'node:fs';
import path from 'node:path';
import selfsigned from 'selfsigned';
import { CONFIG, getLocalIPv4Addresses } from './config.js';

export interface TlsCertPair {
  key: string;
  cert: string;
}

/**
 * Loads or generates a self-signed TLS certificate for local HTTPS/WSS.
 * Includes SANs for localhost, 127.0.0.1, and all local IPv4 addresses (LAN / VPN).
 */
export function ensureTlsCertificates(): TlsCertPair {
  fs.mkdirSync(CONFIG.certsDir, { recursive: true });
  const keyPath = path.join(CONFIG.certsDir, 'server.key');
  const certPath = path.join(CONFIG.certsDir, 'server.crt');

  if (fs.existsSync(keyPath) && fs.existsSync(certPath)) {
    return {
      key: fs.readFileSync(keyPath, 'utf8'),
      cert: fs.readFileSync(certPath, 'utf8'),
    };
  }

  const localIps = getLocalIPv4Addresses();
  const altNames: Array<{ type: number; value?: string; ip?: string }> = [
    { type: 2, value: 'localhost' },
    { type: 7, ip: '127.0.0.1' },
  ];

  for (const ip of localIps) {
    altNames.push({ type: 7, ip });
  }

  const pems = selfsigned.generate(
    [{ name: 'commonName', value: 'Pasto Local Server' }],
    {
      keySize: 2048,
      days: 3650,
      algorithm: 'sha256',
      extensions: [
        {
          name: 'subjectAltName',
          altNames,
        },
      ],
    }
  );

  fs.writeFileSync(keyPath, pems.private, 'utf8');
  fs.writeFileSync(certPath, pems.cert, 'utf8');

  return {
    key: pems.private,
    cert: pems.cert,
  };
}
