import type { HostStatusResponse, SyncSnapshot } from '../types';

const KNOWN_HOSTS_KEY = 'pasto_known_hosts';
const IS_HOST_KEY = 'pasto_is_host';
const SAVED_CREDS_KEY = 'pasto_saved_credentials';
const DB_NAME = 'pasto_replica_db';
const DB_VERSION = 1;
const STORE_NAME = 'snapshots';
const SNAPSHOT_KEY = 'latest';

export function normalizeHostUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export function isLoopbackUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '::1'
    );
  } catch {
    return false;
  }
}

export function getStoredIsHost(): boolean {
  return localStorage.getItem(IS_HOST_KEY) === 'true';
}

export function setStoredIsHost(isHost: boolean): void {
  if (isHost) localStorage.setItem(IS_HOST_KEY, 'true');
  else localStorage.removeItem(IS_HOST_KEY);
}

export function loadSavedCredentials(): { username: string; password: string } | null {
  try {
    const raw = localStorage.getItem(SAVED_CREDS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { username?: unknown; password?: unknown };
    if (typeof parsed.username === 'string' && typeof parsed.password === 'string') {
      return { username: parsed.username, password: parsed.password };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveCredentials(username: string, password: string): void {
  localStorage.setItem(
    SAVED_CREDS_KEY,
    JSON.stringify({ username, password })
  );
}

export function clearSavedCredentials(): void {
  localStorage.removeItem(SAVED_CREDS_KEY);
}

export function loadKnownHosts(): string[] {
  try {
    const raw = localStorage.getItem(KNOWN_HOSTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((u): u is string => typeof u === 'string' && u.length > 0);
  } catch {
    return [];
  }
}

export function saveKnownHosts(urls: string[]): string[] {
  const unique = Array.from(
    new Set(urls.map(normalizeHostUrl).filter((u) => u.startsWith('http://') || u.startsWith('https://')))
  );
  localStorage.setItem(KNOWN_HOSTS_KEY, JSON.stringify(unique));
  return unique;
}

export function addKnownHost(url: string): string[] {
  const clean = normalizeHostUrl(url);
  if (!clean || isLoopbackUrl(clean)) return loadKnownHosts();
  return saveKnownHosts([clean, ...loadKnownHosts()]);
}

export function removeKnownHost(url: string): string[] {
  const clean = normalizeHostUrl(url);
  return saveKnownHosts(loadKnownHosts().filter((u) => u !== clean));
}

export function mergeKnownHosts(urls: string[]): string[] {
  const nonLoopback = urls.map(normalizeHostUrl).filter((u) => u && !isLoopbackUrl(u));
  return saveKnownHosts([...loadKnownHosts(), ...nonLoopback]);
}

function openReplicaDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveReplicaSnapshot(snapshot: SyncSnapshot): Promise<void> {
  try {
    const db = await openReplicaDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(snapshot, SNAPSHOT_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    if (Array.isArray(snapshot.knownHosts)) {
      mergeKnownHosts(snapshot.knownHosts.map((h) => h.url));
    }
  } catch {
    // IndexedDB unavailable (e.g. restricted private mode)
  }
}

export async function loadReplicaSnapshot(): Promise<SyncSnapshot | null> {
  try {
    const db = await openReplicaDb();
    const result = await new Promise<SyncSnapshot | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(SNAPSHOT_KEY);
      req.onsuccess = () => resolve((req.result as SyncSnapshot | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return result;
  } catch {
    return null;
  }
}

export async function probeHostStatus(baseUrl: string, timeoutMs = 2500): Promise<HostStatusResponse | null> {
  const clean = normalizeHostUrl(baseUrl);
  if (!clean) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${clean}/api/host/status`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as HostStatusResponse;
    if (data && data.ok && data.service === 'pasto') {
      return data;
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface HostConflictResult {
  conflict: boolean;
  activeHostUrl?: string;
  status?: HostStatusResponse;
}

/**
 * Probes all known group hosts (excluding the local machine's own addresses and instanceId)
 * to ensure no one else in the group is already acting as host.
 */
export async function checkGroupHostsConflict(
  localStatus: HostStatusResponse | null,
  extraUrls: string[] = []
): Promise<HostConflictResult> {
  const localAddrs = new Set((localStatus?.addresses ?? []).map(normalizeHostUrl));
  const candidates = Array.from(
    new Set([...loadKnownHosts(), ...extraUrls].map(normalizeHostUrl))
  ).filter((url) => url && !isLoopbackUrl(url) && !localAddrs.has(url));

  if (candidates.length === 0) {
    return { conflict: false };
  }

  const results = await Promise.all(
    candidates.map(async (url) => ({
      url,
      status: await probeHostStatus(url, 2500),
    }))
  );

  for (const item of results) {
    if (!item.status) continue;
    // Same instanceId means it's our own local server reached via a LAN/VPN IP
    if (localStatus && item.status.instanceId === localStatus.instanceId) {
      continue;
    }
    return {
      conflict: true,
      activeHostUrl: item.url,
      status: item.status,
    };
  }

  return { conflict: false };
}
