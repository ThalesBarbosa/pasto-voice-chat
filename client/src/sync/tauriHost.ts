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

export async function getLocalHostLog(): Promise<string> {
  const invoke = getTauriInvoke();
  if (!invoke) return '';
  return invoke<string>('get_local_host_log');
}
