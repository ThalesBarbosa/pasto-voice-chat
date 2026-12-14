import type { IncomingMessage } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { verifyToken } from './auth.js';
import type { PastoStore } from './db.js';

export interface AuthedSocket extends WebSocket {
  userId?: string;
  username?: string;
  displayName?: string;
  avatar?: string | null;
  voiceChannelId?: string | null;
}

export class RealtimeHub {
  public readonly wss: WebSocketServer;
  private readonly clients = new Set<AuthedSocket>();

  constructor(private readonly store: PastoStore) {
    this.wss = new WebSocketServer({ noServer: true });

    this.wss.on('connection', (ws: AuthedSocket, req: IncomingMessage) => {
      const url = new URL(req.url ?? '/', 'https://localhost');
      const token = url.searchParams.get('token');
      const payload = token ? verifyToken(token) : null;

      if (!payload) {
        ws.close(4001, 'Não autenticado');
        return;
      }

      const user = this.store.findUserById(payload.userId);
      if (!user) {
        ws.close(4001, 'Usuário não encontrado');
        return;
      }

      ws.userId = user.id;
      ws.username = user.username;
      ws.displayName = user.display_name;
      ws.avatar = user.avatar;
      ws.voiceChannelId = null;
      this.clients.add(ws);

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString()) as { type: string; channelId?: string | null };
          if (msg.type === 'voice:state') {
            ws.voiceChannelId = msg.channelId ?? null;
            this.broadcastVoicePresence();
          }
        } catch {
          // Ignore malformed client frames
        }
      });

      ws.on('close', () => {
        const hadVoice = Boolean(ws.voiceChannelId);
        this.clients.delete(ws);
        if (hadVoice) {
          this.broadcastVoicePresence();
        }
      });

      // Send current voice presence snapshot on connect
      ws.send(JSON.stringify({ type: 'voice:presence', rooms: this.getVoicePresenceSnapshot() }));
    });
  }

  getVoicePresenceSnapshot(): Record<string, Array<{ userId: string; displayName: string; avatar: string | null }>> {
    const rooms: Record<string, Array<{ userId: string; displayName: string; avatar: string | null }>> = {};
    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN && client.voiceChannelId && client.userId) {
        if (!rooms[client.voiceChannelId]) rooms[client.voiceChannelId] = [];
        if (!rooms[client.voiceChannelId].some((u) => u.userId === client.userId)) {
          rooms[client.voiceChannelId].push({
            userId: client.userId,
            displayName: client.displayName ?? client.username ?? 'Usuário',
            avatar: client.avatar ?? null,
          });
        }
      }
    }
    return rooms;
  }

  refreshUser(userId: string, displayName: string, avatar: string | null): void {
    for (const client of this.clients) {
      if (client.userId === userId) {
        client.displayName = displayName;
        client.avatar = avatar;
      }
    }
  }

  broadcastAll(event: Record<string, unknown>): void {
    const payload = JSON.stringify(event);
    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  }

  broadcastVoicePresence(): void {
    const payload = JSON.stringify({
      type: 'voice:presence',
      rooms: this.getVoicePresenceSnapshot(),
    });
    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  }

  broadcastToServer(serverId: string, event: Record<string, unknown>): void {
    const members = new Set(this.store.listServerMembers(serverId).map((m) => m.user_id));
    const payload = JSON.stringify(event);
    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN && client.userId && members.has(client.userId)) {
        client.send(payload);
      }
    }
  }
}
