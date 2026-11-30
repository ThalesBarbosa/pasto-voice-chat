import { useState } from 'react';
import { api, getDefaultServerUrl, setServerUrl, setStoredToken } from '../api';
import type { User } from '../types';

interface Props {
  onAuth: (user: User, token: string) => void;
}

export function AuthScreen({ onAuth }: Props) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [serverAddr, setServerAddr] = useState(getDefaultServerUrl());
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      setServerUrl(serverAddr);
      const res =
        mode === 'login'
          ? await api.login(username, password)
          : await api.register(username, displayName, password);
      setStoredToken(res.token);
      onAuth(res.user, res.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao conectar ao servidor');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="auth-screen">
      <form className="auth-card" onSubmit={handleSubmit}>
        <h1>Pasto</h1>
        <p className="auth-sub">
          {mode === 'login' ? 'Entre no servidor local' : 'Crie sua conta local'}
        </p>

        {error && <div className="error-banner">{error}</div>}

        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
          Endereço do Servidor (vazio = mesmo host, ou ex: https://192.168.1.10:8443)
          <input
            value={serverAddr}
            onChange={(e) => setServerAddr(e.target.value)}
            placeholder="https://localhost:8443"
          />
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
          Usuário
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="ex: thales"
            required
          />
        </label>

        {mode === 'register' && (
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
            Nome de exibição
            <input
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="ex: Thales"
            />
          </label>
        )}

        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
          Senha
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••"
            required
          />
        </label>

        <button className="btn-primary" type="submit" disabled={loading}>
          {loading ? 'Conectando...' : mode === 'login' ? 'Entrar' : 'Criar Conta'}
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
