export type ServerRole = 'owner' | 'admin' | 'member';
export type ChannelType = 'text' | 'voice';

export interface User {
  id: string;
  username: string;
  displayName: string;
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
  role: ServerRole;
  joined_at: number;
}

export interface ChatMessage {
  id: string;
  channel_id: string;
  user_id: string;
  username: string;
  display_name: string;
  role: ServerRole;
  content: string;
  created_at: number;
}

export interface VoiceParticipantSummary {
  userId: string;
  displayName: string;
}
