export interface UserAudioSettings {
  inputDeviceId: string;
  outputDeviceId: string;
  micVolume: number; // 0 to 200 (100 = 1.0x)
  micSensitivity: number; // 0 to 100 (0 = always open, higher = requires louder audio)
  speakerVolume: number; // 0 to 100 (100 = 1.0x)
  sfxVolume: number; // 0 to 100 (100 = 1.0x)
  participantVolumes: Record<string, number>; // participantIdentity -> 0 to 100
}

export const DEFAULT_AUDIO_SETTINGS: UserAudioSettings = {
  inputDeviceId: 'default',
  outputDeviceId: 'default',
  micVolume: 100,
  micSensitivity: 0,
  speakerVolume: 100,
  sfxVolume: 20,
  participantVolumes: {},
};

function getStorageKey(userId: string): string {
  return `pasto_audio_settings_${userId}`;
}

export function loadUserAudioSettings(userId: string): UserAudioSettings {
  try {
    const raw = localStorage.getItem(getStorageKey(userId));
    if (!raw) return { ...DEFAULT_AUDIO_SETTINGS, participantVolumes: {} };
    const parsed = JSON.parse(raw) as Partial<UserAudioSettings>;
    return {
      inputDeviceId: parsed.inputDeviceId || 'default',
      outputDeviceId: parsed.outputDeviceId || 'default',
      micVolume: typeof parsed.micVolume === 'number' ? parsed.micVolume : 100,
      micSensitivity: typeof parsed.micSensitivity === 'number' ? parsed.micSensitivity : 0,
      speakerVolume: typeof parsed.speakerVolume === 'number' ? parsed.speakerVolume : 100,
      sfxVolume: typeof parsed.sfxVolume === 'number' ? parsed.sfxVolume : 20,
      participantVolumes:
        parsed.participantVolumes && typeof parsed.participantVolumes === 'object'
          ? parsed.participantVolumes
          : {},
    };
  } catch {
    return { ...DEFAULT_AUDIO_SETTINGS, participantVolumes: {} };
  }
}

export function saveUserAudioSettings(userId: string, settings: UserAudioSettings): void {
  try {
    localStorage.setItem(getStorageKey(userId), JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
}
