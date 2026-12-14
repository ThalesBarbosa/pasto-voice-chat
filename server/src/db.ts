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
  avatar: string | null;
  created_at: number;
  updated_at: number;
}

export interface ServerRow {
  id: string;
  name: string;
  owner_id: string;
  invite_code: string;
  created_at: number;
  updated_at: number;
}

export interface ChannelRow {
  id: string;
  server_id: string;
  name: string;
  type: ChannelType;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

export interface ServerMemberRow {
  server_id: string;
  user_id: string;
  role: ServerRole;
  joined_at: number;
  updated_at: number;
}

export interface MessageRow {
  id: string;
  channel_id: string;
  user_id: string;
  content: string;
  created_at: number;
}

export interface KnownHostRow {
  url: string;
  label: string | null;
  last_seen_at: number;
}

export interface HostStateRow {
  instance_id: string;
  active_host_user_id: string | null;
  active_host_username: string | null;
  active_host_display_name: string | null;
  host_url: string | null;
  started_at: number | null;
  sync_seq: number;
}

export interface SyncSnapshot {
  version: number;
  exportedAt: number;
  syncSeq: number;
  users: UserRow[];
  servers: ServerRow[];
  serverMembers: ServerMemberRow[];
  channels: ChannelRow[];
  messages: MessageRow[];
  knownHosts: KnownHostRow[];
}

export interface MemberView {
  user_id: string;
  username: string;
  display_name: string;
  avatar: string | null;
  role: ServerRole;
  joined_at: number;
}

export interface MessageView {
  id: string;
  channel_id: string;
  user_id: string;
  username: string;
  display_name: string;
  avatar: string | null;
  role: ServerRole;
  content: string;
  created_at: number;
}

function ensureColumn(db: DatabaseSync, table: string, column: string, definition: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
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
      avatar TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS servers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      invite_code TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS server_members (
      server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK(role IN ('owner', 'admin', 'member')) DEFAULT 'member',
      joined_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (server_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS channels (
      id TEXT PRIMARY KEY,
      server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('text', 'voice')),
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT 0,
      deleted_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      content TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS known_hosts (
      url TEXT PRIMARY KEY,
      label TEXT,
      last_seen_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS host_state (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      instance_id TEXT NOT NULL,
      active_host_user_id TEXT,
      active_host_username TEXT,
      active_host_display_name TEXT,
      host_url TEXT,
      started_at INTEGER,
      sync_seq INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_messages_channel_created ON messages(channel_id, created_at);
  `);

  // Safe migrations for existing databases
  ensureColumn(db, 'users', 'avatar', 'TEXT');
  ensureColumn(db, 'users', 'updated_at', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'servers', 'updated_at', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'server_members', 'updated_at', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'channels', 'updated_at', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'channels', 'deleted_at', 'INTEGER');

  // Ensure singleton host_state row exists
  const existingHostState = db.prepare('SELECT instance_id FROM host_state WHERE id = 1').get() as
    | { instance_id: string }
    | undefined;
  if (!existingHostState) {
    db.prepare('INSERT INTO host_state (id, instance_id, sync_seq) VALUES (1, ?, 0)').run(
      crypto.randomUUID()
    );
  }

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

  private bumpSyncSeq(): void {
    this.db.prepare('UPDATE host_state SET sync_seq = sync_seq + 1 WHERE id = 1').run();
  }

  createUser(username: string, displayName: string, passwordHash: string, avatar: string | null = null): UserRow {
    const id = crypto.randomUUID();
    const now = Date.now();
    this.db
      .prepare(
        'INSERT INTO users (id, username, display_name, password_hash, avatar, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run(id, username.toLowerCase(), displayName, passwordHash, avatar, now, now);
    this.bumpSyncSeq();
    return {
      id,
      username: username.toLowerCase(),
      display_name: displayName,
      password_hash: passwordHash,
      avatar,
      created_at: now,
      updated_at: now,
    };
  }

  updateUserProfile(userId: string, updates: { displayName?: string; avatar?: string | null }): UserRow | undefined {
    const existing = this.findUserById(userId);
    if (!existing) return undefined;

    const now = Date.now();
    const nextDisplay = updates.displayName !== undefined ? updates.displayName : existing.display_name;
    const nextAvatar = updates.avatar !== undefined ? updates.avatar : existing.avatar;

    this.db
      .prepare('UPDATE users SET display_name = ?, avatar = ?, updated_at = ? WHERE id = ?')
      .run(nextDisplay, nextAvatar, now, userId);
    this.bumpSyncSeq();
    return this.findUserById(userId);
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
    const now = Date.now();

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare('INSERT INTO servers (id, name, owner_id, invite_code, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, name, ownerId, inviteCode, now, now);

      this.db
        .prepare("INSERT INTO server_members (server_id, user_id, role, joined_at, updated_at) VALUES (?, ?, 'owner', ?, ?)")
        .run(id, ownerId, now, now);

      this.db
        .prepare("INSERT INTO channels (id, server_id, name, type, created_at, updated_at) VALUES (?, ?, 'geral', 'text', ?, ?)")
        .run(crypto.randomUUID(), id, now, now);

      this.db
        .prepare("INSERT INTO channels (id, server_id, name, type, created_at, updated_at) VALUES (?, ?, 'Voz Geral', 'voice', ?, ?)")
        .run(crypto.randomUUID(), id, now + 1, now + 1);

      this.bumpSyncSeq();
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return { id, name, owner_id: ownerId, invite_code: inviteCode, created_at: now, updated_at: now };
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

    const now = Date.now();
    this.db
      .prepare("INSERT INTO server_members (server_id, user_id, role, joined_at, updated_at) VALUES (?, ?, 'member', ?, ?)")
      .run(serverId, userId, now, now);
    this.bumpSyncSeq();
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
        `SELECT u.id AS user_id, u.username, u.display_name, u.avatar, m.role, m.joined_at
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
    const now = Date.now();
    const result = this.db
      .prepare('UPDATE server_members SET role = ?, updated_at = ? WHERE server_id = ? AND user_id = ?')
      .run(newRole, now, serverId, targetUserId);
    if (result.changes > 0) this.bumpSyncSeq();
    return result.changes > 0;
  }

  listServerChannels(serverId: string): ChannelRow[] {
    return this.db
      .prepare('SELECT * FROM channels WHERE server_id = ? AND deleted_at IS NULL ORDER BY type ASC, created_at ASC')
      .all(serverId) as unknown as ChannelRow[];
  }

  getChannel(channelId: string): ChannelRow | undefined {
    return this.db
      .prepare('SELECT * FROM channels WHERE id = ? AND deleted_at IS NULL')
      .get(channelId) as ChannelRow | undefined;
  }

  createChannel(serverId: string, name: string, type: ChannelType): ChannelRow {
    const id = crypto.randomUUID();
    const now = Date.now();
    this.db
      .prepare('INSERT INTO channels (id, server_id, name, type, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, serverId, name, type, now, now);
    this.bumpSyncSeq();
    return { id, server_id: serverId, name, type, created_at: now, updated_at: now, deleted_at: null };
  }

  deleteChannel(channelId: string): boolean {
    const now = Date.now();
    const result = this.db
      .prepare('UPDATE channels SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL')
      .run(now, now, channelId);
    if (result.changes > 0) this.bumpSyncSeq();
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
    this.bumpSyncSeq();

    return this.db
      .prepare(
        `SELECT msg.id, msg.channel_id, msg.user_id, u.username, u.display_name, u.avatar,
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
        `SELECT msg.id, msg.channel_id, msg.user_id, u.username, u.display_name, u.avatar,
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

  // --- Host State & Known Group Hosts ---

  getHostState(): HostStateRow {
    return this.db
      .prepare('SELECT instance_id, active_host_user_id, active_host_username, active_host_display_name, host_url, started_at, sync_seq FROM host_state WHERE id = 1')
      .get() as unknown as HostStateRow;
  }

  claimHost(user: UserRow, hostUrl: string | null = null): HostStateRow {
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE host_state
         SET active_host_user_id = ?, active_host_username = ?, active_host_display_name = ?, host_url = ?, started_at = ?
         WHERE id = 1`
      )
      .run(user.id, user.username, user.display_name, hostUrl, now);
    return this.getHostState();
  }

  releaseHost(userId?: string): HostStateRow {
    if (userId) {
      this.db
        .prepare(
          `UPDATE host_state
           SET active_host_user_id = NULL, active_host_username = NULL, active_host_display_name = NULL, host_url = NULL, started_at = NULL
           WHERE id = 1 AND active_host_user_id = ?`
        )
        .run(userId);
    } else {
      this.db
        .prepare(
          `UPDATE host_state
           SET active_host_user_id = NULL, active_host_username = NULL, active_host_display_name = NULL, host_url = NULL, started_at = NULL
           WHERE id = 1`
        )
        .run();
    }
    return this.getHostState();
  }

  upsertKnownHost(url: string, label: string | null = null, lastSeenAt = Date.now()): void {
    const cleaned = url.trim().replace(/\/+$/, '');
    if (!cleaned) return;
    this.db
      .prepare(
        `INSERT INTO known_hosts (url, label, last_seen_at) VALUES (?, ?, ?)
         ON CONFLICT(url) DO UPDATE SET
           label = COALESCE(excluded.label, known_hosts.label),
           last_seen_at = MAX(known_hosts.last_seen_at, excluded.last_seen_at)`
      )
      .run(cleaned, label, lastSeenAt);
  }

  listKnownHosts(): KnownHostRow[] {
    return this.db
      .prepare('SELECT url, label, last_seen_at FROM known_hosts ORDER BY last_seen_at DESC')
      .all() as unknown as KnownHostRow[];
  }

  getCounts(): { users: number; servers: number; messages: number } {
    const users = (this.db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c;
    const servers = (this.db.prepare('SELECT COUNT(*) AS c FROM servers').get() as { c: number }).c;
    const messages = (this.db.prepare('SELECT COUNT(*) AS c FROM messages').get() as { c: number }).c;
    return { users, servers, messages };
  }

  // --- Full Historical Snapshot Export / Idempotent Merge ---

  exportSnapshot(): SyncSnapshot {
    const state = this.getHostState();
    return {
      version: 1,
      exportedAt: Date.now(),
      syncSeq: state.sync_seq,
      users: this.db.prepare('SELECT * FROM users ORDER BY created_at ASC').all() as unknown as UserRow[],
      servers: this.db.prepare('SELECT * FROM servers ORDER BY created_at ASC').all() as unknown as ServerRow[],
      serverMembers: this.db
        .prepare('SELECT * FROM server_members ORDER BY joined_at ASC')
        .all() as unknown as ServerMemberRow[],
      channels: this.db.prepare('SELECT * FROM channels ORDER BY created_at ASC').all() as unknown as ChannelRow[],
      messages: this.db.prepare('SELECT * FROM messages ORDER BY created_at ASC').all() as unknown as MessageRow[],
      knownHosts: this.listKnownHosts(),
    };
  }

  importSnapshot(snapshot: Partial<SyncSnapshot>): {
    users: number;
    servers: number;
    members: number;
    channels: number;
    messages: number;
  } {
    let usersChanged = 0;
    let serversChanged = 0;
    let membersChanged = 0;
    let channelsChanged = 0;
    let messagesChanged = 0;

    this.db.exec('BEGIN');
    try {
      for (const u of snapshot.users ?? []) {
        const res = this.db
          .prepare(
            `INSERT INTO users (id, username, display_name, password_hash, avatar, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               display_name = excluded.display_name,
               password_hash = excluded.password_hash,
               avatar = excluded.avatar,
               updated_at = excluded.updated_at
             WHERE excluded.updated_at > users.updated_at`
          )
          .run(u.id, u.username, u.display_name, u.password_hash, u.avatar ?? null, u.created_at, u.updated_at ?? u.created_at);
        usersChanged += Number(res.changes);
      }

      for (const s of snapshot.servers ?? []) {
        const res = this.db
          .prepare(
            `INSERT INTO servers (id, name, owner_id, invite_code, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name,
               updated_at = excluded.updated_at
             WHERE excluded.updated_at > servers.updated_at`
          )
          .run(s.id, s.name, s.owner_id, s.invite_code, s.created_at, s.updated_at ?? s.created_at);
        serversChanged += Number(res.changes);
      }

      for (const m of snapshot.serverMembers ?? []) {
        const res = this.db
          .prepare(
            `INSERT INTO server_members (server_id, user_id, role, joined_at, updated_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(server_id, user_id) DO UPDATE SET
               role = excluded.role,
               updated_at = excluded.updated_at
             WHERE excluded.updated_at > server_members.updated_at`
          )
          .run(m.server_id, m.user_id, m.role, m.joined_at, m.updated_at ?? m.joined_at);
        membersChanged += Number(res.changes);
      }

      for (const c of snapshot.channels ?? []) {
        const res = this.db
          .prepare(
            `INSERT INTO channels (id, server_id, name, type, created_at, updated_at, deleted_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name,
               type = excluded.type,
               deleted_at = excluded.deleted_at,
               updated_at = excluded.updated_at
             WHERE excluded.updated_at > channels.updated_at`
          )
          .run(
            c.id,
            c.server_id,
            c.name,
            c.type,
            c.created_at,
            c.updated_at ?? c.created_at,
            c.deleted_at ?? null
          );
        channelsChanged += Number(res.changes);
      }

      for (const msg of snapshot.messages ?? []) {
        const res = this.db
          .prepare(
            `INSERT OR IGNORE INTO messages (id, channel_id, user_id, content, created_at)
             VALUES (?, ?, ?, ?, ?)`
          )
          .run(msg.id, msg.channel_id, msg.user_id, msg.content, msg.created_at);
        messagesChanged += Number(res.changes);
      }

      for (const kh of snapshot.knownHosts ?? []) {
        this.upsertKnownHost(kh.url, kh.label ?? null, kh.last_seen_at ?? Date.now());
      }

      if (usersChanged + serversChanged + membersChanged + channelsChanged + messagesChanged > 0) {
        this.bumpSyncSeq();
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return {
      users: usersChanged,
      servers: serversChanged,
      members: membersChanged,
      channels: channelsChanged,
      messages: messagesChanged,
    };
  }
}
