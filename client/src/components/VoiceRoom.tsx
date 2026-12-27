import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import {
  AudioPresets,
  LocalAudioTrack,
  Participant,
  Room,
  RoomEvent,
  Track,
  type RemoteTrackPublication,
  type TrackPublication,
} from 'livekit-client';
import {
  Eye,
  EyeOff,
  Maximize2,
  Mic,
  MicOff,
  Monitor,
  MonitorOff,
  PanelRightClose,
  PanelRightOpen,
  PhoneOff,
  ShieldCheck,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  Minimize2,
} from 'lucide-react';
import { api, getLiveKitWsUrl } from '../api';
import {
  captureMicrophoneWithNoiseSuppression,
  type ProcessedAudioCapture,
} from '../audio/noiseSuppression';
import {
  startScreenAudioTrack,
  type NativeScreenAudioCapture,
} from '../audio/screenAudioCapture';
import {
  isTauriApp,
  listScreenAudioApps,
  type ScreenAudioApp,
} from '../sync/tauriHost';
import type { UserAudioSettings } from '../audio/audioSettings';
import type { Channel } from '../types';

export interface VoiceRoomHandle {
  toggleMic: () => void;
  toggleAudio: () => void;
  toggleScreen: () => void;
}

interface Props {
  channel: Channel;
  audioSettings: UserAudioSettings;
  onUpdateParticipantVolume: (identity: string, volume: number) => void;
  onDisconnected: () => void;
  onConnectionChange: (channelId: string | null) => void;
  onMicChange?: (enabled: boolean) => void;
  onAudioChange?: (enabled: boolean) => void;
  onScreenChange?: (enabled: boolean) => void;
}

interface MediaTile {
  key: string;
  participant: Participant;
  videoTrack?: Track;
  isScreen: boolean;
  isSpeaking: boolean;
}

function VideoSurface({ track }: { track: Track }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [track]);
  return <video ref={ref} autoPlay playsInline muted />;
}

function AudioSink({
  track,
  outputDeviceId,
  volume,
}: {
  track: Track;
  outputDeviceId: string;
  volume: number;
}) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [track]);

  useEffect(() => {
    const el = ref.current as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (!el || typeof el.setSinkId !== 'function') return;
    const sinkId = outputDeviceId === 'default' ? '' : outputDeviceId;
    el.setSinkId(sinkId).catch(() => { });
  }, [outputDeviceId]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.volume = Math.max(0, Math.min(1, volume));
  }, [volume]);

  return <audio ref={ref} autoPlay />;
}

export const VoiceRoom = forwardRef<VoiceRoomHandle, Props>(function VoiceRoom(
  {
    channel,
    audioSettings,
    onUpdateParticipantVolume,
    onDisconnected,
    onConnectionChange,
    onMicChange,
    onAudioChange,
    onScreenChange,
  },
  ref
) {
  const [status, setStatus] = useState<'connecting' | 'connected' | 'error'>('connecting');
  const [errorMsg, setErrorMsg] = useState('');
  const [micEnabled, setMicEnabled] = useState(true);
  const [audioEnabled, setAudioEnabled] = useState(true);
  const [camEnabled, setCamEnabled] = useState(false);
  const [screenEnabled, setScreenEnabled] = useState(false);
  const [rnnoiseEnabled, setRnnoiseEnabled] = useState(true);
  const [rnnoiseActive, setRnnoiseActive] = useState(false);
  // fullscreen: a specific tile key is fullscreen inside the monitor
  const [fullscreenTileKey, setFullscreenTileKey] = useState<string | null>(null);
  // expanded: voice room fills the main content area (sidebar still visible)
  const [expanded, setExpanded] = useState(false);
  // watchedStreams: tile keys the user explicitly clicked "Assistir" on
  const [watchedStreams, setWatchedStreams] = useState<Set<string>>(() => new Set());
  // hideSideUsers: hides the right-hand user column when screen shares are active
  const [hideSideUsers, setHideSideUsers] = useState(false);
  const [showScreenAudioModal, setShowScreenAudioModal] = useState(false);
  const [screenAudioMode, setScreenAudioMode] = useState<'system' | 'app'>('system');
  const [screenAudioApps, setScreenAudioApps] = useState<ScreenAudioApp[]>([]);
  const [selectedAudioPid, setSelectedAudioPid] = useState<number | null>(null);
  const [, setRenderTick] = useState(0);

  const roomRef = useRef<Room | null>(null);
  const audioCaptureRef = useRef<ProcessedAudioCapture | null>(null);
  const publishedAudioRef = useRef<LocalAudioTrack | null>(null);
  const screenAudioCaptureRef = useRef<NativeScreenAudioCapture | null>(null);
  const publishedScreenAudioRef = useRef<LocalAudioTrack | null>(null);
  const sfxVolumeRef = useRef<number>(audioSettings.sfxVolume);
  sfxVolumeRef.current = audioSettings.sfxVolume;

  const forceRefresh = () => setRenderTick((t) => t + 1);

  // Expose controls to parent via ref
  useImperativeHandle(ref, () => ({
    toggleMic: () => toggleMic(),
    toggleAudio: () => toggleAudio(),
    toggleScreen: () => toggleScreenShare(),
  }));

  useEffect(() => {
    let cancelled = false;
    const room = new Room({
      adaptiveStream: false,
      dynacast: false,
    });
    roomRef.current = room;

    const events = [
      RoomEvent.ParticipantConnected,
      RoomEvent.ParticipantDisconnected,
      RoomEvent.TrackSubscribed,
      RoomEvent.TrackUnsubscribed,
      RoomEvent.LocalTrackPublished,
      RoomEvent.LocalTrackUnpublished,
      RoomEvent.ActiveSpeakersChanged,
      RoomEvent.TrackMuted,
      RoomEvent.TrackUnmuted,
    ];
    events.forEach((ev) => room.on(ev, forceRefresh));

    const playJoinSound = () => {
      try {
        const vol = Math.max(0, Math.min(1, sfxVolumeRef.current / 100));
        if (vol <= 0) return;
        const audio = new Audio('/sounds/moo.mp3');
        audio.volume = vol;
        audio.play().catch(() => {});
      } catch {
        // Ignore playback errors (e.g. autoplay restrictions)
      }
    };

    room.on(RoomEvent.ParticipantConnected, () => {
      playJoinSound();
    });

    room.on(RoomEvent.LocalTrackUnpublished, (pub) => {
      if (pub.source === Track.Source.ScreenShare && publishedScreenAudioRef.current) {
        const audioTrack = publishedScreenAudioRef.current;
        publishedScreenAudioRef.current = null;
        room.localParticipant.unpublishTrack(audioTrack, true).catch(() => {});
        screenAudioCaptureRef.current?.cleanup().catch(() => {});
        screenAudioCaptureRef.current = null;
        setScreenEnabled(false);
        onScreenChange?.(false);
      }
    });

    // Keep speaking state updated even when noise suppression is off
    room.on(RoomEvent.ActiveSpeakersChanged, () => {
      forceRefresh();
    });

    room.on(RoomEvent.Disconnected, () => {
      if (!cancelled) {
        onConnectionChange(null);
      }
    });

    (async () => {
      try {
        setStatus('connecting');
        const { token } = await api.getLiveKitToken(channel.id);
        await room.connect(getLiveKitWsUrl(), token);
        if (cancelled) {
          await room.disconnect();
          return;
        }
        playJoinSound();

        const capture = await captureMicrophoneWithNoiseSuppression({
          enableRnnoise: true,
          deviceId: audioSettings.inputDeviceId,
          micVolume: audioSettings.micVolume / 100,
          micSensitivity: audioSettings.micSensitivity,
        });
        if (cancelled) {
          await capture.cleanup();
          await room.disconnect();
          return;
        }

        audioCaptureRef.current = capture;
        setRnnoiseActive(capture.rnnoiseActive);

        const localAudio = new LocalAudioTrack(capture.track, undefined, false);
        publishedAudioRef.current = localAudio;
        await room.localParticipant.publishTrack(localAudio, {
          source: Track.Source.Microphone,
        });

        setStatus('connected');
        onConnectionChange(channel.id);
        forceRefresh();
      } catch (err) {
        if (!cancelled) {
          setStatus('error');
          setErrorMsg(
            err instanceof Error
              ? err.message
              : 'Falha ao conectar à sala de áudio/vídeo. Verifique se o LiveKit SFU está rodando.'
          );
          onConnectionChange(null);
        }
      }
    })();

    return () => {
      cancelled = true;
      onConnectionChange(null);
      publishedAudioRef.current?.stop();
      audioCaptureRef.current?.cleanup().catch(() => { });
      publishedScreenAudioRef.current?.stop();
      screenAudioCaptureRef.current?.cleanup().catch(() => { });
      room.disconnect().catch(() => { });
    };
  }, [channel.id]);

  // Live-update microphone volume and sensitivity when settings change
  useEffect(() => {
    audioCaptureRef.current?.setVolume(audioSettings.micVolume / 100);
  }, [audioSettings.micVolume]);

  useEffect(() => {
    audioCaptureRef.current?.setSensitivity(audioSettings.micSensitivity);
  }, [audioSettings.micSensitivity]);

  // Re-capture microphone when inputDeviceId changes while connected
  const prevInputDeviceRef = useRef(audioSettings.inputDeviceId);
  useEffect(() => {
    if (prevInputDeviceRef.current === audioSettings.inputDeviceId) return;
    prevInputDeviceRef.current = audioSettings.inputDeviceId;

    const room = roomRef.current;
    if (!room || status !== 'connected') return;

    (async () => {
      try {
        if (publishedAudioRef.current) {
          await room.localParticipant.unpublishTrack(publishedAudioRef.current, true);
        }
        await audioCaptureRef.current?.cleanup();

        const capture = await captureMicrophoneWithNoiseSuppression({
          enableRnnoise: rnnoiseEnabled,
          deviceId: audioSettings.inputDeviceId,
          micVolume: audioSettings.micVolume / 100,
          micSensitivity: audioSettings.micSensitivity,
        });
        audioCaptureRef.current = capture;
        setRnnoiseActive(capture.rnnoiseActive);

        const localAudio = new LocalAudioTrack(capture.track, undefined, false);
        if (!micEnabled) {
          await localAudio.mute();
        }
        publishedAudioRef.current = localAudio;
        await room.localParticipant.publishTrack(localAudio, {
          source: Track.Source.Microphone,
        });
        forceRefresh();
      } catch (err) {
        console.warn('[Pasto Audio] Falha ao trocar dispositivo de entrada:', err);
      }
    })();
  }, [audioSettings.inputDeviceId, status]);

  async function toggleMic() {
    const pub = publishedAudioRef.current;
    if (!pub) return;
    if (micEnabled) {
      await pub.mute();
      setMicEnabled(false);
      onMicChange?.(false);
    } else {
      await pub.unmute();
      setMicEnabled(true);
      onMicChange?.(true);
    }
    forceRefresh();
  }

  function toggleAudio() {
    const next = !audioEnabled;
    setAudioEnabled(next);
    onAudioChange?.(next);
    forceRefresh();
  }

  async function toggleRnnoise() {
    const room = roomRef.current;
    if (!room || status !== 'connected') return;
    const next = !rnnoiseEnabled;
    setRnnoiseEnabled(next);

    if (publishedAudioRef.current) {
      await room.localParticipant.unpublishTrack(publishedAudioRef.current, true);
    }
    await audioCaptureRef.current?.cleanup();

    const capture = await captureMicrophoneWithNoiseSuppression({
      enableRnnoise: next,
      deviceId: audioSettings.inputDeviceId,
      micVolume: audioSettings.micVolume / 100,
      micSensitivity: audioSettings.micSensitivity,
    });
    audioCaptureRef.current = capture;
    setRnnoiseActive(capture.rnnoiseActive);

    const localAudio = new LocalAudioTrack(capture.track, undefined, false);
    if (!micEnabled) {
      await localAudio.mute();
    }
    publishedAudioRef.current = localAudio;
    await room.localParticipant.publishTrack(localAudio);
    forceRefresh();
  }

  async function toggleCamera() {
    const room = roomRef.current;
    if (!room || status !== 'connected') return;
    const next = !camEnabled;
    await room.localParticipant.setCameraEnabled(next);
    setCamEnabled(next);
    forceRefresh();
  }

  async function stopScreenShare() {
    const room = roomRef.current;
    if (!room) return;
    try {
      await room.localParticipant.setScreenShareEnabled(false);
    } catch {
      // Ignore
    }
    if (publishedScreenAudioRef.current) {
      const audioTrack = publishedScreenAudioRef.current;
      publishedScreenAudioRef.current = null;
      await room.localParticipant.unpublishTrack(audioTrack, true).catch(() => {});
      audioTrack.stop();
    }
    await screenAudioCaptureRef.current?.cleanup().catch(() => {});
    screenAudioCaptureRef.current = null;
    setScreenEnabled(false);
    onScreenChange?.(false);
    forceRefresh();
  }

  async function startScreenShareWithAudio(mode: 'system' | 'app', targetPid?: number) {
    const room = roomRef.current;
    if (!room || status !== 'connected') return;
    try {
      const useNativeAudio = isTauriApp();
      await room.localParticipant.setScreenShareEnabled(
        true,
        {
          // In Tauri desktop, video comes from getDisplayMedia (1080p60) and audio comes from WASAPI
          audio: useNativeAudio
            ? false
            : {
                echoCancellation: false,
                noiseSuppression: false,
                autoGainControl: false,
                restrictOwnAudio: true,
                channelCount: 2,
                sampleRate: 48000,
              },
          resolution: { width: 1920, height: 1080, frameRate: 60 },
          contentHint: 'detail',
        },
        {
          simulcast: false,
          audioPreset: AudioPresets.musicHighQualityStereo,
          forceStereo: true,
          dtx: false,
          red: false,
          screenShareEncoding: {
            maxBitrate: 10_000_000,
            maxFramerate: 60,
            priority: 'high',
          },
        }
      );

      const ENABLE_NATIVE_SCREEN_AUDIO = true;
      if (ENABLE_NATIVE_SCREEN_AUDIO && useNativeAudio) {
        const nativeAudio = await startScreenAudioTrack(mode, targetPid);
        if (nativeAudio) {
          screenAudioCaptureRef.current = nativeAudio;
          const screenAudioTrack = new LocalAudioTrack(nativeAudio.track, undefined, false);
          publishedScreenAudioRef.current = screenAudioTrack;
          await room.localParticipant.publishTrack(screenAudioTrack, {
            source: Track.Source.ScreenShareAudio,
            audioPreset: AudioPresets.musicHighQualityStereo,
            forceStereo: true,
            dtx: false,
            red: false,
          });
        }
      }

      setScreenEnabled(true);
      onScreenChange?.(true);
      forceRefresh();
    } catch {
      await screenAudioCaptureRef.current?.cleanup().catch(() => {});
      screenAudioCaptureRef.current = null;
      publishedScreenAudioRef.current = null;
    }
  }

  async function toggleScreenShare() {
    const room = roomRef.current;
    if (!room || status !== 'connected') return;
    if (screenEnabled) {
      await stopScreenShare();
      return;
    }
    if (isTauriApp()) {
      const apps = await listScreenAudioApps().catch(() => []);
      setScreenAudioApps(apps);
      if (apps.length > 0 && !apps.some((a) => a.pid === selectedAudioPid)) {
        setSelectedAudioPid(apps[0].pid);
      }
      setShowScreenAudioModal(true);
      return;
    }
    await startScreenShareWithAudio('system');
  }

  async function handleDisconnect() {
    await roomRef.current?.disconnect();
    onConnectionChange(null);
    onDisconnected();
  }

  const room = roomRef.current;
  const participants: Participant[] = room
    ? [room.localParticipant, ...Array.from(room.remoteParticipants.values())]
    : [];

  // Collect active speakers for speaking detection (works with or without RNNoise)
  const activeSpeakerIdentities = new Set(
    room?.activeSpeakers?.map((p) => p.identity) ?? []
  );

  const tiles: MediaTile[] = [];
  const remoteAudioTracks: { track: Track; volumeKey: string }[] = [];

  for (const p of participants) {
    const pubs = Array.from(p.trackPublications.values()) as TrackPublication[];
    const camPub = pubs.find((t) => t.source === Track.Source.Camera && t.track && !t.isMuted);
    const screenPub = pubs.find((t) => t.source === Track.Source.ScreenShare && t.track);

    // Use both p.isSpeaking and activeSpeakers set to reliably detect speech
    const isSpeaking = p.isSpeaking || activeSpeakerIdentities.has(p.identity);

    tiles.push({
      key: `cam-${p.identity}`,
      participant: p,
      videoTrack: camPub?.track,
      isScreen: false,
      isSpeaking,
    });

    if (screenPub?.track) {
      tiles.push({
        key: `scr-${p.identity}`,
        participant: p,
        videoTrack: screenPub.track,
        isScreen: true,
        isSpeaking: false,
      });
    }

    if (p !== room?.localParticipant) {
      for (const pub of pubs as RemoteTrackPublication[]) {
        if (pub.kind === Track.Kind.Audio && pub.track) {
          const isScreenAudio = pub.source === Track.Source.ScreenShareAudio;
          if (isScreenAudio && !watchedStreams.has(`scr-${p.identity}`)) {
            continue;
          }
          const volumeKey = isScreenAudio ? `screen-${p.identity}` : p.identity;
          remoteAudioTracks.push({
            track: pub.track,
            volumeKey,
          });
        }
      }
    }
  }

  const fullscreenTile = fullscreenTileKey ? tiles.find((t) => t.key === fullscreenTileKey) : null;

  useEffect(() => {
    if (!fullscreenTileKey) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setFullscreenTileKey(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fullscreenTileKey]);
  const screenTiles = tiles.filter((t) => t.isScreen);
  const userTiles = tiles.filter((t) => !t.isScreen);
  const hasScreenShares = screenTiles.length > 0;

  // Prune watchedStreams keys whose videoTrack is no longer active
  const activeVideoKeySig = tiles
    .filter((t) => Boolean(t.videoTrack))
    .map((t) => t.key)
    .join('|');
  useEffect(() => {
    const activeKeys = new Set(activeVideoKeySig ? activeVideoKeySig.split('|') : []);
    setWatchedStreams((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const k of prev) {
        if (activeKeys.has(k)) next.add(k);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [activeVideoKeySig]);

  function startWatching(tileKey: string) {
    setWatchedStreams((prev) => {
      const next = new Set(prev);
      next.add(tileKey);
      return next;
    });
  }

  function stopWatching(tileKey: string) {
    setWatchedStreams((prev) => {
      if (!prev.has(tileKey)) return prev;
      const next = new Set(prev);
      next.delete(tileKey);
      return next;
    });
    if (fullscreenTileKey === tileKey) {
      setFullscreenTileKey(null);
    }
  }

  function renderMediaTile(tile: MediaTile) {
    const name = tile.participant.name || tile.participant.identity;
    const initial = name[0]?.toUpperCase() ?? 'U';
    const isLocal = tile.participant === room?.localParticipant;
    const pubs = Array.from(tile.participant.trackPublications.values()) as TrackPublication[];
    const micPub = pubs.find(
      (t) =>
        t.source === Track.Source.Microphone ||
        (t.kind === Track.Kind.Audio && t.source !== Track.Source.ScreenShareAudio)
    );
    const isMicMuted = isLocal ? !micEnabled : micPub ? micPub.isMuted : false;
    const volumeKey = tile.isScreen
      ? `screen-${tile.participant.identity}`
      : tile.participant.identity;
    const participantVol = audioSettings.participantVolumes[volumeKey] ?? 100;
    const hasVideo = Boolean(tile.videoTrack);
    const isWatching = hasVideo && watchedStreams.has(tile.key);

    return (
      <div
        key={tile.key}
        className={`media-tile ${tile.isSpeaking ? 'speaking' : ''} ${tile.isScreen ? 'screen' : ''}`}
      >
        {hasVideo && isWatching ? (
          <VideoSurface track={tile.videoTrack!} />
        ) : hasVideo ? (
          <div className="stream-watch-prompt">
            <div className="avatar-circle" style={{ width: 52, height: 52, fontSize: 20 }}>
              {initial}
            </div>
            <span className="stream-watch-badge">
              {tile.isScreen ? 'Compartilhando tela' : 'Câmera ligada'}
            </span>
            <button
              type="button"
              className="stream-watch-btn"
              onClick={() => startWatching(tile.key)}
            >
              <Eye size={15} />
              <span>Assistir</span>
            </button>
          </div>
        ) : (
          <div className="avatar-circle">{initial}</div>
        )}

        <div className="tile-label">
          <span>{tile.isScreen ? `${name} (Tela)` : name}</span>
          {!tile.isScreen && isMicMuted && (
            <MicOff size={14} className="muted-icon" aria-label="Microfone mudo" />
          )}
        </div>

        {isWatching && (
          <button
            type="button"
            className="tile-unwatch-btn"
            title="Parar de assistir"
            onClick={() => stopWatching(tile.key)}
          >
            <EyeOff size={14} />
          </button>
        )}

        {/* Fullscreen button on each tile */}
        <button
          type="button"
          className="tile-fullscreen-btn"
          title="Tela cheia no monitor"
          onClick={() => {
            if (hasVideo && !isWatching) startWatching(tile.key);
            setFullscreenTileKey(tile.key === fullscreenTileKey ? null : tile.key);
          }}
        >
          <Maximize2 size={14} />
        </button>

        {!isLocal && (
          <div
            className="tile-volume-control"
            title={`Volume de ${tile.isScreen ? `${name} (Tela)` : name}: ${participantVol}%`}
            onClick={(e) => e.stopPropagation()}
          >
            <Volume2 size={13} />
            <input
              type="range"
              min={0}
              max={100}
              value={participantVol}
              onChange={(e) =>
                onUpdateParticipantVolume(volumeKey, Number(e.target.value))
              }
            />
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={`voice-room${expanded ? ' voice-room-expanded' : ''}`}>
      <header className="main-header" style={{ background: '#1e1f22' }}>
        <div className="main-header-title">
          <Volume2 size={19} color="var(--green)" />
          <span>{channel.name}</span>
          {status === 'connected' && (
            <span style={{ fontSize: 12, color: 'var(--green)', fontWeight: 500 }}>
              • Conectado ({participants.length})
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {rnnoiseActive && (
            <span style={{ fontSize: 12, color: '#4ade80', display: 'flex', alignItems: 'center', gap: 4 }}>
              <ShieldCheck size={15} /> RNNoise Ativo
            </span>
          )}
          <button
            className="icon-btn"
            title={expanded ? 'Restaurar tamanho' : 'Expandir sala (manter barra lateral)'}
            onClick={() => setExpanded((v) => !v)}
            style={{ color: expanded ? 'var(--brand)' : undefined }}
          >
            {expanded ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
          </button>
        </div>
      </header>

      {status === 'connecting' && (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <p style={{ color: 'var(--text-muted)' }}>Conectando à sala de áudio e vídeo...</p>
        </div>
      )}

      {status === 'error' && (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
          <div className="error-banner" style={{ maxWidth: 480 }}>
            {errorMsg}
          </div>
        </div>
      )}

      {status === 'connected' && (
        <>
          {/* Fullscreen tile overlay */}
          {fullscreenTile && (
            <div className="tile-fullscreen-overlay">
              <div className="tile-fullscreen-inner">
                {fullscreenTile.videoTrack ? (
                  <VideoSurface track={fullscreenTile.videoTrack} />
                ) : (
                  <div className="avatar-circle" style={{ width: 96, height: 96, fontSize: 36 }}>
                    {(fullscreenTile.participant.name || fullscreenTile.participant.identity)[0]?.toUpperCase() ?? 'U'}
                  </div>
                )}
                <div className="tile-label">
                  <span>
                    {fullscreenTile.isScreen
                      ? `${fullscreenTile.participant.name || fullscreenTile.participant.identity} (Tela)`
                      : fullscreenTile.participant.name || fullscreenTile.participant.identity}
                  </span>
                </div>
                <button
                  type="button"
                  className="tile-fullscreen-exit"
                  onClick={() => setFullscreenTileKey(null)}
                  title="Sair da tela cheia (Esc)"
                >
                  <Minimize2 size={18} />
                </button>
              </div>
            </div>
          )}

          {hasScreenShares ? (
            <div className="media-stage">
              <div className="media-stage-screens">
                {hideSideUsers && (
                  <button
                    type="button"
                    className="show-side-users-btn"
                    onClick={() => setHideSideUsers(false)}
                    title="Mostrar usuários da grade"
                  >
                    <PanelRightOpen size={14} />
                    <span>Mostrar usuários ({userTiles.length})</span>
                  </button>
                )}
                <div className={`media-grid media-grid--screens ${screenTiles.length === 1 ? 'single-screen' : ''}`}>
                  {screenTiles.map(renderMediaTile)}
                </div>
              </div>

              {!hideSideUsers && (
                <aside className="media-stage-users">
                  <div className="media-stage-users-header">
                    <button
                      type="button"
                      className="hide-side-users-btn"
                      onClick={() => setHideSideUsers(true)}
                    >
                      <PanelRightClose size={14} />
                      <span>Ocultar usuários da grade</span>
                    </button>
                  </div>
                  <div className="media-stage-users-list">
                    {userTiles.map(renderMediaTile)}
                  </div>
                </aside>
              )}
            </div>
          ) : (
            <div className="media-grid">
              {tiles.map(renderMediaTile)}
            </div>
          )}
          {remoteAudioTracks.map(({ track, volumeKey }) => {
            const participantVol = audioSettings.participantVolumes[volumeKey] ?? 100;
            const effectiveVolume = audioEnabled
              ? (audioSettings.speakerVolume / 100) * (participantVol / 100)
              : 0;
            return (
              <AudioSink
                key={track.sid}
                track={track}
                outputDeviceId={audioSettings.outputDeviceId}
                volume={effectiveVolume}
              />
            );
          })}
        </>
      )}

      <div className="voice-controls">
        <button
          className={`ctrl-btn ${!micEnabled ? 'danger' : ''}`}
          onClick={toggleMic}
          disabled={status !== 'connected'}
        >
          {micEnabled ? <Mic size={18} /> : <MicOff size={18} />}
          <span>{micEnabled ? 'Mutar' : 'Desmutar'}</span>
        </button>

        <button
          className={`ctrl-btn ${!audioEnabled ? 'danger' : ''}`}
          onClick={toggleAudio}
          disabled={status !== 'connected'}
          title="Mutar/Desmutar áudio recebido"
        >
          {audioEnabled ? <Volume2 size={18} /> : <VolumeX size={18} />}
          <span>{audioEnabled ? 'Áudio' : 'Áudio Mudo'}</span>
        </button>

        <button
          className={`ctrl-btn ${rnnoiseEnabled ? 'noise-on' : ''}`}
          onClick={toggleRnnoise}
          disabled={status !== 'connected'}
          title="Supressão de ruído por IA local (RNNoise)"
        >
          <ShieldCheck size={18} />
          <span>{rnnoiseEnabled ? 'Supressão ON' : 'Supressão OFF'}</span>
        </button>

        <button
          className={`ctrl-btn ${camEnabled ? 'active' : ''}`}
          onClick={toggleCamera}
          disabled={status !== 'connected'}
        >
          {camEnabled ? <Video size={18} /> : <VideoOff size={18} />}
          <span>Câmera</span>
        </button>

        <button
          className={`ctrl-btn ${screenEnabled ? 'active' : ''}`}
          onClick={toggleScreenShare}
          disabled={status !== 'connected'}
        >
          {screenEnabled ? <MonitorOff size={18} /> : <Monitor size={18} />}
          <span>{screenEnabled ? 'Parar Tela' : 'Transmitir Tela'}</span>
        </button>

        <button className="ctrl-btn danger" onClick={handleDisconnect}>
          <PhoneOff size={18} />
          <span>Sair</span>
        </button>
      </div>

      {showScreenAudioModal && (
        <div className="modal-backdrop" onClick={() => setShowScreenAudioModal(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>Áudio da Transmissão (1080p 60fps)</h3>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setShowScreenAudioModal(false)}
              >
                ×
              </button>
            </div>
            <div className="modal-form">
              <p className="hint-text" style={{ margin: 0 }}>
                Pasto e Discord são bloqueados automaticamente do áudio transmitido.
              </p>

              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input
                  type="radio"
                  name="screenAudioMode"
                  checked={screenAudioMode === 'system'}
                  onChange={() => setScreenAudioMode('system')}
                />
                <span>Tela inteira (áudio do sistema, sem Pasto e Discord)</span>
              </label>

              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input
                  type="radio"
                  name="screenAudioMode"
                  checked={screenAudioMode === 'app'}
                  onChange={() => setScreenAudioMode('app')}
                />
                <span>Apenas um aplicativo específico</span>
              </label>

              {screenAudioMode === 'app' && (
                <label>
                  Aplicativo para capturar áudio
                  <select
                    value={selectedAudioPid ?? ''}
                    onChange={(e) => setSelectedAudioPid(Number(e.target.value) || null)}
                  >
                    {screenAudioApps.length === 0 ? (
                      <option value="">Nenhum aplicativo encontrado</option>
                    ) : (
                      screenAudioApps.map((app) => (
                        <option key={app.pid} value={app.pid}>
                          {app.title} ({app.exeName})
                        </option>
                      ))
                    )}
                  </select>
                </label>
              )}

              <div className="modal-actions">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setShowScreenAudioModal(false)}
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={screenAudioMode === 'app' && !selectedAudioPid}
                  onClick={() => {
                    setShowScreenAudioModal(false);
                    startScreenShareWithAudio(
                      screenAudioMode,
                      screenAudioMode === 'app' ? (selectedAudioPid ?? undefined) : undefined
                    );
                  }}
                >
                  Escolher tela/janela e Transmitir
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
