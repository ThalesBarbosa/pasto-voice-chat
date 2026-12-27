import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, Plus, RefreshCw, Server, Users, X } from 'lucide-react';
import { api, getDefaultServerUrl, setServerUrl, setStoredToken } from '../api';
import {
  addKnownHost,
  checkGroupHostsConflict,
  clearSavedCredentials,
  isLoopbackUrl,
  loadKnownHosts,
  loadReplicaSnapshot,
  loadSavedCredentials,
  probeHostStatus,
  removeKnownHost,
  saveCredentials,
  saveReplicaSnapshot,
  setStoredIsHost,
} from '../sync/replicaStore';
import {
  getLocalHostLog,
  getRadminVpnStatus,
  isTauriApp,
  startLocalHostProcess,
  type RadminVpnStatus,
} from '../sync/tauriHost';
import type { HostStatusResponse, SyncSnapshot, User } from '../types';

interface Props {
  onAuth: (user: User, token: string, isHost: boolean) => void;
  disconnectNotice?: string | null;
}

type AuthTab = 'connect' | 'host';

function getLocalHostDefault(): string {
  if (window.location.protocol === 'tauri:' || window.location.hostname.endsWith('tauri.localhost')) {
    return 'https://localhost:8443';
  }
  if (
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1'
  ) {
    return window.location.origin;
  }
  return 'https://localhost:8443';
}

export function AuthScreen({ onAuth, disconnectNotice }: Props) {
  const [tab, setTab] = useState<AuthTab>('connect');
  const [mode, setMode] = useState<'login' | 'register'>('login');

  // Shared login fields across both tabs
  const [savedCredsInit] = useState(() => loadSavedCredentials());
  const [username, setUsername] = useState(() => savedCredsInit?.username ?? '');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState(() => savedCredsInit?.password ?? '');
  const [saveCreds, setSaveCreds] = useState(() => Boolean(savedCredsInit));

  // Tab 1: Connect to an existing Host
  const [serverAddr, setServerAddr] = useState(() => {
    const def = getDefaultServerUrl();
    return def || 'https://localhost:8443';
  });
  const [knownHosts, setKnownHosts] = useState<string[]>(() => loadKnownHosts());
  const [knownHostStatuses, setKnownHostStatuses] = useState<Record<string, HostStatusResponse | null>>({});
  const [probingKnown, setProbingKnown] = useState(false);
  const [radminStatus, setRadminStatus] = useState<RadminVpnStatus | null>(null);
  const [checkingRadmin, setCheckingRadmin] = useState(false);

  const checkRadmin = useCallback(async () => {
    if (!isTauriApp()) return;
    setCheckingRadmin(true);
    try {
      const status = await getRadminVpnStatus();
      setRadminStatus(status);
    } catch {
      setRadminStatus(null);
    } finally {
      setCheckingRadmin(false);
    }
  }, []);

  useEffect(() => {
    checkRadmin();
  }, [checkRadmin]);

  useEffect(() => {
    if (!isTauriApp()) return;
    const timer = window.setInterval(() => {
      checkRadmin();
    }, 3000);
    return () => {
      window.clearInterval(timer);
    };
  }, [checkRadmin]);

  // Tab 2: Become the Host
  const [localHostAddr, setLocalHostAddr] = useState(getLocalHostDefault);
  const [extraPeerAddr, setExtraPeerAddr] = useState('');
  const [validatingHost, setValidatingHost] = useState(false);
  const [localStatus, setLocalStatus] = useState<HostStatusResponse | null>(null);
  const [conflictHost, setConflictHost] = useState<{
    url: string;
    label: string;
  } | null>(null);
  const [replicaInfo, setReplicaInfo] = useState<SyncSnapshot | null>(null);

  const [error, setError] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const tauriMode = isTauriApp();

  useEffect(() => {
    loadReplicaSnapshot().then(setReplicaInfo);
  }, []);

  const refreshKnownHostsStatus = useCallback(async (hosts: string[]) => {
    if (hosts.length === 0) {
      setKnownHostStatuses({});
      return;
    }
    setProbingKnown(true);
    try {
      const entries = await Promise.all(
        hosts.map(async (url) => [url, await probeHostStatus(url, 2000)] as const)
      );
      const map: Record<string, HostStatusResponse | null> = {};
      for (const [url, status] of entries) {
        map[url] = status;
      }
      setKnownHostStatuses(map);
    } finally {
      setProbingKnown(false);
    }
  }, []);

  const validateHostReadiness = useCallback(async () => {
    setValidatingHost(true);
    setConflictHost(null);
    try {
      const local = await probeHostStatus(localHostAddr, 2000);
      setLocalStatus(local);
      const conflict = await checkGroupHostsConflict(local);
      if (conflict.conflict && conflict.activeHostUrl) {
        const active = conflict.status?.activeHost;
        const label = active?.displayName || active?.username || conflict.activeHostUrl;
        const bestUrl =
          active?.hostUrl || conflict.status?.addresses?.[0] || conflict.activeHostUrl;
        setConflictHost({ url: bestUrl, label });
      }
      return { local, conflict };
    } finally {
      setValidatingHost(false);
    }
  }, [localHostAddr]);

  useEffect(() => {
    if (tab === 'host') {
      validateHostReadiness();
    } else {
      refreshKnownHostsStatus(knownHosts);
    }
  }, [tab, validateHostReadiness, refreshKnownHostsStatus, knownHosts]);

  function handleAddKnownHost() {
    const cleaned = extraPeerAddr.trim().replace(/\/+$/, '');
    if (!cleaned) return;
    const updated = addKnownHost(cleaned);
    setKnownHosts(updated);
    setExtraPeerAddr('');
    validateHostReadiness();
  }

  function handleRemoveKnownHost(url: string) {
    setKnownHosts(removeKnownHost(url));
  }

  function handleSwitchToActiveHost(url: string) {
    setServerAddr(url);
    setTab('connect');
    setError('');
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      if (tab === 'connect') {
        const targetUrl = serverAddr.trim().replace(/\/+$/, '');
        setServerUrl(targetUrl);

        const res =
          mode === 'login'
            ? await api.login(username, password)
            : await api.register(username, displayName, password);

        if (targetUrl && !isLoopbackUrl(targetUrl)) {
          setKnownHosts(addKnownHost(targetUrl));
        }
        if (saveCreds) saveCredentials(username, password);
        else clearSavedCredentials();

        setStoredToken(res.token);
        setStoredIsHost(false);
        onAuth(res.user, res.token, false);
        return;
      }

      // --- Host Tab Flow ---
      const targetLocal = localHostAddr.trim().replace(/\/+$/, '');
      let local = await probeHostStatus(targetLocal, 2000);
      setLocalStatus(local);

      const cleanUser = username.trim().toLowerCase();
      const conflict = await checkGroupHostsConflict(local);
      const conflictUsername = conflict.status?.activeHost?.username?.toLowerCase();
      const isSelfConflict = Boolean(conflictUsername && conflictUsername === cleanUser);
      if (conflict.conflict && conflict.activeHostUrl && !isSelfConflict) {
        const active = conflict.status?.activeHost;
        const label = active?.displayName || active?.username || conflict.activeHostUrl;
        setConflictHost({ url: conflict.activeHostUrl, label });
        setError(
          `Já existe um host ativo no grupo (${label} em ${conflict.activeHostUrl}). Conecte-se a ele para evitar conflitos de chat.`
        );
        return;
      }

      if (!local) {
        if (!tauriMode) {
          setError(
            `Servidor local não encontrado em ${targetLocal}. Inicie o servidor local (scripts/start-local.ps1) ou abra pelo aplicativo desktop Pasto.`
          );
          return;
        }

        setStatusMessage('Iniciando servidor local e LiveKit SFU...');
        await startLocalHostProcess();

        const deadline = Date.now() + 25_000;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 500));
          local = await probeHostStatus(targetLocal, 1500);
          if (local) break;
        }
        setLocalStatus(local);

        if (!local) {
          const logTail = await getLocalHostLog().catch(() => '');
          throw new Error(
            logTail
              ? `O servidor local demorou para responder. Últimos logs:\n${logTail.slice(-400)}`
              : `O servidor local não respondeu em ${targetLocal} após iniciar scripts/start-local.ps1.`
          );
        }
      }

      if (
        local.activeHost?.username &&
        local.activeHost.username.toLowerCase() !== cleanUser
      ) {
        setError(
          `Esta instância local já está sendo usada como host por ${local.activeHost.displayName ?? local.activeHost.username}.`
        );
        return;
      }

      setServerUrl(targetLocal);
      const localReplica = await loadReplicaSnapshot();

      // If logging in with an existing account, bootstrap local DB from replica if needed
      if (mode === 'login' && localReplica) {
        await api.bootstrapSync(username, password, localReplica).catch(() => {
          // Ignore if local DB already has newer credentials or user doesn't match replica
        });
      }

      const res =
        mode === 'login'
          ? await api.login(username, password)
          : await api.register(username, displayName, password);

      setStoredToken(res.token);

      if (localReplica) {
        const merged = await api.importSyncSnapshot(localReplica).catch(() => null);
        if (merged?.snapshot) {
          await saveReplicaSnapshot(merged.snapshot);
        }
      }

      const advertisedUrl = local.addresses[0] ?? targetLocal;
      await api.claimHost(advertisedUrl, loadKnownHosts());

      if (saveCreds) saveCredentials(username, password);
      else clearSavedCredentials();

      setStoredIsHost(true);
      onAuth(res.user, res.token, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao conectar ao servidor');
    } finally {
      setStatusMessage('');
      setLoading(false);
    }
  }

  return (
    <div className="auth-screen">
      <form className="auth-card" onSubmit={handleSubmit}>
        <h1>Pasto</h1>
        <p className="auth-sub">
          {mode === 'login'
            ? 'Use a mesma conta para conectar ou hospedar o grupo'
            : 'Crie sua conta para o grupo'}
        </p>

        {/* 2 Tabs: Conectar ao Host | Ser o Host */}
        <div className="auth-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'connect'}
            className={`auth-tab ${tab === 'connect' ? 'active' : ''}`}
            onClick={() => {
              setTab('connect');
              setError('');
            }}
          >
            <Users size={15} />
            <span>Conectar ao Host</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'host'}
            className={`auth-tab ${tab === 'host' ? 'active' : ''}`}
            onClick={() => {
              setTab('host');
              setError('');
            }}
          >
            <Server size={15} />
            <span>Ser o Host</span>
          </button>
        </div>

        {radminStatus && !radminStatus.running && (
          <div className="host-conflict-banner" style={{ marginBottom: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <AlertTriangle size={16} style={{ flexShrink: 0 }} />
                <span>Radmin VPN não está aberto.</span>
              </div>
              <button
                type="button"
                className="icon-btn"
                style={{ padding: 2 }}
                onClick={checkRadmin}
                disabled={checkingRadmin}
                title="Verificar Radmin VPN novamente"
              >
                <RefreshCw size={12} className={checkingRadmin ? 'spin' : ''} />
              </button>
            </div>
          </div>
        )}

        {disconnectNotice && !error && (
          <div className="host-conflict-banner" style={{ marginBottom: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <AlertTriangle size={16} style={{ flexShrink: 0 }} />
              <span>{disconnectNotice}</span>
            </div>
          </div>
        )}

        {error && <div className="error-banner">{error}</div>}

        {tab === 'connect' ? (
          <div className="auth-section">
            <label className="auth-label">
              Endereço do Host
              <input
                value={serverAddr}
                onChange={(e) => setServerAddr(e.target.value)}
                placeholder="https://26.x.x.x:8443"
                required
              />
            </label>

            {knownHosts.length > 0 && (
              <div className="known-hosts-wrap">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span className="known-hosts-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    Hosts do grupo salvos:
                    <span
                      title="Para validar se existe um host ativo na rede, o Radmin VPN deve estar aberto e ligado."
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        width: 16,
                        height: 16,
                        borderRadius: '50%',
                        opacity: 0.75,
                        cursor: 'default',
                      }}
                    >
                      <Info size={13} style={{ pointerEvents: 'none' }} />
                    </span>
                  </span>
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ padding: 2 }}
                    onClick={() => refreshKnownHostsStatus(knownHosts)}
                    disabled={probingKnown}
                    title="Verificar hosts ativos"
                  >
                    <RefreshCw size={12} className={probingKnown ? 'spin' : ''} />
                  </button>
                </div>
                <div className="known-hosts-chips">
                  {knownHosts.map((url) => {
                    const status = knownHostStatuses[url];
                    const activeHost = status?.activeHost;
                    const connectUrl = activeHost?.hostUrl || status?.addresses?.[0] || url;
                    const isOnline = Boolean(status?.ok);
                    const hostUserLabel = activeHost?.displayName || activeHost?.username;
                    return (
                      <div key={url} className={`known-host-chip ${isOnline ? 'online' : ''}`}>
                        <button
                          type="button"
                          className="known-host-pick"
                          onClick={() => setServerAddr(connectUrl)}
                          title={`Conectar em ${connectUrl}`}
                        >
                          {isOnline && <span className="known-host-dot" />}
                          {hostUserLabel ? (
                            <span>
                              <strong>{hostUserLabel}</strong> (Host) ·{' '}
                              {connectUrl.replace(/^https?:\/\//, '')}
                            </span>
                          ) : (
                            <span>{connectUrl.replace(/^https?:\/\//, '')}</span>
                          )}
                        </button>
                        <button
                          type="button"
                          className="known-host-remove"
                          onClick={() => handleRemoveKnownHost(url)}
                          title="Remover"
                        >
                          <X size={12} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="auth-section">
            <label className="auth-label">
              Servidor Local desta Máquina
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  style={{ flex: 1 }}
                  value={localHostAddr}
                  onChange={(e) => setLocalHostAddr(e.target.value)}
                  placeholder="https://localhost:8443"
                  required
                />
                <button
                  type="button"
                  className="btn-secondary"
                  style={{ padding: '0 10px', display: 'flex', alignItems: 'center', gap: 4 }}
                  onClick={validateHostReadiness}
                  disabled={validatingHost}
                  title="Validar hosts do grupo e servidor local"
                >
                  <RefreshCw size={14} className={validatingHost ? 'spin' : ''} />
                </button>
              </div>
            </label>

            {conflictHost ? (
              <div className="host-conflict-banner">
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                  <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
                  <div style={{ fontSize: 12, lineHeight: 1.4 }}>
                    <strong>Host ativo detectado no grupo!</strong>
                    <div>
                      {conflictHost.label} ({conflictHost.url}) já está hospedando.
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn-primary"
                  style={{ marginTop: 8, width: '100%', padding: '7px 10px', fontSize: 12 }}
                  onClick={() => handleSwitchToActiveHost(conflictHost.url)}
                >
                  Conectar a este Host
                </button>
              </div>
            ) : (
              <div className={`host-status-box ${localStatus ? 'ready' : 'offline'}`}>
                {validatingHost ? (
                  <span>Validando se há outro host ativo no grupo...</span>
                ) : localStatus ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <CheckCircle2 size={15} color="var(--green)" />
                    <span>
                      Nenhum outro host ativo. Servidor local pronto
                      {replicaInfo
                        ? ` (${replicaInfo.messages.length} msgs na cópia local)`
                        : ''}
                      .
                    </span>
                  </div>
                ) : tauriMode ? (
                  <div>
                    <strong>Servidor local parado.</strong> Ele será iniciado automaticamente ao
                    entrar como Host.
                  </div>
                ) : (
                  <div>
                    <strong>Servidor local offline.</strong> Execute{' '}
                    <code>scripts/start-local.ps1</code> antes de iniciar como Host.
                  </div>
                )}
              </div>
            )}

            <div className="known-hosts-wrap">
              <span className="known-hosts-title">
                Verificar endereço de outro amigo (opcional):
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  style={{ flex: 1, fontSize: 12, padding: '6px 8px' }}
                  value={extraPeerAddr}
                  onChange={(e) => setExtraPeerAddr(e.target.value)}
                  placeholder="https://26.x.x.x:8443"
                />
                <button
                  type="button"
                  className="btn-secondary"
                  style={{ padding: '6px 10px', display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}
                  onClick={handleAddKnownHost}
                >
                  <Plus size={13} />
                  Adicionar
                </button>
              </div>
            </div>
          </div>
        )}

        <label className="auth-label">
          Usuário
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="ex: thales"
            required
          />
        </label>

        {mode === 'register' && (
          <label className="auth-label">
            Nome de exibição
            <input
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="ex: Thales"
            />
          </label>
        )}

        <label className="auth-label">
          Senha
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••"
            required
          />
        </label>

        <label className="auth-checkbox-row">
          <input
            type="checkbox"
            checked={saveCreds}
            onChange={(e) => {
              const checked = e.target.checked;
              setSaveCreds(checked);
              if (!checked) {
                clearSavedCredentials();
              }
            }}
          />
          <span>Salvar credenciais apenas neste dispositivo</span>
        </label>

        <button
          className="btn-primary"
          type="submit"
          disabled={loading || (tab === 'host' && Boolean(conflictHost))}
        >
          {loading
            ? statusMessage || 'Conectando...'
            : tab === 'host'
              ? mode === 'login'
                ? 'Validar e Iniciar como Host'
                : 'Criar Conta e Iniciar como Host'
              : mode === 'login'
                ? 'Conectar e Entrar'
                : 'Criar Conta e Conectar'}
        </button>

        <button
          type="button"
          className="btn-secondary"
          onClick={() => {
            setMode(mode === 'login' ? 'register' : 'login');
            setError('');
          }}
        >
          {mode === 'login' ? 'Não tem conta? Cadastre-se' : 'Já tem conta? Entrar'}
        </button>
      </form>
    </div>
  );
}
