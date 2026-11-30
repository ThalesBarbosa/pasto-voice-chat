import express from 'express';
import { AccessToken } from 'livekit-server-sdk';
import { hashPassword, requireAuth, signToken, verifyPassword, type AuthedRequest } from './auth.js';
import { CONFIG } from './config.js';
import type { ChannelType, PastoStore } from './db.js';
import type { RealtimeHub } from './ws.js';

export function createApiRouter(store: PastoStore, hub: RealtimeHub): express.Router {
  const router = express.Router();
  router.use(express.json({ limit: '1mb' }));

  // --- Health ---
  router.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'pasto' });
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
      user: { id: user.id, username: user.username, displayName: user.display_name },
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
      user: { id: user.id, username: user.username, displayName: user.display_name },
    });
  });

  router.get('/auth/me', requireAuth, (req: AuthedRequest, res) => {
    const user = store.findUserById(req.auth!.userId);
    if (!user) {
      res.status(404).json({ error: 'Usuário não encontrado.' });
      return;
    }
    res.json({ user: { id: user.id, username: user.username, displayName: user.display_name } });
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
