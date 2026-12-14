import express from 'express';
import { AccessToken } from 'livekit-server-sdk';
import { hashPassword, requireAuth, signToken, verifyPassword, type AuthedRequest } from './auth.js';
import { CONFIG, getLocalIPv4Addresses } from './config.js';
import type { ChannelType, PastoStore, SyncSnapshot, UserRow } from './db.js';
import type { RealtimeHub } from './ws.js';

function toPublicUser(user: UserRow) {
  return {
    id: user.id,
    username: user.username,
    displayName: user.display_name,
    avatar: user.avatar ?? null,
  };
}

export function createApiRouter(store: PastoStore, hub: RealtimeHub): express.Router {
  const router = express.Router();
  router.use(express.json({ limit: '5mb' }));

  // --- Health & Host Status ---
  router.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'pasto' });
  });

  router.get('/host/status', (_req, res) => {
    const state = store.getHostState();
    const counts = store.getCounts();
    const addresses = getLocalIPv4Addresses().map((ip) => `https://${ip}:${CONFIG.port}`);
    res.json({
      ok: true,
      service: 'pasto',
      instanceId: state.instance_id,
      syncSeq: state.sync_seq,
      counts,
      addresses,
      knownHosts: store.listKnownHosts().map((h) => h.url),
      activeHost: state.active_host_user_id
        ? {
            userId: state.active_host_user_id,
            username: state.active_host_username,
            displayName: state.active_host_display_name,
            hostUrl: state.host_url,
            startedAt: state.started_at,
          }
        : null,
    });
  });

  router.post('/host/claim', requireAuth, (req: AuthedRequest, res) => {
    const user = store.findUserById(req.auth!.userId);
    if (!user) {
      res.status(404).json({ error: 'Usuário não encontrado.' });
      return;
    }

    const { hostUrl, knownHostUrls } = req.body as {
      hostUrl?: string;
      knownHostUrls?: string[];
    };

    const current = store.getHostState();
    if (current.active_host_user_id && current.active_host_user_id !== user.id) {
      res.status(409).json({
        error: `Já existe um host ativo nesta instância: ${current.active_host_display_name ?? current.active_host_username}.`,
        activeHost: {
          userId: current.active_host_user_id,
          username: current.active_host_username,
          displayName: current.active_host_display_name,
        },
      });
      return;
    }

    if (hostUrl) {
      store.upsertKnownHost(hostUrl, user.display_name);
    }
    for (const url of knownHostUrls ?? []) {
      store.upsertKnownHost(url);
    }

    const updated = store.claimHost(user, hostUrl?.trim() || null);
    hub.broadcastAll({
      type: 'host:updated',
      activeHost: {
        userId: updated.active_host_user_id,
        username: updated.active_host_username,
        displayName: updated.active_host_display_name,
        hostUrl: updated.host_url,
        startedAt: updated.started_at,
      },
    });
    res.json({ ok: true, instanceId: updated.instance_id, hostState: updated });
  });

  router.post('/host/release', requireAuth, (req: AuthedRequest, res) => {
    const updated = store.releaseHost(req.auth!.userId);
    hub.broadcastAll({ type: 'host:updated', activeHost: null });
    res.json({ ok: true, instanceId: updated.instance_id });
  });

  // --- Auth ---
  router.post('/auth/register', (req, res) => {
    const { username, displayName, password } = req.body as {
      username?: string;
      displayName?: string;
      password?: string;
    };

    const cleanUser = username?.trim().toLowerCase() ?? '';
    const cleanDisplay = (displayName?.trim() || cleanUser).slice(0, 32);
    if (cleanUser.length < 3 || cleanUser.length > 24 || !/^[a-z0-9_.-]+$/.test(cleanUser)) {
      res.status(400).json({ error: 'Nome de usuário deve ter 3-24 caracteres (a-z, 0-9, _, ., -).' });
      return;
    }
    if (!password || password.length < 4) {
      res.status(400).json({ error: 'Senha deve ter pelo menos 4 caracteres.' });
      return;
    }

    if (store.findUserByUsername(cleanUser)) {
      res.status(409).json({ error: 'Este nome de usuário já está em uso.' });
      return;
    }

    const user = store.createUser(cleanUser, cleanDisplay, hashPassword(password));
    const token = signToken(user.id, user.username);
    res.status(201).json({
      token,
      user: toPublicUser(user),
    });
  });

  router.post('/auth/login', (req, res) => {
    const { username, password } = req.body as { username?: string; password?: string };
    const cleanUser = username?.trim().toLowerCase() ?? '';
    const user = store.findUserByUsername(cleanUser);
    if (!user || !password || !verifyPassword(password, user.password_hash)) {
      res.status(401).json({ error: 'Usuário ou senha inválidos.' });
      return;
    }

    const token = signToken(user.id, user.username);
    res.json({
      token,
      user: toPublicUser(user),
    });
  });

  router.get('/auth/me', requireAuth, (req: AuthedRequest, res) => {
    const user = store.findUserById(req.auth!.userId);
    if (!user) {
      res.status(404).json({ error: 'Usuário não encontrado.' });
      return;
    }
    res.json({ user: toPublicUser(user) });
  });

  router.patch('/auth/profile', requireAuth, (req: AuthedRequest, res) => {
    const { displayName, avatar } = req.body as {
      displayName?: string;
      avatar?: string | null;
    };

    const updates: { displayName?: string; avatar?: string | null } = {};
    if (displayName !== undefined) {
      const clean = displayName.trim().slice(0, 32);
      if (clean.length < 1) {
        res.status(400).json({ error: 'Nome de exibição não pode ficar vazio.' });
        return;
      }
      updates.displayName = clean;
    }

    if (avatar !== undefined) {
      if (avatar !== null) {
        if (typeof avatar !== 'string' || !avatar.startsWith('data:image/')) {
          res.status(400).json({ error: 'Avatar deve ser uma imagem válida.' });
          return;
        }
        if (avatar.length > 300_000) {
          res.status(400).json({ error: 'Imagem de perfil muito grande (máx ~200 KB).' });
          return;
        }
      }
      updates.avatar = avatar;
    }

    const updated = store.updateUserProfile(req.auth!.userId, updates);
    if (!updated) {
      res.status(404).json({ error: 'Usuário não encontrado.' });
      return;
    }

    hub.refreshUser(updated.id, updated.display_name, updated.avatar);
    hub.broadcastVoicePresence();
    hub.broadcastAll({ type: 'user:updated', user: toPublicUser(updated) });
    res.json({ user: toPublicUser(updated) });
  });

  // --- Historical State Sync ---
  router.get('/sync/snapshot', requireAuth, (_req: AuthedRequest, res) => {
    res.json({ snapshot: store.exportSnapshot() });
  });

  router.post('/sync/import', requireAuth, (req: AuthedRequest, res) => {
    const { snapshot } = req.body as { snapshot?: Partial<SyncSnapshot> };
    if (!snapshot || typeof snapshot !== 'object') {
      res.status(400).json({ error: 'Snapshot inválido.' });
      return;
    }

    const imported = store.importSnapshot(snapshot);
    const total = imported.users + imported.servers + imported.members + imported.channels + imported.messages;
    if (total > 0) {
      hub.broadcastAll({ type: 'sync:updated', imported });
    }
    res.json({ ok: true, imported, snapshot: store.exportSnapshot() });
  });

  /**
   * Used when becoming Host on a fresh or outdated local database:
   * verifies the user's credentials against either the local DB or the incoming snapshot
   * before merging the group's historical replica.
   */
  router.post('/sync/bootstrap', (req, res) => {
    const { username, password, snapshot } = req.body as {
      username?: string;
      password?: string;
      snapshot?: Partial<SyncSnapshot>;
    };

    const cleanUser = username?.trim().toLowerCase() ?? '';
    if (!cleanUser || !password || !snapshot || !Array.isArray(snapshot.users)) {
      res.status(400).json({ error: 'Credenciais e snapshot são obrigatórios.' });
      return;
    }

    const localUser = store.findUserByUsername(cleanUser);
    const snapshotUser = snapshot.users.find((u) => u.username?.toLowerCase() === cleanUser);
    const candidate = localUser ?? snapshotUser;

    if (!candidate || !verifyPassword(password, candidate.password_hash)) {
      res.status(401).json({ error: 'Usuário ou senha inválidos para restaurar a cópia local.' });
      return;
    }

    const imported = store.importSnapshot(snapshot);
    res.json({ ok: true, imported });
  });

  // --- Servers ---
  router.get('/servers', requireAuth, (req: AuthedRequest, res) => {
    const servers = store.listUserServers(req.auth!.userId);
    res.json({ servers });
  });

  router.post('/servers', requireAuth, (req: AuthedRequest, res) => {
    const name = (req.body as { name?: string }).name?.trim() ?? '';
    if (name.length < 2 || name.length > 48) {
      res.status(400).json({ error: 'Nome do servidor deve ter entre 2 e 48 caracteres.' });
      return;
    }
    const server = store.createServer(name, req.auth!.userId);
    res.status(201).json({ server: { ...server, role: 'owner' } });
  });

  router.post('/servers/join', requireAuth, (req: AuthedRequest, res) => {
    const inviteCode = (req.body as { inviteCode?: string }).inviteCode?.trim() ?? '';
    const server = store.getServerByInvite(inviteCode);
    if (!server) {
      res.status(404).json({ error: 'Código de convite inválido.' });
      return;
    }

    // Strictly assigns 'member' role for newly joining users
    const role = store.joinServerAsMember(server.id, req.auth!.userId);
    hub.broadcastToServer(server.id, { type: 'server:members_updated', serverId: server.id });
    res.json({ server: { ...server, role } });
  });

  // --- Members & Roles ---
  router.get('/servers/:serverId/members', requireAuth, (req: AuthedRequest, res) => {
    const serverId = String(req.params.serverId);
    const role = store.getMemberRole(serverId, req.auth!.userId);
    if (!role) {
      res.status(403).json({ error: 'Você não é membro deste servidor.' });
      return;
    }
    res.json({ members: store.listServerMembers(serverId) });
  });

  router.patch('/servers/:serverId/members/:targetUserId/role', requireAuth, (req: AuthedRequest, res) => {
    const serverId = String(req.params.serverId);
    const targetUserId = String(req.params.targetUserId);
    const requesterRole = store.getMemberRole(serverId, req.auth!.userId);
    if (requesterRole !== 'owner') {
      res.status(403).json({ error: 'Apenas o Dono do servidor pode alterar permissões de administração.' });
      return;
    }

    const newRole = (req.body as { role?: string }).role;
    if (newRole !== 'admin' && newRole !== 'member') {
      res.status(400).json({ error: "Cargo inválido. Use 'admin' ou 'member'." });
      return;
    }

    const updated = store.updateMemberRole(serverId, targetUserId, newRole);
    if (!updated) {
      res.status(400).json({ error: 'Não foi possível alterar o cargo deste usuário.' });
      return;
    }

    hub.broadcastToServer(serverId, { type: 'server:members_updated', serverId });
    res.json({ ok: true });
  });

  // --- Channels ---
  router.get('/servers/:serverId/channels', requireAuth, (req: AuthedRequest, res) => {
    const serverId = String(req.params.serverId);
    const role = store.getMemberRole(serverId, req.auth!.userId);
    if (!role) {
      res.status(403).json({ error: 'Você não é membro deste servidor.' });
      return;
    }
    res.json({ channels: store.listServerChannels(serverId) });
  });

  router.post('/servers/:serverId/channels', requireAuth, (req: AuthedRequest, res) => {
    const serverId = String(req.params.serverId);
    const role = store.getMemberRole(serverId, req.auth!.userId);
    if (role !== 'owner' && role !== 'admin') {
      res.status(403).json({ error: 'Apenas o Dono ou Administradores podem criar salas.' });
      return;
    }

    const { name, type } = req.body as { name?: string; type?: ChannelType };
    const cleanName = name?.trim() ?? '';
    if (cleanName.length < 1 || cleanName.length > 40) {
      res.status(400).json({ error: 'Nome da sala deve ter entre 1 e 40 caracteres.' });
      return;
    }
    if (type !== 'text' && type !== 'voice') {
      res.status(400).json({ error: "Tipo da sala deve ser 'text' ou 'voice'." });
      return;
    }

    const channel = store.createChannel(serverId, cleanName, type);
    hub.broadcastToServer(serverId, { type: 'server:channels_updated', serverId });
    res.status(201).json({ channel });
  });

  router.delete('/channels/:channelId', requireAuth, (req: AuthedRequest, res) => {
    const channelId = String(req.params.channelId);
    const channel = store.getChannel(channelId);
    if (!channel) {
      res.status(404).json({ error: 'Sala não encontrada.' });
      return;
    }
    const role = store.getMemberRole(channel.server_id, req.auth!.userId);
    if (role !== 'owner' && role !== 'admin') {
      res.status(403).json({ error: 'Apenas o Dono ou Administradores podem excluir salas.' });
      return;
    }

    store.deleteChannel(channelId);
    hub.broadcastToServer(channel.server_id, { type: 'server:channels_updated', serverId: channel.server_id });
    res.json({ ok: true });
  });

  // --- Text Chat Messages ---
  router.get('/channels/:channelId/messages', requireAuth, (req: AuthedRequest, res) => {
    const channelId = String(req.params.channelId);
    const channel = store.getChannel(channelId);
    if (!channel) {
      res.status(404).json({ error: 'Sala não encontrada.' });
      return;
    }
    if (channel.type !== 'text') {
      res.status(400).json({ error: 'Esta sala é apenas de áudio/vídeo.' });
      return;
    }
    const role = store.getMemberRole(channel.server_id, req.auth!.userId);
    if (!role) {
      res.status(403).json({ error: 'Você não é membro deste servidor.' });
      return;
    }

    res.json({ messages: store.listMessages(channelId) });
  });

  router.post('/channels/:channelId/messages', requireAuth, (req: AuthedRequest, res) => {
    const channelId = String(req.params.channelId);
    const channel = store.getChannel(channelId);
    if (!channel) {
      res.status(404).json({ error: 'Sala não encontrada.' });
      return;
    }
    if (channel.type !== 'text') {
      res.status(400).json({ error: 'Esta sala é apenas de áudio/vídeo.' });
      return;
    }
    const role = store.getMemberRole(channel.server_id, req.auth!.userId);
    if (!role) {
      res.status(403).json({ error: 'Você não é membro deste servidor.' });
      return;
    }

    const content = (req.body as { content?: string }).content?.trim() ?? '';
    if (!content || content.length > 2000) {
      res.status(400).json({ error: 'Mensagem deve ter entre 1 e 2000 caracteres.' });
      return;
    }

    const message = store.createMessage(channelId, req.auth!.userId, content);
    if (!message) {
      res.status(500).json({ error: 'Erro ao salvar mensagem.' });
      return;
    }

    hub.broadcastToServer(channel.server_id, { type: 'chat:message', message });
    res.status(201).json({ message });
  });

  // --- LiveKit SFU Token for Voice/Video/Screen Channels ---
  router.post('/channels/:channelId/livekit-token', requireAuth, async (req: AuthedRequest, res) => {
    const channelId = String(req.params.channelId);
    const channel = store.getChannel(channelId);
    if (!channel) {
      res.status(404).json({ error: 'Sala não encontrada.' });
      return;
    }
    if (channel.type !== 'voice') {
      res.status(400).json({ error: 'Esta sala é apenas de chat de texto.' });
      return;
    }
    const role = store.getMemberRole(channel.server_id, req.auth!.userId);
    if (!role) {
      res.status(403).json({ error: 'Você não é membro deste servidor.' });
      return;
    }

    const user = store.findUserById(req.auth!.userId);
    if (!user) {
      res.status(404).json({ error: 'Usuário não encontrado.' });
      return;
    }

    const at = new AccessToken(CONFIG.livekitApiKey, CONFIG.livekitApiSecret, {
      identity: user.id,
      name: user.display_name,
      ttl: '6h',
    });

    at.addGrant({
      roomJoin: true,
      room: `pasto-${channel.server_id}-${channel.id}`,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    });

    const token = await at.toJwt();
    res.json({ token, roomName: `pasto-${channel.server_id}-${channel.id}` });
  });

  return router;
}
