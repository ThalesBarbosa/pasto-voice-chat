import { useEffect, useRef, useState } from 'react';
import { Camera, Mic, Trash2, User as UserIcon, Volume2, X } from 'lucide-react';
import { api } from '../api';
import type { UserAudioSettings } from '../audio/audioSettings';
import type { User } from '../types';
import { UserAvatar } from './UserAvatar';

interface Props {
  user: User;
  settings: UserAudioSettings;
  onUserUpdated: (user: User) => void;
  onChange: (next: UserAudioSettings) => void;
  onClose: () => void;
}

type SettingsPage = 'audio' | 'profile';

async function resizeImageToDataUrl(file: File, size = 128): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Falha ao ler imagem'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Imagem inválida'));
    el.src = dataUrl;
  });

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas indisponível');

  const minSide = Math.min(img.width, img.height);
  const sx = (img.width - minSide) / 2;
  const sy = (img.height - minSide) / 2;
  ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);

  const webp = canvas.toDataURL('image/webp', 0.85);
  return webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/jpeg', 0.85);
}

export function SettingsModal({ user, settings, onUserUpdated, onChange, onClose }: Props) {
  const [page, setPage] = useState<SettingsPage>('profile');
  const [displayName, setDisplayName] = useState(user.displayName);
  const [avatarDraft, setAvatarDraft] = useState<string | null>(user.avatar ?? null);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileMsg, setProfileMsg] = useState('');
  const [profileError, setProfileError] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [inputDevices, setInputDevices] = useState<MediaDeviceInfo[]>([]);
  const [outputDevices, setOutputDevices] = useState<MediaDeviceInfo[]>([]);
  const [testingMic, setTestingMic] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [testError, setTestError] = useState('');

  const testStreamRef = useRef<MediaStream | null>(null);
  const testCtxRef = useRef<AudioContext | null>(null);
  const testGainRef = useRef<GainNode | null>(null);
  const rafRef = useRef<number | null>(null);

  const loadDevices = async () => {
    try {
      // Request permission briefly if labels are empty
      let devices = await navigator.mediaDevices.enumerateDevices();
      const hasLabels = devices.some((d) => d.label && d.label.length > 0);
      if (!hasLabels) {
        try {
          const tempStream = await navigator.mediaDevices.getUserMedia({ audio: true });
          tempStream.getTracks().forEach((t) => t.stop());
          devices = await navigator.mediaDevices.enumerateDevices();
        } catch {
          // User denied mic permission; still list available deviceIds
        }
      }
      setInputDevices(
        devices.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications')
      );
      setOutputDevices(
        devices.filter((d) => d.kind === 'audiooutput' && d.deviceId !== 'default' && d.deviceId !== 'communications')
      );
    } catch {
      // Ignore enumerateDevices errors
    }
  };

  useEffect(() => {
    loadDevices();
    const handler = () => {
      loadDevices();
    };
    navigator.mediaDevices?.addEventListener?.('devicechange', handler);
    return () => {
      navigator.mediaDevices?.removeEventListener?.('devicechange', handler);
    };
  }, []);

  const stopMicTest = () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    testStreamRef.current?.getTracks().forEach((t) => t.stop());
    testStreamRef.current = null;
    testCtxRef.current?.close().catch(() => {});
    testCtxRef.current = null;
    testGainRef.current = null;
    setTestingMic(false);
    setMicLevel(0);
  };

  useEffect(() => {
    return () => {
      stopMicTest();
    };
  }, []);

  // Update live gain during mic test when slider moves
  useEffect(() => {
    if (testGainRef.current) {
      testGainRef.current.gain.value = Math.max(0, Math.min(2, settings.micVolume / 100));
    }
  }, [settings.micVolume]);

  const toggleMicTest = async () => {
    if (testingMic) {
      stopMicTest();
      return;
    }
    setTestError('');
    try {
      const constraints: MediaTrackConstraints = {
        echoCancellation: true,
        autoGainControl: false,
      };
      if (settings.inputDeviceId && settings.inputDeviceId !== 'default') {
        constraints.deviceId = { exact: settings.inputDeviceId };
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: constraints, video: false });
      testStreamRef.current = stream;

      const ctx = new AudioContext();
      testCtxRef.current = ctx;

      const source = ctx.createMediaStreamSource(stream);
      const gain = ctx.createGain();
      gain.gain.value = Math.max(0, Math.min(2, settings.micVolume / 100));
      testGainRef.current = gain;

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.5;

      source.connect(gain);
      gain.connect(analyser);

      const dataArray = new Uint8Array(analyser.frequencyBinCount);
      setTestingMic(true);

      const tick = () => {
        analyser.getByteTimeDomainData(dataArray);
        let sumSquares = 0;
        for (let i = 0; i < dataArray.length; i++) {
          const normalized = (dataArray[i] - 128) / 128;
          sumSquares += normalized * normalized;
        }
        const rms = Math.sqrt(sumSquares / dataArray.length);
        // Scale RMS to 0..100 for responsive visual meter
        const level = Math.min(100, Math.round(rms * 350));
        setMicLevel(level);
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    } catch (err) {
      setTestError(
        err instanceof Error ? err.message : 'Não foi possível acessar o microfone selecionado.'
      );
      stopMicTest();
    }
  };

  return (
    <div className="modal-backdrop settings-backdrop" onClick={onClose}>
      <div className="modal settings-modal" onClick={(e) => e.stopPropagation()}>
        <div className="settings-sidebar">
          <div className="settings-sidebar-title">
            <span>Configurações</span>
            <span className="settings-user-sub">@{user.username}</span>
          </div>
          <button
            className={`settings-nav-btn ${page === 'profile' ? 'active' : ''}`}
            onClick={() => setPage('profile')}
          >
            <UserIcon size={16} />
            <span>Perfil</span>
          </button>
          <button
            className={`settings-nav-btn ${page === 'audio' ? 'active' : ''}`}
            onClick={() => setPage('audio')}
          >
            <Volume2 size={16} />
            <span>Áudio</span>
          </button>
        </div>

        <div className="settings-content">
          <div className="modal-header">
            <h3>{page === 'profile' ? 'Perfil do Usuário' : 'Configurações de Áudio'}</h3>
            <button className="icon-btn" onClick={onClose} title="Fechar">
              <X size={18} />
            </button>
          </div>

          {page === 'profile' && (
            <div className="settings-body">
              {profileError && <div className="error-banner">{profileError}</div>}
              {profileMsg && (
                <div
                  style={{
                    background: 'rgba(35, 165, 89, 0.16)',
                    border: '1px solid var(--green)',
                    color: '#a3f0be',
                    padding: '8px 12px',
                    borderRadius: 6,
                    fontSize: 13,
                  }}
                >
                  {profileMsg}
                </div>
              )}

              <div className="settings-group" style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
                <UserAvatar displayName={displayName || user.username} avatar={avatarDraft} size={64} />
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    style={{ display: 'none' }}
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      setProfileError('');
                      setProfileMsg('');
                      try {
                        const resized = await resizeImageToDataUrl(file, 128);
                        setAvatarDraft(resized);
                      } catch (err) {
                        setProfileError(err instanceof Error ? err.message : 'Erro ao processar imagem');
                      }
                      e.target.value = '';
                    }}
                  />
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      type="button"
                      className="btn-secondary"
                      style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <Camera size={14} />
                      <span>Escolher Foto</span>
                    </button>
                    {avatarDraft && (
                      <button
                        type="button"
                        className="btn-secondary"
                        style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--red)' }}
                        onClick={() => setAvatarDraft(null)}
                      >
                        <Trash2 size={14} />
                        <span>Remover</span>
                      </button>
                    )}
                  </div>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    Sua foto é sincronizada com todos os hosts do grupo.
                  </span>
                </div>
              </div>

              <div className="settings-group">
                <label className="settings-label" htmlFor="profile-display-name">
                  Nome de Exibição
                </label>
                <input
                  id="profile-display-name"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  maxLength={32}
                />
              </div>

              <div>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={savingProfile}
                  onClick={async () => {
                    setProfileError('');
                    setProfileMsg('');
                    setSavingProfile(true);
                    try {
                      const res = await api.updateProfile({
                        displayName: displayName.trim() || user.username,
                        avatar: avatarDraft,
                      });
                      onUserUpdated(res.user);
                      setProfileMsg('Perfil atualizado e sincronizado!');
                    } catch (err) {
                      setProfileError(err instanceof Error ? err.message : 'Erro ao salvar perfil');
                    } finally {
                      setSavingProfile(false);
                    }
                  }}
                >
                  {savingProfile ? 'Salvando...' : 'Salvar Perfil'}
                </button>
              </div>
            </div>
          )}

          {page === 'audio' && (
            <div className="settings-body">
              <div className="settings-group">
                <label className="settings-label" htmlFor="input-device-select">
                  Dispositivo de Entrada (Microfone)
                </label>
                <select
                  id="input-device-select"
                  className="settings-select"
                  value={settings.inputDeviceId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    onChange({ ...settings, inputDeviceId: nextId });
                    if (testingMic) {
                      stopMicTest();
                    }
                  }}
                >
                  <option value="default">Padrão do Windows</option>
                  {inputDevices.map((d, idx) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || `Microfone ${idx + 1}`}
                    </option>
                  ))}
                </select>
              </div>

              <div className="settings-group">
                <div className="settings-slider-header">
                  <label className="settings-label" htmlFor="mic-volume-slider">
                    Volume do Microfone
                  </label>
                  <span className="settings-value">{settings.micVolume}%</span>
                </div>
                <input
                  id="mic-volume-slider"
                  type="range"
                  min={0}
                  max={200}
                  value={settings.micVolume}
                  onChange={(e) =>
                    onChange({ ...settings, micVolume: Number(e.target.value) })
                  }
                  className="settings-range"
                />
              </div>

              <div className="settings-group">
                <div className="settings-slider-header">
                  <label className="settings-label" htmlFor="mic-sensitivity-slider">
                    Sensibilidade do Microfone (Limiar de Entrada)
                  </label>
                  <span className="settings-value">
                    {settings.micSensitivity === 0 ? 'Desativado' : `${settings.micSensitivity}%`}
                  </span>
                </div>
                <input
                  id="mic-sensitivity-slider"
                  type="range"
                  min={0}
                  max={100}
                  value={settings.micSensitivity}
                  onChange={(e) =>
                    onChange({ ...settings, micSensitivity: Number(e.target.value) })
                  }
                  className="settings-range"
                />
              </div>

              <div className="settings-group">
                <span className="settings-label">Teste de Microfone</span>
                <div className="mic-test-row">
                  <button
                    type="button"
                    className={`mic-test-btn ${testingMic ? 'active' : ''}`}
                    onClick={toggleMicTest}
                  >
                    <Mic size={16} />
                    <span>{testingMic ? 'Testando...' : 'Testar Microfone'}</span>
                  </button>
                  <div className="mic-test-bar" aria-label="Nível do microfone">
                    <div
                      className="mic-test-bar-fill"
                      style={{ width: `${micLevel}%` }}
                    />
                  </div>
                </div>
                {testError && <div className="error-banner" style={{ marginTop: 8 }}>{testError}</div>}
              </div>

              <div className="settings-group">
                <label className="settings-label" htmlFor="output-device-select">
                  Dispositivo de Saída (Alto-falante)
                </label>
                <select
                  id="output-device-select"
                  className="settings-select"
                  value={settings.outputDeviceId}
                  onChange={(e) =>
                    onChange({ ...settings, outputDeviceId: e.target.value })
                  }
                >
                  <option value="default">Padrão do Windows</option>
                  {outputDevices.map((d, idx) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || `Alto-falante ${idx + 1}`}
                    </option>
                  ))}
                </select>
              </div>

              <div className="settings-group">
                <div className="settings-slider-header">
                  <label className="settings-label" htmlFor="speaker-volume-slider">
                    Volume do Alto-falante
                  </label>
                  <span className="settings-value">{settings.speakerVolume}%</span>
                </div>
                <input
                  id="speaker-volume-slider"
                  type="range"
                  min={0}
                  max={100}
                  value={settings.speakerVolume}
                  onChange={(e) =>
                    onChange({ ...settings, speakerVolume: Number(e.target.value) })
                  }
                  className="settings-range"
                />
              </div>

              <div className="settings-group">
                <div className="settings-slider-header">
                  <label className="settings-label" htmlFor="sfx-volume-slider">
                    Volume dos Efeitos Sonoros
                  </label>
                  <span className="settings-value">{settings.sfxVolume}%</span>
                </div>
                <input
                  id="sfx-volume-slider"
                  type="range"
                  min={0}
                  max={100}
                  value={settings.sfxVolume}
                  onChange={(e) =>
                    onChange({ ...settings, sfxVolume: Number(e.target.value) })
                  }
                  className="settings-range"
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
