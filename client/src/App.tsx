import { useCallback, useEffect, useRef, useState } from 'react';
import { api, getDefaultServerUrl, getStoredToken, getWsUrl, setStoredToken } from './api';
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
import {
  getStoredIsHost,
  isLoopbackUrl,
  saveReplicaSnapshot,
  setStoredIsHost,
} from './sync/replicaStore';
import { cancelAppClose, confirmAppClose, stopLocalHostProcess } from './sync/tauriHost';
import type {
  Channel,
  ChannelType,
  ChatMessage,
  Server,
  SyncSnapshot,
  User,
  VoiceParticipantSummary,
} from './types';

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(getStoredToken());
  const [isHost, setIsHost] = useState<boolean>(getStoredIsHost());
  const [disconnectNotice, setDisconnectNotice] = useState<string | null>(null);
  const [connectedHostAddress, setConnectedHostAddress] = useState<string>('');
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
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
  const syncTimerRef = useRef<number | null>(null);
  const isHostRef = useRef<boolean>(isHost);
  const tokenRef = useRef<string | null>(token);
  activeChannelIdRef.current = activeChannelId;
  activeServerIdRef.current = activeServerId;
  isHostRef.current = isHost;
  tokenRef.current = token;

  const syncReplicaNow = useCallback(async () => {
    try {
      const res = await api.getSyncSnapshot();
      await saveReplicaSnapshot(res.snapshot);
      setLastSyncedAt(Date.now());
    } catch {
      // Ignore transient sync failures
    }
  }, []);

  const scheduleReplicaSync = useCallback(() => {
    if (syncTimerRef.current !== null) {
      window.clearTimeout(syncTimerRef.current);
    }
    syncTimerRef.current = window.setTimeout(() => {
      syncTimerRef.current = null;
      syncReplicaNow();
    }, 1500);
  }, [syncReplicaNow]);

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

  const refreshHostAddress = useCallback(async () => {
    const configured = getDefaultServerUrl();
    try {
      const status = await api.getHostStatus();
      const nonLoopbackConfigured = configured && !isLoopbackUrl(configured) ? configured : '';
      const hostShareUrl =
        (status.activeHost?.hostUrl && !isLoopbackUrl(status.activeHost.hostUrl)
          ? status.activeHost.hostUrl
          : '') ||
        status.addresses[0] ||
        '';
      if (isHost) {
        setConnectedHostAddress(hostShareUrl || configured || window.location.origin);
      } else {
        setConnectedHostAddress(nonLoopbackConfigured || hostShareUrl || configured || window.location.origin);
      }
    } catch {
      setConnectedHostAddress(configured || window.location.origin);
    }
  }, [isHost]);

  useEffect(() => {
    if (!user || !token) return;
    setAudioSettings(loadUserAudioSettings(user.id));
    loadServers();
    syncReplicaNow();
    refreshHostAddress();

    const ws = new WebSocket(getWsUrl(token));
    wsRef.current = ws;
    let closedByClient = false;
    let closedByShutdown = false;

    ws.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data) as {
          type: string;
          serverId?: string;
          message?: ChatMessage;
          user?: User;
          rooms?: Record<string, VoiceParticipantSummary[]>;
          snapshot?: SyncSnapshot;
        };
        if (data.type === 'voice:presence' && data.rooms) {
          setVoicePresence(data.rooms);
        } else if (data.type === 'chat:message' && data.message) {
          if (data.message.channel_id === activeChannelIdRef.current) {
            setMessages((prev) =>
              prev.some((m) => m.id === data.message!.id) ? prev : [...prev, data.message!]
            );
          }
          scheduleReplicaSync();
        } else if (data.type === 'server:channels_updated' && data.serverId === activeServerIdRef.current) {
          loadChannels(data.serverId);
          scheduleReplicaSync();
        } else if (data.type === 'server:members_updated') {
          loadServers();
          scheduleReplicaSync();
        } else if (data.type === 'user:updated' && data.user) {
          const updatedUser = data.user;
          setUser((prev) => (prev && prev.id === updatedUser.id ? updatedUser : prev));
          setMessages((prev) =>
            prev.map((m) =>
              m.user_id === updatedUser.id
                ? { ...m, display_name: updatedUser.displayName, avatar: updatedUser.avatar ?? null }
                : m
            )
          );
          scheduleReplicaSync();
        } else if (data.type === 'sync:updated') {
          loadServers();
          if (activeServerIdRef.current) loadChannels(activeServerIdRef.current);
          scheduleReplicaSync();
        } else if (data.type === 'host:updated') {
          refreshHostAddress();
        } else if (data.type === 'host:shutdown') {
          closedByShutdown = true;
          // 1. Update local replica data from the host's final snapshot
          if (data.snapshot) {
            saveReplicaSnapshot(data.snapshot).catch(() => {});
          }
          // 2. Disconnect from voice/video and session cleanly
          setConnectedVoiceId(null);
          setStoredIsHost(false);
          setIsHost(false);
          setStoredToken(null);
          setToken(null);
          setUser(null);
          setServers([]);
          setActiveServerId(null);
          setActiveChannelId(null);
          setDisconnectNotice('O host encerrou o aplicativo. Seus dados locais foram atualizados.');
        }
      } catch {
        // Ignore malformed messages
      }
    };

    ws.onclose = () => {
      if (closedByClient || closedByShutdown) return;
      // Unexpected disconnect (e.g. host crashed, closed abruptly, or VPN/network dropped)
      setConnectedVoiceId(null);
      setStoredIsHost(false);
      setIsHost(false);
      setStoredToken(null);
      setToken(null);
      setUser(null);
      setServers([]);
      setActiveServerId(null);
      setActiveChannelId(null);
      setDisconnectNotice(
        'A conexão com o host foi perdida. Verifique se o host ainda está online e tente conectar novamente.'
      );
    };

    return () => {
      closedByClient = true;
      if (syncTimerRef.current !== null) {
        window.clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
      ws.close();
      wsRef.current = null;
    };
  }, [user?.id, token, scheduleReplicaSync, syncReplicaNow, refreshHostAddress]);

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

  useEffect(() => {
    let handlingClose = false;
    const onBeforeClose = () => {
      if (handlingClose) return;
      handlingClose = true;

      if (isHostRef.current && tokenRef.current) {
        const confirmed = window.confirm(
          'Você está atuando como Host. Tem certeza que deseja desconectar todos os usuários e encerrar o serviço de host?'
        );
        if (!confirmed) {
          handlingClose = false;
          cancelAppClose().catch(() => {});
          return;
        }
      }

      (async () => {
        try {
          if (isHostRef.current && tokenRef.current) {
            // 1. Broadcast final snapshot to all connected users and disconnect them
            await api.shutdownHost().catch(() => {});
            await new Promise((resolve) => window.setTimeout(resolve, 250));
            setStoredIsHost(false);
          }
          setConnectedVoiceId(null);
          wsRef.current?.close();
          wsRef.current = null;
        } finally {
          // 3. Stop all local Pasto processes and exit the Tauri app
          await confirmAppClose().catch(() => {});
        }
      })();
    };

    window.addEventListener('pasto-before-close', onBeforeClose);
    return () => {
      window.removeEventListener('pasto-before-close', onBeforeClose);
    };
  }, []);

  async function handleLogout() {
    if (isHost) {
      await api.shutdownHost().catch(() => {});
      await new Promise((resolve) => window.setTimeout(resolve, 200));
      await stopLocalHostProcess().catch(() => {});
      setStoredIsHost(false);
      setIsHost(false);
    }
    setConnectedVoiceId(null);
    setDisconnectNotice(null);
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
        disconnectNotice={disconnectNotice}
        onAuth={(u, t, hostFlag) => {
          setDisconnectNotice(null);
          setUser(u);
          setToken(t);
          setIsHost(hostFlag);
        }}
      />
    );
  }

  // Determine what to show in main: voice room stays mounted in a single stable slot as long as connectedVoiceId is set
  const connectedVoiceChannel = connectedVoiceId
    ? channels.find((c) => c.id === connectedVoiceId) ?? null
    : null;
  const showTextChat = activeChannel?.type === 'text';
  const activeIsVoice = activeChannel?.type === 'voice';
  const voiceRoomChannel = activeIsVoice ? activeChannel : connectedVoiceChannel;
  const showVoicePanel = Boolean(voiceRoomChannel) && !showTextChat;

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
        isHost={isHost}
        connectedHostAddress={connectedHostAddress}
        lastSyncedAt={lastSyncedAt}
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
        {!activeChannel && !voiceRoomChannel && (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
            Selecione ou crie uma sala para começar.
          </div>
        )}

        {showTextChat && activeChannel && (
          <TextChat
            channel={activeChannel}
            messages={messages}
            onMessageCreated={(msg) =>
              setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]))
            }
          />
        )}

        {/* Single stable slot for VoiceRoom so switching to text chat never unmounts/disconnects it */}
        {voiceRoomChannel && (
          <div
            style={{
              display: showVoicePanel ? 'flex' : 'none',
              flex: 1,
              flexDirection: 'column',
              minHeight: 0,
            }}
          >
            <VoiceRoom
              ref={voiceRoomRef}
              channel={voiceRoomChannel}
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
          onUserUpdated={(updated) => setUser(updated)}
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
