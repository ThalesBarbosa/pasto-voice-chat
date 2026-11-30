import { useEffect, useRef, useState } from 'react';
import { api, getStoredToken, getWsUrl, setStoredToken } from './api';
import { AuthScreen } from './components/AuthScreen';
import { ChannelSidebar } from './components/ChannelSidebar';
import {
  CreateChannelModal,
  CreateServerModal,
  JoinServerModal,
  MembersModal,
} from './components/Modals';
import { ServerSidebar } from './components/ServerSidebar';
import { SettingsModal } from './components/SettingsModal';
import { TextChat } from './components/TextChat';
import { VoiceRoom, type VoiceRoomHandle } from './components/VoiceRoom';
import {
  DEFAULT_AUDIO_SETTINGS,
  loadUserAudioSettings,
  saveUserAudioSettings,
  type UserAudioSettings,
} from './audio/audioSettings';
import type {
  Channel,
  ChannelType,
  ChatMessage,
  Server,
  User,
  VoiceParticipantSummary,
} from './types';

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(getStoredToken());
  const [checkingAuth, setCheckingAuth] = useState(Boolean(getStoredToken()));

  const [servers, setServers] = useState<Server[]>([]);
  const [activeServerId, setActiveServerId] = useState<string | null>(null);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [activeChannelId, setActiveChannelId] = useState<string | null>(null);
  const [connectedVoiceId, setConnectedVoiceId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [voicePresence, setVoicePresence] = useState<Record<string, VoiceParticipantSummary[]>>({});

  // Quick voice controls exposed to sidebar (synced with VoiceRoom)
  const [voiceMicEnabled, setVoiceMicEnabled] = useState(true);
  const [voiceAudioEnabled, setVoiceAudioEnabled] = useState(true);
  const [voiceScreenEnabled, setVoiceScreenEnabled] = useState(false);
  const voiceRoomRef = useRef<VoiceRoomHandle | null>(null);

  const [showCreateServer, setShowCreateServer] = useState(false);
  const [showJoinServer, setShowJoinServer] = useState(false);
  const [createChannelType, setCreateChannelType] = useState<ChannelType | null>(null);
  const [showMembers, setShowMembers] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [audioSettings, setAudioSettings] = useState<UserAudioSettings>(DEFAULT_AUDIO_SETTINGS);

  const wsRef = useRef<WebSocket | null>(null);
  const activeChannelIdRef = useRef<string | null>(null);
  const activeServerIdRef = useRef<string | null>(null);
  activeChannelIdRef.current = activeChannelId;
  activeServerIdRef.current = activeServerId;

  useEffect(() => {
    if (!token) {
      setCheckingAuth(false);
      return;
    }
    api
      .me()
      .then((res) => setUser(res.user))
      .catch(() => {
        setStoredToken(null);
        setToken(null);
      })
      .finally(() => setCheckingAuth(false));
  }, [token]);

  const loadServers = async () => {
    const res = await api.listServers();
    setServers(res.servers);
    if (!activeServerIdRef.current && res.servers.length > 0) {
      setActiveServerId(res.servers[0].id);
    }
  };

  const loadChannels = async (serverId: string) => {
    const res = await api.listChannels(serverId);
    setChannels(res.channels);
    if (res.channels.length > 0 && !res.channels.some((c) => c.id === activeChannelIdRef.current)) {
      const firstText = res.channels.find((c) => c.type === 'text') ?? res.channels[0];
      setActiveChannelId(firstText.id);
    }
  };

  useEffect(() => {
    if (!user || !token) return;
    setAudioSettings(loadUserAudioSettings(user.id));
    loadServers();

    const ws = new WebSocket(getWsUrl(token));
    wsRef.current = ws;

    ws.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data) as {
          type: string;
          serverId?: string;
          message?: ChatMessage;
          rooms?: Record<string, VoiceParticipantSummary[]>;
        };
        if (data.type === 'voice:presence' && data.rooms) {
          setVoicePresence(data.rooms);
        } else if (data.type === 'chat:message' && data.message) {
          if (data.message.channel_id === activeChannelIdRef.current) {
            setMessages((prev) =>
              prev.some((m) => m.id === data.message!.id) ? prev : [...prev, data.message!]
            );
          }
        } else if (data.type === 'server:channels_updated' && data.serverId === activeServerIdRef.current) {
          loadChannels(data.serverId);
        } else if (data.type === 'server:members_updated') {
          loadServers();
        }
      } catch {
        // Ignore malformed messages
      }
    };

    return () => {
      ws.close();
      wsRef.current = null;
    };
  }, [user, token]);

  useEffect(() => {
    if (!activeServerId) {
      setChannels([]);
      setActiveChannelId(null);
      return;
    }
    loadChannels(activeServerId);
  }, [activeServerId]);

  const activeServer = servers.find((s) => s.id === activeServerId) ?? null;
  const activeChannel = channels.find((c) => c.id === activeChannelId) ?? null;

  useEffect(() => {
    if (!activeChannel || activeChannel.type !== 'text') {
      setMessages([]);
      return;
    }
    api.listMessages(activeChannel.id).then((res) => setMessages(res.messages));
  }, [activeChannel?.id, activeChannel?.type]);

  function notifyVoiceState(channelId: string | null) {
    setConnectedVoiceId(channelId);
    if (!channelId) {
      // Reset quick-controls state when disconnected
      setVoiceMicEnabled(true);
      setVoiceAudioEnabled(true);
      setVoiceScreenEnabled(false);
    }
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'voice:state', channelId }));
    }
  }

  function handleSelectChannel(ch: Channel) {
    if (ch.type === 'text') {
      // Just switch to text chat — do NOT disconnect from voice
      setActiveChannelId(ch.id);
    } else {
      // Voice channel: only switch (and cause reconnect) if it's a different channel
      if (ch.id !== connectedVoiceId) {
        setActiveChannelId(ch.id);
      } else {
        // Already connected to this voice channel — just show it
        setActiveChannelId(ch.id);
      }
    }
  }

  function handleLogout() {
    setStoredToken(null);
    setToken(null);
    setUser(null);
    setServers([]);
    setActiveServerId(null);
    setActiveChannelId(null);
  }

  if (checkingAuth) {
    return (
      <div className="auth-screen">
        <p>Carregando Pasto...</p>
      </div>
    );
  }

  if (!user) {
    return (
      <AuthScreen
        onAuth={(u, t) => {
          setUser(u);
          setToken(t);
        }}
      />
    );
  }

  // Determine what to show in main: voice room stays mounted as long as connectedVoiceId is set
  const connectedVoiceChannel = connectedVoiceId
    ? channels.find((c) => c.id === connectedVoiceId) ?? null
    : null;
  const showVoiceRoom = !!connectedVoiceChannel;
  const showTextChat = activeChannel?.type === 'text';
  // Show voice room when active channel is a voice channel OR we have a persistent connection
  const activeIsVoice = activeChannel?.type === 'voice';

  return (
    <div className="app-layout">
      <ServerSidebar
        servers={servers}
        activeServerId={activeServerId}
        onSelectServer={(id) => {
          setActiveServerId(id);
          setActiveChannelId(null);
        }}
        onOpenCreate={() => setShowCreateServer(true)}
        onOpenJoin={() => setShowJoinServer(true)}
      />

      <ChannelSidebar
        server={activeServer}
        channels={channels}
        activeChannelId={activeChannelId}
        connectedVoiceId={connectedVoiceId}
        voicePresence={voicePresence}
        user={user}
        voiceMicEnabled={voiceMicEnabled}
        voiceAudioEnabled={voiceAudioEnabled}
        voiceScreenEnabled={voiceScreenEnabled}
        isInVoice={!!connectedVoiceId}
        onSelectChannel={handleSelectChannel}
        onCreateChannel={(type) => setCreateChannelType(type)}
        onDeleteChannel={async (id) => {
          await api.deleteChannel(id);
          if (activeChannelId === id) setActiveChannelId(null);
          if (activeServerId) loadChannels(activeServerId);
        }}
        onOpenMembers={() => setShowMembers(true)}
        onOpenSettings={() => setShowSettings(true)}
        onLogout={handleLogout}
        onToggleVoiceMic={() => voiceRoomRef.current?.toggleMic()}
        onToggleVoiceAudio={() => voiceRoomRef.current?.toggleAudio()}
        onToggleVoiceScreen={() => voiceRoomRef.current?.toggleScreen()}
      />

      <main className="main-content">
        {!activeChannel && !showVoiceRoom ? (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
            Selecione ou crie uma sala para começar.
          </div>
        ) : showTextChat ? (
          <>
            <TextChat
              channel={activeChannel!}
              messages={messages}
              onMessageCreated={(msg) =>
                setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]))
              }
            />
            {/* Keep voice room mounted but hidden when viewing text chat */}
            {connectedVoiceChannel && (
              <div style={{ display: 'none' }}>
                <VoiceRoom
                  ref={voiceRoomRef}
                  channel={connectedVoiceChannel}
                  audioSettings={audioSettings}
                  onUpdateParticipantVolume={(identity, volume) => {
                    const next: UserAudioSettings = {
                      ...audioSettings,
                      participantVolumes: {
                        ...audioSettings.participantVolumes,
                        [identity]: volume,
                      },
                    };
                    setAudioSettings(next);
                    saveUserAudioSettings(user.id, next);
                  }}
                  onConnectionChange={notifyVoiceState}
                  onDisconnected={() => {
                    const fallbackText = channels.find((c) => c.type === 'text');
                    setActiveChannelId(fallbackText?.id ?? null);
                  }}
                  onMicChange={setVoiceMicEnabled}
                  onAudioChange={setVoiceAudioEnabled}
                  onScreenChange={setVoiceScreenEnabled}
                />
              </div>
            )}
          </>
        ) : activeIsVoice || showVoiceRoom ? (
          <VoiceRoom
            ref={voiceRoomRef}
            channel={(activeIsVoice ? activeChannel! : connectedVoiceChannel!)}
            audioSettings={audioSettings}
            onUpdateParticipantVolume={(identity, volume) => {
              const next: UserAudioSettings = {
                ...audioSettings,
                participantVolumes: {
                  ...audioSettings.participantVolumes,
                  [identity]: volume,
                },
              };
              setAudioSettings(next);
              saveUserAudioSettings(user.id, next);
            }}
            onConnectionChange={notifyVoiceState}
            onDisconnected={() => {
              const fallbackText = channels.find((c) => c.type === 'text');
              setActiveChannelId(fallbackText?.id ?? null);
            }}
            onMicChange={setVoiceMicEnabled}
            onAudioChange={setVoiceAudioEnabled}
            onScreenChange={setVoiceScreenEnabled}
          />
        ) : (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
            Selecione ou crie uma sala para começar.
          </div>
        )}
      </main>

      {showCreateServer && (
        <CreateServerModal
          onClose={() => setShowCreateServer(false)}
          onCreated={(srv) => {
            setServers((prev) => [...prev, srv]);
            setActiveServerId(srv.id);
          }}
        />
      )}

      {showJoinServer && (
        <JoinServerModal
          onClose={() => setShowJoinServer(false)}
          onJoined={(srv) => {
            setServers((prev) => (prev.some((s) => s.id === srv.id) ? prev : [...prev, srv]));
            setActiveServerId(srv.id);
          }}
        />
      )}

      {createChannelType && activeServer && (
        <CreateChannelModal
          serverId={activeServer.id}
          initialType={createChannelType}
          onClose={() => setCreateChannelType(null)}
          onCreated={(ch) => {
            setChannels((prev) => [...prev, ch]);
            setActiveChannelId(ch.id);
          }}
        />
      )}

      {showMembers && activeServer && (
        <MembersModal server={activeServer} onClose={() => setShowMembers(false)} />
      )}

      {showSettings && (
        <SettingsModal
          user={user}
          settings={audioSettings}
          onChange={(next) => {
            setAudioSettings(next);
            saveUserAudioSettings(user.id, next);
          }}
          onClose={() => setShowSettings(false)}
        />
      )}
    </div>
  );
}
