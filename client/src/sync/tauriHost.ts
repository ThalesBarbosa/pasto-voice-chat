type TauriInvoke = <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

function getTauriInvoke(): TauriInvoke | null {
  const win = window as unknown as {
    __TAURI_INTERNALS__?: { invoke?: TauriInvoke };
    __TAURI__?: { core?: { invoke?: TauriInvoke } };
  };
  return win.__TAURI__?.core?.invoke ?? win.__TAURI_INTERNALS__?.invoke ?? null;
}

export function isTauriApp(): boolean {
  return getTauriInvoke() !== null;
}

export async function startLocalHostProcess(): Promise<string> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    throw new Error('Execução automática do servidor local disponível apenas no aplicativo desktop Pasto.');
  }
  return invoke<string>('start_local_host');
}

export async function stopLocalHostProcess(): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;
  await invoke('stop_local_host');
}

export async function confirmAppClose(): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;
  await invoke('confirm_app_close');
}

export async function cancelAppClose(): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;
  await invoke('cancel_app_close');
}

export interface ScreenAudioApp {
  pid: number;
  name: string;
  exeName: string;
  title: string;
}

export async function listScreenAudioApps(): Promise<ScreenAudioApp[]> {
  const invoke = getTauriInvoke();
  if (!invoke) return [];
  return invoke<ScreenAudioApp[]>('list_screen_audio_apps');
}

export async function startNativeScreenAudioCapture(
  mode: 'system' | 'app',
  targetPid?: number
): Promise<number> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    throw new Error('Captura nativa de áudio disponível apenas no aplicativo desktop Pasto.');
  }
  return invoke<number>('start_screen_audio_capture', {
    mode,
    targetPid: targetPid ?? null,
  });
}

export async function stopNativeScreenAudioCapture(): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;
  await invoke('stop_screen_audio_capture');
}

export async function getLocalHostLog(): Promise<string> {
  const invoke = getTauriInvoke();
  if (!invoke) return '';
  return invoke<string>('get_local_host_log');
}

export interface RadminVpnStatus {
  running: boolean;
}

export async function getRadminVpnStatus(): Promise<RadminVpnStatus | null> {
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  return invoke<RadminVpnStatus>('get_radmin_vpn_status');
}
