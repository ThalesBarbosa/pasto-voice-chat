import { useState } from 'react';
import { Check, Copy, Hash, Headphones, LogOut, Mic, MicOff, Monitor, MonitorOff, Plus, Settings, Trash2, Users, Volume2, VolumeX } from 'lucide-react';
import type { Channel, ChannelType, Server, User, VoiceParticipantSummary } from '../types';
import { UserAvatar } from './UserAvatar';

interface Props {
  server: Server | null;
  channels: Channel[];
  activeChannelId: string | null;
  connectedVoiceId: string | null;
  voicePresence: Record<string, VoiceParticipantSummary[]>;
  user: User;
  isHost: boolean;
  connectedHostAddress: string;
  lastSyncedAt: number | null;
  // Quick voice controls (synced with VoiceRoom)
  voiceMicEnabled: boolean;
  voiceAudioEnabled: boolean;
  voiceScreenEnabled: boolean;
  isInVoice: boolean;
  onSelectChannel: (channel: Channel) => void;
  onCreateChannel: (type: ChannelType) => void;
  onDeleteChannel: (channelId: string) => void;
  onOpenMembers: () => void;
  onOpenSettings: () => void;
  onLogout: () => void;
  onToggleVoiceMic: () => void;
  onToggleVoiceAudio: () => void;
  onToggleVoiceScreen: () => void;
}

export function ChannelSidebar({
  server,
  channels,
  activeChannelId,
  connectedVoiceId,
  voicePresence,
  user,
  isHost,
  connectedHostAddress,
  lastSyncedAt,
  voiceMicEnabled,
  voiceAudioEnabled,
  voiceScreenEnabled,
  isInVoice,
  onSelectChannel,
  onCreateChannel,
  onDeleteChannel,
  onOpenMembers,
  onOpenSettings,
  onLogout,
  onToggleVoiceMic,
  onToggleVoiceAudio,
  onToggleVoiceScreen,
}: Props) {
  const [copiedHostIp, setCopiedHostIp] = useState(false);
  const canManage = server?.role === 'owner' || server?.role === 'admin';
  const textChannels = channels.filter((c) => c.type === 'text');
  const voiceChannels = channels.filter((c) => c.type === 'voice');

  function handleCopyHostAddress() {
    if (!connectedHostAddress) return;
    navigator.clipboard.writeText(connectedHostAddress).catch(() => {});
    setCopiedHostIp(true);
    window.setTimeout(() => setCopiedHostIp(false), 2000);
  }

  return (
    <aside className="channel-sidebar">
      <div className="server-header">
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {server ? server.name : 'Sem servidor'}
        </span>
        {server && (
          <button className="icon-btn" onClick={onOpenMembers} title="Membros e Convite">
            <Users size={18} />
          </button>
        )}
      </div>

      <div className="channel-list">
        {server ? (
          <>
            <div className="channel-section-header">
              <span>Salas de Texto</span>
              {canManage && (
                <button
                  className="icon-btn"
                  onClick={() => onCreateChannel('text')}
                  title="Criar Sala de Texto"
                >
                  <Plus size={15} />
                </button>
              )}
            </div>

            {textChannels.map((ch) => (
              <div
                key={ch.id}
                className={`channel-item ${activeChannelId === ch.id ? 'active' : ''}`}
              >
                <button
                  className="channel-item-left"
                  style={{ flex: 1 }}
                  onClick={() => onSelectChannel(ch)}
                >
                  <Hash size={16} />
                  <span className="channel-name">{ch.name}</span>
                </button>
                {canManage && (
                  <button
                    className="icon-btn"
                    onClick={() => onDeleteChannel(ch.id)}
                    title="Excluir sala"
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            ))}

            <div className="channel-section-header" style={{ marginTop: 14 }}>
              <span>Áudio e Vídeo</span>
              {canManage && (
                <button
                  className="icon-btn"
                  onClick={() => onCreateChannel('voice')}
                  title="Criar Sala de Áudio/Vídeo"
                >
                  <Plus size={15} />
                </button>
              )}
            </div>

            {voiceChannels.map((ch) => {
              const participants = voicePresence[ch.id] ?? [];
              const isHere = connectedVoiceId === ch.id || activeChannelId === ch.id;
              return (
                <div key={ch.id}>
                  <div className={`channel-item ${isHere ? 'active' : ''}`}>
                    <button
                      className="channel-item-left"
                      style={{ flex: 1 }}
                      onClick={() => onSelectChannel(ch)}
                    >
                      <Volume2 size={16} />
                      <span className="channel-name">{ch.name}</span>
                    </button>
                    {canManage && (
                      <button
                        className="icon-btn"
                        onClick={() => onDeleteChannel(ch.id)}
                        title="Excluir sala"
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                  {participants.length > 0 && (
                    <div className="voice-presence-list">
                      {participants.map((p) => (
                        <div key={p.userId} className="voice-presence-user">
                          <span className="presence-dot" />
                          <span>{p.displayName}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </>
        ) : (
          <p style={{ fontSize: 13, color: 'var(--text-muted)', padding: 10 }}>
            Crie um servidor ou entre com um código de convite na barra lateral.
          </p>
        )}
      </div>

      {connectedHostAddress && (
        <div className="connected-host-bar">
          <button
            type="button"
            className="connected-host-btn"
            onClick={handleCopyHostAddress}
            title={`Clique para copiar: ${connectedHostAddress}`}
          >
            <span className="connected-host-label">
              {copiedHostIp
                ? 'IP copiado!'
                : `Conectado em ${connectedHostAddress.replace(/^https?:\/\//, '')}`}
            </span>
            {copiedHostIp ? <Check size={13} color="var(--green)" /> : <Copy size={13} />}
          </button>
        </div>
      )}

      <div className="user-footer">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
          <UserAvatar displayName={user.displayName} avatar={user.avatar} size={32} />
          <div className="user-info">
            <span className="user-display" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {user.displayName}
              </span>
              {isHost && <span className="host-badge" title="Você é o Host ativo">HOST</span>}
            </span>
            <span className="user-tag">
              @{user.username}
              {lastSyncedAt ? ' · Sincronizado' : ''}
            </span>
          </div>
        </div>
        <div className="user-footer-actions">
          {/* Quick voice controls — only active when in a voice room */}
          <button
            className={`icon-btn quick-voice-btn ${isInVoice && !voiceMicEnabled ? 'quick-voice-btn--danger' : ''} ${!isInVoice ? 'quick-voice-btn--disabled' : ''}`}
            onClick={isInVoice ? onToggleVoiceMic : undefined}
            title={isInVoice ? (voiceMicEnabled ? 'Mutar microfone' : 'Desmutar microfone') : 'Não conectado à sala de voz'}
          >
            {voiceMicEnabled ? <Mic size={16} /> : <MicOff size={16} />}
          </button>

          <button
            className={`icon-btn quick-voice-btn ${isInVoice && !voiceAudioEnabled ? 'quick-voice-btn--danger' : ''} ${!isInVoice ? 'quick-voice-btn--disabled' : ''}`}
            onClick={isInVoice ? onToggleVoiceAudio : undefined}
            title={isInVoice ? (voiceAudioEnabled ? 'Mutar áudio' : 'Desmutar áudio') : 'Não conectado à sala de voz'}
          >
            {voiceAudioEnabled ? <Headphones size={16} /> : <VolumeX size={16} />}
          </button>

          <button
            className={`icon-btn quick-voice-btn ${isInVoice && voiceScreenEnabled ? 'quick-voice-btn--active' : ''} ${!isInVoice ? 'quick-voice-btn--disabled' : ''}`}
            onClick={isInVoice ? onToggleVoiceScreen : undefined}
            title={isInVoice ? (voiceScreenEnabled ? 'Parar transmissão de tela' : 'Transmitir tela') : 'Não conectado à sala de voz'}
          >
            {voiceScreenEnabled ? <MonitorOff size={16} /> : <Monitor size={16} />}
          </button>

          <button className="icon-btn" onClick={onOpenSettings} title="Configurações">
            <Settings size={17} />
          </button>
          <button className="icon-btn" onClick={onLogout} title="Sair da conta">
            <LogOut size={17} />
          </button>
        </div>
      </div>
    </aside>
  );
}
