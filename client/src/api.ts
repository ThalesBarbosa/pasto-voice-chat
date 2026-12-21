import type {
  Channel,
  ChannelType,
  ChatMessage,
  HostStatusResponse,
  Member,
  Server,
  SyncSnapshot,
  User,
} from './types';

const SERVER_URL_KEY = 'pasto_server_url';
const TOKEN_KEY = 'pasto_auth_token';

export function getDefaultServerUrl(): string {
  const saved = localStorage.getItem(SERVER_URL_KEY);
  if (saved !== null) return saved;
  // In Tauri webview, origin is tauri.localhost -> default to local HTTPS server
  if (window.location.protocol === 'tauri:' || window.location.hostname.endsWith('tauri.localhost')) {
    return 'https://localhost:8443';
  }
  return '';
}

export function setServerUrl(url: string): void {
  const cleaned = url.trim().replace(/\/+$/, '');
  localStorage.setItem(SERVER_URL_KEY, cleaned);
}

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token: string | null): void {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export function getWsUrl(token: string): string {
  const base = getDefaultServerUrl();
  if (base) {
    const wsBase = base.replace(/^http/i, 'ws');
    return `${wsBase}/ws?token=${encodeURIComponent(token)}`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws?token=${encodeURIComponent(token)}`;
}

export function getLiveKitWsUrl(): string {
  const base = getDefaultServerUrl();
  if (base) {
    return `${base.replace(/^http/i, 'ws')}/livekit`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/livekit`;
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const base = getDefaultServerUrl();
  const token = getStoredToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string> | undefined),
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`${base}/api${path}`, {
    ...options,
    headers,
  });

  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new Error(data.error ?? `Erro HTTP ${res.status}`);
  }
  return data;
}

export const api = {
  register(username: string, displayName: string, password: string) {
    return request<{ token: string; user: User }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username, displayName, password }),
    });
  },
  login(username: string, password: string) {
    return request<{ token: string; user: User }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
  },
  me() {
    return request<{ user: User }>('/auth/me');
  },
  updateProfile(data: { displayName?: string; avatar?: string | null }) {
    return request<{ user: User }>('/auth/profile', {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  },
  getHostStatus() {
    return request<HostStatusResponse>('/host/status');
  },
  claimHost(hostUrl?: string, knownHostUrls?: string[]) {
    return request<{ ok: boolean; instanceId: string }>('/host/claim', {
      method: 'POST',
      body: JSON.stringify({ hostUrl, knownHostUrls }),
    });
  },
  releaseHost() {
    return request<{ ok: boolean }>('/host/release', {
      method: 'POST',
    });
  },
  shutdownHost() {
    return request<{ ok: boolean }>('/host/shutdown', {
      method: 'POST',
    });
  },
  getSyncSnapshot() {
    return request<{ snapshot: SyncSnapshot }>('/sync/snapshot');
  },
  importSyncSnapshot(snapshot: SyncSnapshot) {
    return request<{ ok: boolean; snapshot: SyncSnapshot }>('/sync/import', {
      method: 'POST',
      body: JSON.stringify({ snapshot }),
    });
  },
  bootstrapSync(username: string, password: string, snapshot: SyncSnapshot) {
    return request<{ ok: boolean }>('/sync/bootstrap', {
      method: 'POST',
      body: JSON.stringify({ username, password, snapshot }),
    });
  },
  listServers() {
    return request<{ servers: Server[] }>('/servers');
  },
  createServer(name: string) {
    return request<{ server: Server }>('/servers', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
  },
  joinServer(inviteCode: string) {
    return request<{ server: Server }>('/servers/join', {
      method: 'POST',
      body: JSON.stringify({ inviteCode }),
    });
  },
  listChannels(serverId: string) {
    return request<{ channels: Channel[] }>(`/servers/${serverId}/channels`);
  },
  createChannel(serverId: string, name: string, type: ChannelType) {
    return request<{ channel: Channel }>(`/servers/${serverId}/channels`, {
      method: 'POST',
      body: JSON.stringify({ name, type }),
    });
  },
  deleteChannel(channelId: string) {
    return request<{ ok: boolean }>(`/channels/${channelId}`, {
      method: 'DELETE',
    });
  },
  listMembers(serverId: string) {
    return request<{ members: Member[] }>(`/servers/${serverId}/members`);
  },
  updateMemberRole(serverId: string, userId: string, role: 'admin' | 'member') {
    return request<{ ok: boolean }>(`/servers/${serverId}/members/${userId}/role`, {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    });
  },
  listMessages(channelId: string) {
    return request<{ messages: ChatMessage[] }>(`/channels/${channelId}/messages`);
  },
  sendMessage(channelId: string, content: string) {
    return request<{ message: ChatMessage }>(`/channels/${channelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content }),
    });
  },
  getLiveKitToken(channelId: string) {
    return request<{ token: string; roomName: string }>(`/channels/${channelId}/livekit-token`, {
      method: 'POST',
    });
  },
};
