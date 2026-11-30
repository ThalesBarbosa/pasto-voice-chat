import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import { CONFIG } from './config.js';

export type ServerRole = 'owner' | 'admin' | 'member';
export type ChannelType = 'text' | 'voice';

export interface UserRow {
  id: string;
  username: string;
  display_name: string;
  password_hash: string;
  created_at: number;
}

export interface ServerRow {
  id: string;
  name: string;
  owner_id: string;
  invite_code: string;
  created_at: number;
}

export interface ChannelRow {
  id: string;
  server_id: string;
  name: string;
  type: ChannelType;
  created_at: number;
}

export interface MemberView {
  user_id: string;
  username: string;
  display_name: string;
  role: ServerRole;
  joined_at: number;
}

export interface MessageView {
  id: string;
  channel_id: string;
  user_id: string;
  username: string;
  display_name: string;
  role: ServerRole;
  content: string;
  created_at: number;
}

export function createDatabase(dbPath = CONFIG.dbPath): DatabaseSync {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS servers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      invite_code TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS server_members (
      server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK(role IN ('owner', 'admin', 'member')) DEFAULT 'member',
      joined_at INTEGER NOT NULL,
      PRIMARY KEY (server_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS channels (
      id TEXT PRIMARY KEY,
      server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('text', 'voice')),
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      content TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_messages_channel_created ON messages(channel_id, created_at);
  `);
  return db;
}

export function generateInviteCode(): string {
  return crypto.randomBytes(4).toString('hex').toUpperCase();
}

export class PastoStore {
  public readonly db: DatabaseSync;

  constructor(dbPath = CONFIG.dbPath) {
    this.db = createDatabase(dbPath);
  }

  createUser(username: string, displayName: string, passwordHash: string): UserRow {
    const id = crypto.randomUUID();
    const createdAt = Date.now();
    this.db
      .prepare('INSERT INTO users (id, username, display_name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, username.toLowerCase(), displayName, passwordHash, createdAt);
    return {
      id,
      username: username.toLowerCase(),
      display_name: displayName,
      password_hash: passwordHash,
      created_at: createdAt,
    };
  }

  findUserByUsername(username: string): UserRow | undefined {
    return this.db
      .prepare('SELECT * FROM users WHERE username = ?')
      .get(username.toLowerCase()) as UserRow | undefined;
  }

  findUserById(userId: string): UserRow | undefined {
    return this.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(userId) as UserRow | undefined;
  }

  createServer(name: string, ownerId: string): ServerRow {
    const id = crypto.randomUUID();
    const inviteCode = generateInviteCode();
    const createdAt = Date.now();

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare('INSERT INTO servers (id, name, owner_id, invite_code, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(id, name, ownerId, inviteCode, createdAt);

      this.db
        .prepare("INSERT INTO server_members (server_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)")
        .run(id, ownerId, createdAt);

      this.db
        .prepare("INSERT INTO channels (id, server_id, name, type, created_at) VALUES (?, ?, 'geral', 'text', ?)")
        .run(crypto.randomUUID(), id, createdAt);

      this.db
        .prepare("INSERT INTO channels (id, server_id, name, type, created_at) VALUES (?, ?, 'Voz Geral', 'voice', ?)")
        .run(crypto.randomUUID(), id, createdAt + 1);

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return { id, name, owner_id: ownerId, invite_code: inviteCode, created_at: createdAt };
  }

  listUserServers(userId: string): Array<ServerRow & { role: ServerRole }> {
    return this.db
      .prepare(
        `SELECT s.*, m.role
         FROM servers s
         JOIN server_members m ON m.server_id = s.id
         WHERE m.user_id = ?
         ORDER BY s.created_at ASC`
      )
      .all(userId) as unknown as Array<ServerRow & { role: ServerRole }>;
  }

  getServerByInvite(inviteCode: string): ServerRow | undefined {
    return this.db
      .prepare('SELECT * FROM servers WHERE invite_code = ?')
      .get(inviteCode.trim().toUpperCase()) as ServerRow | undefined;
  }

  /**
   * Every joining member is strictly assigned the default 'member' profile.
   */
  joinServerAsMember(serverId: string, userId: string): ServerRole {
    const existing = this.getMemberRole(serverId, userId);
    if (existing) return existing;

    this.db
      .prepare("INSERT INTO server_members (server_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)")
      .run(serverId, userId, Date.now());
    return 'member';
  }

  getMemberRole(serverId: string, userId: string): ServerRole | undefined {
    const row = this.db
      .prepare('SELECT role FROM server_members WHERE server_id = ? AND user_id = ?')
      .get(serverId, userId) as { role: ServerRole } | undefined;
    return row?.role;
  }

  listServerMembers(serverId: string): MemberView[] {
    return this.db
      .prepare(
        `SELECT u.id AS user_id, u.username, u.display_name, m.role, m.joined_at
         FROM server_members m
         JOIN users u ON u.id = m.user_id
         WHERE m.server_id = ?
         ORDER BY
           CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
           u.display_name ASC`
      )
      .all(serverId) as unknown as MemberView[];
  }

  updateMemberRole(serverId: string, targetUserId: string, newRole: 'admin' | 'member'): boolean {
    const current = this.getMemberRole(serverId, targetUserId);
    if (!current || current === 'owner') {
      return false;
    }
    const result = this.db
      .prepare('UPDATE server_members SET role = ? WHERE server_id = ? AND user_id = ?')
      .run(newRole, serverId, targetUserId);
    return result.changes > 0;
  }

  listServerChannels(serverId: string): ChannelRow[] {
    return this.db
      .prepare('SELECT * FROM channels WHERE server_id = ? ORDER BY type ASC, created_at ASC')
      .all(serverId) as unknown as ChannelRow[];
  }

  getChannel(channelId: string): ChannelRow | undefined {
    return this.db
      .prepare('SELECT * FROM channels WHERE id = ?')
      .get(channelId) as ChannelRow | undefined;
  }

  createChannel(serverId: string, name: string, type: ChannelType): ChannelRow {
    const id = crypto.randomUUID();
    const createdAt = Date.now();
    this.db
      .prepare('INSERT INTO channels (id, server_id, name, type, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, serverId, name, type, createdAt);
    return { id, server_id: serverId, name, type, created_at: createdAt };
  }

  deleteChannel(channelId: string): boolean {
    const result = this.db.prepare('DELETE FROM channels WHERE id = ?').run(channelId);
    return result.changes > 0;
  }

  createMessage(channelId: string, userId: string, content: string): MessageView | undefined {
    const channel = this.getChannel(channelId);
    if (!channel || channel.type !== 'text') return undefined;

    const id = crypto.randomUUID();
    const createdAt = Date.now();
    this.db
      .prepare('INSERT INTO messages (id, channel_id, user_id, content, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, channelId, userId, content, createdAt);

    return this.db
      .prepare(
        `SELECT msg.id, msg.channel_id, msg.user_id, u.username, u.display_name,
                COALESCE(m.role, 'member') AS role, msg.content, msg.created_at
         FROM messages msg
         JOIN users u ON u.id = msg.user_id
         JOIN channels c ON c.id = msg.channel_id
         LEFT JOIN server_members m ON m.server_id = c.server_id AND m.user_id = msg.user_id
         WHERE msg.id = ?`
      )
      .get(id) as MessageView | undefined;
  }

  listMessages(channelId: string, limit = 80): MessageView[] {
    const rows = this.db
      .prepare(
        `SELECT msg.id, msg.channel_id, msg.user_id, u.username, u.display_name,
                COALESCE(m.role, 'member') AS role, msg.content, msg.created_at
         FROM messages msg
         JOIN users u ON u.id = msg.user_id
         JOIN channels c ON c.id = msg.channel_id
         LEFT JOIN server_members m ON m.server_id = c.server_id AND m.user_id = msg.user_id
         WHERE msg.channel_id = ?
         ORDER BY msg.created_at DESC
         LIMIT ?`
      )
      .all(channelId, limit) as unknown as MessageView[];
    return rows.reverse();
  }
}
