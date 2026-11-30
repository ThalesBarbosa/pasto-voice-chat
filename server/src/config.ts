import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SERVER_ROOT = path.resolve(__dirname, '..');
export const PROJECT_ROOT = path.resolve(SERVER_ROOT, '..');

export const CONFIG = {
  port: Number(process.env.PORT ?? 8443),
  host: process.env.HOST ?? '0.0.0.0',
  dbPath: process.env.DB_PATH ?? path.join(SERVER_ROOT, 'pasto.db'),
  certsDir: path.join(SERVER_ROOT, 'certs'),
  clientDistDir: path.join(PROJECT_ROOT, 'client', 'dist'),
  jwtSecret: process.env.JWT_SECRET ?? 'pasto-local-secret-change-in-prod',
  livekitUrl: process.env.LIVEKIT_URL ?? 'http://127.0.0.1:7880',
  livekitApiKey: process.env.LIVEKIT_API_KEY ?? 'devkey',
  livekitApiSecret: process.env.LIVEKIT_API_SECRET ?? 'secret_pasto_local_sfu_key_32chars!',
};

/**
 * Returns all non-internal IPv4 addresses on this Windows host
 * so TLS SANs and startup logs list LAN / VPN (Tailscale, Radmin, ZeroTier) IPs.
 */
export function getLocalIPv4Addresses(): string[] {
  const interfaces = os.networkInterfaces();
  const ips: string[] = [];
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal) {
        ips.push(entry.address);
      }
    }
  }
  return ips;
}
