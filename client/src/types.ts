export type ServerRole = 'owner' | 'admin' | 'member';
export type ChannelType = 'text' | 'voice';

export interface User {
  id: string;
  username: string;
  displayName: string;
  avatar?: string | null;
}

export interface Server {
  id: string;
  name: string;
  owner_id: string;
  invite_code: string;
  role: ServerRole;
  created_at: number;
}

export interface Channel {
  id: string;
  server_id: string;
  name: string;
  type: ChannelType;
  created_at: number;
}

export interface Member {
  user_id: string;
  username: string;
  display_name: string;
  avatar?: string | null;
  role: ServerRole;
  joined_at: number;
}

export interface ChatMessage {
  id: string;
  channel_id: string;
  user_id: string;
  username: string;
  display_name: string;
  avatar?: string | null;
  role: ServerRole;
  content: string;
  created_at: number;
}

export interface VoiceParticipantSummary {
  userId: string;
  displayName: string;
  avatar?: string | null;
}

export interface ActiveHostInfo {
  userId: string;
  username: string | null;
  displayName: string | null;
  hostUrl: string | null;
  startedAt: number | null;
}

export interface HostStatusResponse {
  ok: boolean;
  service: string;
  instanceId: string;
  syncSeq: number;
  counts: { users: number; servers: number; messages: number };
  addresses: string[];
  knownHosts: string[];
  activeHost: ActiveHostInfo | null;
}

export interface SyncSnapshot {
  version: number;
  exportedAt: number;
  syncSeq: number;
  users: Array<{
    id: string;
    username: string;
    display_name: string;
    password_hash: string;
    avatar: string | null;
    created_at: number;
    updated_at: number;
  }>;
  servers: Array<{
    id: string;
    name: string;
    owner_id: string;
    invite_code: string;
    created_at: number;
    updated_at: number;
  }>;
  serverMembers: Array<{
    server_id: string;
    user_id: string;
    role: ServerRole;
    joined_at: number;
    updated_at: number;
  }>;
  channels: Array<{
    id: string;
    server_id: string;
    name: string;
    type: ChannelType;
    created_at: number;
    updated_at: number;
    deleted_at: number | null;
  }>;
  messages: Array<{
    id: string;
    channel_id: string;
    user_id: string;
    content: string;
    created_at: number;
  }>;
  knownHosts: Array<{
    url: string;
    label: string | null;
    last_seen_at: number;
  }>;
}
